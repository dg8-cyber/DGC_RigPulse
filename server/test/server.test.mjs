import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CURATED_TWEAKS,
  OPTIMIZER_PRESETS,
  applyTweak,
  classifyStartupImpact,
  deleteCustomProfile,
  enrichStartupItem,
  evaluatePresetSummary,
  evaluateTweakCompatibility,
  evaluateTweakRegistryState,
  extractStartupExecutablePath,
  getTweaksStatus,
  getWindowsOsInfo,
  importCustomProfile,
  parsePowerCfgList,
  parseWindowsBuild,
  pickPreferredPowerPlan,
  readCustomProfiles,
  saveCustomProfile,
  selectBulkRevertibleAuditEntries,
  validateCustomProfileInput,
} from '../lib/optimizer.mjs';
import {
  getServiceKind,
  isProtectedScheduledTask,
  isProtectedWindowsService,
  normalizeServiceStartType,
} from '../lib/background-audit.mjs';
import {
  formatHealthReportMarkdown,
  sanitizeHealthReport,
} from '../lib/report.mjs';
import { redactPaths } from '../lib/privacy.mjs';
import {
  classifyReliabilityEvent,
  classifySocketScope,
  cleanIntegrityOutput,
  decodeWindowsBuffer,
  getPortServiceHint,
  isLoopbackIp,
  isPrivateOrLocalIp,
  isValidIpv4,
  isWildcardIp,
  normalizeActiveSocketsSnapshot,
  normalizePendingReboot,
  normalizeReliabilityDays,
  normalizeReliabilitySnapshot,
  normalizeTcpState,
  parseIntegrityResult,
  summarizePingSamples,
} from '../lib/diagnostics.mjs';
import {
  analyzeStoragePath,
  getParentStoragePath,
  validateLocalStoragePath,
} from '../lib/storage-analyzer.mjs';
import {
  ALLOWED_SECURITY_SETTINGS,
  buildSecurityCheckup,
  classifyDefenderExclusion,
  decodeAvProductState,
  describeDefenderActionResult,
  filetimeToIso,
  formatPrivacyAppName,
  isProtectedFirewallRule,
  normalizeAuthenticodeStatus,
  normalizeDefenderExclusions,
  normalizeFirewallAppRules,
  normalizePrivacyLog,
  normalizeThreatHistory,
  openSecuritySetting,
  parseAuthenticodeSignerName,
  startDefenderAction,
} from '../lib/security.mjs';
import { parseWingetUpgradeOutput, buildOfficialVendorLinks } from '../lib/drivers.mjs';
import {
  computeAuditRecordHmac,
  ensureProtectedAdminDir,
  recordProtectedRevertedId,
  resolveDataDir,
  verifyAuditEntryIntegrity,
} from '../lib/audit-store.mjs';
import {
  CLEANER_TARGETS,
  discoverBrowserCachePaths,
  resolveSafeLocalAppData,
  resolveSafeSystemRoot,
  resolveSafeUserTemp,
  stripWindowsExtendedPrefix,
  verifyNoReparseAncestors,
} from '../lib/cleaner.mjs';
import { normalizeBatteryHealth, normalizeStorageSmart } from '../lib/hardware.mjs';
import { cleanSmbiosValue } from '../lib/smbios.mjs';
import {
  buildCleanPowerShellEnv,
  checkIsAdmin,
  decodeWindowsOemBuffer,
  escapePsSingleQuoted,
  execFileWithTreeTimeout,
  getWindowsOemCodePage,
  runExe,
  runPowerShell,
  runPowerShellJson,
} from '../lib/ps.mjs';
import {
  computeDiskIoRate,
  computeNetworkIoRate,
  isShortDuplicateNetworkPoll,
  isVirtualNetworkAdapter,
  refreshHeavyMetrics,
  scoreGpuPriority,
  stopTelemetryWorker,
} from '../lib/telemetry.mjs';
import {
  checkForUpdates,
  compareSemver,
  evaluateAuthenticodePolicy,
  inspectAuthenticodeSignature,
  isTrustedReleaseAssetUrl,
  parseSemver,
  parseSha256Sums,
  parseX500Subject,
  selectReleaseAssets,
} from '../lib/updater.mjs';
import {
  bumpAppManifestText,
  bumpChangelogText,
  bumpPackageJsonText,
  bumpPackageLockText,
  bumpReadmeText,
  resolveTargetVersion,
  toWindowsAssemblyVersion,
} from '../../scripts/bump-version.mjs';
import {
  buildScoopManifest,
  buildWingetManifests,
  parseSha256SumsMap,
} from '../../scripts/generate-manifests.mjs';
import { createRigPulseServer, resolveSafeDistPath } from '../index.mjs';

function rawHttpRequest({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

describe('DGC_RigPulse parsers', () => {
  it('parses powercfg /list output with active marker', () => {
    const sample = `
Existing Power Schemes (* Active)
-----------------------------------
Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *
Power Scheme GUID: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (High performance)
Power Scheme GUID: a1841308-3541-4fab-bc81-f71556f20b4a  (Power saver)
`;
    const plans = parsePowerCfgList(sample);
    assert.equal(plans.length, 3);
    assert.equal(plans[0].name, 'Balanced');
    assert.equal(plans[0].active, true);
    assert.equal(plans[1].active, false);
    assert.equal(plans[1].guid, '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c');
  });

  it('parses non-English powercfg /list output and nested parentheses', () => {
    const sample = `
Bestehende Energieschemas (* Aktiv)
-----------------------------------
GUID des Energieschemas: 381b4222-f694-41f0-9685-ff5bb260df2e  (Ausbalanciert (Empfohlen)) *
GUID du mode de gestion de l'alimentation : 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (Performances élevées)
`;
    const plans = parsePowerCfgList(sample);
    assert.equal(plans.length, 2);
    assert.equal(plans[0].name, 'Ausbalanciert (Empfohlen)');
    assert.equal(plans[0].active, true);
    assert.equal(plans[1].name, 'Performances élevées');
    assert.equal(plans[1].active, false);
  });

  it('parses winget upgrade table output and classifies runtimes', () => {
    const sample = `
Name                           Id                                Version   Available Source
-------------------------------------------------------------------------------------------
Microsoft Visual C++ 2015-2022 Microsoft.VCRedist.2015+.x64      14.40.1   14.42.0   winget
Git                            Git.Git                           2.46.0    2.49.0    winget
7-Zip                          7zip.7zip                         24.07     24.09     winget
3 upgrades available.
`;
    const items = parseWingetUpgradeOutput(sample);
    assert.equal(items.length, 3);
    assert.equal(items[0].id, 'Microsoft.VCRedist.2015+.x64');
    assert.equal(items[0].kind, 'runtime');
    assert.equal(items[1].kind, 'runtime');
    assert.equal(items[2].kind, 'app');
  });

  it('parses non-English winget upgrade table headers', () => {
    const sample = `
Name                           Id                                Version   Verfügbar Quelle
-------------------------------------------------------------------------------------------
7-Zip                          7zip.7zip                         24.07     24.09     winget
1 Aktualisierungen verfügbar.
`;
    const items = parseWingetUpgradeOutput(sample);
    assert.equal(items.length, 1);
    assert.equal(items[0].id, '7zip.7zip');
    assert.equal(items[0].availableVersion, '24.09');
    assert.equal(items[0].source, 'winget');
  });

  it('builds official vendor links from detected hardware', () => {
    const links = buildOfficialVendorLinks([
      { deviceName: 'NVIDIA GeForce RTX 4080', manufacturer: 'NVIDIA' },
      { deviceName: 'Realtek PCIe GbE Family Controller', manufacturer: 'Realtek' },
    ]);
    assert.equal(links.length, 2);
    assert.equal(links[0].vendor, 'NVIDIA');
    assert.equal(links[1].vendor, 'Realtek');
  });

  it('parses Windows 10/11 build numbers and gates OS-specific tweaks accurately', () => {
    assert.equal(parseWindowsBuild('10.0.17763'), 17763);
    assert.equal(parseWindowsBuild('10.0.19045'), 19045);
    assert.equal(parseWindowsBuild('10.0.26100'), 26100);
    assert.equal(parseWindowsBuild('invalid'), null);

    assert.equal(getWindowsOsInfo('10.0.19045').family, 'win10');
    assert.equal(getWindowsOsInfo('10.0.22631').family, 'win11');

    const hags = CURATED_TWEAKS.find((t) => t.id === 'hw-gpu-scheduling');
    assert.equal(evaluateTweakCompatibility(hags, 18363).supported, false);
    assert.equal(evaluateTweakCompatibility(hags, 19041).supported, true);
    assert.equal(evaluateTweakCompatibility(hags, 26100).supported, true);

    const endTask = CURATED_TWEAKS.find((t) => t.id === 'win11-taskbar-end-task');
    assert.equal(evaluateTweakCompatibility(endTask, 19045).supported, false);
    assert.equal(evaluateTweakCompatibility(endTask, 22000).supported, false);
    assert.equal(evaluateTweakCompatibility(endTask, 22621).supported, true);

    // Windows 11 21H2 (build 22000) never got this setting.
    const startTips = CURATED_TWEAKS.find((t) => t.id === 'win11-start-recommendations');
    assert.equal(evaluateTweakCompatibility(startTips, 22000).supported, false);
    assert.equal(evaluateTweakCompatibility(startTips, 22621).supported, true);

    const newsFeed = CURATED_TWEAKS.find((t) => t.id === 'win10-news-interests');
    assert.equal(evaluateTweakCompatibility(newsFeed, 17763).supported, false);
    assert.equal(evaluateTweakCompatibility(newsFeed, 19045).supported, true);
    assert.equal(evaluateTweakCompatibility(newsFeed, 22631).supported, false);
  });

  it('decodes UTF-16LE SFC buffers, strips progress spam, and classifies DISM/SFC results', () => {
    const utf16Text =
      'Beginning verification phase of system scan.\r\nVerification 15% complete.\r\nVerification 100% complete.\r\nWindows Resource Protection did not find any integrity violations.\r\n';
    const utf16Buf = Buffer.from(utf16Text, 'utf16le');
    const decoded = decodeWindowsBuffer(utf16Buf);
    assert.ok(decoded.includes('Windows Resource Protection did not find any integrity violations.'));

    const sfcClean = parseIntegrityResult('sfc-verify', decoded, '', 0);
    assert.equal(sfcClean.health, 'healthy');
    assert.ok(!sfcClean.output.includes('15% complete'));

    const dismOutput =
      'Deployment Image Servicing and Management tool\r\n[===  12.0%  ]\r\nThe component store is repairable.\r\nThe operation completed successfully.';
    const dismParsed = parseIntegrityResult('dism-scan', dismOutput, '', 0);
    assert.equal(dismParsed.health, 'repairable');
    assert.ok(!dismParsed.output.includes('12.0%'));

    const sfcRepaired = parseIntegrityResult(
      'sfc-scan',
      'Windows Resource Protection found corrupt files and successfully repaired them.',
      '',
      0
    );
    assert.equal(sfcRepaired.health, 'repaired');
    assert.equal(cleanIntegrityOutput('a\r\nb\u0000'), 'a\nb');

    const dismReboot = parseIntegrityResult(
      'dism-restore',
      'Der Vorgang wurde erfolgreich abgeschlossen. Neustart erforderlich.',
      '',
      3010
    );
    assert.equal(dismReboot.health, 'needs-reboot');

    const localizedRestore = parseIntegrityResult(
      'dism-restore',
      'Der Vorgang wurde erfolgreich abgeschlossen.',
      '',
      0
    );
    assert.equal(localizedRestore.health, 'repaired');

    // Non-English DISM /ScanHealth with exit 0 must NOT falsely claim 'healthy'
    const localizedScan = parseIntegrityResult(
      'dism-scan',
      'Der Komponentenspeicher kann repariert werden.',
      '',
      0
    );
    assert.equal(localizedScan.health, 'unknown');

    // Trailing \r or \r\r\n must not drop output lines
    assert.equal(
      cleanIntegrityOutput('The operation completed successfully.\r'),
      'The operation completed successfully.'
    );
    assert.equal(
      cleanIntegrityOutput('Windows Resource Protection did not find any integrity violations.\r\r\n'),
      'Windows Resource Protection did not find any integrity violations.'
    );
  });

  it('validates IPv4 literals and summarizes ping jitter & packet loss', () => {
    assert.equal(isValidIpv4('192.168.1.1'), true);
    assert.equal(isValidIpv4('1.1.1.1'), true);
    assert.equal(isValidIpv4('999.1.1.1'), false);
    assert.equal(isValidIpv4('1.1.1.1 & calc.exe'), false);

    const good = summarizePingSamples([10, 14, 12, 16], 4);
    assert.equal(good.status, 'good');
    assert.equal(good.minMs, 10);
    assert.equal(good.maxMs, 16);
    assert.equal(good.avgMs, 13);
    assert.equal(good.jitterMs, 3.3);
    assert.equal(good.lossPct, 0);

    const lost = summarizePingSamples([], 4);
    assert.equal(lost.status, 'unreachable');
    assert.equal(lost.lossPct, 100);
    assert.equal(lost.avgMs, null);
  });
});

describe('DGC_RigPulse local API security & routes', () => {
  const { server, sessionToken } = createRigPulseServer({ sessionToken: 'test-token-123' });
  let baseUrl = '';
  let boundPort = 0;

  const ready = new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      boundPort = addr.port;
      baseUrl = `http://127.0.0.1:${boundPort}`;
      resolve();
    });
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  });

  it('blocks static path traversal and sibling prefix bypasses', () => {
    const fakeDist = path.resolve('C:\\DGC_RigPulse\\dist');
    assert.equal(resolveSafeDistPath(fakeDist, '/index.html').ok, true);
    assert.equal(resolveSafeDistPath(fakeDist, '/assets/app.js').ok, true);

    const siblingPrefix = resolveSafeDistPath(fakeDist, '/../dist-other/secret.txt');
    assert.equal(siblingPrefix.ok, false);
    assert.equal(siblingPrefix.status, 403);

    const encodedTraversal = resolveSafeDistPath(fakeDist, '/..%2fdist-other/secret.txt');
    assert.equal(encodedTraversal.ok, false);
    assert.equal(encodedTraversal.status, 403);

    const badEncoding = resolveSafeDistPath(fakeDist, '/%E0%A4%A');
    assert.equal(badEncoding.ok, false);
    assert.equal(badEncoding.status, 400);
  });

  it('rejects DNS rebinding requests with non-local Host headers', async () => {
    await ready;
    for (const reqPath of ['/', '/api/session', '/api/health', '/api/profile']) {
      const res = await rawHttpRequest({
        port: boundPort,
        reqPath,
        headers: {
          Host: `evil.example.com:${boundPort}`,
          'Sec-Fetch-Site': 'same-origin',
        },
      });
      assert.equal(res.status, 403, `Expected 403 for forged Host on ${reqPath}`);
    }
  });

  it('rejects API calls without valid session token', async () => {
    await ready;
    const res = await fetch(`${baseUrl}/api/profile`);
    assert.equal(res.status, 401);

    const hwRes = await fetch(`${baseUrl}/api/hardware`);
    assert.equal(hwRes.status, 401);
  });

  it('rejects cross-origin session requests', async () => {
    await ready;
    const res = await fetch(`${baseUrl}/api/session`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(res.status, 403);
  });

  it('returns health, security headers, and rejects invalid inputs safely', async () => {
    await ready;
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(healthRes.headers.get('referrer-policy'), 'no-referrer');
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    // Without the token, the answer says nothing about this PC
    assert.deepEqual(Object.keys(health), ['ok', 'service', 'version']);
    assert.equal(health.service, 'dgc_rigpulse');
    assert.equal(typeof health.version, 'string');
    const askWith = async (token) =>
      (await fetch(`${baseUrl}/api/health`, { headers: { 'X-RigPulse-Token': token } })).json();
    assert.deepEqual(await askWith('f'.repeat(64)), health);
    const details = await askWith(sessionToken);
    assert.ok(details.rootDir.length > 0);
    assert.equal(details.pid, process.pid);
    assert.equal(details.port, boundPort);
    assert.ok('isAdmin' in details && 'busy' in details);

    const badClean = await fetch(`${baseUrl}/api/cleaner/clean`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-RigPulse-Token': sessionToken,
      },
      body: JSON.stringify({ targetIds: ['../../Windows/System32'] }),
    });
    assert.equal(badClean.status, 400);

    const badWinget = await fetch(`${baseUrl}/api/drivers/winget/upgrade`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-RigPulse-Token': sessionToken,
      },
      body: JSON.stringify({ packageId: 'foo & calc.exe' }),
    });
    assert.equal(badWinget.status, 400);

    for (const endpoint of [
      '/api/drivers/winget/upgrade',
      '/api/drivers/winget/install',
      '/api/drivers/winget/uninstall',
    ]) {
      const flagWinget = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-RigPulse-Token': sessionToken,
        },
        body: JSON.stringify({ packageId: '--all' }),
      });
      assert.equal(flagWinget.status, 400, `Expected 400 for leading-hyphen packageId on ${endpoint}`);
    }

    const malformedJson = await fetch(`${baseUrl}/api/cleaner/clean`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-RigPulse-Token': sessionToken,
      },
      body: '{not-valid-json',
    });
    assert.equal(malformedJson.status, 400);

    const traversalHttp = await rawHttpRequest({
      port: boundPort,
      reqPath: '/..%2fdist-other/secret.txt',
      headers: { Host: `127.0.0.1:${boundPort}` },
    });
    assert.equal(traversalHttp.status, 403);
  });

  it('resolves user data directory cleanly with env override support', () => {
    const prev = process.env.RIGPULSE_DATA_DIR;
    try {
      process.env.RIGPULSE_DATA_DIR = 'C:\\Temp\\RigPulseCustomData';
      assert.equal(resolveDataDir(), path.resolve('C:\\Temp\\RigPulseCustomData'));
      delete process.env.RIGPULSE_DATA_DIR;
      const resolved = resolveDataDir();
      assert.ok(resolved.length > 0);
      if (process.platform === 'win32') {
        assert.ok(resolved.endsWith('DGC_RigPulse') || resolved.endsWith('data'));
      }
    } finally {
      if (prev === undefined) delete process.env.RIGPULSE_DATA_DIR;
      else process.env.RIGPULSE_DATA_DIR = prev;
    }
  });

  it('collects heavy telemetry via persistent worker and shuts down cleanly', async () => {
    try {
      const sample = await refreshHeavyMetrics({ forceFresh: true });
      const own = sample.apps.find((app) => app.kind === 'own');
      assert.ok(own?.memoryBytes > 20 * 1024 ** 2, `RigPulse is not among the apps: ${JSON.stringify(sample.apps)}`);
      const worker = own.programs.find((program) => program.name === 'powershell');
      // Windows gives a program the priority of the one that started it, if that is a low one
      const { PRIORITY_NORMAL, PRIORITY_BELOW_NORMAL, PRIORITY_LOW } = os.constants.priority;
      const names = { [PRIORITY_NORMAL]: 'Normal', [PRIORITY_BELOW_NORMAL]: 'BelowNormal', [PRIORITY_LOW]: 'Idle' };
      assert.equal(worker.priority, names[os.getPriority()]);
      assert.ok(Math.abs(Date.now() - Date.parse(worker.startTime)) < 60_000, `Started at ${worker.startTime}`);
      assert.ok(Array.isArray(sample.disks));
      assert.ok(sample.disks.length > 0, 'Expected at least one local disk volume');
      assert.ok(sample.diskIo && typeof sample.diskIo.totalBytesPerSec === 'number');
      assert.ok(sample.networkIo && typeof sample.networkIo.totalBitsPerSec === 'number');

      // Disk activity is what happened between two readings
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const { activePct } = (await refreshHeavyMetrics()).diskIo;
      assert.ok(Number.isInteger(activePct) && activePct >= 0 && activePct <= 100, `Disk activity: ${activePct}`);
    } finally {
      stopTelemetryWorker();
    }
  });

  it('computes Disk I/O and Network throughput deltas accurately and safely handles resets', () => {
    const t0 = 1_000_000_000;
    const t1 = t0 + 2 * 10_000_000; // +2.0s in 100ns ticks

    const drive = (name, idle100ns, clock100ns) => ({ name, idle100ns, clock100ns });
    const diskRate = computeDiskIoRate(
      {
        readBytes: 100_000_000,
        writeBytes: 50_000_000,
        timestamp100ns: t0,
        drives: [drive('0 C:', 5_000_000, t0), drive('1 D:', 7_000_000, t0)],
      },
      {
        readBytes: 140_000_000,
        writeBytes: 70_000_000,
        timestamp100ns: t1,
        drives: [drive('0 C:', 24_000_000, t1), drive('1 D:', 19_000_000, t1)],
      },
      '2026-12-19T13:00:00.000Z'
    );
    assert.equal(diskRate.readBytesPerSec, 20_000_000);
    assert.equal(diskRate.writeBytesPerSec, 10_000_000);
    assert.equal(diskRate.totalBytesPerSec, 30_000_000);
    // C: was idle for 95% of the time and D: for 60%, so the busiest drive was busy for 40%
    assert.equal(diskRate.activePct, 40);

    const busyPct = (before, after) =>
      computeDiskIoRate(
        { readBytes: 0, writeBytes: 0, timestamp100ns: t0, drives: before },
        { readBytes: 0, writeBytes: 0, timestamp100ns: t1, drives: after }
      ).activePct;
    assert.equal(busyPct([drive('0 C:', 500, t0)], [drive('0 C:', 500, t1)]), 100);
    assert.equal(busyPct([drive('0 C:', 0, t0)], [drive('0 C:', 20_000_100, t1)]), 0);
    // Unknown is not the same as idle
    assert.equal(busyPct([], [drive('1 E:', 500, t1)]), null);
    assert.equal(busyPct([drive('0 C:', null, null)], [drive('0 C:', 500, t1)]), null);
    assert.equal(busyPct([drive('0 C:', 900, t0)], [drive('0 C:', 100, t1)]), null);

    // Never emits negatives on counter reset
    const diskReset = computeDiskIoRate(
      { readBytes: 900_000, writeBytes: 900_000, timestamp100ns: t0 },
      { readBytes: 100_000, writeBytes: 100_000, timestamp100ns: t1 }
    );
    assert.equal(diskReset.readBytesPerSec, 0);
    assert.equal(diskReset.writeBytesPerSec, 0);
    assert.equal(diskReset.activePct, null);

    const netRate = computeNetworkIoRate(
      [
        { name: 'Ethernet', rxBytes: 1_000_000, txBytes: 500_000, linkSpeedBps: 1_000_000_000, timestamp100ns: t0 },
        { name: 'Wi-Fi', rxBytes: 200_000, txBytes: 100_000, linkSpeedBps: 866_000_000, timestamp100ns: t0 },
      ],
      [
        { name: 'Ethernet', rxBytes: 6_000_000, txBytes: 1_500_000, linkSpeedBps: 1_000_000_000, timestamp100ns: t1 },
        { name: 'Wi-Fi', rxBytes: 200_000, txBytes: 100_000, linkSpeedBps: 866_000_000, timestamp100ns: t1 },
      ],
      '2026-12-19T13:00:00.000Z'
    );
    assert.equal(netRate.rxBytesPerSec, 2_500_000);
    assert.equal(netRate.txBytesPerSec, 500_000);
    assert.equal(netRate.totalBytesPerSec, 3_000_000);
    assert.equal(netRate.rxBitsPerSec, 20_000_000);
    assert.equal(netRate.txBitsPerSec, 4_000_000);
    assert.equal(netRate.totalBitsPerSec, 24_000_000);
    assert.equal(netRate.activeAdapter, 'Ethernet');
    assert.equal(netRate.linkSpeedBps, 1_000_000_000);

    // Virtual Hyper-V / vEthernet switches are excluded when physical NICs exist (no 2x double-counting)
    assert.equal(isVirtualNetworkAdapter('vEthernet (Default Switch)'), true);
    assert.equal(isVirtualNetworkAdapter('Hyper-V Virtual Ethernet Adapter'), true);
    assert.equal(isVirtualNetworkAdapter('Realtek Gaming 2.5GbE Family Controller'), false);
    const dedupedNet = computeNetworkIoRate(
      [
        { name: 'Realtek Gaming 2.5GbE Family Controller', rxBytes: 0, txBytes: 0, linkSpeedBps: 1_000_000_000, timestamp100ns: t0 },
        { name: 'vEthernet (External Switch)', rxBytes: 0, txBytes: 0, linkSpeedBps: 10_000_000_000, timestamp100ns: t0 },
      ],
      [
        { name: 'Realtek Gaming 2.5GbE Family Controller', rxBytes: 2_000_000, txBytes: 0, linkSpeedBps: 1_000_000_000, timestamp100ns: t1 },
        { name: 'vEthernet (External Switch)', rxBytes: 2_000_000, txBytes: 0, linkSpeedBps: 10_000_000_000, timestamp100ns: t1 },
      ]
    );
    assert.equal(dedupedNet.rxBytesPerSec, 1_000_000);
    assert.equal(dedupedNet.activeAdapter, 'Realtek Gaming 2.5GbE Family Controller');
    assert.equal(dedupedNet.linkSpeedBps, 1_000_000_000);
  });

  it('validates updater semver, SHA256SUMS parsing, and trusted GitHub asset URLs', async () => {
    assert.equal(compareSemver('1.0.1', '1.0.0'), 1);
    assert.equal(compareSemver('v1.2.0', '1.1.9'), 1);
    assert.equal(compareSemver('1.2.0-beta.1', '1.2.0'), -1);
    assert.equal(compareSemver('1.0.0', 'v1.0.0'), 0);
    assert.equal(parseSemver('not-a-version'), null);

    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);
    const sums = parseSha256Sums(
      `\uFEFF${hashA}  DGC_RigPulse-v1.1.0-win-x64-Setup.exe\r\n${hashB} *DGC_RigPulse-v1.1.0-win-x64-portable.zip\r\ninvalid line`
    );
    assert.equal(sums.get('dgc_rigpulse-v1.1.0-win-x64-setup.exe'), hashA);
    assert.equal(sums.get('dgc_rigpulse-v1.1.0-win-x64-portable.zip'), hashB);

    assert.equal(
      isTrustedReleaseAssetUrl(
        'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.1.0/DGC_RigPulse-v1.1.0-win-x64-Setup.exe',
        'dg8-cyber/DGC_RigPulse'
      ),
      true
    );
    assert.equal(
      isTrustedReleaseAssetUrl(
        'https://github.com/evil-org/DGC_RigPulse/releases/download/v1.1.0/DGC_RigPulse-v1.1.0-win-x64-Setup.exe',
        'dg8-cyber/DGC_RigPulse'
      ),
      false
    );
    assert.equal(
      isTrustedReleaseAssetUrl('http://github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.1.0/a.exe', 'dg8-cyber/DGC_RigPulse'),
      false
    );
    assert.equal(
      isTrustedReleaseAssetUrl('https://evil.example.com/DGC_RigPulse-Setup.exe', 'dg8-cyber/DGC_RigPulse'),
      false
    );

    const selected = selectReleaseAssets(
      {
        tag_name: 'v1.1.0',
        assets: [
          {
            name: 'DGC_RigPulse-v1.1.0-win-x64-Setup.exe',
            size: 35000000,
            browser_download_url:
              'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.1.0/DGC_RigPulse-v1.1.0-win-x64-Setup.exe',
          },
          {
            name: 'DGC_RigPulse-v1.1.0-win-x64-portable.zip',
            size: 36000000,
            browser_download_url:
              'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.1.0/DGC_RigPulse-v1.1.0-win-x64-portable.zip',
          },
          {
            name: 'SHA256SUMS.txt',
            size: 200,
            browser_download_url:
              'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.1.0/SHA256SUMS.txt',
          },
        ],
      },
      'dg8-cyber/DGC_RigPulse'
    );
    assert.equal(selected.setupAsset?.name, 'DGC_RigPulse-v1.1.0-win-x64-Setup.exe');
    assert.equal(selected.portableAsset?.name, 'DGC_RigPulse-v1.1.0-win-x64-portable.zip');
    assert.equal(selected.checksumsAsset?.name, 'SHA256SUMS.txt');

    // Updater API routes enforce auth and reject invalid settings / source-checkout auto-install
    await ready;
    const unauth = await fetch(`${baseUrl}/api/updater/status`);
    assert.equal(unauth.status, 401);

    const badSettings = await fetch(`${baseUrl}/api/updater/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
      body: JSON.stringify({ autoCheckUpdates: 'yes' }),
    });
    assert.equal(badSettings.status, 400);

    const sourceInstall = await fetch(`${baseUrl}/api/updater/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
      body: JSON.stringify({}),
    });
    assert.equal(sourceInstall.status, 400);
  });

  it('enforces auth and strict allowlists on diagnostics and power unlocker routes', async () => {
    await ready;
    for (const route of ['/api/diagnostics/integrity', '/api/diagnostics/network']) {
      const unauth = await fetch(`${baseUrl}${route}`);
      assert.equal(unauth.status, 401, `Expected 401 on ${route}`);
    }

    const badIntegrity = await fetch(`${baseUrl}/api/diagnostics/integrity/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
      body: JSON.stringify({ actionId: 'dism-check && calc.exe' }),
    });
    assert.equal(badIntegrity.status, 400);

    const badNetAction = await fetch(`${baseUrl}/api/diagnostics/network/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
      body: JSON.stringify({ actionId: 'flush-dns; whoami' }),
    });
    assert.equal(badNetAction.status, 400);

    const intRes = await fetch(`${baseUrl}/api/diagnostics/integrity`, {
      headers: { 'X-RigPulse-Token': sessionToken },
    });
    assert.equal(intRes.status, 200);
    const intData = await intRes.json();
    assert.equal(intData.ok, true);
    assert.ok(Array.isArray(intData.actions));
    assert.equal(intData.actions.length, 5);

    const netRes = await fetch(`${baseUrl}/api/diagnostics/network`, {
      headers: { 'X-RigPulse-Token': sessionToken },
    });
    assert.equal(netRes.status, 200);
    const netData = await netRes.json();
    assert.equal(netData.ok, true);
    assert.ok(Array.isArray(netData.adapters));
    assert.ok(netData.adapters.length > 0, 'Expected at least one Windows network adapter');
    assert.equal(typeof netData.adapters[0].name, 'string');
    assert.ok(Array.isArray(netData.adapters[0].dnsServers));
  });

  it('handles directory static paths, SSE stream auth/frames, body limits, and protected runtime blocks', async () => {
    await ready;

    // Directory path inside dist/ must respond immediately (never hang)
    const dirRes = await fetch(`${baseUrl}/assets`);
    assert.ok(dirRes.status === 200 || dirRes.status === 404, `Unexpected /assets status: ${dirRes.status}`);

    // SSE rejects missing token
    const sseUnauth = await fetch(`${baseUrl}/api/telemetry/stream`);
    assert.equal(sseUnauth.status, 401);

    // SSE delivers initial telemetry frame and cleans up on abort
    const sseController = new AbortController();
    const sseRes = await fetch(
      `${baseUrl}/api/telemetry/stream?token=${encodeURIComponent(sessionToken)}`,
      { signal: sseController.signal }
    );
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get('content-type')?.includes('text/event-stream'));
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const text = new TextDecoder().decode(firstChunk.value || new Uint8Array());
    assert.ok(text.includes('event: telemetry'));
    sseController.abort();
    await reader.cancel().catch(() => {});

    // Non-object JSON & oversized payload rejection
    const arrayJson = await fetch(`${baseUrl}/api/cleaner/clean`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
      body: '[]',
    });
    assert.equal(arrayJson.status, 400);

    const hugeBody = await fetch(`${baseUrl}/api/cleaner/clean`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
      body: JSON.stringify({ targetIds: ['x'.repeat(300 * 1024)] }),
    });
    assert.equal(hugeBody.status, 413);

    // Critical runtime uninstall protection
    const blockVcRedist = await fetch(`${baseUrl}/api/drivers/winget/uninstall`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
      body: JSON.stringify({ packageId: 'Microsoft.VCRedist.2015+.x64' }),
    });
    assert.equal(blockVcRedist.status, 400);
  });

  it('normalizes SMBIOS placeholder strings and reports hardware inventory cleanly without admin', async () => {
    await ready;
    assert.equal(cleanSmbiosValue('Unknown'), null);
    assert.equal(cleanSmbiosValue('  To Be Filled By O.E.M.  '), null);
    assert.equal(cleanSmbiosValue('0000'), null);
    assert.equal(cleanSmbiosValue('  Corsair  '), 'Corsair');
    assert.equal(cleanSmbiosValue('CMH32GX5M2B6000Z30'), 'CMH32GX5M2B6000Z30');

    const hwRes = await fetch(`${baseUrl}/api/hardware`, {
      headers: { 'X-RigPulse-Token': sessionToken },
    });
    assert.equal(hwRes.status, 200);
    const hwData = await hwRes.json();
    assert.equal(hwData.ok, true);
    assert.ok(hwData.hardware.cpu?.name);
    // Non-admin fallback reads Secure Boot & TPM cleanly when present on host
    assert.notEqual(hwData.hardware.motherboard.secureBoot, undefined);
    assert.notEqual(hwData.hardware.motherboard.tpmPresent, undefined);
    for (const dimm of hwData.hardware.memory.modules) {
      assert.notEqual(String(dimm.manufacturer || '').toLowerCase(), 'unknown');
    }
    assert.ok(Array.isArray(hwData.hardware.storage));
    for (const drive of hwData.hardware.storage) {
      assert.ok(
        drive.smart &&
          ['available', 'requires-admin', 'unavailable'].includes(drive.smart.status),
        'Expected normalized SMART object on each physical drive'
      );
    }
  });

  it('normalizes NVMe/SSD StorageReliabilityCounter SMART metrics and edge cases', () => {
    // Healthy NVMe SSD with normal temp, low wear, zero errors
    const healthy = normalizeStorageSmart(
      {
        temperature: 39,
        temperatureMax: 82,
        wear: 4,
        powerOnHours: 1842,
        readErrorsTotal: 0,
        readErrorsUncorrected: 0,
        writeErrorsTotal: 0,
        writeErrorsUncorrected: 0,
        readLatencyMax: 12,
        writeLatencyMax: 7,
      },
      { isAdmin: true }
    );
    assert.equal(healthy.status, 'available');
    assert.equal(healthy.temperatureC, 39);
    assert.equal(healthy.temperatureMaxC, 82);
    assert.equal(healthy.thermalStatus, 'normal');
    assert.equal(healthy.wearPct, 4);
    assert.equal(healthy.healthRemainingPct, 96);
    assert.equal(healthy.wearStatus, 'healthy');
    assert.equal(healthy.powerOnHours, 1842);
    assert.equal(healthy.uncorrectedErrors, 0);
    assert.equal(healthy.readLatencyMaxMs, 12);
    assert.equal(healthy.writeLatencyMaxMs, 7);

    // Brand-new drive (wear === 0 is valid) & 0°C sensor sentinel is filtered out
    const brandNew = normalizeStorageSmart(
      {
        temperature: 0,
        wear: 0,
        powerOnHours: 5,
      },
      { isAdmin: true }
    );
    assert.equal(brandNew.status, 'available');
    assert.equal(brandNew.temperatureC, null);
    assert.equal(brandNew.thermalStatus, null);
    assert.equal(brandNew.wearPct, 0);
    assert.equal(brandNew.healthRemainingPct, 100);
    assert.equal(brandNew.wearStatus, 'healthy');

    // Warm/hot thermal & warning/critical wear & uncorrected errors
    const warmWarn = normalizeStorageSmart(
      { temperature: 62, wear: 65, readErrorsUncorrected: 1, writeErrorsUncorrected: 2 },
      { isAdmin: true }
    );
    assert.equal(warmWarn.thermalStatus, 'warm');
    assert.equal(warmWarn.healthRemainingPct, 35);
    assert.equal(warmWarn.wearStatus, 'warning');
    assert.equal(warmWarn.uncorrectedErrors, 3);

    const hotCritical = normalizeStorageSmart(
      { temperature: 74, wear: 105 },
      { isAdmin: true }
    );
    assert.equal(hotCritical.thermalStatus, 'hot');
    assert.equal(hotCritical.wearPct, 105);
    assert.equal(hotCritical.healthRemainingPct, 0);
    assert.equal(hotCritical.wearStatus, 'critical');

    // Non-admin access denied fallback
    const nonAdmin = normalizeStorageSmart(null, {
      isAdmin: false,
      error: 'Access to a CIM resource was not available to the client.',
    });
    assert.equal(nonAdmin.status, 'requires-admin');
    assert.equal(nonAdmin.temperatureC, null);
    assert.equal(nonAdmin.wearPct, null);

    // Elevated but unsupported controller (e.g. USB bridge / virtual disk)
    const unsupported = normalizeStorageSmart(null, { isAdmin: true, error: null });
    assert.equal(unsupported.status, 'unavailable');
  });

  it('escapes all PS 5.1 single-quote variants, enforces strictAuth mode, and seals audit HMACs', async () => {
    // 1. All 5 PowerShell 5.1 single-quote characters are doubled and stay inside a single StringLiteral AST token
    const hostile = "a'b\u2018c\u2019d\u201Ae\u201Bf; calc.exe";
    const escaped = escapePsSingleQuoted(hostile);
    assert.equal(escaped, "a''b\u2018\u2018c\u2019\u2019d\u201A\u201Ae\u201B\u201Bf; calc.exe");

    const psCheck = await runPowerShellJson(
      `$x = '${escaped}'; [PSCustomObject]@{ val = $x; len = $x.Length } | ConvertTo-Json -Compress`,
      { timeoutMs: 8000 }
    );
    assert.equal(psCheck.ok, true);
    assert.equal(psCheck.data.val, hostile);
    assert.equal(psCheck.data.len, hostile.length);

    // 2. Audit record HMAC detects any tampering with saved rollback payloads
    const key = Buffer.alloc(32, 0x5a);
    const rec = {
      id: 'aud_test',
      timestamp: '2026-12-19T13:00:00.000Z',
      category: 'optimizer',
      action: 'apply-tweak',
      target: 'Game Mode',
      before: { tweakId: 'game-mode', exists: true, value: 0 },
      after: { value: 1 },
      reversible: true,
    };
    const sig1 = computeAuditRecordHmac(rec, key);
    const sig2 = computeAuditRecordHmac({ ...rec, before: { tweakId: 'game-mode', exists: true, value: 99 } }, key);
    assert.match(sig1, /^[a-f0-9]{64}$/);
    assert.notEqual(sig1, sig2);

    // 3. Path ancestor check allows root itself + inside children (incl. ..foo) while blocking parent escape
    const fsPromises = await import('node:fs/promises');
    const osMod = await import('node:os');
    const tmpRoot = await fsPromises.mkdtemp(path.join(osMod.tmpdir(), 'rigpulse-clean-test-'));
    try {
      const tmpReal = await fsPromises.realpath(tmpRoot);
      assert.equal(await verifyNoReparseAncestors(tmpRoot, tmpRoot, tmpReal), true);
      const dotDotFile = path.join(tmpRoot, '..foo');
      await fsPromises.writeFile(dotDotFile, 'ok');
      assert.equal(await verifyNoReparseAncestors(dotDotFile, tmpRoot, tmpReal), true);
      assert.equal(await verifyNoReparseAncestors(path.dirname(tmpRoot), tmpRoot, tmpReal), false);
    } finally {
      await fsPromises.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }

    // 4. strictAuth mode disables /api/session, omits token from HTML, and enforces single-use bootstrap nonces
    const strictToken = 'a'.repeat(64);
    const initNonce = 'b'.repeat(64);
    const tmpDistDir = await fsPromises.mkdtemp(path.join(osMod.tmpdir(), 'rigpulse-dist-test-'));
    await fsPromises.writeFile(
      path.join(tmpDistDir, 'index.html'),
      '<!doctype html><html><body><meta name="rigpulse-token" content="__RIGPULSE_TOKEN__"></body></html>',
      'utf8'
    );
    const strictSrv = createRigPulseServer({
      sessionToken: strictToken,
      strictAuth: true,
      bootstrapNonce: initNonce,
      distDir: tmpDistDir,
    });
    await new Promise((resolve) => strictSrv.server.listen(0, '127.0.0.1', resolve));
    const strictPort = strictSrv.server.address().port;
    try {
      const sessRes = await fetch(`http://127.0.0.1:${strictPort}/api/session`);
      assert.equal(sessRes.status, 403);

      const htmlRes = await fetch(`http://127.0.0.1:${strictPort}/`);
      assert.equal(htmlRes.status, 200);
      assert.ok(htmlRes.headers.get('content-security-policy'), 'Expected CSP header on SPA HTML');
      const htmlText = await htmlRes.text();
      assert.equal(htmlText.includes(strictToken), false);
      assert.equal(htmlText.includes('__RIGPULSE_TOKEN__'), false);

      // First nonce exchange succeeds and returns sessionToken
      const ex1 = await fetch(`http://127.0.0.1:${strictPort}/api/session/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nonce: initNonce }),
      });
      assert.equal(ex1.status, 200);
      const ex1Json = await ex1.json();
      assert.equal(ex1Json.token, strictToken);

      // Reusing the burned nonce fails with 401
      const ex2 = await fetch(`http://127.0.0.1:${strictPort}/api/session/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nonce: initNonce }),
      });
      assert.equal(ex2.status, 401);

      // Authenticated launcher can mint a fresh single-use nonce
      const mintRes = await fetch(`http://127.0.0.1:${strictPort}/api/session/nonce`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': strictToken },
        body: '{}',
      });
      assert.equal(mintRes.status, 200);
      const minted = await mintRes.json();
      assert.match(minted.nonce, /^[a-f0-9]{64}$/);

      const authedRes = await fetch(`http://127.0.0.1:${strictPort}/api/safety/audit`, {
        headers: { 'X-RigPulse-Token': strictToken },
      });
      assert.equal(authedRes.status, 200);
    } finally {
      strictSrv.server.closeAllConnections?.();
      await new Promise((resolve) => strictSrv.server.close(() => resolve()));
      await fsPromises.rm(tmpDistDir, { recursive: true, force: true }).catch(() => {});
    }

    // 5. Protected reverted-ID registry blocks audit rollback replay
    const prevAdminDir = process.env.DGC_RIGPULSE_ADMIN_DIR;
    const tmpAdminDir = await fsPromises.mkdtemp(path.join(osMod.tmpdir(), 'rigpulse-admin-test-'));
    process.env.DGC_RIGPULSE_ADMIN_DIR = tmpAdminDir;
    try {
      await recordProtectedRevertedId('aud_replayed_1');
      const replayCheck = await verifyAuditEntryIntegrity({
        ...rec,
        id: 'aud_replayed_1',
        integrity: sig1,
      });
      assert.equal(replayCheck.ok, false);
      assert.match(replayCheck.error, /already reverted/i);
    } finally {
      if (prevAdminDir === undefined) delete process.env.DGC_RIGPULSE_ADMIN_DIR;
      else process.env.DGC_RIGPULSE_ADMIN_DIR = prevAdminDir;
      await fsPromises.rm(tmpAdminDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('reads live Windows registry tweak states and handles large PowerShell scripts without ENAMETOOLONG', async () => {
    const tweaksRes = await getTweaksStatus();
    assert.equal(tweaksRes.ok, true);
    assert.equal(tweaksRes.tweaks.length, CURATED_TWEAKS.length);
    assert.ok(
      tweaksRes.tweaks.some((t) => t.exists),
      'Expected at least one standard Windows registry tweak key to be detected'
    );

    // Exercise stdin pipe fallback for scripts whose UTF-16LE Base64 exceeds 24,000 chars
    const padding = '# ' + 'x'.repeat(11_000) + '\n';
    const largeRes = await runPowerShell(`${padding}'LARGE_OK'`, { timeoutMs: 8000 });
    assert.equal(largeRes.ok, true, `Large PS script failed: ${largeRes.stderr}`);
    assert.equal(largeRes.stdout, 'LARGE_OK');
  });

  it('v1.0.3 regressions: PS stdin UTF-8/multiline/maxBuffer, JSON fail-closed, ADS block, SSE 403, updater & telemetry hardening', async () => {
    // 1. PS stdin preserves UTF-8 + multi-line if blocks and fails closed on maxBuffer overflow
    const padding = '# ' + 'x'.repeat(11_000) + '\n';
    const utf8Multi = await runPowerShell(
      `${padding}if ($true) {\n\n  Write-Output "caf\u00e9-\u65e5\u672c\u8a9e"\n}\nWrite-Output "AFTER"`,
      { timeoutMs: 8000 }
    );
    assert.equal(utf8Multi.ok, true);
    assert.equal(utf8Multi.stdout.replace(/\r\n/g, '\n'), 'caf\u00e9-\u65e5\u672c\u8a9e\nAFTER');

    const overflow = await runPowerShell(`${padding}Write-Output ("A" * 500)`, {
      timeoutMs: 8000,
      maxBuffer: 100,
    });
    assert.equal(overflow.ok, false);
    assert.equal(overflow.code, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');

    // 2. runPowerShellJson fails closed on non-zero exit and rejects [42] warning suffixes
    const exitOne = await runPowerShellJson('Write-Output "ERROR [1]"; exit 1', { timeoutMs: 8000 });
    assert.equal(exitOne.ok, false);
    const warnNum = await runPowerShellJson('Write-Output "WARNING: retry [42]"', { timeoutMs: 8000 });
    assert.equal(warnNum.ok, false);

    // 3. Static NTFS ADS block, cross-origin SSE 403, and 413 Connection: close
    assert.equal(resolveSafeDistPath('C:/dist', '/index.html::$DATA').ok, false);
    const sseBadOrigin = await rawHttpRequest({
      port: boundPort,
      reqPath: `/api/telemetry/stream?token=${encodeURIComponent(sessionToken)}`,
      headers: {
        Host: `127.0.0.1:${boundPort}`,
        Origin: 'https://evil.example',
      },
    });
    assert.equal(sseBadOrigin.status, 403);

    const oversized = await rawHttpRequest({
      port: boundPort,
      method: 'POST',
      reqPath: '/api/safety/restore-point',
      headers: {
        Host: `127.0.0.1:${boundPort}`,
        'X-RigPulse-Token': sessionToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ description: 'x'.repeat(300 * 1024) }),
    });
    assert.equal(oversized.status, 413);
    assert.equal(oversized.headers.connection, 'close');

    // 4. Updater strict SemVer 2.0.0, SHA256SUMS conflict/traversal, URL host/port/userinfo & tag match
    assert.equal(parseSemver('01.02.03'), null);
    assert.equal(parseSemver('1.0.0-..a'), null);
    assert.equal(parseSemver('1.0.0-01'), null);
    assert.equal(compareSemver('99999999999999999999.0.0', '99999999999999999998.0.0'), 1);
    assert.throws(
      () => parseSha256Sums(`${'a'.repeat(64)}  f.exe\n${'b'.repeat(64)}  f.exe`),
      /Conflicting duplicate/
    );
    assert.equal(parseSha256Sums(`${'a'.repeat(64)}  ../other/f.exe`).size, 0);
    assert.equal(
      isTrustedReleaseAssetUrl(
        'https://github.com:8443/dg8-cyber/DGC_RigPulse/releases/download/v1.0.3/a.exe',
        'dg8-cyber/DGC_RigPulse'
      ),
      false
    );
    assert.equal(
      isTrustedReleaseAssetUrl(
        'https://u:p@github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.0.3/a.exe',
        'dg8-cyber/DGC_RigPulse'
      ),
      false
    );
    assert.equal(
      isTrustedReleaseAssetUrl('https://objects.githubusercontent.com/evil/a.exe', 'dg8-cyber/DGC_RigPulse'),
      false
    );
    assert.equal(
      isTrustedReleaseAssetUrl('https://objects.githubusercontent.com/ok/a.exe', 'dg8-cyber/DGC_RigPulse', {
        allowCdn: true,
      }),
      true
    );
    const mismatch = selectReleaseAssets(
      {
        tag_name: 'v2.0.0',
        assets: [
          {
            name: 'DGC_RigPulse-v0.9.0-win-x64-Setup.exe',
            browser_download_url:
              'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v0.9.0/DGC_RigPulse-v0.9.0-win-x64-Setup.exe',
          },
        ],
      },
      'dg8-cyber/DGC_RigPulse'
    );
    assert.equal(mismatch.setupAsset, null);

    // 5. Telemetry, SMART, diagnostics & drivers edge-case regressions
    const diskRate = computeDiskIoRate(
      { readBytes: 0, writeBytes: 0, timestamp100ns: 0 },
      { readBytes: 'bad', writeBytes: 2048, timestamp100ns: 10_000_000 }
    );
    assert.equal(diskRate.readBytesPerSec, 0);
    assert.equal(diskRate.writeBytesPerSec, 2048);
    assert.equal(isVirtualNetworkAdapter('WireGuard Tunnel'), true);
    assert.equal(isVirtualNetworkAdapter('docker_nat'), true);
    assert.ok(
      scoreGpuPriority({ name: 'AMD Radeon(TM) Graphics', vramBytes: 512 * 1024 * 1024 }) >
        scoreGpuPriority({ name: 'Microsoft Basic Display Adapter', vramBytes: 0 })
    );
    const badSmart = normalizeStorageSmart(
      { wear: '   ', temperature: false, powerOnHours: [] },
      { isAdmin: false, error: 'Access denied' }
    );
    assert.equal(badSmart.status, 'requires-admin');
    assert.equal(badSmart.wearPct, null);

    assert.equal(
      parseIntegrityResult('dism-check', 'The component store is not repairable.', '', 0).health,
      'corrupted'
    );
    assert.equal(
      parseIntegrityResult('dism-check', 'No component store corruption detected.', '', 1).health,
      'error'
    );
    assert.equal(summarizePingSamples([10, 12, 11, 10, 9], 4).lossPct, 0);
    const cjkUtf16 = Buffer.from('\u4e2d'.repeat(210) + ' Windows Resource Protection', 'utf16le');
    assert.ok(decodeWindowsBuffer(cjkUtf16).includes('Windows Resource Protection'));
    assert.equal(
      buildOfficialVendorLinks([{ deviceName: 'RAMDrive Virtual Disk', manufacturer: 'IntelliCorp' }]).length,
      0
    );
  });

  it('v1.0.3 HIGH audit fixes: cleaner env guards, ZH UTF-16LE decoding, and audit-store owner-before-lock', async () => {
    // 1. stripWindowsExtendedPrefix blocks forward-slash device/extended/UNC & NT object manager paths
    assert.equal(stripWindowsExtendedPrefix('//./C:/Windows/System32'), null);
    assert.equal(stripWindowsExtendedPrefix('//?/UNC/server/share'), null);
    assert.equal(stripWindowsExtendedPrefix('/??/C:/Windows'), null);
    assert.equal(stripWindowsExtendedPrefix('??\\C:\\Windows'), null);
    assert.equal(stripWindowsExtendedPrefix('\\\\server\\share\\temp'), null);
    assert.equal(stripWindowsExtendedPrefix('\\\\?\\C:relative'), null);
    assert.equal(stripWindowsExtendedPrefix('//?/C:/CustomTemp'), 'C:\\CustomTemp');

    // 2. Cleaner env resolvers enforce strict drive-absolute paths & sensitive subtree guards
    const fakeHome = 'C:\\Users\\TestUser';
    const baseEnv = {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      ProgramData: 'C:\\ProgramData',
    };
    assert.equal(resolveSafeSystemRoot({ ...baseEnv, SystemRoot: 'C:\\Windows' }, fakeHome), 'C:\\Windows');
    assert.equal(resolveSafeSystemRoot({ ...baseEnv, SystemRoot: '//./C:/Windows' }, fakeHome), 'C:\\Windows');
    assert.equal(resolveSafeSystemRoot({ ...baseEnv, SystemRoot: 'C:\\Program Files' }, fakeHome), 'C:\\Windows');
    assert.equal(resolveSafeSystemRoot({ ...baseEnv, SystemRoot: 'relwin' }, fakeHome), 'C:\\Windows');
    assert.equal(resolveSafeSystemRoot({ ...baseEnv, SystemRoot: `${fakeHome}\\FakeWin` }, fakeHome), 'C:\\Windows');

    const defaultLocal = path.join(fakeHome, 'AppData', 'Local');
    assert.equal(
      resolveSafeLocalAppData({ ...baseEnv, LOCALAPPDATA: defaultLocal }, 'C:\\Windows', fakeHome),
      defaultLocal
    );
    assert.equal(
      resolveSafeLocalAppData({ ...baseEnv, LOCALAPPDATA: `${fakeHome}\\.ssh` }, 'C:\\Windows', fakeHome),
      defaultLocal
    );
    assert.equal(
      resolveSafeLocalAppData({ ...baseEnv, LOCALAPPDATA: `${fakeHome}\\Documents` }, 'C:\\Windows', fakeHome),
      defaultLocal
    );
    assert.equal(
      resolveSafeLocalAppData({ ...baseEnv, LOCALAPPDATA: `${fakeHome}\\AppData` }, 'C:\\Windows', fakeHome),
      defaultLocal
    );
    assert.equal(
      resolveSafeLocalAppData({ ...baseEnv, LOCALAPPDATA: 'C:\\Program Files' }, 'C:\\Windows', fakeHome),
      defaultLocal
    );
    assert.equal(
      resolveSafeLocalAppData({ ...baseEnv, LOCALAPPDATA: 'localrel' }, 'C:\\Windows', fakeHome),
      defaultLocal
    );

    const redirectedLocal = 'D:\\AppData\\Local';
    const defaultTemp = path.join(redirectedLocal, 'Temp');
    assert.equal(
      resolveSafeUserTemp(
        { ...baseEnv, TEMP: '//./C:/Windows/System32' },
        { systemRoot: 'C:\\Windows', localAppData: redirectedLocal, homeDir: fakeHome }
      ),
      defaultTemp
    );
    assert.equal(
      resolveSafeUserTemp(
        { ...baseEnv, TEMP: 'reltemp' },
        { systemRoot: 'C:\\Windows', localAppData: redirectedLocal, homeDir: fakeHome }
      ),
      defaultTemp
    );
    assert.equal(
      resolveSafeUserTemp(
        { ...baseEnv, TEMP: `${fakeHome}\\AppData` },
        { systemRoot: 'C:\\Windows', localAppData: redirectedLocal, homeDir: fakeHome }
      ),
      defaultTemp
    );
    assert.equal(
      resolveSafeUserTemp(
        { ...baseEnv, TEMP: 'D:\\ScratchTemp' },
        { systemRoot: 'C:\\Windows', localAppData: redirectedLocal, homeDir: fakeHome }
      ),
      'D:\\ScratchTemp'
    );
    assert.equal(
      resolveSafeUserTemp(
        { ...baseEnv, TEMP: 'C:\\Windows\\Temp' },
        { systemRoot: 'C:\\Windows', localAppData: redirectedLocal, homeDir: fakeHome }
      ),
      'C:\\Windows\\Temp'
    );

    // 3. decodeWindowsBuffer handles Simplified Chinese BOM-less UTF-16LE sfc.exe output without UTF-8 false positives
    const zhSfcFull =
      '开始系统扫描。此过程将需要一些时间。\r\n开始系统扫描的验证阶段。\r\n验证 100% 已完成。\r\nWindows 资源保护未找到任何完整性冲突。\r\n';
    assert.equal(decodeWindowsBuffer(Buffer.from(zhSfcFull, 'utf16le')), zhSfcFull);

    const zhSfcShort = '开始系统扫描。此过程将需要一些时间。\r\n';
    assert.equal(decodeWindowsBuffer(Buffer.from(zhSfcShort, 'utf16le')), zhSfcShort);

    const jaSfc = 'システム スキャンを開始しています。これにはしばらく時間がかかります。\r\n検証 100% が完了しました。\r\n';
    assert.equal(decodeWindowsBuffer(Buffer.from(jaSfc, 'utf16le')), jaSfc);

    const koSfc = '시스템 검색을 시작합니다. 이 프로세스를 수행하는 데 시간이 걸립니다.\r\n검증 100% 완료.\r\n';
    assert.equal(decodeWindowsBuffer(Buffer.from(koSfc, 'utf16le')), koSfc);

    // UTF-8 with 4 stray NUL bytes must NOT be misdecoded as UTF-16LE
    const utf8WithStrayNuls = Buffer.from('a'.repeat(101) + '\0' + 'b'.repeat(101) + '\0' + 'c'.repeat(101) + '\0' + 'd'.repeat(101) + '\0' + 'end', 'utf8');
    const decodedUtf8 = decodeWindowsBuffer(utf8WithStrayNuls);
    assert.ok(decodedUtf8.includes('aaaaaaaaaa') && decodedUtf8.includes('end'));

    // Non-UTF-8 CP1252 text with zero NULs must NOT be misdecoded as CJK UTF-16LE
    const cp1252Buf = Buffer.from([0x50, 0x72, 0xfc, 0x66, 0x75, 0x6e, 0x67, 0x20, 0x6f, 0x6b, 0x0d, 0x0a]);
    assert.ok(decodeWindowsBuffer(cp1252Buf).startsWith('Pr'));

    // 4. audit-store rejects pre-planted non-admin reverted-ids.json & reparse points BEFORE calling icacls
    if (process.platform === 'win32' && !(await checkIsAdmin())) {
      const fsPromises = await import('node:fs/promises');
      const osMod = await import('node:os');
      const prevAdminDir = process.env.DGC_RIGPULSE_ADMIN_DIR;
      const prevProgramData = process.env.ProgramData;
      const tmpProgData = await fsPromises.mkdtemp(path.join(osMod.tmpdir(), 'rigpulse-progdata-'));
      try {
        const plantedSecure = path.join(tmpProgData, 'DGC_RigPulse', 'secure');
        await fsPromises.mkdir(plantedSecure, { recursive: true });
        await fsPromises.writeFile(path.join(plantedSecure, 'reverted-ids.json'), '[]\n', 'utf8');
        process.env.DGC_RIGPULSE_ADMIN_DIR = '   '; // whitespace must NOT disable owner checks
        process.env.ProgramData = tmpProgData;
        await assert.rejects(
          () => recordProtectedRevertedId('aud_test_owner_check'),
          /Refusing untrusted/i
        );
        await assert.rejects(
          () => ensureProtectedAdminDir('updates'),
          /Refusing untrusted/i
        );
      } finally {
        if (prevAdminDir === undefined) delete process.env.DGC_RIGPULSE_ADMIN_DIR;
        else process.env.DGC_RIGPULSE_ADMIN_DIR = prevAdminDir;
        if (prevProgramData === undefined) delete process.env.ProgramData;
        else process.env.ProgramData = prevProgramData;
        await fsPromises.rm(tmpProgData, { recursive: true, force: true }).catch(() => {});
      }
    }
  });

  it('v1.0.3 MEDIUM audit fixes: 413 large/chunked, ps JSON fallback, net duplicate poll, 8.3 short names, winget headers', async () => {
    await ready;

    // [M2] 1.5 MB Content-Length and 1 MB chunked payloads return clean 413 + Connection: close without ECONNRESET
    const largePayload = JSON.stringify({ description: 'a'.repeat(1536 * 1024) });
    const resLarge = await rawHttpRequest({
      port: boundPort,
      method: 'POST',
      reqPath: '/api/safety/restore-point',
      headers: {
        Host: `127.0.0.1:${boundPort}`,
        'X-RigPulse-Token': sessionToken,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(largePayload),
      },
      body: largePayload,
    });
    assert.equal(resLarge.status, 413);
    assert.equal(resLarge.headers.connection, 'close');

    const chunkedRes = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: boundPort,
          method: 'POST',
          path: '/api/safety/restore-point',
          headers: {
            Host: `127.0.0.1:${boundPort}`,
            'X-RigPulse-Token': sessionToken,
            'Content-Type': 'application/json',
            'Transfer-Encoding': 'chunked',
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            })
          );
        }
      );
      req.on('error', reject);
      const chunk = Buffer.alloc(64 * 1024, 0x78);
      for (let i = 0; i < 16; i += 1) {
        req.write(chunk);
      }
      req.end();
    });
    assert.equal(chunkedRes.status, 413);
    assert.equal(chunkedRes.headers.connection, 'close');

    // [M3] runPowerShellJson ignores mid-line warning tokens, accepts string arrays after warnings, and avoids O(n^2)
    const warnArr = await runPowerShellJson('Write-Output "WARNING: empty []"', { timeoutMs: 8000 });
    assert.equal(warnArr.ok, false);
    const warnObj = await runPowerShellJson('Write-Output \'WARNING: ctx {"a":1}\'', { timeoutMs: 8000 });
    assert.equal(warnObj.ok, false);
    const strArr = await runPowerShellJson('Write-Output "WARNING: notice"; Write-Output \'["alpha","beta"]\'', {
      timeoutMs: 8000,
    });
    assert.equal(strArr.ok, true);
    assert.deepEqual(strArr.data, ['alpha', 'beta']);

    // [M7] isShortDuplicateNetworkPoll matches by adapter name rather than index 0
    const t0 = 10_000_000_000;
    const t1 = t0 + 20_000_000; // +2.0s
    assert.equal(
      isShortDuplicateNetworkPoll(
        [
          { name: 'Loopback Pseudo-Interface 1', rxBytes: 0, txBytes: 0, timestamp100ns: t0 },
          { name: 'Ethernet', rxBytes: 1000, txBytes: 500, timestamp100ns: t0 },
        ],
        [
          { name: 'Loopback Pseudo-Interface 1', rxBytes: 0, txBytes: 0, timestamp100ns: t0 },
          { name: 'Ethernet', rxBytes: 2_001_000, txBytes: 500, timestamp100ns: t1 },
        ]
      ),
      false
    );
    assert.equal(
      isShortDuplicateNetworkPoll(
        [{ name: 'Ethernet', rxBytes: 1000, txBytes: 500, timestamp100ns: t0 }],
        [{ name: 'Ethernet', rxBytes: 1000, txBytes: 500, timestamp100ns: t0 + 100_000 }]
      ),
      true
    );

    // [M11] Windows 8.3 short names (e.g. PROGRA~1, DOCUME~1) cannot bypass cleaner env guards
    const fakeHome = 'C:\\Users\\TestUser';
    const baseEnv = {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      ProgramData: 'C:\\ProgramData',
    };
    const fallbackTemp = path.join(fakeHome, 'AppData', 'Local', 'Temp');
    assert.equal(
      resolveSafeUserTemp(
        { ...baseEnv, TEMP: 'C:\\PROGRA~1\\MyApp' },
        { systemRoot: 'C:\\Windows', localAppData: path.join(fakeHome, 'AppData', 'Local'), homeDir: fakeHome }
      ),
      fallbackTemp
    );
    assert.equal(
      resolveSafeUserTemp(
        { ...baseEnv, TEMP: `${fakeHome}\\DOCUME~1` },
        { systemRoot: 'C:\\Windows', localAppData: path.join(fakeHome, 'AppData', 'Local'), homeDir: fakeHome }
      ),
      fallbackTemp
    );

    // [M15] 0-item first table + pinned/unknown 2nd table must NOT emit a fake header row
    const twoTableSample = [
      'Name       Id       Version  Available Source',
      '----------------------------------------------',
      'The following packages have an upgrade available, but require explicit targeting for upgrade:',
      'Name       Id       Version  Available Source',
      '----------------------------------------------',
      'PinnedApp  Foo.Bar  1.0.0    2.0.0     winget',
    ].join('\n');
    assert.deepEqual(parseWingetUpgradeOutput(twoTableSample), []);

    // [M16] 4-column localized header with multi-word column name (5 whitespace tokens) keeps exact column alignment
    const ptHeaderSample = [
      'Nome do                   Id              Versão   Disponível',
      '-------------------------------------------------------------',
      '7-Zip                     7zip.7zip       24.07    24.09',
    ].join('\n');
    const ptItems = parseWingetUpgradeOutput(ptHeaderSample);
    assert.equal(ptItems.length, 1);
    assert.equal(ptItems[0].name, '7-Zip');
    assert.equal(ptItems[0].id, '7zip.7zip');
    assert.equal(ptItems[0].currentVersion, '24.07');
    assert.equal(ptItems[0].availableVersion, '24.09');
  });

  it('v1.0.3 LOW audit fixes: updater tags/URLs, ps scope/BOM, cleaner \\??\\, telemetry GPU/NIC, drivers/diagnostics/HTTP', async () => {
    await ready;

    // 1. SemVer BigInt edge cases + selectReleaseAssets strict tag / exact filename / + build metadata
    assert.equal(compareSemver('99999999999999999999.0.1', '99999999999999999999.0.0'), 1);
    const missingTagStrict = selectReleaseAssets(
      {
        assets: [
          {
            name: 'DGC_RigPulse-v1.1.0-win-x64-Setup.exe',
            size: 1000,
            browser_download_url:
              'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.1.0/DGC_RigPulse-v1.1.0-win-x64-Setup.exe',
          },
        ],
      },
      'dg8-cyber/DGC_RigPulse',
      { requireTag: true }
    );
    assert.equal(missingTagStrict.setupAsset, null);

    const buildMetaSelected = selectReleaseAssets(
      {
        tag_name: 'v1.1.0+build.7',
        assets: [
          {
            name: 'DGC_RigPulse-v1.1.0+build.7-win-x64-Setup.exe',
            size: 1000,
            browser_download_url:
              'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.1.0%2Bbuild.7/DGC_RigPulse-v1.1.0%2Bbuild.7-win-x64-Setup.exe',
          },
          {
            name: 'DGC_RigPulse-v1.1.0+build.7-win-x64-portable.zip',
            size: 1000,
            browser_download_url:
              'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.1.0+build.7/wrong-name.zip',
          },
        ],
      },
      'dg8-cyber/DGC_RigPulse',
      { requireTag: true }
    );
    assert.equal(buildMetaSelected.setupAsset?.name, 'DGC_RigPulse-v1.1.0+build.7-win-x64-Setup.exe');
    assert.equal(buildMetaSelected.portableAsset, null, 'Mismatched URL basename must be rejected');

    // 2. PowerShell stdin bootstrap does not leak $__sr/$__code and strips leading BOM
    const psClean = await runPowerShell('\uFEFF"$((Get-Variable __sr -EA SilentlyContinue) -ne $null)|$((Get-Variable __code -EA SilentlyContinue) -ne $null)"', {
      timeoutMs: 8000,
    });
    assert.equal(psClean.ok, true);
    assert.equal(psClean.stdout.trim(), 'False|False');

    // 3. Cleaner rejects NT object namespace \??\ prefix
    assert.equal(stripWindowsExtendedPrefix('\\??\\C:\\Windows'), null);
    assert.equal(stripWindowsExtendedPrefix('/??/C:/Windows'), null);

    // 4. Telemetry GPU priority & virtual/VPN NIC detection
    assert.ok(
      scoreGpuPriority({ name: 'Intel(R) Arc(TM) A770 Graphics' }) >
        scoreGpuPriority({ name: 'Intel(R) HD Graphics 630' })
    );
    assert.ok(
      scoreGpuPriority({ name: 'NVIDIA GeForce RTX 4080' }) >
        scoreGpuPriority({ name: 'AMD Radeon 780M Graphics' })
    );
    assert.ok(
      scoreGpuPriority({ name: 'NVIDIA GeForce RTX 4080' }) >
        scoreGpuPriority({ name: 'AMD Radeon(TM) Vega 8 Graphics' })
    );
    assert.equal(isVirtualNetworkAdapter('Wintun Userspace Tunnel'), true);
    assert.equal(isVirtualNetworkAdapter('ProtonVPN_Tunnel'), true);
    assert.equal(isVirtualNetworkAdapter('NordLynx'), true);
    assert.equal(isVirtualNetworkAdapter('Cloudflare WARP'), true);
    assert.equal(isVirtualNetworkAdapter('Ethernet 2'), false);

    // 5. Hardware SMART toNonNegativeInt(-0) and flushLatencyMaxMs / startStopCycleCount
    const smartExtra = normalizeStorageSmart(
      { flushLatencyMax: 4, startStopCycleCount: 12, readErrorsTotal: -0 },
      { isAdmin: true }
    );
    assert.equal(smartExtra.status, 'available');
    assert.equal(Object.is(smartExtra.readErrorsTotal, -0), false);

    // 6. Drivers Visual C++ runtime classification regex & monotonic English header order
    const vcTable = [
      'Name                        Id               Version  Available Source',
      '----------------------------------------------------------------------',
      'Microsoft Visual C++ 2022   Custom.VC.Pack   14.38    14.40     winget',
    ].join('\n');
    const vcParsed = parseWingetUpgradeOutput(vcTable);
    assert.equal(vcParsed.length, 1);
    assert.equal(vcParsed[0].kind, 'runtime');

    const scrambledHeader = [
      'Id         Name     Version  Available Source',
      '----------------------------------------------',
      '7zip.7zip  7-Zip    24.07    24.09     winget',
    ].join('\n');
    assert.deepEqual(parseWingetUpgradeOutput(scrambledHeader), []);

    // 7. Diagnostics dism-restore unrecognized output -> 'unknown' & summarizePingSamples sentCount <= 0
    const unknownDism = parseIntegrityResult('dism-restore', 'Localized unknown status line', '', 0);
    assert.equal(unknownDism.health, 'unknown');
    const pingSummary = summarizePingSamples([12, 14], 0);
    assert.equal(pingSummary.sent, 2);
    assert.equal(pingSummary.received, 2);
    assert.equal(pingSummary.lossPct, 0);

    // 8. HTTP: /api/x:y returns 404 (not static ADS 400), while static ..foo.js is allowed and ADS %3a stays blocked
    const apiColon = await fetch(`${baseUrl}/api/x:y`, {
      headers: { 'X-RigPulse-Token': sessionToken },
    });
    assert.equal(apiColon.status, 404);
    assert.equal(resolveSafeDistPath('C:\\fake-dist', '/..foo.js').ok, true);
    assert.equal(resolveSafeDistPath('C:\\fake-dist', '/index.html%3a$DATA').ok, false);
  });

  it('v1.0.3 Round 3 audit fixes: exe timeout grace, updater raw URLs, ps JSON priority, cleaner SystemRoot, diagnostics/drivers/telemetry', async () => {
    // 1. runExe enforces bounded grace on detached grandchild holding inherited stdout and reports ok: false, timedOut: true
    const tStart = Date.now();
    const childCode =
      "const { spawn } = require('node:child_process'); " +
      "const c = spawn(process.execPath, ['-e', 'setTimeout(() => console.log(\"done\"), 2500)'], { detached: true, stdio: 'inherit' }); " +
      "c.unref(); setTimeout(() => process.exit(0), 100);";
    const timedExe = await runExe(process.execPath, ['-e', childCode], { timeoutMs: 350 });
    const elapsed = Date.now() - tStart;
    assert.equal(timedExe.ok, false);
    assert.equal(timedExe.timedOut, true);
    assert.ok(elapsed < 1800, `Expected bounded timeout grace, took ${elapsed}ms`);

    // 2. isTrustedReleaseAssetUrl rejects https: / https:/ URLs omitting :// and whitespace-padded URLs
    assert.equal(
      isTrustedReleaseAssetUrl(
        'https:github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.0.3/x/../../v1.0.2/a.exe',
        'dg8-cyber/DGC_RigPulse'
      ),
      false
    );
    assert.equal(
      isTrustedReleaseAssetUrl(
        'https:/github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.0.3/x/../../v1.0.2/a.exe',
        'dg8-cyber/DGC_RigPulse'
      ),
      false
    );

    // 3. runPowerShellJson prefers col-0 JSON over trailing indented []/{} and ignores 20 trailing [INFO] lines
    const indentedShadow = await runPowerShellJson(
      'Write-Output \'{"ok":true,"real":1}\'; Write-Output "  []"',
      { timeoutMs: 8000 }
    );
    assert.equal(indentedShadow.ok, true);
    assert.deepEqual(indentedShadow.data, { ok: true, real: 1 });

    const infoFlood = await runPowerShellJson(
      'Write-Output \'{"ok":true,"n":42}\'; 1..20 | ForEach-Object { Write-Output "[INFO] warn $_" }',
      { timeoutMs: 8000 }
    );
    assert.equal(infoFlood.ok, true);
    assert.deepEqual(infoFlood.data, { ok: true, n: 42 });

    // 4. Cleaner guards C:\Windows even if env.SystemRoot is redirected to another directory
    const fakeHome = 'C:\\Users\\TestUser';
    const altEnv = {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      ProgramData: 'C:\\ProgramData',
      SystemRoot: 'D:\\AltWin',
    };
    const altSysRoot = resolveSafeSystemRoot(altEnv, fakeHome);
    assert.equal(
      resolveSafeLocalAppData({ ...altEnv, LOCALAPPDATA: 'C:\\Windows\\System32' }, altSysRoot, fakeHome),
      path.join(fakeHome, 'AppData', 'Local')
    );
    assert.equal(
      resolveSafeUserTemp(
        { ...altEnv, TEMP: 'C:\\Windows\\System32' },
        { systemRoot: altSysRoot, localAppData: path.join(fakeHome, 'AppData', 'Local'), homeDir: fakeHome }
      ),
      path.join(fakeHome, 'AppData', 'Local', 'Temp')
    );

    // 5. decodeWindowsBuffer preserves CP1252 + stray NUL, decodes pure-CJK BOM-less UTF-16LE, and strips NUL on BOM UTF-16LE
    const esCp1252Nul = decodeWindowsBuffer(Buffer.from('Operaci\xf3n completada!\x00', 'latin1'));
    assert.ok(esCp1252Nul.includes('completada!'), `Expected Spanish text, got: ${esCp1252Nul}`);
    assert.equal(decodeWindowsBuffer(Buffer.from('操作成功完成。', 'utf16le')), '操作成功完成。');
    assert.equal(decodeWindowsBuffer(Buffer.from('操作は正常に完了しました。', 'utf16le')), '操作は正常に完了しました。');
    assert.equal(decodeWindowsBuffer(Buffer.from('작업을완료했습니다', 'utf16le')), '작업을완료했습니다');
    const bomUtf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Hello\u0000World', 'utf16le')]);
    assert.equal(decodeWindowsBuffer(bomUtf16), 'HelloWorld');

    // 6. Drivers parser rejects non-source trailing token (x64) and word-substring 'Identity' as 'Id'
    const de4Col = [
      'Name          Id          Version   Verfügbare Version',
      '-------------------------------------------------------',
      'MyApp         Acme.App    1.0       2.0        (x64)',
    ].join('\n');
    const deParsed = parseWingetUpgradeOutput(de4Col);
    assert.equal(deParsed.length, 1);
    assert.equal(deParsed[0].source, 'winget');

    const identityPrefixHeader = [
      'Name Identity  Id        Version  Available Source',
      '---------------------------------------------------',
      'MyApp          Acme.App  1.0      2.0       winget',
    ].join('\n');
    const idPrefixParsed = parseWingetUpgradeOutput(identityPrefixHeader);
    assert.equal(idPrefixParsed.length, 1);
    assert.equal(idPrefixParsed[0].id, 'Acme.App');

    // 7. Telemetry GPU scoring, expanded VIRTUAL_NIC_RE, null timestamp100ns guard, and new-adapter duplicate check
    assert.ok(
      scoreGpuPriority({ name: 'Intel(R) Arc(TM) A770 Graphics' }) >
        scoreGpuPriority({ name: 'Intel(R) Arc(TM) Graphics' })
    );
    assert.ok(
      scoreGpuPriority({ name: 'AMD Radeon PRO W7900', vramBytes: 48 * 1024 ** 3 }) >
        scoreGpuPriority({ name: 'AMD Radeon(TM) RX Vega 8 Graphics' })
    );
    assert.ok(scoreGpuPriority({ name: 'AMD Radeon Vega Frontier Edition' }) >= 0);
    assert.equal(scoreGpuPriority({ name: 'Generic GPU', vramBytes: -2147483648 }), 0);

    assert.equal(isVirtualNetworkAdapter('tun0'), true);
    assert.equal(isVirtualNetworkAdapter('ExpressVPN TUN Driver'), true);
    assert.equal(isVirtualNetworkAdapter('Mullvad Tunnel'), true);
    assert.equal(isVirtualNetworkAdapter('Intel(R) Ethernet Controller I225-V'), false);

    const nullTsDisk = computeDiskIoRate(
      { readBytes: 0, writeBytes: 0, timestamp100ns: null },
      { readBytes: 1000, writeBytes: 500, timestamp100ns: 10_000_000 }
    );
    assert.equal(nullTsDisk.readBytesPerSec, 0);
    assert.equal(nullTsDisk.writeBytesPerSec, 0);

    const t0 = 10_000_000_000;
    assert.equal(
      isShortDuplicateNetworkPoll(
        [{ name: 'Ethernet', rxBytes: 100, txBytes: 50, timestamp100ns: t0 }],
        [
          { name: 'Ethernet', rxBytes: 100, txBytes: 50, timestamp100ns: t0 + 100_000 },
          { name: 'Wi-Fi', rxBytes: 500, txBytes: 250, timestamp100ns: t0 + 100_000 },
        ]
      ),
      false
    );
  });

  it('v1.0.3 Round 4 audit fixes: process-tree timeout kill, non-primitive priority, updater redirect/semver, CJK winget, Cyrillic UTF-16LE, cleaner ancestors, SMART tempMax', async () => {
    const fsPromises = await import('node:fs/promises');
    const osMod = await import('node:os');

    // 1. runExe terminates detached grandchild on timeout via taskkill /T before child.kill()
    const pidFile = path.join(osMod.tmpdir(), `rigpulse-r4-gc-${process.pid}-${Date.now()}.pid`);
    try {
      const spawnerCode =
        `const fs = require('node:fs'); const { spawn } = require('node:child_process'); ` +
        `const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { detached: true, stdio: 'ignore' }); ` +
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); ` +
        `setTimeout(() => {}, 15000);`;
      const timed = await runExe(process.execPath, ['-e', spawnerCode], { timeoutMs: 450 });
      assert.equal(timed.ok, false);
      assert.equal(timed.timedOut, true);
      const rawPid = await fsPromises.readFile(pidFile, 'utf8');
      const gcPid = Number(rawPid.trim());
      assert.ok(Number.isInteger(gcPid) && gcPid > 0);
      await new Promise((r) => setTimeout(r, 250));
      let gcAlive = true;
      try {
        process.kill(gcPid, 0);
      } catch {
        gcAlive = false;
      }
      if (gcAlive) {
        try { process.kill(gcPid); } catch {}
      }
      assert.equal(gcAlive, false, 'Expected detached grandchild to be killed by taskkill /T');
    } finally {
      await fsPromises.unlink(pidFile).catch(() => {});
    }

    // 2. POST /api/processes/priority with non-primitive priority object returns 400 (not 500)
    const badPrio = await fetch(`${baseUrl}/api/processes/priority`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
      body: JSON.stringify({ pid: 999999, priority: { toString: 1 } }),
    });
    assert.equal(badPrio.status, 400);

    // 3. runPowerShellJson prefers earlier col-0 JSON over trailing non-empty indented JSON
    const col0Win = await runPowerShellJson(
      'Write-Output \'{"ok":true,"real":1}\'; Write-Output \'  {"shadow":true}\'',
      { timeoutMs: 8000 }
    );
    assert.equal(col0Win.ok, true);
    assert.deepEqual(col0Win.data, { ok: true, real: 1 });

    // 4. checkForUpdates rejects api.github.com redirects to another repository
    const redirected = await checkForUpdates({
      force: true,
      fetchImpl: async () => ({
        status: 302,
        ok: false,
        headers: new Headers({
          location: 'https://api.github.com/repos/attacker/evil/releases/latest',
        }),
        body: null,
      }),
    });
    assert.equal(redirected.updateAvailable, false);
    assert.notEqual(redirected.state, 'update-available');

    // 5. selectReleaseAssets rejects mismatched SemVer +build metadata
    const buildRelease = {
      tag_name: 'v1.1.0+build.1',
      assets: [
        {
          name: 'DGC_RigPulse-v1.1.0+build.2-win-x64-Setup.exe',
          browser_download_url:
            'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v1.1.0+build.1/DGC_RigPulse-v1.1.0+build.2-win-x64-Setup.exe',
          size: 1024,
        },
      ],
    };
    assert.equal(selectReleaseAssets(buildRelease, 'dg8-cyber/DGC_RigPulse').setupAsset, null);

    // 6. parseWingetUpgradeOutput handles CJK headers and CJK package names via display-width slicing
    const jaTable = [
      '名前                          ID                 バージョン 利用可能  ソース',
      '----------------------------------------------------------------------------',
      'Git                           Git.Git            2.45.0     2.46.0    winget',
      '微信                          Tencent.WeChat     3.9.0      3.9.10    winget',
    ].join('\n');
    const jaParsed = parseWingetUpgradeOutput(jaTable);
    assert.equal(jaParsed.length, 2);
    assert.equal(jaParsed[0].id, 'Git.Git');
    assert.equal(jaParsed[0].availableVersion, '2.46.0');
    assert.equal(jaParsed[0].source, 'winget');
    assert.equal(jaParsed[1].id, 'Tencent.WeChat');
    assert.equal(jaParsed[1].availableVersion, '3.9.10');
    assert.equal(jaParsed[1].source, 'winget');

    // 7. decodeWindowsBuffer decodes BOM-less UTF-16LE Cyrillic, Greek, Hebrew, Arabic
    for (const sample of [
      'Начато сканирование системы. Этот процесс займет некоторое время.',
      'Έναρξη σάρωσης συστήματος. Αυτή η διαδικασία θα διαρκέσει λίγο.',
      'بدء فحص النظام. ستستغرق هذه العملية بعض الوقت.',
    ]) {
      const buf = Buffer.from(sample, 'utf16le');
      assert.equal(decodeWindowsBuffer(buf), sample);
    }

    // 8. parseIntegrityResult recognizes restore-specific ES/PT/FR/DE DISM /RestoreHealth phrases
    for (const msg of [
      'La operación de restauración finalizó correctamente.',
      'A operação de restauração foi concluída com êxito.',
      "L'opération de restauration a réussi.",
      'Der Wiederherstellungsvorgang wurde erfolgreich abgeschlossen.',
    ]) {
      assert.equal(parseIntegrityResult('dism-restore', msg, '', 0).health, 'repaired');
    }

    // 9. normalizeStorageSmart marks temperatureMaxC-only payloads as available
    const smartTempMax = normalizeStorageSmart(
      { temperatureMax: 80 },
      { isAdmin: true }
    );
    assert.equal(smartTempMax.status, 'available');
    assert.equal(smartTempMax.temperatureMaxC, 80);

    // 10. Cleaner rejects Win32 trailing-dot aliases & junctions planted ABOVE rootDir
    const fakeHome = 'C:\\Users\\TestUser';
    assert.notEqual(
      resolveSafeSystemRoot({ SystemRoot: 'C:\\Windows.' }, fakeHome).toLowerCase(),
      'c:\\windows.'
    );
    assert.notEqual(
      resolveSafeUserTemp({ TEMP: 'C:\\Program Files.' }, 'C:\\Windows', fakeHome).toLowerCase(),
      'c:\\program files.'
    );

    const tmpBase = await fsPromises.mkdtemp(path.join(osMod.tmpdir(), 'rigpulse-r4-anc-'));
    try {
      const outside = path.join(tmpBase, 'outside');
      const junc = path.join(tmpBase, 'junc');
      const nestedSub = path.join(junc, 'sub');
      await fsPromises.mkdir(path.join(outside, 'sub'), { recursive: true });
      await fsPromises.symlink(outside, junc, 'junction');
      const safe = await verifyNoReparseAncestors(nestedSub, nestedSub);
      assert.equal(safe, false, 'Expected junction above rootDir to be rejected');
    } finally {
      await fsPromises.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
    }

    // 11. stopTelemetryWorker cancels in-flight refreshHeavyMetrics cleanly
    const refreshPromise = refreshHeavyMetrics();
    stopTelemetryWorker();
    await refreshPromise;
    stopTelemetryWorker();
  });

  it('Round 5 regressions: ko-KR winget split, QWORD precision, Recycle Bin regex, Format-IsoDate, updater autoCheck gate, audit init race & admin-signed revert guard', async () => {
    const fsPromises = await import('node:fs/promises');
    const osMod = await import('node:os');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);

    // 1. Korean (ko-KR) winget upgrade multi-word "사용 가능" header with single-space gap before "원본"
    const koTableA = [
      '이름                          ID                   버전       사용 가능 원본',
      '----------------------------------------------------------------------------',
      'Git                           Git.Git              2.45.0     2.46.0    winget',
      'Windows 계산기                9WZDNCRFHVN5         11.2401    11.2405   msstore',
    ].join('\n');
    const koParsedA = parseWingetUpgradeOutput(koTableA);
    assert.equal(koParsedA.length, 2);
    assert.equal(koParsedA[0].id, 'Git.Git');
    assert.equal(koParsedA[0].availableVersion, '2.46.0');
    assert.equal(koParsedA[0].source, 'winget');
    assert.equal(koParsedA[1].id, '9WZDNCRFHVN5');
    assert.equal(koParsedA[1].availableVersion, '11.2405');
    assert.equal(koParsedA[1].source, 'msstore');

    // Korean (ko-KR) winget upgrade with single-space gap between "버전" and "사용 가능"
    const koTableB = [
      '이름                          ID                   버전 사용 가능   원본',
      '------------------------------------------------------------------------',
      'Git                           Git.Git              1.0  2.0         winget',
      'App                           9WZDNCRFHVN5         1.0  2.1         msstore',
    ].join('\n');
    const koParsedB = parseWingetUpgradeOutput(koTableB);
    assert.equal(koParsedB.length, 2);
    assert.equal(koParsedB[0].availableVersion, '2.0');
    assert.equal(koParsedB[0].source, 'winget');
    assert.equal(koParsedB[1].availableVersion, '2.1');
    assert.equal(koParsedB[1].source, 'msstore');

    // 2. PowerShell 64-bit QWord lossless string serialization & Int64.MinValue / UInt64.MaxValue parsing
    const qwordRes = await runPowerShellJson(
      `
      $vals = @(
        [int64]9007199254740993,
        [int64]::Parse('-9223372036854775808'),
        ([BitConverter]::ToInt64([BitConverter]::GetBytes([uint64]::Parse('18446744073709551615')), 0))
      )
      [PSCustomObject]@{
        v0 = [string]$vals[0]
        v1 = [string]$vals[1]
        v2 = [string]([BitConverter]::ToUInt64([BitConverter]::GetBytes($vals[2]), 0))
      } | ConvertTo-Json -Compress
      `,
      { timeoutMs: 8000 }
    );
    assert.equal(qwordRes.ok, true);
    assert.equal(qwordRes.data.v0, '9007199254740993');
    assert.equal(qwordRes.data.v1, '-9223372036854775808');
    assert.equal(qwordRes.data.v2, '18446744073709551615');

    // 3. Recycle Bin error filter properly escapes \\s and rejects Access is denied / not empty alongside 0x80070002
    const cleanerSrc = await fsPromises.readFile(path.resolve('server/lib/cleaner.mjs'), 'utf8');
    assert.ok(
      cleanerSrc.includes("not\\\\s+empty|access\\\\s+is\\\\s+denied"),
      'Expected double-escaped \\\\s in cleaner.mjs Recycle Bin regex'
    );
    const rbRegexRes = await runPowerShellJson(
      `
      $m1 = 'Cannot find the path (0x80070002): Access is denied'
      $m2 = 'The directory is not empty (0x80070002)'
      $m3 = 'Cannot find the path because it does not exist'
      [PSCustomObject]@{
        r1 = (($m1 -notmatch 'not\\s+empty|access\\s+is\\s+denied') -and ($m1 -match 'cannot find the path|is empty|no items|0x80070002'))
        r2 = (($m2 -notmatch 'not\\s+empty|access\\s+is\\s+denied') -and ($m2 -match 'cannot find the path|is empty|no items|0x80070002'))
        r3 = (($m3 -notmatch 'not\\s+empty|access\\s+is\\s+denied') -and ($m3 -match 'cannot find the path|is empty|no items|0x80070002'))
      } | ConvertTo-Json -Compress
      `,
      { timeoutMs: 8000 }
    );
    assert.equal(rbRegexRes.ok, true);
    assert.equal(rbRegexRes.data.r1, false);
    assert.equal(rbRegexRes.data.r2, false);
    assert.equal(rbRegexRes.data.r3, true);

    // 4. Format-IsoDate never serializes unexpected non-DateTime strings as {}
    const dateRes = await runPowerShellJson(
      `
      function Format-IsoDate($v) {
        if ($v -is [datetime]) {
          return $v.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
        }
        if ($null -ne $v) {
          try {
            return ([datetime]$v).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
          } catch {}
        }
        return $null
      }
      [PSCustomObject]@{
        good = (Format-IsoDate ([datetime]'2026-05-10'))
        bad = (Format-IsoDate 'not-a-date')
        empty = (Format-IsoDate $null)
      } | ConvertTo-Json -Compress
      `,
      { timeoutMs: 8000 }
    );
    assert.equal(dateRes.ok, true);
    assert.equal(dateRes.data.good, '2026-05-10');
    assert.equal(dateRes.data.bad, null);
    assert.equal(dateRes.data.empty, null);

    // 5. Isolated subprocess checks:
    //    (a) audit-store concurrent first-launch readAuditEntries + appendAuditEntry never drops records
    //    (b) non-admin revert of Admin-signed entry fails upfront before touching OS
    //    (c) updater autoCheckUpdates=false does NOT hit GitHub after 15-minute cache TTL expiry
    const tmpDir = await fsPromises.mkdtemp(path.join(osMod.tmpdir(), 'rigpulse-r5-iso-'));
    try {
      const probeScript = `
        import assert from 'node:assert/strict';
        import fs from 'node:fs/promises';
        import path from 'node:path';
        import { readAuditEntries, appendAuditEntry } from './server/lib/audit-store.mjs';
        import { revertAuditAction } from './server/lib/optimizer.mjs';
        import { checkForUpdates, updateUpdaterSettings } from './server/lib/updater.mjs';
        import { checkIsAdmin } from './server/lib/ps.mjs';

        // (a) Concurrent first-launch read + append race
        const [r1, rec, r2] = await Promise.all([
          readAuditEntries(),
          appendAuditEntry({ category: 'optimizer', action: 'apply-tweak', target: 'RaceTest', summary: 'ok', reversible: true }),
          readAuditEntries(),
        ]);
        assert.ok(Array.isArray(r1) && Array.isArray(r2));
        const after = await readAuditEntries();
        assert.ok(after.some((e) => e.id === rec.id), 'Audit entry lost during first-launch read/write race');

        // (b) Non-admin upfront rejection of Admin-signed audit entry
        const isAdmin = await checkIsAdmin();
        if (!isAdmin) {
          const auditPath = path.join(process.env.DGC_RIGPULSE_DATA_DIR, 'audit-log.json');
          const list = JSON.parse(await fs.readFile(auditPath, 'utf8'));
          list.unshift({
            id: 'aud_admin_signed_test',
            timestamp: new Date().toISOString(),
            category: 'optimizer',
            action: 'set-power-plan',
            target: 'Power Plan',
            summary: 'Admin-applied power plan',
            before: { guid: '381b4222-f694-41f0-9685-ff5bb260df2e' },
            after: { guid: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c' },
            reversible: true,
            revertedAt: null,
            status: 'applied',
            integrity: 'a'.repeat(64),
          });
          await fs.writeFile(auditPath, JSON.stringify(list, null, 2));
          const rev = await revertAuditAction('aud_admin_signed_test');
          assert.equal(rev.ok, false);
          assert.match(rev.error, /Administrator/i);
        }

        // (c) Updater autoCheckUpdates=false stays disabled after cache expiry (zero network calls)
        let fetchCount = 0;
        const fakeFetch = async () => {
          fetchCount += 1;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              tag_name: 'v1.0.2',
              name: 'v1.0.2',
              html_url: 'https://github.com/dg8-cyber/DGC_RigPulse/releases/tag/v1.0.2',
              published_at: '2026-12-19T00:00:00Z',
              body: 'notes',
              assets: [],
            }),
          };
        };
        await updateUpdaterSettings({ autoCheckUpdates: false });
        const manual = await checkForUpdates({ force: true, fetchImpl: fakeFetch });
        assert.equal(manual.ok, true);
        assert.equal(fetchCount, 1);
        const origNow = Date.now;
        Date.now = () => origNow() + 20 * 60 * 1000;
        try {
          const afterExpiry = await checkForUpdates({ force: false, fetchImpl: fakeFetch });
          assert.equal(afterExpiry.ok, true);
          assert.equal(afterExpiry.state, 'disabled');
          assert.equal(fetchCount, 1, 'autoCheckUpdates=false contacted GitHub after cache expiry');
        } finally {
          Date.now = origNow;
        }
        console.log('R5_ISOLATED_OK');
      `;
      const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', probeScript], {
        cwd: path.resolve('.'),
        env: { ...process.env, DGC_RIGPULSE_DATA_DIR: tmpDir },
        timeout: 20_000,
      });
      assert.ok(stdout.includes('R5_ISOLATED_OK'), `Unexpected probe output: ${stdout}`);
    } finally {
      await fsPromises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('Final cross-cutting regressions: OEM codepage decoding, buffer tree-timeout, Winget status & 409 lock, and process startTime', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);

    // 1. OEM codepage detection & decoding for CP850 (fr/es/pt), CP866 (ru), CP936 (zh)
    const detectedCp = await getWindowsOemCodePage();
    assert.ok(Number.isInteger(detectedCp) && detectedCp > 0);

    // Spanish CP850 powercfg output ("Rendimiento máximo")
    const esPowerCfgBytes = Buffer.from([
      ...Buffer.from('GUID de combinaci', 'ascii'),
      0xa2, // ó in CP850
      ...Buffer.from('n de energ', 'ascii'),
      0xa1, // í in CP850
      ...Buffer.from('a: 4b9c1a11-2233-4455-6677-8899aabbccdd  (Rendimiento m', 'ascii'),
      0xa0, // á in CP850
      ...Buffer.from('ximo)', 'ascii'),
    ]);
    const esDecoded = decodeWindowsOemBuffer(esPowerCfgBytes, 850);
    const esPlans = parsePowerCfgList(esDecoded);
    assert.equal(esPlans.length, 1);
    assert.equal(esPlans[0].name, 'Rendimiento máximo');

    // French CP850 DISM restore output ("L'opération de restauration a réussi.")
    const frDismBytes = Buffer.from([
      ...Buffer.from("L'op", 'ascii'),
      0x82, // é in CP850
      ...Buffer.from('ration de restauration a r', 'ascii'),
      0x82, // é in CP850
      ...Buffer.from('ussi.', 'ascii'),
    ]);
    const frDecoded = decodeWindowsBuffer(frDismBytes, { oemCodePage: 850 });
    assert.equal(frDecoded, "L'opération de restauration a réussi.");
    assert.equal(parseIntegrityResult('dism-restore', frDecoded, '', 0).health, 'repaired');

    // Russian CP866 DISM restore output ("Операция успешно завершена.")
    const ruDismBytes = Buffer.from([
      0x8e, 0xaf, 0xa5, 0xe0, 0xa0, 0xe6, 0xa8, 0xef, 0x20, 0xe3, 0xe1, 0xaf, 0xa5, 0xe8, 0xad, 0xae,
      0x20, 0xa7, 0xa0, 0xa2, 0xa5, 0xe0, 0xe8, 0xa5, 0xad, 0xa0, 0x2e,
    ]);
    const ruDecoded = decodeWindowsBuffer(ruDismBytes, { oemCodePage: 866 });
    assert.equal(ruDecoded, 'Операция успешно завершена.');
    assert.equal(parseIntegrityResult('dism-restore', ruDecoded, '', 0).health, 'repaired');

    // Simplified Chinese GBK (CP936) DISM restore output ("还原操作已成功完成。")
    const zhDismBytes = Buffer.from([
      0xbb, 0xb9, 0xd4, 0xad, 0xb2, 0xd9, 0xd7, 0xf7, 0xd2, 0xd1, 0xb3, 0xc9, 0xb9, 0xa6, 0xcd, 0xea,
      0xb3, 0xc9, 0xa1, 0xa3,
    ]);
    const zhDecoded = decodeWindowsBuffer(zhDismBytes, { oemCodePage: 936 });
    assert.equal(zhDecoded, '还原操作已成功完成。');
    assert.equal(parseIntegrityResult('dism-restore', zhDecoded, '', 0).health, 'repaired');

    // 2. execFileWithTreeTimeout supports encoding: 'buffer'
    const bufRes = await execFileWithTreeTimeout(
      process.execPath,
      ['-e', "process.stdout.write(Buffer.from([0x4f, 0x4b]))"],
      { timeoutMs: 5000, maxBuffer: 64 * 1024, encoding: 'buffer' }
    );
    assert.ok(Buffer.isBuffer(bufRes.stdout));
    assert.equal(bufRes.stdout.toString('ascii'), 'OK');

    // 3. GET /api/drivers/winget/status enforces auth and returns runningJob: null
    await ready;
    const unauthStatus = await fetch(`${baseUrl}/api/drivers/winget/status`);
    assert.equal(unauthStatus.status, 401);
    const sessRes = await fetch(`${baseUrl}/api/session`, {
      headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
    });
    const { token: testSessionToken } = await sessRes.json();
    const authStatus = await fetch(`${baseUrl}/api/drivers/winget/status`, {
      headers: { 'X-RigPulse-Token': testSessionToken },
    });
    assert.equal(authStatus.status, 200);
    const authStatusJson = await authStatus.json();
    assert.equal(authStatusJson.ok, true);
    assert.equal(authStatusJson.runningJob, null);

    // 4. Concurrent Winget mutations are rejected with HTTP 409 via activeWingetJob lock
    const lockProbe = `
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';
      let maxConcurrent = 0;
      let active = 0;
      registerHooks({
        load(url, context, nextLoad) {
          if (url.endsWith('/server/lib/ps.mjs')) {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                export async function runExe() {
                  globalThis.__active = (globalThis.__active || 0) + 1;
                  globalThis.__max = Math.max(globalThis.__max || 0, globalThis.__active);
                  await new Promise((r) => setTimeout(r, 80));
                  globalThis.__active -= 1;
                  return { ok: true, stdout: 'Done', stderr: '', exitCode: 0 };
                }
                export async function runPowerShellJson() { return { ok: true, data: [] }; }
                export async function checkIsAdmin() { return false; }
                export async function checkIsAdminStrict() { return false; }
                export function windowsProgram(...segments) { return segments.at(-1); }
              \`,
            };
          }
          if (url.endsWith('/server/lib/audit-store.mjs')) {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                export async function appendAuditEntry() {}
                export async function ensureProtectedAdminDir() { return ''; }
                export async function assertNotReparsePoint() {}
              \`,
            };
          }
          return nextLoad(url, context);
        },
      });
      const { runWingetUpgrade, runWingetInstall, runWingetUninstall, getActiveWingetJob } = await import('./server/lib/drivers.mjs');
      const [r1, r2, r3] = await Promise.all([
        runWingetUpgrade('Vendor.AppA'),
        runWingetInstall('Vendor.AppB'),
        runWingetUninstall('Vendor.AppC'),
      ]);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, false);
      assert.equal(r2.status, 409);
      assert.equal(r3.ok, false);
      assert.equal(r3.status, 409);
      assert.equal(globalThis.__max, 1);
      assert.equal(getActiveWingetJob(), null);
      console.log('WINGET_LOCK_OK');
    `;
    const { stdout: lockOut } = await execFileAsync(process.execPath, ['--input-type=module', '-e', lockProbe], {
      cwd: path.resolve('.'),
      timeout: 15_000,
    });
    assert.ok(lockOut.includes('WINGET_LOCK_OK'), `Unexpected lock probe output: ${lockOut}`);

    // 5. The telemetry worker says when programs were started, and forceFresh works
    const heavy = await refreshHeavyMetrics({ forceFresh: true });
    const programs = heavy.apps.flatMap((app) => app.programs);
    assert.ok(programs.length > 0);
    for (const { pid, name, startTime } of programs) {
      if (startTime === null) {
        // Only a program that ended while the list was being read has none
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `${name} is running, but has no start time`);
      } else {
        assert.ok(!Number.isNaN(Date.parse(startTime)), `${name} was started at ${JSON.stringify(startTime)}`);
      }
    }
    stopTelemetryWorker();
  });
});

describe('DGC_RigPulse v1.1.0 features', () => {
  it('discovers only safe cache subdirectories for Chromium and Firefox profiles and skips symlinks', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-browser-cache-'));
    try {
      const realRoot = await fs.realpath(tmpRoot);
      const chromeUserData = path.join(realRoot, 'Google', 'Chrome', 'User Data');
      await fs.mkdir(path.join(chromeUserData, 'Default', 'Cache', 'Cache_Data'), { recursive: true });
      await fs.mkdir(path.join(chromeUserData, 'Default', 'Code Cache'), { recursive: true });
      await fs.mkdir(path.join(chromeUserData, 'Default', 'Local Storage'), { recursive: true });
      await fs.mkdir(path.join(chromeUserData, 'Profile 2', 'GPUCache'), { recursive: true });
      await fs.mkdir(path.join(chromeUserData, 'GrShaderCache'), { recursive: true });
      await fs.mkdir(path.join(chromeUserData, 'RandomFolder', 'Cache', 'Cache_Data'), { recursive: true });
      await fs.writeFile(path.join(chromeUserData, 'Default', 'Cookies'), 'sensitive');
      await fs.writeFile(path.join(chromeUserData, 'Default', 'Bookmarks'), 'sensitive');

      const chromeDirs = await discoverBrowserCachePaths(
        { kind: 'chromium', rootDir: chromeUserData },
        realRoot,
        realRoot
      );
      const relChrome = chromeDirs.map((p) => path.relative(chromeUserData, p).replace(/\\/g, '/')).sort();
      assert.deepEqual(relChrome, [
        'Default/Cache/Cache_Data',
        'Default/Code Cache',
        'GrShaderCache',
        'Profile 2/GPUCache',
      ]);

      const firefoxProfiles = path.join(realRoot, 'Mozilla', 'Firefox', 'Profiles');
      await fs.mkdir(path.join(firefoxProfiles, 'abc123.default-release', 'cache2'), { recursive: true });
      await fs.mkdir(path.join(firefoxProfiles, 'abc123.default-release', 'startupCache'), { recursive: true });
      await fs.mkdir(path.join(firefoxProfiles, 'abc123.default-release', 'storage'), { recursive: true });

      const ffDirs = await discoverBrowserCachePaths(
        { kind: 'firefox', rootDir: firefoxProfiles },
        realRoot,
        realRoot
      );
      const relFf = ffDirs.map((p) => path.relative(firefoxProfiles, p).replace(/\\/g, '/')).sort();
      assert.deepEqual(relFf, [
        'abc123.default-release/cache2',
        'abc123.default-release/startupCache',
      ]);

      // Confirm all 4 browser targets are registered in CLEANER_TARGETS under category 'browser'
      const browserIds = CLEANER_TARGETS.filter((t) => t.category === 'browser').map((t) => t.id).sort();
      assert.deepEqual(browserIds, ['brave-cache', 'chrome-cache', 'edge-cache', 'firefox-cache']);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('normalizes laptop battery health, wear, sentinel runtimes, and empty desktop lists', () => {
    assert.deepEqual(normalizeBatteryHealth([]), []);
    assert.deepEqual(normalizeBatteryHealth(null), []);

    const [bat] = normalizeBatteryHealth([
      {
        name: 'DELL 4GVMP',
        manufacturer: 'BYD',
        chargePct: 86,
        statusCode: 6,
        charging: true,
        powerOnline: true,
        designCapacityMwh: 68000,
        fullChargedCapacityMwh: 57800,
        cycleCount: 142,
        estimatedRunTimeMin: 71582788,
        voltageMv: 11400,
        chemistryCode: 6,
      },
    ]);
    assert.equal(bat.name, 'DELL 4GVMP');
    assert.equal(bat.healthPct, 85);
    assert.equal(bat.wearPct, 15);
    assert.equal(bat.healthStatus, 'healthy');
    assert.equal(bat.statusLabel, 'Charging');
    assert.equal(bat.estimatedRunTimeMin, null); // filtered out sentinel when plugged in
    assert.equal(bat.cycleCount, 142);
    assert.equal(bat.chemistryLabel, 'Lithium-ion');

    const [degraded] = normalizeBatteryHealth([
      {
        name: 'Primary',
        chargePct: 35,
        statusCode: 1,
        charging: false,
        powerOnline: false,
        designCapacityMwh: 50000,
        fullChargedCapacityMwh: 26000,
        estimatedRunTimeMin: 95,
      },
    ]);
    assert.equal(degraded.healthPct, 52);
    assert.equal(degraded.wearPct, 48);
    assert.equal(degraded.healthStatus, 'degraded');
    assert.equal(degraded.estimatedRunTimeMin, 95);
  });

  it('evaluates optimizer presets cleanly with battery and admin gating', () => {
    assert.equal(OPTIMIZER_PRESETS.length, 3);
    const mockTweaks = CURATED_TWEAKS.map((t) => ({
      ...t,
      supported: t.id !== 'win10-news-interests',
      isOptimized: t.id === 'game-mode',
      canApply: !t.requiresAdmin,
    }));

    const plans = [
      { guid: '381b4222-f694-41f0-9685-ff5bb260df2e', name: 'Balanced', active: true },
      { guid: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c', name: 'High performance', active: false },
    ];

    const gaming = OPTIMIZER_PRESETS.find((p) => p.id === 'gaming-low-latency');
    const onLaptop = evaluatePresetSummary(gaming, mockTweaks, { hasBattery: true, plans });
    assert.equal(onLaptop.batterySkippedCount, 2); // power-throttling and the power plan skipped
    assert.equal(onLaptop.powerPlanChange, null);
    assert.equal(onLaptop.optimizedCount, 1); // game-mode already active
    assert.ok(onLaptop.adminSkippedCount >= 1);

    const onDesktop = evaluatePresetSummary(gaming, mockTweaks, { plans });
    assert.equal(onDesktop.batterySkippedCount, 0);
    assert.deepEqual(onDesktop.powerPlanChange, { from: 'Balanced', to: 'High performance' });

    assert.equal(pickPreferredPowerPlan(plans, 'high')?.name, 'High performance');
    assert.equal(pickPreferredPowerPlan(plans, 'balanced')?.name, 'Balanced');
  });

  it('says in plain words what every tweak does', () => {
    for (const tweak of CURATED_TWEAKS) assert.match(tweak.effect, /^[A-Z].{20,}\.$/, tweak.id);
  });

  it('recognizes services that are risky to turn off', () => {
    const services = [
      ['security', 'avast! Antivirus', 'Avast Antivirus', 'Gen Digital Inc.'],
      ['security', 'AVP21.3', 'Kaspersky Anti-Virus Service 21.3', 'AO Kaspersky Lab'],
      ['security', 'ekrn', 'ESET Service', 'ESET'],
      ['security', 'MBAMService', 'Malwarebytes Service', 'Malwarebytes'],
      ['security', 'VSSERV', 'Bitdefender Virus Shield', null],
      ['anti-cheat', 'BEService', 'BattlEye Service', null],
      ['anti-cheat', 'EasyAntiCheat_EOS', 'Easy Anti-Cheat (Epic Online Services)', 'Epic Games, Inc.'],
      ['anti-cheat', 'FACEITService', 'FACEIT Service', null],
      ['anti-cheat', 'vgc', 'vgc', 'Riot Games, Inc.'],
      [null, 'gupdate', 'Google Update Service (gupdate)', 'Google LLC'],
      [null, 'PresetService', 'Preset Service', undefined],
      [null, 'Steam Client Service', 'Steam Client Service', 'Valve Corporation'],
    ];
    for (const [kind, name, displayName, company] of services) {
      assert.equal(getServiceKind({ name, displayName, company }), kind, name);
    }
  });

  it('strictly protects core Windows services and Microsoft scheduled tasks from modification', () => {
    assert.equal(normalizeServiceStartType('Auto'), 'Automatic');
    assert.equal(normalizeServiceStartType('Demand'), 'Manual');
    assert.equal(normalizeServiceStartType('Disabled'), 'Disabled');

    // Protected Windows / Microsoft services must be blocked
    assert.equal(
      isProtectedWindowsService({ name: 'WinDefend', pathName: '"C:\\ProgramData\\Microsoft\\Windows Defender\\MsMpEng.exe"', company: 'Microsoft Corporation' }),
      true
    );
    assert.equal(
      isProtectedWindowsService({ name: 'CustomSvc', pathName: 'C:\\Windows\\System32\\svchost.exe -k netsvcs', company: 'Vendor' }),
      true
    );
    assert.equal(
      isProtectedWindowsService({ name: 'CDPUserSvc_4f8a1', pathName: '"C:\\Program Files\\Vendor\\app.exe"', company: 'Vendor' }),
      true
    );
    assert.equal(
      isProtectedWindowsService({ name: 'wuauserv', pathName: '"C:\\Program Files\\Fake\\svc.exe"', company: 'Other' }),
      true
    );
    // Genuine third-party service allowed
    assert.equal(
      isProtectedWindowsService({
        name: 'AdobeARMservice',
        pathName: '"C:\\Program Files (x86)\\Common Files\\Adobe\\ARM\\1.0\\armsvc.exe"',
        company: 'Adobe Inc.',
      }),
      false
    );

    // Scheduled task guards
    assert.equal(isProtectedScheduledTask('\\Microsoft\\Windows\\UpdateOrchestrator\\', 'Schedule Scan'), true);
    assert.equal(isProtectedScheduledTask('\\Windows\\', 'Defender'), true);
    assert.equal(isProtectedScheduledTask('\\..\\Vendor\\', 'Task'), true);
    assert.equal(isProtectedScheduledTask('\\', 'MicrosoftEdgeUpdateTask'), true);
    assert.equal(isProtectedScheduledTask('\\', 'GoogleUpdaterTaskSystem'), false);
    assert.equal(isProtectedScheduledTask('\\Adobe\\', 'Acrobat Update Task'), false);
  });

  it('sanitizes and formats System Health Reports with privacy redaction', () => {
    assert.equal(
      redactPaths('Cleaned C:\\Users\\alex\\AppData\\Local\\Temp'),
      'Cleaned C:\\Users\\<USER>\\AppData\\Local\\Temp'
    );

    const raw = {
      system: {
        appVersion: '1.1.0',
        generatedAt: '2026-12-20T12:00:00.000Z',
        hostname: 'TEST-WORKSTATION',
        isAdmin: true,
        osCaption: 'Windows 11 Pro',
        osBuild: '26100',
        architecture: '64-bit',
      },
      hardware: {
        cpu: { name: 'AMD Ryzen 9 9950X', cores: 16, threads: 32, socket: 'AM5' },
        motherboard: { manufacturer: 'ASUS', product: 'ROG X870E', biosVersion: '1203', secureBoot: true, tpmPresent: true, tpmReady: true },
        gpus: [{ name: 'NVIDIA RTX 5090', vramBytes: 32 * 1024 ** 3, driverVersion: '572.16' }],
        memory: { totalInstalledBytes: 64 * 1024 ** 3, modules: [{ typeLabel: 'DDR5', speedMhz: 6000 }] },
        storage: [
          {
            model: 'Samsung 990 PRO',
            sizeBytes: 2000 * 1024 ** 3,
            busType: 'NVMe',
            mediaType: 'SSD',
            healthStatus: 'Healthy',
            smart: { status: 'available', healthRemainingPct: 98, temperatureC: 39, powerOnHours: 800, uncorrectedErrors: 0 },
          },
        ],
        batteries: [],
        network: [{ name: 'Ethernet', status: 'Up', linkSpeed: '2.5 Gbps', mac: 'AA-BB-CC-DD-EE-FF' }],
      },
      network: {
        tcp: { autoTuningLevel: 'normal', congestionProvider: 'cubic', ecnCapability: 'disabled' },
        adapters: [
          {
            name: 'Ethernet',
            description: 'Intel 2.5GbE',
            status: 'Up',
            linkSpeed: '2.5 Gbps',
            ipv4: '192.168.1.42',
            ipv6: 'fe80::1',
            gateway: '192.168.1.1',
            dnsServers: ['192.168.1.1', '1.1.1.1'],
          },
        ],
      },
      audit: {
        totalEntries: 1,
        revertibleEntries: 1,
        revertedEntries: 0,
        recentEntries: [
          {
            category: 'drivers',
            action: 'backup-drivers',
            summary: 'Backed up drivers to C:\\Users\\alex\\Documents\\RigPulse',
          },
        ],
      },
    };

    const sanitized = sanitizeHealthReport(raw, { redactPrivacy: true });
    assert.equal(sanitized.system.hostname, '[REDACTED]');
    assert.equal(sanitized.hardware.network[0].mac, '[REDACTED-MAC]');
    assert.equal(sanitized.network.adapters[0].ipv4, '[REDACTED-IP]');
    assert.equal(sanitized.network.adapters[0].gateway, '[REDACTED-IP]');
    assert.deepEqual(sanitized.network.adapters[0].dnsServers, ['[REDACTED-LAN-DNS]', '1.1.1.1']);
    assert.equal(
      sanitized.audit.recentSummaries[0],
      'Backed up drivers to C:\\Users\\<USER>\\Documents\\RigPulse'
    );

    const md = formatHealthReportMarkdown(sanitized);
    assert.ok(md.includes('# DGC_RigPulse System Health Report'));
    assert.ok(md.includes('AMD Ryzen 9 9950X'));
    assert.ok(md.includes('Samsung 990 PRO'));
    assert.ok(md.includes('98% life'));
    assert.ok(!md.includes('TEST-WORKSTATION'));
    assert.ok(!md.includes('AA-BB-CC-DD-EE-FF'));
    assert.ok(!md.includes('192.168.1.42'));
  });

  it('serves /api/optimizer/presets and /api/report/export over authenticated HTTP', async () => {
    const { server, sessionToken } = createRigPulseServer({ strictAuth: false });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
      const presetRes = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/optimizer/presets?hasBattery=0',
        headers: {
          Host: `127.0.0.1:${port}`,
          'X-RigPulse-Token': sessionToken,
        },
      });
      assert.equal(presetRes.status, 200);
      const presetData = JSON.parse(presetRes.body);
      assert.equal(presetData.ok, true);
      assert.equal(presetData.presets.filter((p) => !p.isCustom).length, 3);

      const reportRes = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/report/export',
        headers: {
          Host: `127.0.0.1:${port}`,
          'X-RigPulse-Token': sessionToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ format: 'markdown', redactPrivacy: true }),
      });
      assert.equal(reportRes.status, 200);
      const reportData = JSON.parse(reportRes.body);
      assert.equal(reportData.ok, true);
      assert.equal(reportData.redacted, true);
      assert.ok(reportData.filename.endsWith('-sanitized.md'));
      assert.ok(reportData.content.includes('# DGC_RigPulse System Health Report'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('DGC_RigPulse Track 1 release tooling & Authenticode verification', () => {
  it('parses X.500 subjects and enforces Authenticode upgrade/downgrade policy', async () => {
    const sp = parseX500Subject('CN=SignPath Foundation, O=SignPath Foundation, L=Lewes, S=Delaware, C=US');
    assert.deepEqual(sp, {
      raw: 'CN=SignPath Foundation, O=SignPath Foundation, L=Lewes, S=Delaware, C=US',
      cn: 'SignPath Foundation',
      org: 'SignPath Foundation',
      displayName: 'SignPath Foundation',
    });

    const quoted = parseX500Subject('CN="Open Source Developer, DGC", O="SignPath Foundation", C=US');
    assert.equal(quoted?.cn, 'Open Source Developer, DGC');
    assert.equal(quoted?.org, 'SignPath Foundation');
    assert.equal(parseX500Subject('CN=Evil\r\nO=SignPath Foundation'), null);
    assert.equal(parseX500Subject('CN="Unclosed'), null);

    // 1. Valid SignPath signature accepted when upgrading from unsigned build
    const validUpgrade = evaluateAuthenticodePolicy(
      {
        status: 'Valid',
        signerSubject: 'CN="Open Source Developer, DGC", O=SignPath Foundation, C=US',
        signerThumbprint: 'ABCDEF123456',
      },
      { currentLauncherSig: { status: 'NotSigned' }, requireSigned: false }
    );
    assert.equal(validUpgrade.ok, true);
    assert.equal(validUpgrade.signed, true);
    assert.equal(validUpgrade.thumbprint, 'ABCDEF123456');

    // 2. Valid signature from an unknown/rogue publisher is rejected
    const rogueSigned = evaluateAuthenticodePolicy(
      {
        status: 'Valid',
        signerSubject: 'CN=Untrusted Shell Corp, O=Untrusted Shell Corp, C=US',
        signerThumbprint: 'DEADBEEF',
      },
      { currentLauncherSig: { status: 'NotSigned' }, requireSigned: false }
    );
    assert.equal(rogueSigned.ok, false);
    assert.match(rogueSigned.error, /Untrusted Authenticode publisher/i);

    // 3. Signed -> Unsigned downgrade attack is blocked even when requireSigned is false
    const downgrade = evaluateAuthenticodePolicy(
      { status: 'NotSigned', signerSubject: null },
      {
        currentLauncherSig: {
          status: 'Valid',
          signerSubject: 'CN=SignPath Foundation, O=SignPath Foundation, C=US',
        },
        requireSigned: false,
      }
    );
    assert.equal(downgrade.ok, false);
    assert.match(downgrade.error, /Signature downgrade blocked/i);

    // 4. Unsigned pre-signing release allowed only when current is unsigned and requireSigned is false
    const unsignedAllowed = evaluateAuthenticodePolicy(
      { status: 'NotSigned', signerSubject: null },
      { currentLauncherSig: { status: 'NotSigned' }, requireSigned: false }
    );
    assert.equal(unsignedAllowed.ok, true);
    assert.equal(unsignedAllowed.signed, false);

    // 5. Strict requireSigned blocks unsigned releases
    const strictBlocked = evaluateAuthenticodePolicy(
      { status: 'NotSigned', signerSubject: null },
      { currentLauncherSig: { status: 'NotSigned' }, requireSigned: true }
    );
    assert.equal(strictBlocked.ok, false);
    assert.match(strictBlocked.error, /RIGPULSE_REQUIRE_AUTHENTICODE/i);

    // 6. Tampered / untrusted signature statuses are ALWAYS rejected
    for (const badStatus of ['HashMismatch', 'NotTrusted', 'UnknownError', 'Incompatible']) {
      const bad = evaluateAuthenticodePolicy(
        { status: badStatus, statusMessage: 'Signature invalid' },
        { currentLauncherSig: { status: 'NotSigned' }, requireSigned: false }
      );
      assert.equal(bad.ok, false, `Expected ${badStatus} to be rejected`);
      assert.match(bad.error, new RegExp(badStatus));
    }

    // 7. Live Windows inspection on node.exe (signed by OpenJS/Node.js Foundation) & unsigned temp file
    if (process.platform === 'win32') {
      const cleanedEnv = buildCleanPowerShellEnv({
        SystemRoot: 'C:\\Windows',
        ProgramFiles: 'C:\\Program Files',
        PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\Users\\evil\\Documents\\WindowsPowerShell\\Modules',
        psmodulepath: 'C:\\stale',
      });
      assert.equal(
        cleanedEnv.PSModulePath,
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules;C:\\Program Files\\WindowsPowerShell\\Modules'
      );
      assert.equal('psmodulepath' in cleanedEnv, false);

      const nodeSig = await inspectAuthenticodeSignature(process.execPath);
      assert.equal(
        nodeSig.status,
        'Valid',
        `Expected Valid Authenticode signature for ${process.execPath}, got ${nodeSig.status}: ${nodeSig.statusMessage}`
      );
      assert.ok(nodeSig.signerSubject && /OpenJS|Node\.js/i.test(nodeSig.signerSubject));
      assert.ok(nodeSig.signerThumbprint && nodeSig.signerThumbprint.length >= 20);

      const fs = await import('node:fs/promises');
      const os = await import('node:os');
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-sig-'));
      try {
        const fakeExe = path.join(tmpDir, 'unsigned.exe');
        await fs.writeFile(fakeExe, 'not-a-signed-pe');
        const fakeSig = await inspectAuthenticodeSignature(fakeExe);
        assert.notEqual(fakeSig.status, 'Valid');
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    }
  });

  it('bumps version metadata across package, lockfile, manifest, README, and CHANGELOG cleanly', async () => {
    assert.equal(resolveTargetVersion('1.0.3', 'minor'), '1.1.0');
    assert.equal(resolveTargetVersion('1.0.3', 'patch'), '1.0.4');
    assert.equal(resolveTargetVersion('1.0.3', 'major'), '2.0.0');
    assert.equal(resolveTargetVersion('1.0.3', 'v1.2.0-rc.1'), '1.2.0-rc.1');
    assert.equal(toWindowsAssemblyVersion('1.2.3-rc.1'), '1.2.3.0');
    assert.throws(() => resolveTargetVersion('1.0.3', '1.0.3'), /identical/i);
    assert.throws(() => resolveTargetVersion('1.0.3', 'not-semver'), /Invalid SemVer/i);

    const pkgOut = bumpPackageJsonText('{\n  "name": "dgc-rigpulse",\n  "version": "1.0.3"\n}\n', '1.1.0');
    assert.equal(JSON.parse(pkgOut).version, '1.1.0');

    const lockOut = bumpPackageLockText(
      JSON.stringify({ name: 'dgc-rigpulse', version: '1.0.3', packages: { '': { name: 'dgc-rigpulse', version: '1.0.3' } } }, null, 2) + '\n',
      '1.1.0'
    );
    const parsedLock = JSON.parse(lockOut);
    assert.equal(parsedLock.version, '1.1.0');
    assert.equal(parsedLock.packages[''].version, '1.1.0');

    const manifestOut = bumpAppManifestText(
      '<assembly><assemblyIdentity version="1.0.3.0" processorArchitecture="amd64" name="DGC_RigPulse.Launcher" type="win32"/></assembly>',
      '1.1.0'
    );
    assert.ok(manifestOut.includes('version="1.1.0.0"'));

    const readmeOut = bumpReadmeText(
      '- `DGC_RigPulse-v1.0.3-win-x64-Setup.exe`\n- `DGC_RigPulse-v1.0.3-win-x64-portable.zip`\n',
      '1.1.0'
    );
    assert.ok(readmeOut.includes('DGC_RigPulse-v1.1.0-win-x64-Setup.exe'));
    assert.ok(readmeOut.includes('DGC_RigPulse-v1.1.0-win-x64-portable.zip'));

    const changelogSample = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Added',
      '- Browser cache cleaner',
      '',
      '## [1.0.3] - 2026-12-20',
      '',
      '### Fixed',
      '- Locale parsing',
      '',
      '[Unreleased]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.0.3...HEAD',
      '[1.0.3]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.0.2...v1.0.3',
      '',
    ].join('\n');
    const changelogOut = bumpChangelogText(changelogSample, '1.1.0', { date: '2026-12-21' });
    assert.ok(changelogOut.includes('## [Unreleased]\n\n## [1.1.0] - 2026-12-21\n\n### Added\n- Browser cache cleaner'));
    assert.ok(changelogOut.includes('[Unreleased]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.1.0...HEAD'));
    assert.ok(changelogOut.includes('[1.1.0]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.0.3...v1.1.0'));
    assert.throws(() => bumpChangelogText(changelogOut, '1.1.0', { date: '2026-12-21' }), /already contains/i);

    // Dry-run CLI smoke test (leaves repo untouched and stays version-agnostic across future releases)
    const { execFileSync } = await import('node:child_process');
    const dryOut = execFileSync(
      process.execPath,
      [path.resolve('scripts/bump-version.mjs'), 'minor', '--dry-run'],
      { encoding: 'utf8', timeout: 10_000 }
    );
    assert.match(dryOut, /\[dry-run\] Bumping DGC_RigPulse \d+\.\d+\.\d+ -> \d+\.\d+\.\d+/);
    assert.ok(dryOut.includes('updated: package.json'));
    assert.ok(dryOut.includes('updated: CHANGELOG.md'));
  });

  it('lets the last page of the installer open the app with the administrator rights it needs', async () => {
    const { readFile } = await import('node:fs/promises');
    assert.match(await readFile(path.resolve('launcher/app.manifest'), 'utf8'), /level="requireAdministrator"/);
    const installer = await readFile(path.resolve('scripts/DGC_RigPulse.iss'), 'utf8');
    const launch = installer.split(/\r?\n/).filter((line) => line.startsWith('Filename:') && /\bpostinstall\b/.test(line));
    assert.equal(launch.length, 1);
    // "postinstall" alone starts it with the rights from before the administrator prompt. Windows refuses that (error 740).
    assert.match(launch[0], /Flags: .*\brunascurrentuser\b/);
  });
});

describe('DGC_RigPulse v1.2.0 distribution & features', () => {
  it('generates valid Scoop and Winget manifests from SHA256SUMS and rejects bad hashes', () => {
    const portableHash = 'af53083f53cb24a533630cfa4481bfbb56a46051c408d03d3cdd2cdc779c5805';
    const setupHash = '67c9bb48b5248fac9a9c684a70b17857f0fa0025ee8ba8f1841ffa107155671d';
    const sumsText = `${portableHash}  DGC_RigPulse-v1.1.0-win-x64-portable.zip\n${setupHash}  DGC_RigPulse-v1.1.0-win-x64-Setup.exe\n`;
    const map = parseSha256SumsMap(sumsText);
    assert.equal(map.get('DGC_RigPulse-v1.1.0-win-x64-portable.zip'), portableHash);
    assert.equal(map.get('DGC_RigPulse-v1.1.0-win-x64-Setup.exe'), setupHash);

    const scoop = JSON.parse(buildScoopManifest({ version: '1.2.0', portableSha256: portableHash }));
    assert.equal(scoop.version, '1.2.0');
    assert.equal(scoop.architecture['64bit'].hash, portableHash);
    assert.equal(scoop.persist, 'data');
    assert.ok(scoop.architecture['64bit'].url.includes('/v1.2.0/DGC_RigPulse-v1.2.0-win-x64-portable.zip'));

    const winget = buildWingetManifests({
      version: '1.2.0',
      installerSha256: setupHash,
      releaseDate: '2026-12-21',
    });
    assert.ok(winget.versionYaml.includes('PackageVersion: 1.2.0'));
    assert.ok(winget.installerYaml.includes(`InstallerSha256: ${setupHash.toUpperCase()}`));
    assert.ok(winget.installerYaml.includes("ProductCode: '{8D6B2A1E-9C4F-4E3A-B7D1-4F2C8E91A501}_is1'"));
    assert.ok(winget.localeYaml.includes('ReleaseNotesUrl: https://github.com/dg8-cyber/DGC_RigPulse/releases/tag/v1.2.0'));

    assert.throws(() => buildScoopManifest({ version: 'bad', portableSha256: portableHash }), /Invalid SemVer/);
    assert.throws(() => buildScoopManifest({ version: '1.2.0', portableSha256: 'short' }), /Invalid portable ZIP SHA-256/);
    assert.throws(
      () => buildWingetManifests({ version: '1.2.0', installerSha256: setupHash, releaseDate: '2026/12/21' }),
      /Invalid release date/
    );
  });

  it('resolves Windows startup executable paths and classifies orphaned/high/medium/low impact cleanly', () => {
    const fakeEnv = {
      LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
    };

    const quoted = extractStartupExecutablePath('"C:\\Program Files (x86)\\Steam\\steam.exe" -silent', fakeEnv);
    assert.equal(quoted.resolvedPath, 'C:\\Program Files (x86)\\Steam\\steam.exe');
    assert.equal(quoted.isShellHost, false);

    const envExpanded = extractStartupExecutablePath('%LOCALAPPDATA%\\Discord\\Update.exe --processStart Discord.exe', fakeEnv);
    assert.equal(envExpanded.resolvedPath, 'C:\\Users\\Tester\\AppData\\Local\\Discord\\Update.exe');

    const unquotedSpaces = extractStartupExecutablePath('C:\\Program Files\\Vendor App\\helper.exe /tray', fakeEnv);
    assert.equal(unquotedSpaces.resolvedPath, 'C:\\Program Files\\Vendor App\\helper.exe');

    const shellHost = extractStartupExecutablePath('C:\\Windows\\System32\\wscript.exe //B C:\\temp\\run.vbs', fakeEnv);
    assert.equal(shellHost.isShellHost, true);

    const orphaned = classifyStartupImpact({
      name: 'OldApp',
      resolvedPath: 'C:\\Program Files\\OldApp\\old.exe',
      targetExists: false,
    });
    assert.equal(orphaned.impact, 'orphaned');

    const highLauncher = enrichStartupItem(
      {
        id: 'HKCU::Steam',
        scope: 'HKCU',
        name: 'Steam',
        command: '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent',
        enabled: true,
        requiresAdmin: false,
        targetExists: true,
        fileSizeBytes: 4 * 1024 * 1024,
        publisher: 'Valve Corporation',
      },
      fakeEnv
    );
    assert.equal(highLauncher.impact, 'high');
    assert.equal(highLauncher.publisher, 'Valve Corporation');

    const medHelper = classifyStartupImpact({
      name: 'LogiUpdater',
      resolvedPath: 'C:\\Program Files\\Logi\\updater.exe',
      targetExists: true,
      fileSizeBytes: 2 * 1024 * 1024,
    });
    assert.equal(medHelper.impact, 'medium');

    const lowUtil = classifyStartupImpact({
      name: 'TinyClip',
      resolvedPath: 'C:\\Tools\\tinyclip.exe',
      targetExists: true,
      fileSizeBytes: 256 * 1024,
    });
    assert.equal(lowUtil.impact, 'low');

    // Nothing is measured, so every reason has to say that it is an estimate
    for (const { impact, impactReason } of [highLauncher, medHelper, lowUtil]) {
      assert.match(impactReason, /^Estimated/, impact);
    }

    assert.equal(classifyStartupImpact({ name: 'TinyClip' }).impact, null); // too little to go on

    const shortcut = enrichStartupItem({ runKey: 'StartupFolder', name: 'Discord.lnk', command: '"C:\\App\\a.exe"' });
    assert.deepEqual([shortcut.name, shortcut.displayName, shortcut.impact], ['Discord.lnk', 'Discord', 'high']);
  });

  it('validates, persists, imports, exports, and deletes custom optimization profiles via API', async () => {
    // Reject unknown tweak IDs (strict allowlist) and built-in IDs
    const badTweak = validateCustomProfileInput({
      title: 'Injected',
      tweakIds: ['game-mode', 'arbitrary-reg-key'],
    });
    assert.equal(badTweak.ok, false);
    assert.match(badTweak.error, /Unknown or unsupported tweak ID/i);

    const badId = validateCustomProfileInput({
      id: 'gaming-low-latency',
      title: 'Collision',
      tweakIds: ['game-mode'],
    });
    assert.equal(badId.ok, false);

    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-profiles-'));
    const prevDataDir = process.env.DGC_RIGPULSE_DATA_DIR;
    process.env.DGC_RIGPULSE_DATA_DIR = tmpDir;

    const srv = createRigPulseServer({ port: 0, autoExit: false, allowViteDevOrigin: false });
    await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
    const port = srv.server.address().port;
    const headers = {
      Host: `127.0.0.1:${port}`,
      'X-RigPulse-Token': srv.sessionToken,
      'Content-Type': 'application/json',
    };

    try {
      // Create custom profile via HTTP
      const createRes = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/optimizer/presets/custom',
        headers,
        body: JSON.stringify({
          title: 'Streaming Focus',
          description: 'Quiet desktop for OBS sessions',
          tweakIds: ['game-mode', 'game-dvr', 'game-mode'],
          preferredPlan: 'balanced',
        }),
      });
      assert.equal(createRes.status, 200);
      const created = JSON.parse(createRes.body);
      assert.equal(created.ok, true);
      assert.match(created.profile.id, /^custom-streaming-focus-[0-9a-f]{6}$/);
      assert.deepEqual(created.profile.tweakIds, ['game-mode', 'game-dvr']);

      // Import wrapped JSON profile (must get fresh ID and reject unknown tweak)
      const importRes = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/optimizer/presets/custom/import',
        headers,
        body: JSON.stringify({
          schema: 'dgc-rigpulse-profile-v1',
          profile: {
            id: created.profile.id,
            title: 'Imported Rig',
            tweakIds: ['transparency-fx', 'bing-start-search'],
            preferredPlan: null,
          },
        }),
      });
      assert.equal(importRes.status, 200);
      const imported = JSON.parse(importRes.body);
      assert.equal(imported.ok, true);
      assert.notEqual(imported.profile.id, created.profile.id);

      const badImport = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/optimizer/presets/custom/import',
        headers,
        body: JSON.stringify({ title: 'Evil', tweakIds: ['not-real'] }),
      });
      assert.equal(badImport.status, 400);

      // Verify both appear in /api/optimizer/presets and persisted store
      const stored = await readCustomProfiles();
      assert.equal(stored.length, 2);

      // Cannot delete built-in preset
      const delBuiltIn = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/optimizer/presets/custom/delete',
        headers,
        body: JSON.stringify({ id: 'gaming-low-latency' }),
      });
      assert.equal(delBuiltIn.status, 400);

      // Delete custom profile cleanly
      const delCustom = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/optimizer/presets/custom/delete',
        headers,
        body: JSON.stringify({ id: created.profile.id }),
      });
      assert.equal(delCustom.status, 200);
      assert.equal((await readCustomProfiles()).length, 1);

      // Direct cleanup via deleteCustomProfile + saveCustomProfile sanity
      const directDel = await deleteCustomProfile(imported.profile.id);
      assert.equal(directDel.ok, true);
      assert.equal((await readCustomProfiles()).length, 0);
      const directSave = await saveCustomProfile({
        title: 'Quick Save',
        tweakIds: ['game-mode'],
      });
      assert.equal(directSave.ok, true);
      const directImport = await importCustomProfile({
        title: 'Quick Import',
        tweakIds: ['game-dvr'],
      });
      assert.equal(directImport.ok, true);

      // A profile from another RigPulse version keeps its tweaks and says which ones are left out
      const mixed = await importCustomProfile({
        title: 'From Next Year',
        tweakIds: ['game-dvr', 'tweak-of-next-year'],
      });
      assert.deepEqual(mixed.unknownTweakIds, ['tweak-of-next-year']);
      await saveCustomProfile({ title: 'Saved Later', tweakIds: ['game-mode'] });
      const kept = (await readCustomProfiles()).find((p) => p.id === mixed.profile.id);
      assert.deepEqual(kept.tweakIds, ['game-dvr', 'tweak-of-next-year']);
      const summary = evaluatePresetSummary(kept, [{ id: 'game-dvr', supported: true, canApply: true }]);
      assert.deepEqual(summary.changes.map((c) => c.id), ['game-dvr']);
      assert.deepEqual(summary.skipped, [
        {
          id: 'tweak-of-next-year',
          title: 'tweak-of-next-year',
          reason: 'Not in this version of RigPulse',
        },
      ]);
      assert.equal(summary.unknownTweakCount, 1);
      assert.equal((await saveCustomProfile({ title: 'Typo', tweakIds: ['game-mod'] })).ok, false);
    } finally {
      await new Promise((resolve) => srv.server.close(resolve));
      if (prevDataDir === undefined) delete process.env.DGC_RIGPULSE_DATA_DIR;
      else process.env.DGC_RIGPULSE_DATA_DIR = prevDataDir;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('classifies Windows crash/reliability events locale-invariantly and serves /api/diagnostics/reliability', async () => {
    assert.equal(normalizeReliabilityDays('1'), 1);
    assert.equal(normalizeReliabilityDays('30'), 30);
    assert.equal(normalizeReliabilityDays('999'), 7);
    assert.equal(normalizeReliabilityDays('bad'), 7);

    // Non-matching provider for overloaded Event ID 1001 must be ignored
    const ignored = classifyReliabilityEvent({
      logName: 'System',
      eventId: 1001,
      provider: 'SomeUnrelatedService',
      timestamp: '2026-12-20T12:00:00Z',
    });
    assert.equal(ignored, null);

    // Locale-invariant Application Error (Event 1000) via Properties[]
    const appCrash = classifyReliabilityEvent({
      recordId: 101,
      logName: 'Application',
      eventId: 1000,
      provider: 'Application Error',
      timestamp: '2026-12-20T15:00:00Z',
      properties: ['game.exe', '1.0', '0', 'nvgpucomp64.dll', '32.0', '0', 'c0000005'],
      message: 'Localized German/Japanese crash description',
    });
    assert.equal(appCrash?.category, 'app-crash');
    assert.equal(appCrash?.targetApp, 'game.exe');
    assert.equal(appCrash?.faultingModule, 'nvgpucomp64.dll');
    assert.equal(appCrash?.errorCode, '0xc0000005');

    // Kernel-Power 41 with BugCheck decimal code + Display TDR 4101 + Disk 129
    const snap = normalizeReliabilitySnapshot(
      [
        {
          recordId: 201,
          logName: 'System',
          eventId: 41,
          provider: 'Microsoft-Windows-Kernel-Power',
          timestamp: '2026-12-20T16:00:00Z',
          properties: ['278'], // 0x00000116 VIDEO_TDR_FAILURE
          message: 'Kernel-Power reboot',
        },
        {
          recordId: 202,
          logName: 'System',
          eventId: 4101,
          provider: 'Display',
          timestamp: '2026-12-20T15:30:00Z',
          properties: ['amdwddmg'],
          message: 'Display driver amdwddmg stopped responding',
        },
        {
          recordId: 203,
          logName: 'System',
          eventId: 129,
          provider: 'stornvme',
          timestamp: '2026-12-20T14:00:00Z',
          properties: ['\\Device\\RaidPort0'],
          message: 'Reset to device was issued',
        },
        {
          recordId: 101,
          logName: 'Application',
          eventId: 1000,
          provider: 'Application Error',
          timestamp: '2026-12-20T15:00:00Z',
          properties: ['game.exe', '1.0', '0', 'nvgpucomp64.dll', '32.0', '0', 'c0000005'],
          message: 'App crash',
        },
      ],
      {
        days: 7,
        minidumps: [{ name: '122026-1024-01.dmp', modifiedAt: '2026-12-20T16:00:00Z', sizeBytes: 1_500_000 }],
      }
    );

    assert.equal(snap.summary.status, 'critical');
    assert.equal(snap.summary.bsodPowerCount, 1);
    assert.equal(snap.summary.appCrashCount, 1);
    assert.equal(snap.summary.driverHardwareCount, 2);
    assert.equal(snap.summary.minidumpCount, 1);
    assert.equal(snap.events[0].errorCode, '0x00000116');
    assert.equal(snap.summary.topCrashingApps[0]?.name, 'game.exe');

    // Stable verdict when zero events
    const cleanSnap = normalizeReliabilitySnapshot([], { days: 14, minidumps: [] });
    assert.equal(cleanSnap.summary.status, 'stable');
    assert.equal(cleanSnap.summary.totalEvents, 0);

    // Live authenticated HTTP route smoke test
    const srv = createRigPulseServer({ port: 0, autoExit: false, allowViteDevOrigin: false });
    await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
    const port = srv.server.address().port;
    try {
      const res = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/diagnostics/reliability?days=7',
        headers: {
          Host: `127.0.0.1:${port}`,
          'X-RigPulse-Token': srv.sessionToken,
        },
      });
      assert.equal(res.status, 200);
      const data = JSON.parse(res.body);
      assert.equal(data.ok, true);
      assert.equal(data.days, 7);
      assert.ok(['stable', 'attention', 'critical'].includes(data.summary.status));
      assert.ok(Array.isArray(data.events));
      assert.ok(Array.isArray(data.minidumps));
    } finally {
      await new Promise((resolve) => srv.server.close(resolve));
    }
  });

  it('evaluates multi-key Game DVR persistence across AppCaptureEnabled, GameDVR_Enabled, and AllowGameDVR policy', async () => {
    const gameDvr = CURATED_TWEAKS.find((t) => t.id === 'game-dvr');
    assert.ok(gameDvr);
    assert.equal(gameDvr.valueName, 'AppCaptureEnabled');
    assert.equal(gameDvr.companionValues?.length, 2);

    // If AppCaptureEnabled=0 but GameDVR_Enabled was reset to 1, NOT optimized
    const halfReset = evaluateTweakRegistryState(
      gameDvr,
      { exists: true, value: 0, kind: 'DWord' },
      new Map([
        ['game-dvr::c0', { exists: true, value: 1, kind: 'DWord' }],
        ['game-dvr::c1', { exists: false, value: null, kind: null }],
      ]),
      { isAdmin: false }
    );
    assert.equal(halfReset.isOptimized, false);

    // Both HKCU keys = 0 is optimized for Standard User (HKLM policy companion not enforced without Admin)
    const hkcuBothZero = evaluateTweakRegistryState(
      gameDvr,
      { exists: true, value: 0, kind: 'DWord' },
      new Map([
        ['game-dvr::c0', { exists: true, value: 0, kind: 'DWord' }],
        ['game-dvr::c1', { exists: false, value: null, kind: null }],
      ]),
      { isAdmin: false }
    );
    assert.equal(hkcuBothZero.isOptimized, true);

    // When running elevated, HKLM AllowGameDVR=0 is also enforced to prevent Windows 11 resets
    const adminNeedsPolicy = evaluateTweakRegistryState(
      gameDvr,
      { exists: true, value: 0, kind: 'DWord' },
      new Map([
        ['game-dvr::c0', { exists: true, value: 0, kind: 'DWord' }],
        ['game-dvr::c1', { exists: false, value: null, kind: null }],
      ]),
      { isAdmin: true }
    );
    assert.equal(adminNeedsPolicy.isOptimized, false);

    const adminAllZero = evaluateTweakRegistryState(
      gameDvr,
      { exists: true, value: 0, kind: 'DWord' },
      new Map([
        ['game-dvr::c0', { exists: true, value: 0, kind: 'DWord' }],
        ['game-dvr::c1', { exists: true, value: 0, kind: 'DWord' }],
      ]),
      { isAdmin: true }
    );
    assert.equal(adminAllZero.isOptimized, true);

    // Security: rollback path strictly rejects non-allowlisted companion registry paths
    const badRollback = await applyTweak('game-dvr', 'default', {
      skipAudit: true,
      explicitValue: 1,
      explicitKind: 'DWord',
      explicitCompanions: [
        {
          registryPath: 'HKCU:\\Software\\Evil\\Injected',
          valueName: 'Backdoor',
          exists: true,
          value: 1,
          kind: 'DWord',
        },
      ],
    });
    assert.equal(badRollback.ok, false);
    assert.match(badRollback.error, /not allowlisted/i);
  });

  it('swarm audit regressions: reliability >100 summary & Ntfs, updater fail-closed, report CGNAT/path/host redaction, MDCoreSvc, bare shell hosts & corrupt profile quarantine', async () => {
    // 1. Reliability summary counts & status evaluate full event list before 100-row cap
    const manyAppCrashes = Array.from({ length: 100 }, (_, i) => ({
      recordId: 1000 + i,
      logName: 'Application',
      eventId: 1000,
      provider: 'Application Error',
      timestamp: new Date(Date.UTC(2026, 11, 20, 12, 0, i)).toISOString(),
      properties: ['noisy.exe', '1.0', '0', 'mod.dll', '1.0', '0', 'c0000005'],
      message: 'crash',
    }));
    const overflowSnap = normalizeReliabilitySnapshot(
      [
        ...manyAppCrashes,
        {
          recordId: 500,
          logName: 'System',
          eventId: 41,
          provider: 'Microsoft-Windows-Kernel-Power',
          timestamp: '2026-12-18T10:00:00Z',
          properties: ['0'],
          message: 'Kernel-Power reboot',
        },
        {
          recordId: 501,
          logName: 'System',
          eventId: 51,
          provider: 'Microsoft-Windows-Ntfs',
          timestamp: '2026-12-18T09:00:00Z',
          properties: ['\\Device\\HarddiskVolume3'],
          message: 'Paging error',
        },
      ],
      { days: 7, minidumps: [] }
    );
    assert.equal(overflowSnap.summary.status, 'critical');
    assert.equal(overflowSnap.summary.totalEvents, 102);
    assert.equal(overflowSnap.summary.bsodPowerCount, 1);
    assert.equal(overflowSnap.summary.driverHardwareCount, 1);
    assert.equal(overflowSnap.events.length, 100);

    // 2. Updater fails closed when currentLauncherSig inspection returns non-Valid / non-NotSigned
    for (const badCur of ['UnknownError', 'NotTrusted', 'HashMismatch']) {
      const blocked = evaluateAuthenticodePolicy(
        { status: 'NotSigned', signerSubject: null },
        { currentLauncherSig: { status: badCur, statusMessage: 'inspection failed' } }
      );
      assert.equal(blocked.ok, false, `Expected fail-closed for currentLauncherSig=${badCur}`);
      assert.match(blocked.error, /prevent silent signature downgrade/i);
    }

    // 3. Report privacy redaction covers CGNAT/Tailscale DNS, forward-slash paths, audit host/IP, and USB serials
    assert.equal(
      redactPaths('C:/Users/alice/AppData/Local/Temp/x'),
      'C:/Users/<USER>/AppData/Local/Temp/<FOLDER>'
    );
    const cleanReport = sanitizeHealthReport(
      {
        system: { hostname: 'GAMING-RIG-42', appVersion: '1.2.0' },
        network: {
          adapters: [
            {
              name: 'Tailscale',
              status: 'Up',
              ipv4: '100.64.1.2',
              dnsServers: ['100.100.100.100', '::ffff:192.168.1.1', '1.1.1.1'],
            },
          ],
        },
        drivers: {
          problems: [{ deviceName: 'USB Cam', deviceId: 'USB\\VID_1234&PID_5678\\SN999999999' }],
        },
        audit: {
          recentEntries: [
            {
              category: 'drivers',
              action: 'backup-drivers',
              summary: 'Failed on GAMING-RIG-42 (192.168.1.42): C:/Users/alice/foo',
            },
          ],
        },
      },
      { redactPrivacy: true }
    );
    assert.deepEqual(cleanReport.network.adapters[0].dnsServers, [
      '[REDACTED-LAN-DNS]',
      '[REDACTED-LAN-DNS]',
      '1.1.1.1',
    ]);
    assert.equal(cleanReport.drivers.problems[0].deviceId, 'USB\\VID_1234&PID_5678\\[REDACTED-INSTANCE]');
    assert.equal(
      cleanReport.audit.recentSummaries[0],
      'Failed on [REDACTED-HOST] ([REDACTED-IP]): C:/Users/<USER>/<FOLDER>'
    );

    // 4. Defender Core Service (MDCoreSvc) protected even if company metadata is null
    assert.equal(
      isProtectedWindowsService({
        name: 'MDCoreSvc',
        pathName: '"C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\4.18.0\\MpDefenderCoreService.exe"',
        company: null,
      }),
      true
    );

    // 5. Bare extension-less shell hosts classified as shell hosts (medium impact)
    for (const cmd of [
      'cmd /c echo hi',
      'powershell -WindowStyle Hidden -File C:\\Scripts\\run.ps1',
      'wscript C:\\temp\\run.vbs',
      'rundll32 shell32.dll,Control_RunDLL',
    ]) {
      const parsed = extractStartupExecutablePath(cmd);
      assert.equal(parsed.isShellHost, true, `Expected isShellHost=true for "${cmd}"`);
    }

    // 6. Corrupt custom-profiles.json is quarantined and saveCustomProfile fails closed (never silent wipe)
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-corrupt-prof-'));
    const prevDataDir = process.env.DGC_RIGPULSE_DATA_DIR;
    process.env.DGC_RIGPULSE_DATA_DIR = tmpDir;
    try {
      await fs.writeFile(path.join(tmpDir, 'custom-profiles.json'), '{ "profiles": [ truncated', 'utf8');
      const saveAttempt = await saveCustomProfile({
        title: 'Fresh Profile',
        tweakIds: ['game-mode'],
      });
      assert.equal(saveAttempt.ok, false);
      assert.match(saveAttempt.error, /corrupted and backed up/i);
      const files = await fs.readdir(tmpDir);
      assert.ok(files.some((f) => f.startsWith('custom-profiles.json.corrupt.')));
    } finally {
      if (prevDataDir === undefined) delete process.env.DGC_RIGPULSE_DATA_DIR;
      else process.env.DGC_RIGPULSE_DATA_DIR = prevDataDir;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('normalizes Active Ports & Sockets scope, states, service hints, system flags, and pre-cap summaries', () => {
    assert.equal(normalizeTcpState(2), 'Listen');
    assert.equal(normalizeTcpState(5), 'Established');
    assert.equal(normalizeTcpState('TimeWait'), 'TimeWait');

    assert.equal(isWildcardIp('0.0.0.0'), true);
    assert.equal(isWildcardIp('::'), true);
    assert.equal(isWildcardIp('::ffff:0.0.0.0'), true);
    assert.equal(isLoopbackIp('127.0.0.1'), true);
    assert.equal(isLoopbackIp('::1'), true);
    assert.equal(isLoopbackIp('::ffff:127.0.0.42'), true);
    assert.equal(isPrivateOrLocalIp('100.64.10.2'), true);
    assert.equal(isPrivateOrLocalIp('fe80::1234%14'), true);
    assert.equal(isPrivateOrLocalIp('1.1.1.1'), false);

    assert.equal(
      classifySocketScope({ protocol: 'TCP', state: 'Listen', localAddress: '0.0.0.0', remoteAddress: null }),
      'wildcard'
    );
    assert.equal(
      classifySocketScope({ protocol: 'TCP', state: 'Listen', localAddress: '127.0.0.1', remoteAddress: null }),
      'loopback'
    );
    assert.equal(
      classifySocketScope({ protocol: 'TCP', state: 'Established', localAddress: '192.168.1.5', remoteAddress: '140.82.121.4' }),
      'external'
    );
    assert.equal(
      classifySocketScope({ protocol: 'TCP', state: 'Established', localAddress: '192.168.1.5', remoteAddress: '192.168.1.1' }),
      'lan'
    );
    assert.equal(getPortServiceHint(4780, null, 'Listen'), 'RigPulse');
    assert.equal(getPortServiceHint(54321, 443, 'Established'), 'HTTPS');

    const snapshot = normalizeActiveSocketsSnapshot(
      [
        { localAddress: '127.0.0.1', localPort: 4780, remoteAddress: '0.0.0.0', remotePort: 0, state: 2, pid: 1200 },
        { localAddress: '0.0.0.0', localPort: 445, remoteAddress: '0.0.0.0', remotePort: 0, state: 'Listen', pid: 4 },
        { localAddress: '192.168.1.10', localPort: 51000, remoteAddress: '140.82.121.4', remotePort: 443, state: 5, pid: 2200 },
        // Duplicate entry must be deduplicated
        { localAddress: '192.168.1.10', localPort: 51000, remoteAddress: '140.82.121.4', remotePort: 443, state: 'Established', pid: 2200 },
      ],
      [
        { localAddress: '0.0.0.0', localPort: 5353, pid: 800 },
      ],
      [
        { pid: 1200, name: 'node', path: 'C:\\Program Files\\nodejs\\node.exe', company: 'Node.js Foundation' },
        { pid: 2200, name: 'chrome', path: 'C:\\Program Files\\Google\\Chrome\\chrome.exe', company: 'Google LLC' },
        { pid: 800, name: 'svchost', path: 'C:\\Windows\\System32\\svchost.exe', company: 'Microsoft Corporation' },
      ]
    );

    assert.equal(snapshot.truncated, false);
    assert.equal(snapshot.summary.totalSockets, 4);
    assert.equal(snapshot.summary.listeningCount, 2);
    assert.equal(snapshot.summary.establishedCount, 1);
    assert.equal(snapshot.summary.udpCount, 1);
    assert.equal(snapshot.summary.externalCount, 1);
    assert.equal(snapshot.summary.wildcardListeningCount, 2);
    assert.equal(snapshot.summary.wildcardTcpListeningCount, 1);
    assert.equal(snapshot.summary.uniqueProcesses, 4);

    // Wildcard listening TCP socket sorts first
    assert.equal(snapshot.sockets[0].localPort, 445);
    assert.equal(snapshot.sockets[0].processName, 'System');
    assert.equal(snapshot.sockets[0].isSystemProcess, true);
    assert.equal(snapshot.sockets[0].serviceHint, 'SMB');

    const rigPulseSock = snapshot.sockets.find((s) => s.localPort === 4780);
    assert.ok(rigPulseSock);
    assert.equal(rigPulseSock.scope, 'loopback');
    assert.equal(rigPulseSock.isSystemProcess, false);
    assert.equal(rigPulseSock.serviceHint, 'RigPulse');

    const extSock = snapshot.sockets.find((s) => s.remoteAddress === '140.82.121.4');
    assert.ok(extSock);
    assert.equal(extSock.scope, 'external');
    assert.equal(extSock.company, 'Google LLC');

    // Summary counts must be computed BEFORE the 400-row display cap
    const manyTcp = Array.from({ length: 420 }, (_, i) => ({
      localAddress: '127.0.0.1',
      localPort: 10000 + i,
      remoteAddress: '0.0.0.0',
      remotePort: 0,
      state: 'Listen',
      pid: 1200,
    }));
    const capped = normalizeActiveSocketsSnapshot(manyTcp, [], []);
    assert.equal(capped.truncated, true);
    assert.equal(capped.sockets.length, 400);
    assert.equal(capped.summary.totalSockets, 420);
    assert.equal(capped.summary.listeningCount, 420);
  });

  it('validates local storage paths strictly and analyzes directory trees safely without following junctions', async () => {
    // Path validation
    assert.equal(validateLocalStoragePath('c:').ok, true);
    assert.equal(validateLocalStoragePath('c:').path, 'C:\\');
    assert.equal(validateLocalStoragePath('c:\\Users\\demo\\').path, 'C:\\Users\\demo');
    assert.equal(getParentStoragePath('C:\\'), null);
    assert.equal(getParentStoragePath('C:\\Users\\demo'), 'C:\\Users');

    for (const badPath of [
      '',
      '\\\\server\\share\\folder',
      '\\\\.\\PhysicalDrive0',
      '\\??\\C:\\Windows',
      '\\\\?\\UNC\\server\\share',
      '\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\',
      'C:\\Users\\*\\Downloads',
      'relative\\folder',
      'C:\\Users\\bad\x00path',
    ]) {
      assert.equal(validateLocalStoragePath(badPath).ok, false, `Expected reject for "${badPath}"`);
    }

    // Real bounded directory analysis on an isolated temp tree
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-storage-test-'));
    try {
      const bigDir = path.join(tmpRoot, 'BigFolder');
      const smallDir = path.join(tmpRoot, 'SmallFolder');
      await fs.mkdir(path.join(bigDir, 'Nested'), { recursive: true });
      await fs.mkdir(smallDir, { recursive: true });

      await fs.writeFile(path.join(bigDir, 'Nested', 'archive.bin'), Buffer.alloc(64 * 1024, 1));
      await fs.writeFile(path.join(bigDir, 'notes.txt'), Buffer.alloc(4 * 1024, 2));
      await fs.writeFile(path.join(smallDir, 'tiny.log'), Buffer.alloc(1024, 3));
      await fs.writeFile(path.join(tmpRoot, 'root-item.dat'), Buffer.alloc(16 * 1024, 4));

      // Create a directory junction pointing back to BigFolder — analyzer MUST skip it (no double-count)
      try {
        await fs.symlink(bigDir, path.join(tmpRoot, 'LoopJunction'), 'junction');
      } catch {
        // Ignore if environment disallows junction creation
      }

      const res = await analyzeStoragePath(tmpRoot);
      assert.equal(res.ok, true);
      assert.equal(res.totalBytes, (64 + 4 + 1 + 16) * 1024);
      assert.equal(res.directFilesBytes, 16 * 1024);
      assert.equal(res.truncated, false);
      assert.equal(res.children[0].name, 'BigFolder');
      assert.equal(res.children[0].bytes, 68 * 1024);
      assert.equal(res.children[0].kind, 'directory');
      assert.equal(res.children[1].name, 'root-item.dat');
      assert.equal(res.children[1].bytes, 16 * 1024);
      assert.equal(res.children[1].kind, 'file');
      assert.equal(res.largestFiles[0].name, 'archive.bin');
      assert.equal(res.largestFiles[0].bytes, 64 * 1024);

      // Verify entry-limit truncation works cleanly
      const capped = await analyzeStoragePath(tmpRoot, { maxEntries: 3 });
      assert.equal(capped.ok, true);
      assert.equal(capped.truncated, true);
      assert.equal(capped.truncatedReason, 'entry-limit');

      // Non-existent path returns 404
      const missing = await analyzeStoragePath(path.join(tmpRoot, 'DoesNotExist'));
      assert.equal(missing.ok, false);
      assert.equal(missing.status, 404);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('enforces auth and input validation on sockets and storage explorer API routes', async () => {
    const { server, sessionToken } = createRigPulseServer({ strictAuth: true });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
      const unauthSockets = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/diagnostics/sockets',
      });
      assert.equal(unauthSockets.status, 401);

      const unauthStorage = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/storage/overview',
      });
      assert.equal(unauthStorage.status, 401);

      const badAnalyze = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: `/api/storage/analyze?path=${encodeURIComponent('\\\\server\\share')}`,
        headers: { 'X-RigPulse-Token': sessionToken },
      });
      assert.equal(badAnalyze.status, 400);
      assert.equal(JSON.parse(badAnalyze.body).ok, false);

      const badOpen = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/storage/open-explorer',
        headers: {
          'X-RigPulse-Token': sessionToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ path: '\\\\.\\PhysicalDrive0' }),
      });
      assert.equal(badOpen.status, 400);
      assert.equal(JSON.parse(badOpen.body).ok, false);

      const storageOverviewRes = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/storage/overview',
        headers: { 'X-RigPulse-Token': sessionToken },
      });
      assert.equal(storageOverviewRes.status, 200);
      const overviewPayload = JSON.parse(storageOverviewRes.body);
      assert.equal(overviewPayload.ok, true);
      assert.ok(Array.isArray(overviewPayload.drives));
      assert.ok(Array.isArray(overviewPayload.shortcuts));

      const socketsRes = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/diagnostics/sockets',
        headers: { 'X-RigPulse-Token': sessionToken },
      });
      assert.equal(socketsRes.status, 200);
      const socketsPayload = JSON.parse(socketsRes.body);
      assert.equal(socketsPayload.ok, true);
      assert.ok(Array.isArray(socketsPayload.sockets));
      assert.equal(typeof socketsPayload.summary.totalSockets, 'number');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('builds plain-English PC Security Checkup scorecard across protected, attention, off, and third-party AV states', () => {
    // 1. All protected scenario (100%)
    const fullProtected = buildSecurityCheckup(
      {
        defender: {
          antivirusEnabled: true,
          realTimeProtectionEnabled: true,
          isTamperProtected: true,
          signatureAgeDays: 0,
          quickScanAgeDays: 1,
        },
        firewall: [
          { name: 'Domain', enabled: true },
          { name: 'Private', enabled: 1 },
          { name: 'Public', enabled: 'True' },
        ],
        bitlocker: { driveLetter: 'C:', protectionStatus: 1, conversionStatus: 1, shellCode: 1 },
        hardwareSecurity: {
          secureBoot: true,
          tpmReady: true,
          tpmSpecVersion: '2.0, 0, 1.59',
          memoryIntegrity: true,
        },
        uac: { enableLua: 1, consentPromptBehaviorAdmin: 5 },
        remoteAccess: { fDenyTSConnections: 1, smb1Enabled: false },
        windows: { lastFixesAt: new Date().toISOString() },
      },
      { isAdmin: true }
    );
    assert.equal(fullProtected.ok, true);
    assert.equal(fullProtected.summary.scorePct, 100);
    assert.equal(fullProtected.summary.overallStatus, 'protected');
    assert.equal(fullProtected.summary.protectedCount, 7);
    assert.equal(fullProtected.summary.offCount, 0);

    // 2. Third-party AV active does NOT raise false Defender off alarm + UINT32_MAX scan age sanitized
    const thirdPartyAv = buildSecurityCheckup({
      defender: {
        antivirusEnabled: false,
        realTimeProtectionEnabled: false,
        signatureAgeDays: 4294967295,
        quickScanAgeDays: 4294967295,
      },
      avProducts: [
        { displayName: 'Windows Defender', productState: 393472 },
        { displayName: 'Bitdefender Antivirus', productState: 397568 },
      ],
      firewall: [{ name: 'Private', enabled: true }],
      bitlocker: { driveLetter: 'C:', shellCode: 2 },
      hardwareSecurity: { secureBoot: true, tpmReady: true, memoryIntegrity: false },
      uac: { enableLua: 1, consentPromptBehaviorAdmin: 0 },
      remoteAccess: { fDenyTSConnections: 0, smb1Enabled: false },
    });
    const avCheck = thirdPartyAv.checks.find((c) => c.id === 'antivirus');
    assert.equal(avCheck?.status, 'protected');
    assert.match(avCheck?.headline || '', /Bitdefender Antivirus/);
    assert.equal(avCheck?.meta?.signatureAgeDays, null);
    assert.equal(thirdPartyAv.checks.find((c) => c.id === 'encryption')?.status, 'attention');
    assert.equal(thirdPartyAv.checks.find((c) => c.id === 'uac')?.status, 'attention');
    assert.equal(thirdPartyAv.checks.find((c) => c.id === 'remote-access')?.status, 'attention');

    // 3. Turned-off Firewall, UAC disabled, and SMBv1 enabled trigger 'off' status
    const risky = buildSecurityCheckup({
      defender: { antivirusEnabled: false, realTimeProtectionEnabled: false },
      firewall: [
        { name: 'Private', enabled: false },
        { name: 'Public', enabled: false },
      ],
      uac: { enableLua: 0, consentPromptBehaviorAdmin: 0 },
      remoteAccess: { fDenyTSConnections: 1, smb1Enabled: true },
    });
    assert.equal(risky.summary.overallStatus, 'off');
    assert.equal(risky.checks.find((c) => c.id === 'antivirus')?.status, 'off');
    assert.equal(risky.checks.find((c) => c.id === 'firewall')?.status, 'off');
    assert.equal(risky.checks.find((c) => c.id === 'uac')?.status, 'off');
    assert.equal(risky.checks.find((c) => c.id === 'remote-access')?.status, 'off');

    // 4. SecurityCenter2 productState bitmask decoding
    assert.deepEqual(decodeAvProductState(397568), { enabled: true, upToDate: true });
    assert.deepEqual(decodeAvProductState(393216), { enabled: false, upToDate: true });
    assert.deepEqual(decodeAvProductState(397584), { enabled: true, upToDate: false });
  });

  it('classifies Windows Defender exclusions accurately and strips non-Admin N/A sentinels', () => {
    assert.equal(classifyDefenderExclusion('path', 'C:\\').risk, 'high');
    assert.equal(classifyDefenderExclusion('path', 'C:\\Users\\Alice\\Downloads').risk, 'high');
    assert.equal(classifyDefenderExclusion('path', 'C:\\Users\\Alice\\AppData\\Local\\Temp').risk, 'high');
    assert.equal(classifyDefenderExclusion('path', 'C:\\Dev\\MyTrustedRepo').risk, 'review');
    assert.equal(classifyDefenderExclusion('extension', '.exe').risk, 'high');
    assert.equal(classifyDefenderExclusion('extension', 'ps1').risk, 'high');
    assert.equal(classifyDefenderExclusion('extension', '.log').risk, 'review');
    assert.equal(classifyDefenderExclusion('process', 'powershell.exe').risk, 'high');
    assert.equal(classifyDefenderExclusion('process', 'C:\\Windows\\System32\\cmd.exe').risk, 'high');
    assert.equal(classifyDefenderExclusion('process', 'my-custom-tool.exe').risk, 'review');
    assert.equal(classifyDefenderExclusion('ip', '0.0.0.0').risk, 'high');
    assert.equal(classifyDefenderExclusion('ip', '192.168.1.50').risk, 'review');

    // Non-admin Defender sentinel must NEVER surface as a fake exclusion
    const nonAdmin = normalizeDefenderExclusions(
      {
        paths: ['N/A: Must be an administrator to view exclusions'],
        extensions: ['N/A: Must be an administrator to view exclusions'],
      },
      { isAdmin: false }
    );
    assert.equal(nonAdmin.requiresAdmin, true);
    assert.equal(nonAdmin.exclusions.length, 0);

    // Deduplication and High-Risk-first sorting
    const adminList = normalizeDefenderExclusions(
      {
        paths: ['C:\\Projects\\Game', 'C:\\Users\\Alice\\Downloads', 'c:\\projects\\game'],
        processes: ['powershell.exe'],
      },
      { isAdmin: true }
    );
    assert.equal(adminList.requiresAdmin, false);
    assert.equal(adminList.summary.totalCount, 3);
    assert.equal(adminList.summary.highRiskCount, 2);
    assert.equal(adminList.summary.reviewCount, 1);
    assert.equal(adminList.exclusions[0].risk, 'high');
    assert.equal(adminList.exclusions[2].risk, 'review');
  });

  it('parses Windows FILETIME privacy logs cleanly and detects active-now vs historical apps', () => {
    const fixedNowMs = Date.UTC(2026, 11, 21, 0, 0, 0);
    // 2026-12-20T23:55:00.000Z in Windows FILETIME ticks
    const fiveMinAgoFt = (BigInt(fixedNowMs - 5 * 60 * 1000) * 10000n + 116444736000000000n).toString();
    const oneHourAgoFt = (BigInt(fixedNowMs - 60 * 60 * 1000) * 10000n + 116444736000000000n).toString();
    const oldCrashFt = (BigInt(fixedNowMs - 40 * 24 * 60 * 60 * 1000) * 10000n + 116444736000000000n).toString();

    assert.equal(filetimeToIso(fiveMinAgoFt, fixedNowMs), '2026-12-20T23:55:00.000Z');
    assert.equal(filetimeToIso('0', fixedNowMs), null);
    assert.equal(filetimeToIso('not-a-number', fixedNowMs), null);

    const desktopFormatted = formatPrivacyAppName(
      'C:#Program Files (x86)#Microsoft#Edge#Application#msedge.exe',
      { isPackaged: false }
    );
    assert.equal(desktopFormatted.appName, 'Microsoft Edge');
    assert.equal(desktopFormatted.executablePath, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');

    const storeFormatted = formatPrivacyAppName('Microsoft.WindowsCamera_8wekyb3d8bbwe', {
      isPackaged: true,
    });
    assert.equal(storeFormatted.appName, 'Windows Camera');

    const log = normalizePrivacyLog(
      {
        runningProcesses: ['Discord'],
        capabilities: {
          webcam: {
            userMaster: 'Allow',
            apps: [
              {
                rawName: 'C:#Users#Alice#AppData#Local#OldCrash#crashed.exe',
                isPackaged: false,
                lastUsedStart: oldCrashFt,
                lastUsedStop: '0',
              },
            ],
          },
          microphone: {
            userMaster: 'Allow',
            apps: [
              {
                rawName: 'C:#Users#Alice#AppData#Local#Discord#Discord.exe',
                isPackaged: false,
                lastUsedStart: fiveMinAgoFt,
                lastUsedStop: '0',
              },
              {
                rawName: 'Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe',
                isPackaged: true,
                permission: 'Allow',
                lastUsedStart: oneHourAgoFt,
                lastUsedStop: oneHourAgoFt,
              },
            ],
          },
          location: {
            userMaster: 'Deny',
            apps: [],
          },
        },
      },
      { nowMs: fixedNowMs }
    );

    assert.equal(log.capabilities.location.accessState, 'blocked');
    assert.equal(log.capabilities.microphone.accessState, 'allowed');
    assert.equal(log.summary.activeNowTotal, 1);
    assert.equal(log.entries[0].appName, 'Discord');
    assert.equal(log.entries[0].isActiveNow, true);
    // Stale 40-day-old crashed process with stop=0 and not running must NOT show as Active Now
    const crashed = log.entries.find((e) => e.appName === 'crashed');
    assert.equal(crashed?.isActiveNow, false);
  });

  it('enforces auth and strict allowlist validation on security API routes', async () => {
    const { server, sessionToken } = createRigPulseServer({ strictAuth: true });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
      // Unauthenticated requests must be rejected
      const unauthCheckup = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/security/checkup',
      });
      assert.equal(unauthCheckup.status, 401);

      const unauthPrivacy = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/security/privacy',
      });
      assert.equal(unauthPrivacy.status, 401);

      // Arbitrary URIs / executables must be rejected by openSecuritySetting allowlist
      const badSettingDirect = await openSecuritySetting('cmd.exe /c calc');
      assert.equal(badSettingDirect.ok, false);
      assert.equal(badSettingDirect.status, 400);
      assert.ok(Object.keys(ALLOWED_SECURITY_SETTINGS).includes('virus-protection'));

      const badSettingHttp = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/security/open-setting',
        headers: {
          'X-RigPulse-Token': sessionToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ settingId: 'https://evil.example' }),
      });
      assert.equal(badSettingHttp.status, 400);

      // Invalid exclusion removal payload must be rejected
      const badExclusion = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/security/exclusions/remove',
        headers: {
          'X-RigPulse-Token': sessionToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ type: 'invalid-type', value: 'C:\\' }),
      });
      assert.equal(badExclusion.status, 400);

      // Authenticated GET checkup & privacy succeed cleanly
      const checkupRes = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/security/checkup',
        headers: { 'X-RigPulse-Token': sessionToken },
      });
      assert.equal(checkupRes.status, 200);
      const checkupPayload = JSON.parse(checkupRes.body);
      assert.equal(checkupPayload.ok, true);
      assert.equal(checkupPayload.checks.length, 7);
      const updates = checkupPayload.checks.find(({ id }) => id === 'security-updates');
      assert.notEqual(updates.status, 'unknown', 'Windows says when it got its last security fixes');

      const privacyRes = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/security/privacy',
        headers: { 'X-RigPulse-Token': sessionToken },
      });
      assert.equal(privacyRes.status, 200);
      const privacyPayload = JSON.parse(privacyRes.body);
      assert.equal(privacyPayload.ok, true);
      assert.ok(privacyPayload.capabilities.camera);
      assert.ok(privacyPayload.capabilities.microphone);
      assert.ok(privacyPayload.capabilities.location);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('security reliability regressions: admin read failure, unknown checks, 3p firewall, privacy & revertAll guard', async () => {
    // 1. Admin Get-MpPreference failure must fail cleanly (never fake green "0 exclusions")
    const adminFail = normalizeDefenderExclusions(
      { accessDenied: true, error: 'Defender service stopped', paths: [], extensions: [], processes: [], ips: [] },
      { isAdmin: true }
    );
    assert.equal(adminFail.ok, false);
    assert.match(adminFail.error, /Defender service stopped/i);

    // 2. Downloads / Temp subpaths classified High Risk
    assert.equal(classifyDefenderExclusion('path', 'C:\\Users\\Alice\\Downloads\\evil.exe').risk, 'high');
    assert.equal(classifyDefenderExclusion('path', '%TEMP%\\dropper').risk, 'high');

    // 3. Unknown check mixed with protected must NOT say overall protected / ALL CLEAR
    const partialUnknown = buildSecurityCheckup({
      defender: {},
      avProducts: [],
      firewall: [{ name: 'Private', enabled: true }],
      bitlocker: { driveLetter: 'C:', protectionStatus: 1 },
      hardwareSecurity: { secureBoot: true, tpmReady: true, memoryIntegrity: true },
      uac: { enableLua: 1, consentPromptBehaviorAdmin: 5 },
      remoteAccess: { fDenyTSConnections: 1, smb1Enabled: false },
      windows: { lastFixesAt: new Date().toISOString() },
    });
    assert.equal(partialUnknown.summary.unknownCount, 1);
    assert.equal(partialUnknown.summary.overallStatus, 'attention');
    assert.match(partialUnknown.summary.verdict, /could not be verified/i);

    // 4. Third-party Firewall recognized cleanly without false red alarm
    const thirdPartyFw = buildSecurityCheckup({
      defender: { antivirusEnabled: true, realTimeProtectionEnabled: true, isTamperProtected: true, signatureAgeDays: 0 },
      firewallProducts: [{ displayName: 'Bitdefender Firewall', productState: 266240 }],
      firewall: [
        { name: 'Domain', enabled: false },
        { name: 'Private', enabled: false },
        { name: 'Public', enabled: false },
      ],
      bitlocker: { driveLetter: 'C:', protectionStatus: 1 },
      hardwareSecurity: { secureBoot: true, tpmReady: true, memoryIntegrity: true },
      uac: { enableLua: 1, consentPromptBehaviorAdmin: 5 },
      remoteAccess: { fDenyTSConnections: 1, smb1Enabled: false },
    });
    const fwCheck = thirdPartyFw.checks.find((c) => c.id === 'firewall');
    assert.equal(fwCheck?.status, 'protected');
    assert.match(fwCheck?.headline || '', /Bitdefender Firewall/i);

    // 5. Standard-user tpmReady=null with Secure Boot + Memory Integrity does not falsely downgrade
    const stdHw = buildSecurityCheckup(
      {
        defender: { antivirusEnabled: true, realTimeProtectionEnabled: true, isTamperProtected: true, signatureAgeDays: 0 },
        firewall: [{ name: 'Private', enabled: true }],
        bitlocker: { driveLetter: 'C:', protectionStatus: 1 },
        hardwareSecurity: { secureBoot: true, tpmReady: null, memoryIntegrity: true },
        uac: { enableLua: 1, consentPromptBehaviorAdmin: null },
        remoteAccess: { fDenyTSConnections: 1, smb1Enabled: null },
      },
      { isAdmin: false }
    );
    assert.equal(stdHw.checks.find((c) => c.id === 'hardware-security')?.status, 'protected');
    assert.equal(stdHw.checks.find((c) => c.id === 'uac')?.status, 'attention');
    assert.match(stdHw.checks.find((c) => c.id === 'remote-access')?.headline || '', /SMBv1 status unavailable/i);

    // 6. SMBv1 enabled points to optional-features, and windows-update is allowlisted
    const smb1On = buildSecurityCheckup({
      remoteAccess: { fDenyTSConnections: 1, smb1Enabled: true },
    });
    assert.equal(smb1On.checks.find((c) => c.id === 'remote-access')?.settingId, 'optional-features');
    assert.ok(Object.keys(ALLOWED_SECURITY_SETTINGS).includes('windows-update'));
    assert.ok(Object.keys(ALLOWED_SECURITY_SETTINGS).includes('optional-features'));

    // 7. Closed desktop app <12h ago must NOT show Active Now; stopFt < startFt uses startFt; desktopMaster Deny tracked; >250 sets truncated
    const fixedNow = Date.UTC(2026, 11, 21, 12, 0, 0);
    const twoHrsAgoFt = (BigInt(fixedNow - 2 * 60 * 60 * 1000) * 10000n + 116444736000000000n).toString();
    const twoDaysAgoFt = (BigInt(fixedNow - 48 * 60 * 60 * 1000) * 10000n + 116444736000000000n).toString();
    const manyApps = Array.from({ length: 255 }, (_, i) => ({
      rawName: `C:#Apps#Tool${i}.exe`,
      isPackaged: false,
      lastUsedStart: twoDaysAgoFt,
      lastUsedStop: twoDaysAgoFt,
    }));
    const privLog = normalizePrivacyLog(
      {
        runningProcesses: ['explorer'],
        capabilities: {
          webcam: {
            userMaster: 'Allow',
            desktopMaster: 'Deny',
            apps: [
              {
                rawName: 'C:#Users#Alice#Zoom#Zoom.exe',
                isPackaged: false,
                lastUsedStart: twoHrsAgoFt,
                lastUsedStop: '0',
              },
              {
                rawName: 'C:#Program Files#obs#obs64.exe',
                isPackaged: false,
                lastUsedStart: twoHrsAgoFt,
                lastUsedStop: twoDaysAgoFt,
              },
            ],
          },
          microphone: { userMaster: 'Allow', apps: manyApps },
          location: { userMaster: 'Deny', apps: [] },
        },
      },
      { nowMs: fixedNow }
    );
    assert.equal(privLog.capabilities.camera.desktopAccessState, 'blocked');
    assert.equal(privLog.truncated, true);
    assert.equal(privLog.entries.length, 250);
    const zoom = privLog.entries.find((e) => e.appName === 'Zoom');
    assert.equal(zoom?.isActiveNow, false);
    const obs = privLog.entries.find((e) => e.appName === 'OBS Studio');
    assert.equal(obs?.lastUsedAt, filetimeToIso(twoHrsAgoFt, fixedNow));

    // 8. Bulk Revert All filter must skip remove-defender-exclusion so bulk undo never re-opens malware exclusions
    const filteredBulk = selectBulkRevertibleAuditEntries([
      {
        id: 'aud_sec_1',
        category: 'security',
        action: 'remove-defender-exclusion',
        reversible: true,
        status: 'applied',
      },
      {
        id: 'aud_tweak_1',
        category: 'tweak',
        action: 'apply-tweak',
        reversible: true,
        status: 'applied',
      },
      {
        id: 'aud_tweak_done',
        category: 'tweak',
        action: 'apply-tweak',
        reversible: true,
        status: 'reverted',
      },
    ]);
    assert.equal(filteredBulk.revertible.length, 1);
    assert.equal(filteredBulk.revertible[0].id, 'aud_tweak_1');
    assert.equal(filteredBulk.skippedSecurityEntries.length, 1);
    assert.equal(filteredBulk.skippedSecurityEntries[0].id, 'aud_sec_1');

    // 9. Stale crashed desktop app (>12h old, stop=0) must NOT report Active Now even if executable is running again
    const thirtyDaysAgoFt = (BigInt(fixedNow - 30 * 24 * 60 * 60 * 1000) * 10000n + 116444736000000000n).toString();
    const staleRunningLog = normalizePrivacyLog(
      {
        runningProcesses: ['chrome', 'discord'],
        capabilities: {
          webcam: {
            userMaster: 'Allow',
            apps: [
              {
                rawName: 'C:#Program Files#Google#Chrome#Application#chrome.exe',
                isPackaged: false,
                lastUsedStart: thirtyDaysAgoFt,
                lastUsedStop: '0',
              },
              {
                rawName: 'C:#Users#Alice#AppData#Local#Discord#Discord.exe',
                isPackaged: false,
                lastUsedStart: twoHrsAgoFt,
                lastUsedStop: '0',
              },
            ],
          },
          microphone: { userMaster: 'Allow', apps: [] },
          location: { userMaster: 'Deny', apps: [] },
        },
      },
      { nowMs: fixedNow }
    );
    assert.equal(staleRunningLog.entries.find((e) => e.appName === 'Google Chrome')?.isActiveNow, false);
    assert.equal(staleRunningLog.entries.find((e) => e.appName === 'Discord')?.isActiveNow, true);
    assert.equal(staleRunningLog.summary.activeNowTotal, 1);

    // 10. System Health Report includes PC Security Summary and redacts user paths / IPs in exclusions
    const secReport = sanitizeHealthReport(
      {
        system: { appVersion: '1.3.0', generatedAt: '2026-12-21T09:00:00.000Z', hostname: 'WORKSTATION-9' },
        security: {
          checkup: {
            scorePct: 87,
            overallStatus: 'attention',
            verdict: 'Mostly protected — 1 security setting is worth a quick look.',
            protectedCount: 5,
            attentionCount: 1,
            offCount: 0,
            unknownCount: 0,
            checks: [
              { id: 'antivirus', title: 'Antivirus & Real-Time Shield', status: 'protected', headline: 'Windows Defender real-time shield is active' },
            ],
          },
          exclusions: {
            requiresAdmin: false,
            totalCount: 2,
            highRiskCount: 2,
            reviewCount: 0,
            highRiskItems: [
              { type: 'path', value: 'C:\\Users\\Alice\\Downloads' },
              { type: 'ip', value: 'fe80::1' },
            ],
          },
        },
      },
      { redactPrivacy: true }
    );
    assert.equal(secReport.security?.exclusions?.highRiskItems[0]?.value, 'C:\\Users\\<USER>\\Downloads');
    assert.equal(secReport.security?.exclusions?.highRiskItems[1]?.value, '[REDACTED-IP]');
    const secMd = formatHealthReportMarkdown(secReport);
    assert.match(secMd, /## PC Security Summary/);
    assert.match(secMd, /Security Score:\*\* 87%/);
    assert.ok(secMd.includes('C:\\Users\\<USER>\\Downloads'));
    assert.ok(!secMd.includes('Alice'));
    assert.ok(!secMd.includes('fe80::1'));
  });

  it('Security Phase 2: Authenticode parser, Defender Threat History, Firewall App Rules protection & API routes', async () => {
    // 1. Authenticode X.500 CN parser & status normalizer
    assert.equal(
      parseAuthenticodeSignerName('CN="Google LLC", O="Google LLC", L=Mountain View, C=US'),
      'Google LLC'
    );
    assert.equal(
      parseAuthenticodeSignerName('O="Acme, Inc.", CN="Acme, Corp", C=US'),
      'Acme, Corp'
    );
    assert.equal(
      parseAuthenticodeSignerName('OID.2.5.4.3=Valve Corporation, C=US'),
      'Valve Corporation'
    );
    assert.deepEqual(
      normalizeAuthenticodeStatus('Valid', 'CN=Microsoft Corporation, O=Microsoft Corporation'),
      { signatureStatus: 'verified', signerName: 'Microsoft Corporation' }
    );
    assert.deepEqual(normalizeAuthenticodeStatus('NotSigned', 'CN=Ignored'), {
      signatureStatus: 'unsigned',
      signerName: null,
    });
    assert.deepEqual(normalizeAuthenticodeStatus('HashMismatch', 'CN=Tampered Co'), {
      signatureStatus: 'invalid',
      signerName: 'Tampered Co',
    });
    assert.deepEqual(normalizeAuthenticodeStatus('NotSupportedFileFormat', null), {
      signatureStatus: 'unknown',
      signerName: null,
    });

    // Startup enrichment propagates Authenticode verification cleanly
    const enrichedSigned = enrichStartupItem({
      id: 'HKCU::Discord',
      scope: 'HKCU',
      name: 'Discord',
      command: '"C:\\Users\\Alice\\AppData\\Local\\Discord\\Update.exe"',
      enabled: true,
      requiresAdmin: false,
      targetExists: true,
      signatureStatus: 'Valid',
      signerSubject: 'CN="Discord Inc.", O="Discord Inc.", C=US',
    });
    assert.equal(enrichedSigned.signatureStatus, 'verified');
    assert.equal(enrichedSigned.signerName, 'Discord Inc.');

    // 2. Defender Threat History normalization
    const threatSnap = normalizeThreatHistory({
      defenderAvailable: true,
      status: {
        antivirusEnabled: true,
        realTimeProtectionEnabled: true,
        signatureVersion: '1.467.103.0',
        signatureAgeDays: 0,
        signatureLastUpdated: '/Date(1797817092000)/',
        quickScanEndTime: '2026-12-20T12:00:00.000Z',
        quickScanAgeDays: 1,
        fullScanAgeDays: 4294967295,
      },
      threats: [
        { threatId: '100', threatName: 'Trojan:Win32/Sample', severityId: 5, isActive: false },
        { threatId: '200', threatName: 'PUA:Win32/ActiveTest', severityId: 2, isActive: true },
      ],
      detections: [
        {
          detectionId: '{det-1}',
          threatId: '100',
          cleaningActionId: 3,
          actionSuccess: true,
          initialDetectionTime: '2026-12-20T10:00:00.000Z',
          remediationTime: '2026-12-20T10:00:05.000Z',
          resources: ['file:_C:\\Users\\Alice\\Downloads\\bad.exe', 'CmdLine:_powershell -enc ' + 'A'.repeat(300)],
        },
        {
          detectionId: '{det-2}',
          threatId: '200',
          cleaningActionId: 2,
          actionSuccess: false,
          initialDetectionTime: '2026-12-19T10:00:00.000Z',
          resources: ['process:_C:\\Temp\\pua.exe'],
        },
      ],
    });
    assert.equal(threatSnap.defenderAvailable, true);
    assert.equal(threatSnap.status.fullScanAgeDays, null);
    assert.equal(threatSnap.summary.totalDetections, 2);
    assert.equal(threatSnap.summary.activeCount, 1);
    assert.equal(threatSnap.detections[0].isActive, true);
    assert.equal(threatSnap.detections[0].actionLabel, 'Needs Attention');
    assert.equal(threatSnap.detections[1].actionLabel, 'Removed');
    assert.equal(threatSnap.detections[1].severity, 'severe');
    assert.equal(threatSnap.detections[1].resources[0].kind, 'File');
    assert.ok(threatSnap.detections[1].resources[1].target.length <= 180);

    // 3. Windows Firewall App Rules protection & normalization
    assert.equal(isProtectedFirewallRule({ program: 'System', name: 'AnyRule' }), true);
    assert.equal(
      isProtectedFirewallRule({
        program: '%SystemRoot%\\system32\\svchost.exe',
        resolvedPath: 'C:\\Windows\\System32\\svchost.exe',
        name: 'Custom',
      }),
      true
    );
    assert.equal(
      isProtectedFirewallRule({
        program: 'C:\\Program Files\\Custom\\app.exe',
        resolvedPath: 'C:\\Program Files\\Custom\\app.exe',
        group: '@FirewallAPI.dll,-28502',
        name: 'CoreGroupRule',
      }),
      true
    );
    assert.equal(
      isProtectedFirewallRule({
        program: 'C:\\Program Files\\Game\\game.exe',
        resolvedPath: 'C:\\Program Files\\Game\\game.exe',
        name: 'MyGame-In-TCP',
      }),
      false
    );

    const fwSnap = normalizeFirewallAppRules(
      [
        {
          name: 'CoreNet-ICMP',
          displayName: 'Core Networking',
          group: '@FirewallAPI.dll,-25000',
          enabled: true,
          profile: 'Any',
          program: 'System',
        },
        {
          name: 'OldGame-In',
          displayName: 'Old Game',
          enabled: true,
          profile: 'Private',
          program: 'C:\\Games\\OldGame\\old.exe',
          resolvedPath: 'C:\\Games\\OldGame\\old.exe',
          targetExists: false,
          protocol: 'TCP',
          localPort: 'Any',
        },
        {
          name: 'NodeDev-In',
          displayName: 'Node.js Server',
          enabled: true,
          profile: 'Private, Public',
          program: 'C:\\Program Files\\nodejs\\node.exe',
          resolvedPath: 'C:\\Program Files\\nodejs\\node.exe',
          targetExists: true,
          publisher: 'OpenJS Foundation',
          protocol: 'TCP',
          localPort: '3000',
        },
        {
          name: 'BlockedApp-In',
          displayName: 'Blocked Helper',
          enabled: false,
          profile: 'Public',
          program: 'C:\\Apps\\helper.exe',
          resolvedPath: 'C:\\Apps\\helper.exe',
          targetExists: true,
        },
      ],
      { isAdmin: true }
    );
    assert.equal(fwSnap.summary.userRules, 3);
    assert.equal(fwSnap.summary.systemRules, 1);
    assert.equal(fwSnap.summary.publicUserRules, 1);
    assert.equal(fwSnap.summary.orphanedUserRules, 1);
    assert.equal(fwSnap.rules[0].isSystemRule, false);
    assert.equal(fwSnap.rules[fwSnap.rules.length - 1].isSystemRule, true);
    assert.equal(fwSnap.rules.find((r) => r.name === 'CoreNet-ICMP')?.canToggle, false);
    assert.equal(fwSnap.rules.find((r) => r.name === 'OldGame-In')?.isOrphaned, true);
    assert.equal(fwSnap.rules.find((r) => r.name === 'NodeDev-In')?.allowsPublic, true);

    // 4. Bulk Revert All skips toggle-firewall-rule alongside remove-defender-exclusion
    const bulkFiltered = selectBulkRevertibleAuditEntries([
      { id: 'fw1', category: 'security', action: 'toggle-firewall-rule', reversible: true, status: 'applied' },
      { id: 'ex1', category: 'security', action: 'remove-defender-exclusion', reversible: true, status: 'applied' },
      { id: 'tw1', category: 'tweak', action: 'apply-tweak', reversible: true, status: 'applied' },
    ]);
    assert.equal(bulkFiltered.skippedSecurityEntries.length, 2);
    assert.equal(bulkFiltered.revertible.length, 1);

    // 5. Invalid Defender action strictly rejected
    const badDefAction = await startDefenderAction('full-format');
    assert.equal(badDefAction.ok, false);
    assert.equal(badDefAction.status, 400);

    // 6. Authenticated HTTP routes & input validation for Security Phase 2
    const { server, sessionToken } = createRigPulseServer({ strictAuth: true });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const unauthThreats = await rawHttpRequest({ port, method: 'GET', reqPath: '/api/security/threats' });
      assert.equal(unauthThreats.status, 401);

      const unauthFw = await rawHttpRequest({ port, method: 'GET', reqPath: '/api/security/firewall-rules' });
      assert.equal(unauthFw.status, 401);

      const badActionHttp = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/security/defender/action',
        headers: { 'X-RigPulse-Token': sessionToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'evil-cmd' }),
      });
      assert.equal(badActionHttp.status, 400);

      const badFwToggle = await rawHttpRequest({
        port,
        method: 'POST',
        reqPath: '/api/security/firewall-rules/toggle',
        headers: { 'X-RigPulse-Token': sessionToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '', enabled: 'yes' }),
      });
      assert.equal(badFwToggle.status, 400);

      const statusHttp = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/security/defender/scan-status',
        headers: { 'X-RigPulse-Token': sessionToken },
      });
      assert.equal(statusHttp.status, 200);
      assert.equal(JSON.parse(statusHttp.body).ok, true);

      const threatsHttp = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/security/threats',
        headers: { 'X-RigPulse-Token': sessionToken },
      });
      assert.equal(threatsHttp.status, 200);
      assert.equal(JSON.parse(threatsHttp.body).ok, true);

      const fwHttp = await rawHttpRequest({
        port,
        method: 'GET',
        reqPath: '/api/security/firewall-rules',
        headers: { 'X-RigPulse-Token': sessionToken },
      });
      assert.equal(fwHttp.status, 200);
      const fwPayload = JSON.parse(fwHttp.body);
      assert.equal(fwPayload.ok, true);
      assert.ok(Array.isArray(fwPayload.rules));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('DGC_RigPulse only claims what it has checked', () => {
  it('reports Quick Scan results the way Microsoft documents the MpCmdRun exit codes', () => {
    const quickScan = (exitCode, extra = {}) =>
      describeDefenderActionResult({ actionId: 'quick-scan', exitCode, ...extra });

    // Code 2 = not removed, action needed, or the scan failed. It must never sound like good news.
    const codeTwo = quickScan(2, { detectionsDuringScan: 0 });
    assert.equal(codeTwo.outcome, 'needs-attention');
    assert.match(codeTwo.summary, /needs your attention/);
    assert.match(codeTwo.summary, /Open Windows Security/);
    assert.doesNotMatch(codeTwo.summary, /handled|no threats/i);

    // Code 0 = nothing found, or found and removed. Only the threat history can tell which.
    assert.deepEqual(quickScan(0, { detectionsDuringScan: 0 }), {
      outcome: 'clean',
      summary: 'Quick Scan finished. No threats found.',
    });
    assert.match(quickScan(0, { detectionsDuringScan: 1 }).summary, /caught 1 threat and/);
    assert.match(quickScan(0, { detectionsDuringScan: 3 }).summary, /caught 3 threats and/);
    const historyUnreadable = quickScan(0);
    assert.equal(historyUnreadable.outcome, 'clean');
    assert.match(historyUnreadable.summary, /could not read the threat history/);
    assert.doesNotMatch(historyUnreadable.summary, /no threats/i);

    assert.equal(quickScan(5, { lastOutputLine: 'Access denied.' }).outcome, 'error');
    assert.match(quickScan(5, { lastOutputLine: 'Access denied.' }).summary, /Access denied\./);
    assert.match(quickScan(null).summary, /exited with code unknown/);

    // For a definition update, code 2 is simply a failed update.
    assert.deepEqual(describeDefenderActionResult({ actionId: 'update-definitions', exitCode: 0 }), {
      outcome: 'clean',
      summary: 'Virus definitions are up to date.',
    });
    assert.equal(
      describeDefenderActionResult({ actionId: 'update-definitions', exitCode: 2 }).outcome,
      'error'
    );
  });

  it('tells "waiting for activation" and "can\'t be encrypted" apart from "encrypting"', () => {
    const encryption = (bitlocker) =>
      buildSecurityCheckup({ bitlocker: { driveLetter: 'C:', ...bitlocker } }).checks.find(
        (check) => check.id === 'encryption'
      );

    assert.match(encryption({ shellCode: 3 }).headline, /currently encrypting/);
    assert.match(encryption({ conversionStatus: 2 }).headline, /currently encrypting/);

    const waiting = encryption({ protectionStatus: 0, conversionStatus: 1, shellCode: 8 });
    assert.equal(waiting.status, 'attention');
    assert.match(waiting.headline, /waiting to activate/);
    assert.match(waiting.explanation, /Microsoft account/);

    const notEncryptable = encryption({ protectionStatus: 0, conversionStatus: 0, shellCode: 7 });
    assert.equal(notEncryptable.status, 'attention');
    assert.match(notEncryptable.headline, /can't encrypt C:/);
    assert.doesNotMatch(notEncryptable.explanation, /Microsoft account/);
  });

  it('keeps a failed pending-restart check separate from "no restart needed"', () => {
    const unknown = {
      rebootPending: null,
      cbsPending: null,
      windowsUpdatePending: null,
      pendingFileRenames: null,
    };
    assert.deepEqual(normalizePendingReboot({ ok: false, data: null }), unknown);
    assert.deepEqual(normalizePendingReboot({ ok: true, data: null }), unknown);

    const updateWaiting = {
      rebootPending: true,
      cbsPending: false,
      windowsUpdatePending: true,
      pendingFileRenames: false,
    };
    assert.deepEqual(normalizePendingReboot({ ok: true, data: updateWaiting }), updateWaiting);

    const reportLine = (pendingReboot) =>
      formatHealthReportMarkdown(sanitizeHealthReport({ integrity: { pendingReboot } }))
        .split('\n')
        .find((line) => line.includes('Pending Windows Reboot'));
    assert.match(reportLine(unknown), /Could not check$/);
    assert.match(reportLine(updateWaiting), /Yes$/);
    assert.match(reportLine({ ...updateWaiting, rebootPending: false }), /No$/);
  });

  it('does not spawn child processes when AbortSignal is already aborted', async () => {
    const { runExe, runPowerShell } = await import('../lib/ps.mjs');
    const ac = new AbortController();
    ac.abort();
    const exeRes = await runExe(process.execPath, ['-e', 'console.log("RAN")'], {
      signal: ac.signal,
      timeoutMs: 5000,
    });
    assert.equal(exeRes.ok, false);
    assert.equal(exeRes.stopped, true);
    assert.equal(exeRes.stdout, '');

    const psRes = await runPowerShell('Write-Output "RAN"', {
      signal: ac.signal,
      timeoutMs: 5000,
    });
    assert.equal(psRes.ok, false);
    assert.equal(psRes.stopped, true);
    assert.equal(psRes.stdout, '');
  });

  it('uses no undefined names in any server or script file', async () => {
    const { default: ts } = await import('typescript');
    const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const files = ['server', 'scripts'].flatMap((folder) =>
      ts.sys.readDirectory(path.join(projectRoot, folder), ['.mjs'])
    );
    assert.ok(files.some((file) => file.endsWith('updater.mjs')));

    const program = ts.createProgram(files, {
      allowJs: true,
      checkJs: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      lib: ['lib.esnext.d.ts'],
      typeRoots: [path.join(projectRoot, 'node_modules/@types')],
      types: ['node'],
    });
    // "Cannot find name", the same with a suggestion, and "No value exists in scope for the shorthand property".
    const undefinedNameCodes = new Set([2304, 2552, 18004]);
    const problems = files.flatMap((file) =>
      program
        .getSemanticDiagnostics(program.getSourceFile(file))
        .filter((diagnostic) => undefinedNameCodes.has(diagnostic.code))
        .map((diagnostic) => {
          const { line } = ts.getLineAndCharacterOfPosition(diagnostic.file, diagnostic.start);
          const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
          return `${path.relative(projectRoot, file)}:${line + 1} ${message}`;
        })
    );
    assert.deepEqual(problems, []);
  });
});
