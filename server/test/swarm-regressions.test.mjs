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
import { startJob } from '../lib/jobs.mjs';
import { redactExclusionValue } from '../lib/privacy.mjs';
import { runExe, runPowerShellJson } from '../lib/ps.mjs';
import { normalizeFirewallAppRules, normalizeThreatHistory } from '../lib/security.mjs';
import { judgePc } from '../lib/slow-check-verdict.mjs';
import { analyzeStoragePath } from '../lib/storage-analyzer.mjs';
import { evaluateAuthenticodePolicy, parseX500Subject } from '../lib/updater.mjs';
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
});
