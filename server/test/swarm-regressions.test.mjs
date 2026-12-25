import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { findMainPrograms, groupIntoApps } from '../lib/apps.mjs';
import { cleanIntegrityOutput, parseIntegrityResult } from '../lib/diagnostics.mjs';
import { readWingetUpgradeAnswer } from '../lib/drivers.mjs';
import { startJob } from '../lib/jobs.mjs';
import { redactExclusionValue } from '../lib/privacy.mjs';
import { escapePsSingleQuoted, runExe, runPowerShellJson } from '../lib/ps.mjs';
import { sanitizeHealthReport } from '../lib/report.mjs';
import {
  classifyDefenderExclusion,
  normalizeDefenderExclusions,
  normalizeFirewallAppRules,
  normalizeThreatHistory,
} from '../lib/security.mjs';
import { judgePc } from '../lib/slow-check-verdict.mjs';
import { analyzeStoragePath, openPathInExplorer } from '../lib/storage-analyzer.mjs';
import {
  buildUpdateHelperScript,
  detectInstallMode,
  evaluateAuthenticodePolicy,
  parseX500Subject,
} from '../lib/updater.mjs';
import { checkSecurityUpdates } from '../lib/windows-support.mjs';
import { createRigPulseServer } from '../index.mjs';

const execFileAsync = promisify(execFile);

describe('Swarm bug-hunt regressions', () => {
  const tempDirs = [];

  after(async () => {
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('guards against parent-PID cycles in apps.mjs and slow-check-verdict.mjs', () => {
    const programs = [
      {
        id: 'workera',
        pid: 1001,
        parentPid: 1002,
        name: 'WorkerA.exe',
        title: null,
        fromWindows: false,
        services: [],
        startTime: '2026-12-24T10:00:00Z',
        open: true,
        ownWindow: false,
        frozen: false,
        cpu100ns: 10_000_000,
        cpuPct: 45,
        ioBytes: 0,
        memoryBytes: 120 * 1024 * 1024,
        graphicsPct: 0,
      },
      {
        id: 'workera',
        pid: 1002,
        parentPid: 1001,
        name: 'WorkerA.exe',
        title: null,
        fromWindows: false,
        services: [],
        startTime: '2026-12-24T10:00:00Z',
        open: true,
        ownWindow: false,
        frozen: false,
        cpu100ns: 10_000_000,
        cpuPct: 45,
        ioBytes: 0,
        memoryBytes: 120 * 1024 * 1024,
        graphicsPct: 0,
      },
    ];

    const grouped = groupIntoApps(programs, 99999);
    assert.equal(grouped.length, 1);
    const mains = findMainPrograms(grouped[0]);
    assert.ok(mains.length > 0, 'findMainPrograms should return fallback root even in pure PID cycle');

    const verdict = judgePc(
      {
        seconds: 30,
        load: {
          busyPct: 90,
          busyPctPerSecond: Array(30).fill(90),
          threads: 8,
          freeBytes: 12 * 1024 ** 3,
          totalBytes: 16 * 1024 ** 3,
          uptimeSeconds: 86_400,
        },
        windows: {
          elapsedMs: 30_000,
          before: { atMs: 0, pagesRead: 0, speed: 1000, speedBase: 10, deviceTime: 0, drives: [] },
          after: { atMs: 30_000, pagesRead: 0, speed: 11_000, speedBase: 110, deviceTime: 0, drives: [] },
          programs,
          drives: [],
          graphics: { elapsedMs: 30_000, engines: [] },
          windowsDrive: { letter: 'C:', totalBytes: 256 * 1024 ** 3, freeBytes: 100 * 1024 ** 3 },
          powerPlan: '381b4222-f694-41f0-9685-ff5bb260df2e',
          restart: { rebootPending: false },
        },
      },
      99999
    );
    assert.ok(verdict && Array.isArray(verdict.findings));
  });

  it('handles UInt32 rollover on PercentProcessorPerformance_Base without false throttling', () => {
    const u32 = 2 ** 32;
    const verdict = judgePc(
      {
        seconds: 30,
        load: {
          busyPct: 85,
          busyPctPerSecond: Array(30).fill(85),
          threads: 8,
          freeBytes: 12 * 1024 ** 3,
          totalBytes: 16 * 1024 ** 3,
          uptimeSeconds: 86_400,
        },
        windows: {
          elapsedMs: 30_000,
          before: {
            atMs: 0,
            pagesRead: 0,
            speed: 500_000,
            speedBase: u32 - 500,
            deviceTime: 0,
            drives: [],
          },
          after: {
            atMs: 30_000,
            pagesRead: 0,
            // Delta speed = 100_000, wrapped speedBase delta = 1_000 -> 100% nominal clock speed
            speed: 600_000,
            speedBase: 500,
            deviceTime: 0,
            drives: [],
          },
          programs: [],
          drives: [],
          graphics: { elapsedMs: 30_000, engines: [] },
          windowsDrive: { letter: 'C:', totalBytes: 256 * 1024 ** 3, freeBytes: 100 * 1024 ** 3 },
          powerPlan: '381b4222-f694-41f0-9685-ff5bb260df2e',
          restart: { rebootPending: false },
        },
      },
      99999
    );
    const speedFinding = verdict.findings.find((f) => /held back|throttl|slow speed|processor is running/i.test(f.title));
    assert.equal(speedFinding, undefined, 'wrapped speedBase must not trigger a false processor-speed finding');
  });

  it('keeps healthy SSE streams alive across back-to-back >16 KB frames', async () => {
    const { server, sessionToken } = createRigPulseServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const bigTitle = `LargeJob-${'X'.repeat(24_000)}`;

      const receivedBigJobs = await new Promise((resolve, reject) => {
        const activeJobs = [];
        const cleanupJobs = () => {
          while (activeJobs.length > 0) activeJobs.pop().finish();
        };
        const req = http.get(
          `${baseUrl}/api/telemetry/stream?token=${encodeURIComponent(sessionToken)}`,
          (res) => {
            if (res.statusCode !== 200) {
              cleanupJobs();
              reject(new Error(`Unexpected SSE status: ${res.statusCode}`));
              return;
            }
            let buf = '';
            let bigFrames = 0;
            let triggered = false;
            const timeout = setTimeout(() => {
              cleanupJobs();
              req.destroy();
              reject(new Error(`Timed out waiting for >= 2 large SSE frames (got ${bigFrames})`));
            }, 4000);

            res.on('data', (chunk) => {
              buf += chunk.toString('utf8');
              const parts = buf.split('\n\n');
              buf = parts.pop() || '';
              for (const frame of parts) {
                if (!triggered && frame.startsWith('event: jobs\n')) {
                  triggered = true;
                  // Emit two >24 KB SSE frames back-to-back synchronously (exceeding 16 KB HWM before drain)
                  const j1 = startJob({ title: `${bigTitle}-1` });
                  const j2 = startJob({ title: `${bigTitle}-2` });
                  if (j1.ok) activeJobs.push(j1);
                  if (j2.ok) activeJobs.push(j2);
                  j1.finish?.();
                  j2.finish?.();
                } else if (frame.startsWith('event: jobs\n') && Buffer.byteLength(frame, 'utf8') > 20_000) {
                  bigFrames += 1;
                  if (bigFrames >= 2) {
                    clearTimeout(timeout);
                    cleanupJobs();
                    req.destroy();
                    resolve(bigFrames);
                  }
                }
              }
            });
            res.on('close', () => {
              if (bigFrames < 2) {
                clearTimeout(timeout);
                cleanupJobs();
                reject(new Error(`SSE stream closed prematurely after ${bigFrames} large frames`));
              }
            });
          }
        );
        req.on('error', (err) => {
          if (err.code !== 'ECONNRESET') {
            cleanupJobs();
            reject(err);
          }
        });
      });

      assert.ok(receivedBigJobs >= 2);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('does not resurrect legacy audit-log.json after quarantining a corrupt audit file', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-audit-quarantine-'));
    tempDirs.push(tmp);
    const dataDir = path.join(tmp, 'new-data');
    const localAppData = path.join(tmp, 'localappdata');
    const legacyDir = path.join(localAppData, 'RigPulse');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(legacyDir, { recursive: true });

    await fs.writeFile(path.join(dataDir, 'audit-log.json'), '{not-valid-json', 'utf8');
    await fs.writeFile(
      path.join(legacyDir, 'audit-log.json'),
      JSON.stringify([{ id: 'legacy-1', category: 'tweak', action: 'apply-tweak', summary: 'Old history' }]),
      'utf8'
    );

    const script = `
      import { readAuditEntries } from './server/lib/audit-store.mjs';
      const first = await readAuditEntries();
      const second = await readAuditEntries();
      console.log(JSON.stringify({ first, second }));
    `;
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.resolve(import.meta.dirname, '..', '..'),
      env: {
        ...process.env,
        DGC_RIGPULSE_DATA_DIR: dataDir,
        LOCALAPPDATA: localAppData,
      },
    });
    const parsed = JSON.parse(stdout.trim());
    assert.deepEqual(parsed.first, []);
    assert.deepEqual(parsed.second, [], 'legacy audit history must not be resurrected after quarantine');
  });

  it('reports stopped: true and timedOut: false when runExe is aborted before timeout', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 80);
    const res = await runExe(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
      timeoutMs: 200,
      signal: ac.signal,
    });
    assert.equal(res.ok, false);
    assert.equal(res.stopped, true);
    assert.equal(res.timedOut, false);
    assert.doesNotMatch(res.stderr || '', /took too long/i);
  });

  it('redacts custom bare process filenames while keeping known Windows LOLBINs readable', () => {
    assert.equal(redactExclusionValue('process', 'MySecretClient.exe'), '<FILE>.exe');
    assert.equal(redactExclusionValue('process', 'powershell.exe'), 'powershell.exe');
    assert.equal(redactExclusionValue('process', 'C:\\Users\\Declan\\SecretTool.exe'), 'C:\\Users\\<USER>\\<FILE>.exe');
  });

  it('treats Defender ThreatStatusID 106 (Abandoned) as Stopped/ignored unless active', () => {
    const history = normalizeThreatHistory({
      defenderAvailable: true,
      historyReadable: true,
      status: {},
      threats: [
        { threatId: '1', threatName: 'PUABundler:Win32/Example', isActive: false },
        { threatId: '2', threatName: 'Trojan:Win32/StillActive', isActive: true },
      ],
      detections: [
        {
          detectionId: 'd1',
          threatId: '1',
          statusId: 106,
          cleaningActionId: 9,
          actionSuccess: false,
          initialDetectionTime: '2026-10-01T10:00:00Z',
        },
        {
          detectionId: 'd2',
          threatId: '2',
          statusId: 106,
          cleaningActionId: 9,
          actionSuccess: false,
          initialDetectionTime: '2026-12-20T10:00:00Z',
        },
      ],
    });
    const abandoned = history.detections.find((d) => d.id === 'd1');
    const active = history.detections.find((d) => d.id === 'd2');
    assert.equal(abandoned.outcome, 'ignored');
    assert.equal(abandoned.actionLabel, 'Stopped');
    assert.equal(abandoned.isActive, false);
    assert.equal(active.outcome, 'attention');
    assert.equal(active.isActive, true);
    assert.equal(history.summary.activeCount, 1);
    assert.equal(history.summary.ignoredCount, 1);
  });

  it('does not flag NotApplicable firewall profile as allowing Public networks', () => {
    const result = normalizeFirewallAppRules(
      [
        {
          name: 'RuleNotApplicable',
          displayName: 'Example App',
          program: 'C:\\Program Files\\Example\\app.exe',
          resolvedPath: 'C:\\Program Files\\Example\\app.exe',
          enabled: true,
          profile: 'NotApplicable',
          targetExists: true,
        },
      ],
      { isAdmin: true }
    );
    assert.equal(result.rules.length, 1);
    assert.deepEqual(result.rules[0].profiles, ['Unknown']);
    assert.equal(result.rules[0].allowsPublic, false);
    assert.equal(result.rules[0].riskLabel, 'Unknown Profile');
  });

  it('strips comma-decimal DISM progress bars and recognizes SFC pending reboot on exit code 1', () => {
    const cleaned = cleanIntegrityOutput('[===   12,4%   ]\n[====== 50,0% ======]\nThe operation completed successfully.');
    assert.equal(cleaned, 'The operation completed successfully.');

    const sfcPending = parseIntegrityResult(
      'sfc-scan',
      'There is a system repair pending which requires reboot to complete. Restart Windows and run sfc again.',
      '',
      1
    );
    assert.equal(sfcPending.health, 'needs-reboot');
  });

  it('preserves depth-limit truncation even when deep directories are outside maxChildren', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-storage-depth-'));
    tempDirs.push(tmp);
    await fs.writeFile(path.join(tmp, 'big1.bin'), Buffer.alloc(1024));
    await fs.writeFile(path.join(tmp, 'big2.bin'), Buffer.alloc(1024));
    const deepDir = path.join(tmp, 'a', 'b', 'c');
    await fs.mkdir(deepDir, { recursive: true });
    await fs.writeFile(path.join(deepDir, 'tiny.txt'), 'hi');

    const res = await analyzeStoragePath(tmp, { maxDepth: 1, maxChildren: 1 });
    assert.equal(res.ok, true);
    assert.equal(res.truncated, true);
    assert.equal(res.truncatedReason, 'depth-limit');
  });

  it('rejects Authenticode subjects with conflicting duplicate O or CN RDNs', () => {
    assert.equal(parseX500Subject('CN=App, O=SignPath Foundation, O=Evil Corp, C=US'), null);
    assert.equal(parseX500Subject('CN=Evil, CN=SignPath Foundation, O=Evil Corp, C=US'), null);
    const evalRes = evaluateAuthenticodePolicy(
      {
        status: 'Valid',
        signerSubject: 'CN=App, O=SignPath Foundation, O=Evil Corp, C=US',
        signerThumbprint: 'BAD000',
      },
      { currentLauncherSig: { status: 'NotSigned' }, requireSigned: false }
    );
    assert.equal(evalRes.ok, false);
  });

  it('does not advise direct ESU enrollment for Windows 10 builds older than 22H2 (19045)', () => {
    const win10_21h2 = checkSecurityUpdates(
      {
        build: 19044,
        revision: 3000,
        release: '21H2',
        edition: 'Core',
        extended: null,
        lastFixesAt: '2024-05-01T00:00:00Z',
      },
      Date.parse('2026-12-23T12:00:00Z')
    );
    assert.equal(win10_21h2.status, 'off');
    assert.doesNotMatch(win10_21h2.explanation, /enroll in Extended Security Updates/i);
  });

  it('serves lightweight /api/session/check and closes cleanly even with an active SSE client', async () => {
    const { server, sessionToken } = createRigPulseServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Unauthenticated rejected
    const unauth = await fetch(`${baseUrl}/api/session/check`);
    assert.equal(unauth.status, 401);

    // Authenticated returns fast 200
    const auth = await fetch(`${baseUrl}/api/session/check`, {
      headers: { 'X-RigPulse-Token': sessionToken },
    });
    assert.equal(auth.status, 200);
    assert.deepEqual(await auth.json(), { ok: true });

    // Open an active SSE stream and ensure server.close() completes quickly without deadlock
    const sseReq = http.get(
      `${baseUrl}/api/telemetry/stream?token=${encodeURIComponent(sessionToken)}`
    );
    sseReq.on('error', () => {});
    await new Promise((resolve, reject) => {
      sseReq.once('response', (res) => {
        res.once('data', () => resolve());
      });
      setTimeout(() => reject(new Error('SSE did not respond')), 3000);
    });

    const t0 = performance.now();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server.close() deadlocked with open SSE client')), 1500);
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
      server.closeIdleConnections?.();
    });
    assert.ok(performance.now() - t0 < 1500);
    sseReq.destroy();
  });

  it('computes accurate PerfRaw GPU utilization across >50% 3D load, multi-LUID isolation, and counter resets', { skip: process.platform !== 'win32' }, async () => {
    // Executes the exact delta algorithm used in telemetry-worker.ps1 under PowerShell 5.1
    const res = await runPowerShellJson(`
      $prevMap = @{}
      function Step-GpuRaw($engSamples, [string]$primaryLuid) {
        $nextEngines = @{}
        $byLuid = @{}
        $hasDelta = $false
        foreach ($s in $engSamples) {
          $engName = [string]$s.Name
          $currUtil = [int64]$s.UtilizationPercentage
          $currTs = [int64]$s.Timestamp_Sys100NS
          $nextEngines[$engName] = @{ util = $currUtil; ts = $currTs }
          $prev = $script:prevMap[$engName]
          if ($null -ne $prev) {
            $dt = $currTs - $prev.ts
            $du = $currUtil - $prev.util
            if ($dt -gt 0 -and $du -ge 0) {
              $hasDelta = $true
              $pct = [math]::Min(100.0, ($du / [double]$dt) * 100.0)
              $luidKey = '__default__'
              if ($engName -match '(luid_0x[0-9a-f]+_0x[0-9a-f]+)') { $luidKey = $Matches[1].ToLowerInvariant() }
              if (-not $byLuid.ContainsKey($luidKey)) { $byLuid[$luidKey] = 0.0 }
              $byLuid[$luidKey] += $pct
            }
          }
        }
        $script:prevMap = $nextEngines
        if (-not $hasDelta) { return $null }
        $chosen = if ($primaryLuid) { if ($byLuid.ContainsKey($primaryLuid)) { $byLuid[$primaryLuid] } else { 0.0 } } else { ($byLuid.Values | Measure-Object -Maximum).Maximum }
        return [math]::Min(100, [math]::Round([double]$chosen, 0))
      }

      $t0 = [int64]100000000
      $t1 = [int64]130000000  # +3s (30,000,000 100ns ticks)
      $t2 = [int64]160000000  # +3s
      $pLuid = 'luid_0x00000000_0x00011223'

      $s0 = Step-GpuRaw @(
        @{ Name = 'pid_100_luid_0x00000000_0x00011223_phys_0_eng_0_engtype_3D'; UtilizationPercentage = 10000000; Timestamp_Sys100NS = $t0 }
        @{ Name = 'pid_200_luid_0x00000000_0x00011223_phys_0_eng_0_engtype_3D'; UtilizationPercentage = 5000000;  Timestamp_Sys100NS = $t0 }
        @{ Name = 'pid_300_luid_0x00000000_0x00099999_phys_0_eng_0_engtype_3D'; UtilizationPercentage = 1000000;  Timestamp_Sys100NS = $t0 }
      ) $pLuid

      # Primary LUID: pid_100 = 55% (16.5M/30M) + pid_200 = 23% (6.9M/30M) => 78%; secondary iGPU = 95% (ignored due to primaryLuid)
      $s1 = Step-GpuRaw @(
        @{ Name = 'pid_100_luid_0x00000000_0x00011223_phys_0_eng_0_engtype_3D'; UtilizationPercentage = 26500000; Timestamp_Sys100NS = $t1 }
        @{ Name = 'pid_200_luid_0x00000000_0x00011223_phys_0_eng_0_engtype_3D'; UtilizationPercentage = 11900000; Timestamp_Sys100NS = $t1 }
        @{ Name = 'pid_300_luid_0x00000000_0x00099999_phys_0_eng_0_engtype_3D'; UtilizationPercentage = 29500000; Timestamp_Sys100NS = $t1 }
      ) $pLuid

      # Counter reset (currUtil < prevUtil) must safely yield null rather than negative %
      $s2 = Step-GpuRaw @(
        @{ Name = 'pid_100_luid_0x00000000_0x00011223_phys_0_eng_0_engtype_3D'; UtilizationPercentage = 100; Timestamp_Sys100NS = $t2 }
      ) $pLuid

      [PSCustomObject]@{ first = $s0; loaded = $s1; reset = $s2 } | ConvertTo-Json -Compress
    `, { timeoutMs: 10000 });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.data.first, null);
    assert.equal(res.data.loaded, 78);
    assert.equal(res.data.reset, null);
  });

  it('rejects null CIM counters and non-wrap negative speedBase deltas in slow-check-verdict', () => {
    const makeSample = (before, after) =>
      judgePc(
        {
          seconds: 30,
          load: {
            busyPct: 85,
            busyPctPerSecond: Array(30).fill(85),
            threads: 8,
            freeBytes: 512 * 1024 ** 2,
            totalBytes: 16 * 1024 ** 3,
            uptimeSeconds: 86_400,
          },
          windows: {
            elapsedMs: 30_000,
            before: { atMs: 0, pagesRead: 0, speed: 1000, speedBase: 10, deviceTime: 0, drives: [], ...before },
            after: { atMs: 30_000, pagesRead: 0, speed: 1500, speedBase: 15, deviceTime: 0, drives: [], ...after },
            programs: [],
            drives: [],
            graphics: { elapsedMs: 30_000, engines: [] },
            windowsDrive: { letter: 'C:', totalBytes: 256 * 1024 ** 3, freeBytes: 100 * 1024 ** 3 },
            powerPlan: '381b4222-f694-41f0-9685-ff5bb260df2e',
            restart: { rebootPending: false },
          },
        },
        99999
      );

    for (const [label, before, after] of [
      ['pagesRead null after', { pagesRead: 1000 }, { pagesRead: null }],
      ['pagesRead null before', { pagesRead: null }, { pagesRead: 50000 }],
      ['pagesRead negative non-wrap', { pagesRead: 1000 }, { pagesRead: 999 }],
      ['speedBase null after', { speedBase: 10 }, { speedBase: null }],
      ['speedBase negative non-wrap', { speedBase: 20 }, { speedBase: 19 }],
    ]) {
      const verdict = makeSample(before, after);
      const speedFinding = verdict.findings.find((f) => /processor is running slower/i.test(f.title));
      assert.equal(speedFinding, undefined, `${label} must not trigger false 0% throttling`);
      const memFinding = verdict.findings.find((f) => f.area === 'memory');
      assert.doesNotMatch(memFinding?.detail || '', /moving data to your drive/i, `${label} must not trigger false thrashing`);
    }
  });

  it('redacts integrity.recentRuns[].summary in sanitized health reports', () => {
    const out = sanitizeHealthReport(
      {
        system: { hostname: 'MY-GAMING-RIG' },
        integrity: {
          pendingReboot: null,
          recentRuns: [
            {
              id: 'sfc',
              title: 'SFC',
              health: 'ok',
              summary: 'Repaired C:\\Users\\Alice\\file.dll on MY-GAMING-RIG',
              ranAt: '2026-12-24T12:00:00Z',
            },
          ],
        },
      },
      { redactPrivacy: true }
    );
    assert.doesNotMatch(out.integrity.recentRuns[0].summary, /Alice|MY-GAMING-RIG/);
  });

  it('rejects truncated winget upgrade output on ERR_CHILD_PROCESS_STDIO_MAXBUFFER', () => {
    const stdout = [
      'Name          Id           Version   Available Source',
      '------------------------------------------------------',
      'Git           Git.Git      2.46.0    2.47.0    winget',
      'TruncatedApp  Some.App.Tru',
    ].join('\n');
    const ans = readWingetUpgradeAnswer({
      ok: false,
      exitCode: 1,
      code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      stdout,
      stderr: 'winget.exe sent more text than RigPulse can read.',
    });
    assert.equal(ans.ok, false);
    assert.match(ans.error, /more text than RigPulse can read/i);
  });

  it('returns HTTP 403 instead of 404 when openPathInExplorer hits EPERM on a directory', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-eperm-'));
    tempDirs.push(dir);
    t.mock.method(fs, 'lstat', async () => {
      const err = new Error('EPERM');
      err.code = 'EPERM';
      throw err;
    });
    const res = await openPathInExplorer(dir);
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
  });

  it('detects Scoop installations as scoop mode instead of portable', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-scoop-mode-'));
    tempDirs.push(tmp);
    const appDir = path.join(tmp, 'apps', 'dgc-rigpulse', '1.6.3');
    const persistData = path.join(tmp, 'persist', 'dgc-rigpulse', 'data');
    await fs.mkdir(appDir, { recursive: true });
    await fs.mkdir(persistData, { recursive: true });
    await fs.writeFile(path.join(appDir, 'portable.txt'), '');
    await fs.symlink(persistData, path.join(appDir, 'data'), 'junction');
    assert.equal(detectInstallMode(appDir), 'scoop');
  });

  it('generates syntactically valid PS 5.1 update helper scripts with auto-close, retries, and safe rollback', { skip: process.platform !== 'win32' }, async () => {
    const installedScript = buildUpdateHelperScript({
      mode: 'installed',
      artifactPath: "C:\\ProgramData\\DGC_RigPulse\\O'Brien [1]\\Setup.exe",
      expectedHash: 'a'.repeat(64),
      stagingRoot: "C:\\ProgramData\\DGC_RigPulse\\O'Brien [1]",
      appDir: "C:\\Program Files\\DGC_RigPulse [1]",
      serverPid: 12345,
      serverStartTicks: '',
      appProfileDir: "C:\\Users\\O'Brien\\AppData\\Local\\DGC_RigPulse\\app-profile",
    });
    const portableScript = buildUpdateHelperScript({
      mode: 'portable',
      artifactPath: "C:\\Tools\\O'Brien [1]\\RigPulse.zip",
      expectedHash: 'b'.repeat(64),
      stagingRoot: "C:\\Tools\\O'Brien [1]\\data\\updates",
      appDir: "C:\\Tools\\O'Brien [1]",
      serverPid: 12345,
      serverStartTicks: '',
      appProfileDir: "C:\\Tools\\O'Brien [1]\\data\\app-profile",
    });

    assert.match(installedScript, /Close-RigPulseAppWindows/);
    assert.match(installedScript, /\/FORCECLOSEAPPLICATIONS/);
    assert.match(portableScript, /Close-RigPulseAppWindows/);
    assert.match(portableScript, /Invoke-WithRetry/);
    assert.match(portableScript, /if \(-not \(Test-Path -LiteralPath \$dstItem\)\)/);

    const parseRes = await runPowerShellJson(
      `
      $errs1 = $null; [void][Management.Automation.Language.Parser]::ParseInput('${escapePsSingleQuoted(installedScript)}', [ref]$null, [ref]$errs1)
      $errs2 = $null; [void][Management.Automation.Language.Parser]::ParseInput('${escapePsSingleQuoted(portableScript)}', [ref]$null, [ref]$errs2)
      [PSCustomObject]@{ installedErrors = $errs1.Count; portableErrors = $errs2.Count } | ConvertTo-Json -Compress
      `,
      { timeoutMs: 15_000 }
    );
    assert.ok(parseRes.ok, parseRes.error);
    assert.equal(parseRes.data.installedErrors, 0);
    assert.equal(parseRes.data.portableErrors, 0);
  });

  it('launcher CommandLineMatchesUserDataDir and IsRigPulseWindowTitle target only matching app-profile windows', { skip: process.platform !== 'win32' }, async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-launcher-match-'));
    tempDirs.push(tmp);
    const dll = path.join(tmp, 'launcher.dll');
    const csPath = path.resolve(import.meta.dirname, '..', '..', 'launcher', 'DGC_RigPulseLauncher.cs');
    const res = await runPowerShellJson(
      `
      $ErrorActionPreference = 'Stop'
      Add-Type -Path '${escapePsSingleQuoted(csPath)}' -ReferencedAssemblies System.Windows.Forms -OutputAssembly '${escapePsSingleQuoted(dll)}'
      $prog = [Reflection.Assembly]::LoadFile('${escapePsSingleQuoted(dll)}').GetType('DGC_RigPulseLauncher.Program')
      function Ask([string]$m, [object[]]$a) {
        $prog.GetMethod($m, [Reflection.BindingFlags]'NonPublic, Static').Invoke($null, $a)
      }
      $p = 'C:\\Users\\Alice\\AppData\\Local\\DGC_RigPulse\\app-profile'
      [PSCustomObject]@{
        exactQuoted = Ask 'CommandLineMatchesUserDataDir' @('"chrome.exe" --app="http://127.0.0.1:4780" --user-data-dir="C:\\Users\\Alice\\AppData\\Local\\DGC_RigPulse\\app-profile\\"', $p)
        differentProfile = Ask 'CommandLineMatchesUserDataDir' @('"chrome.exe" --user-data-dir="C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data"', $p)
        otherCopyProfile = Ask 'CommandLineMatchesUserDataDir' @('"chrome.exe" --user-data-dir="D:\\Portable\\RigPulse\\data\\app-profile"', $p)
        titleApp = Ask 'IsRigPulseWindowTitle' @('DGC_RigPulse — Windows Performance & Driver Health Studio')
        titleLoopback = Ask 'IsRigPulseWindowTitle' @('127.0.0.1:4780')
        titleExternal = Ask 'IsRigPulseWindowTitle' @('Google')
      } | ConvertTo-Json -Compress
      `,
      { timeoutMs: 45_000 }
    );
    assert.ok(res.ok, res.error);
    assert.equal(res.data.exactQuoted, true);
    assert.equal(res.data.differentProfile, false);
    assert.equal(res.data.otherCopyProfile, false);
    assert.equal(res.data.titleApp, true);
    assert.equal(res.data.titleLoopback, true);
    assert.equal(res.data.titleExternal, false);
  });

  it('bypasses in-flight getPowerPlans cache in unlockUltimatePerformancePlan so newly created plan is not deleted', async () => {
    const script = `
      import { registerHooks } from 'node:module';
      let listCalls = 0;
      let resolveStaleList;
      const deletedGuids = [];
      registerHooks({
        load(url, context, nextLoad) {
          if (!url.endsWith('/server/lib/ps.mjs')) return nextLoad(url, context);
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              export * from '\${url}?real';
              export const runExe = async (exe, args) => {
                if (args[0] === '/list') return globalThis.__testList();
                if (args[0] === '/duplicatescheme') return globalThis.__testDup(args[2]);
                if (args[0] === '/delete') { globalThis.__deleted.push(args[1]); return { ok: true, stdout: '', stderr: '' }; }
                return { ok: true, stdout: '', stderr: '' };
              };
            \`,
          };
        },
      });
      let createdGuid = null;
      globalThis.__deleted = deletedGuids;
      const baseList = 'Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *\\n';
      globalThis.__testList = () => {
        listCalls += 1;
        if (listCalls === 1) return Promise.resolve({ ok: true, stdout: baseList, stderr: '' });
        if (listCalls === 2) return new Promise((resolve) => { resolveStaleList = resolve; });
        return Promise.resolve({
          ok: true,
          stdout: baseList + (createdGuid ? 'Power Scheme GUID: ' + createdGuid + '  (Ultimate Performance)\\n' : ''),
          stderr: '',
        });
      };
      globalThis.__testDup = (guid) => {
        createdGuid = guid;
        const stale = getPowerPlans();
        setTimeout(() => resolveStaleList({ ok: true, stdout: baseList, stderr: '' }), 30);
        return Promise.resolve({ ok: true, stdout: 'Power Scheme GUID: ' + guid, stderr: '' });
      };
      const { getPowerPlans, unlockUltimatePerformancePlan } = await import('./server/lib/optimizer.mjs');
      const res = await unlockUltimatePerformancePlan();
      console.log(JSON.stringify({ ok: res.ok, deletedGuids, planGuid: res.plan?.guid || null }));
    `;
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-powerplan-race-'));
    tempDirs.push(tmp);
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.resolve(import.meta.dirname, '..', '..'),
      env: { ...process.env, DGC_RIGPULSE_DATA_DIR: path.join(tmp, 'data'), DGC_RIGPULSE_ADMIN_DIR: path.join(tmp, 'admin') },
    });
    const parsed = JSON.parse(stdout.trim());
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.deletedGuids, []);
    assert.ok(parsed.planGuid);
  });

  it('settles execFileWithTreeTimeout cleanly when aborted during the post-timeout grace window', async () => {
    const script = `
      import childProcess from 'node:child_process';
      import { EventEmitter } from 'node:events';
      import { syncBuiltinESMExports } from 'node:module';
      const origExecFile = childProcess.execFile;
      childProcess.execFile = (exe, args, opts, cb) => {
        if (String(exe).toLowerCase().includes('taskkill')) {
          return { unref() {} };
        }
        const fake = new EventEmitter();
        fake.pid = 999999;
        fake.stdin = { destroy() {} };
        fake.stdout = { destroy() {} };
        fake.stderr = { destroy() {} };
        fake.kill = () => {};
        fake.unref = () => {};
        return fake;
      };
      syncBuiltinESMExports();
      const { execFileWithTreeTimeout } = await import('./server/lib/ps.mjs');
      const ac = new AbortController();
      const keepAlive = setTimeout(() => {
        console.log(JSON.stringify({ outcome: 'hung' }));
        process.exit(1);
      }, 2000);
      setTimeout(() => ac.abort(), 50);
      try {
        await execFileWithTreeTimeout('fake.exe', [], { timeoutMs: 25, signal: ac.signal });
        console.log(JSON.stringify({ outcome: 'resolved' }));
      } catch (err) {
        console.log(JSON.stringify({ outcome: 'rejected', stopped: Boolean(err.stopped) }));
      } finally {
        clearTimeout(keepAlive);
        childProcess.execFile = origExecFile;
        syncBuiltinESMExports();
      }
    `;
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.resolve(import.meta.dirname, '..', '..'),
      timeout: 5000,
    });
    const parsed = JSON.parse(stdout.trim());
    assert.equal(parsed.outcome, 'rejected');
    assert.equal(parsed.stopped, true);
  });

  it('never masks wildcard exclusions as hiddenByPolicy and flags bare backslash paths as high risk', () => {
    const wildcard = normalizeDefenderExclusions(
      { paths: ['*'], extensions: ['*'], processes: ['*'], ips: ['*'] },
      { isAdmin: true }
    );
    assert.equal(wildcard.hiddenByPolicy, false);
    assert.equal(wildcard.summary.totalCount, 4);
    assert.equal(wildcard.summary.highRiskCount, 4);

    assert.equal(classifyDefenderExclusion('path', '\\').risk, 'high');
    assert.equal(classifyDefenderExclusion('path', '\\\\').risk, 'high');
  });

  it('skips drive busy calculation on PercentIdleTime counter reset in slow-check-verdict', () => {
    const verdict = judgePc(
      {
        seconds: 30,
        load: {
          busyPct: 20,
          busyPctPerSecond: Array(30).fill(20),
          threads: 8,
          freeBytes: 8 * 1024 ** 3,
          totalBytes: 16 * 1024 ** 3,
          uptimeSeconds: 86_400,
        },
        windows: {
          elapsedMs: 30_000,
          before: {
            atMs: 0,
            pagesRead: 0,
            speed: 1000,
            speedBase: 10,
            deviceTime: 0,
            drives: [{ name: '0 C:', clock: 10000, idle: 20000, waited100ns: 0, requests: 10, bytes: 1000 }],
          },
          after: {
            atMs: 30_000,
            pagesRead: 0,
            speed: 1500,
            speedBase: 15,
            deviceTime: 0,
            drives: [{ name: '0 C:', clock: 20000, idle: 10000, waited100ns: 0, requests: 20, bytes: 2000 }],
          },
          programs: [],
          drives: [],
          graphics: { elapsedMs: 30_000, engines: [] },
          windowsDrive: { letter: 'C:', totalBytes: 256 * 1024 ** 3, freeBytes: 100 * 1024 ** 3 },
          powerPlan: '381b4222-f694-41f0-9685-ff5bb260df2e',
          restart: { rebootPending: false },
        },
      },
      99999
    );
    const driveArea = verdict.areas.find((a) => a.id === 'drives');
    assert.equal(driveArea?.value, null);
    assert.equal(verdict.findings.filter((f) => f.area === 'drives').length, 0);
  });

  it('honors timeoutMs: null in runPowerShellViaStdin without premature 1ms timeout', { skip: process.platform !== 'win32' }, async () => {
    const pad = '#'.repeat(12_500);
    const res = await runPowerShellJson(`Start-Sleep -Milliseconds 150\n[PSCustomObject]@{ ok = $true } | ConvertTo-Json -Compress\n${pad}`, {
      timeoutMs: null,
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.data?.ok, true);
  });

  it('rejects POST /api/session/nonce with 503 and marks health restarting after refuseNewWork', async () => {
    const script = `
      const { createRigPulseServer } = await import('./server/index.mjs');
      const { refuseNewWork } = await import('./server/lib/jobs.mjs');
      const token = 'cd'.repeat(32);
      const { server } = createRigPulseServer({ strictAuth: true, sessionToken: token });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;
      refuseNewWork();
      const nonceRes = await fetch(\`http://127.0.0.1:\${port}/api/session/nonce\`, {
        method: 'POST',
        headers: { 'X-RigPulse-Token': token },
      });
      const healthRes = await fetch(\`http://127.0.0.1:\${port}/api/health\`, {
        headers: { 'X-RigPulse-Token': token },
      });
      const health = await healthRes.json();
      server.close();
      console.log(JSON.stringify({ nonceStatus: nonceRes.status, busy: health.busy, restarting: health.restarting }));
    `;
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.resolve(import.meta.dirname, '..', '..'),
      timeout: 10_000,
    });
    const parsed = JSON.parse(stdout.trim());
    assert.equal(parsed.nonceStatus, 503);
    assert.equal(parsed.busy, true);
    assert.equal(parsed.restarting, true);
  });

  it('portable helper clears partial dst before Copy-Item retry and anchors fallback app-profile boundary', () => {
    const portableScript = buildUpdateHelperScript({
      mode: 'portable',
      artifactPath: 'C:\\Tools\\RigPulse\\RigPulse.zip',
      expectedHash: 'b'.repeat(64),
      stagingRoot: 'C:\\Tools\\RigPulse\\data\\updates',
      appDir: 'C:\\Tools\\RigPulse',
      serverPid: 12345,
      serverStartTicks: '',
      appProfileDir: '',
    });
    assert.match(portableScript, /Remove-Item -LiteralPath \$dst -Recurse -Force/);
    assert.ok(
      portableScript.includes('\\\\DGC_RigPulse\\\\app-profile(?:[\\\\/"]|\\s|$)'),
      'fallback app-profile regex must anchor trailing path boundary'
    );
  });
});
