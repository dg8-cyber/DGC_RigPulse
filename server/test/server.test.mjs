import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';

import {
  CURATED_TWEAKS,
  evaluateTweakCompatibility,
  getTweaksStatus,
  getWindowsOsInfo,
  parsePowerCfgDuplicateGuid,
  parsePowerCfgList,
  parseWindowsBuild,
} from '../lib/optimizer.mjs';
import {
  cleanIntegrityOutput,
  decodeWindowsBuffer,
  isValidIpv4,
  parseIntegrityResult,
  summarizePingSamples,
} from '../lib/diagnostics.mjs';
import { parseWingetUpgradeOutput, buildOfficialVendorLinks } from '../lib/drivers.mjs';
import {
  computeAuditRecordHmac,
  recordProtectedRevertedId,
  resolveDataDir,
  verifyAuditEntryIntegrity,
} from '../lib/audit-store.mjs';
import { verifyNoReparseAncestors } from '../lib/cleaner.mjs';
import { cleanSmbiosValue, normalizeStorageSmart } from '../lib/hardware.mjs';
import { escapePsSingleQuoted, runPowerShell, runPowerShellJson } from '../lib/ps.mjs';
import {
  computeDiskIoRate,
  computeNetworkIoRate,
  isVirtualNetworkAdapter,
  refreshHeavyMetrics,
  stopTelemetryWorker,
} from '../lib/telemetry.mjs';
import {
  compareSemver,
  isTrustedReleaseAssetUrl,
  parseSemver,
  parseSha256Sums,
  selectReleaseAssets,
} from '../lib/updater.mjs';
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

    const newsFeed = CURATED_TWEAKS.find((t) => t.id === 'win10-news-interests');
    assert.equal(evaluateTweakCompatibility(newsFeed, 17763).supported, false);
    assert.equal(evaluateTweakCompatibility(newsFeed, 19045).supported, true);
    assert.equal(evaluateTweakCompatibility(newsFeed, 22631).supported, false);

    assert.equal(
      parsePowerCfgDuplicateGuid(
        'GUID des Energieschemas: 9c4f1d22-4a8e-4e9b-8f12-1234567890ab  (Ultimative Leistung)\r\n'
      ),
      '9c4f1d22-4a8e-4e9b-8f12-1234567890ab'
    );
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
    assert.equal(health.service, 'dgc_rigpulse');
    assert.equal(typeof health.version, 'string');
    assert.equal(typeof health.rootDir, 'string');
    assert.ok(health.rootDir.length > 0);
    assert.equal(health.port, boundPort);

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
      const sample = await refreshHeavyMetrics();
      assert.ok(Array.isArray(sample.processes));
      assert.ok(sample.processes.length > 0, 'Expected at least one running Windows process');
      assert.ok(Array.isArray(sample.disks));
      assert.ok(sample.disks.length > 0, 'Expected at least one local disk volume');
      assert.ok(sample.diskIo && typeof sample.diskIo.totalBytesPerSec === 'number');
      assert.ok(sample.networkIo && typeof sample.networkIo.totalBitsPerSec === 'number');
    } finally {
      stopTelemetryWorker();
    }
  });

  it('computes Disk I/O and Network throughput deltas accurately and safely handles resets', () => {
    const t0 = 1_000_000_000;
    const t1 = t0 + 2 * 10_000_000; // +2.0s in 100ns ticks

    const diskRate = computeDiskIoRate(
      { readBytes: 100_000_000, writeBytes: 50_000_000, activeTime100ns: 10_000_000, timestamp100ns: t0 },
      { readBytes: 140_000_000, writeBytes: 70_000_000, activeTime100ns: 18_000_000, timestamp100ns: t1 },
      '2026-12-19T13:00:00.000Z'
    );
    assert.equal(diskRate.readBytesPerSec, 20_000_000);
    assert.equal(diskRate.writeBytesPerSec, 10_000_000);
    assert.equal(diskRate.totalBytesPerSec, 30_000_000);
    assert.equal(diskRate.activePct, 40);

    // Clamps multi-disk _Total active time to 100% and never emits negatives on counter reset
    const diskReset = computeDiskIoRate(
      { readBytes: 900_000, writeBytes: 900_000, activeTime100ns: 0, timestamp100ns: t0 },
      { readBytes: 100_000, writeBytes: 100_000, activeTime100ns: 60_000_000, timestamp100ns: t1 }
    );
    assert.equal(diskReset.readBytesPerSec, 0);
    assert.equal(diskReset.writeBytesPerSec, 0);
    assert.equal(diskReset.activePct, 100);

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
    const strictSrv = createRigPulseServer({
      sessionToken: strictToken,
      strictAuth: true,
      bootstrapNonce: initNonce,
    });
    await new Promise((resolve) => strictSrv.server.listen(0, '127.0.0.1', resolve));
    const strictPort = strictSrv.server.address().port;
    try {
      const sessRes = await fetch(`http://127.0.0.1:${strictPort}/api/session`);
      assert.equal(sessRes.status, 403);

      const htmlRes = await fetch(`http://127.0.0.1:${strictPort}/`);
      const htmlText = await htmlRes.text();
      assert.equal(htmlText.includes(strictToken), false);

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
});
