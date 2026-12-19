import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';

import { parsePowerCfgList } from '../lib/optimizer.mjs';
import { parseWingetUpgradeOutput, buildOfficialVendorLinks } from '../lib/drivers.mjs';
import { resolveDataDir } from '../lib/audit-store.mjs';
import { refreshHeavyMetrics, stopTelemetryWorker } from '../lib/telemetry.mjs';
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

describe('RigPulse parsers', () => {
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
});

describe('RigPulse local API security & routes', () => {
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

  after(() => {
    server.close();
  });

  it('blocks static path traversal and sibling prefix bypasses', () => {
    const fakeDist = path.resolve('C:\\RigPulse\\dist');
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
    assert.equal(health.service, 'rigpulse');
    assert.equal(typeof health.version, 'string');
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
        assert.ok(resolved.endsWith('RigPulse') || resolved.endsWith('data'));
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
    } finally {
      stopTelemetryWorker();
    }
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
      `\uFEFF${hashA}  RigPulse-v1.1.0-win-x64-Setup.exe\r\n${hashB} *RigPulse-v1.1.0-win-x64-portable.zip\r\ninvalid line`
    );
    assert.equal(sums.get('rigpulse-v1.1.0-win-x64-setup.exe'), hashA);
    assert.equal(sums.get('rigpulse-v1.1.0-win-x64-portable.zip'), hashB);

    assert.equal(
      isTrustedReleaseAssetUrl(
        'https://github.com/dg8-cyber/RigPulse/releases/download/v1.1.0/RigPulse-v1.1.0-win-x64-Setup.exe',
        'dg8-cyber/RigPulse'
      ),
      true
    );
    assert.equal(
      isTrustedReleaseAssetUrl(
        'https://github.com/evil-org/RigPulse/releases/download/v1.1.0/RigPulse-v1.1.0-win-x64-Setup.exe',
        'dg8-cyber/RigPulse'
      ),
      false
    );
    assert.equal(
      isTrustedReleaseAssetUrl('http://github.com/dg8-cyber/RigPulse/releases/download/v1.1.0/a.exe', 'dg8-cyber/RigPulse'),
      false
    );
    assert.equal(
      isTrustedReleaseAssetUrl('https://evil.example.com/RigPulse-Setup.exe', 'dg8-cyber/RigPulse'),
      false
    );

    const selected = selectReleaseAssets(
      {
        assets: [
          {
            name: 'RigPulse-v1.1.0-win-x64-Setup.exe',
            size: 35000000,
            browser_download_url:
              'https://github.com/dg8-cyber/RigPulse/releases/download/v1.1.0/RigPulse-v1.1.0-win-x64-Setup.exe',
          },
          {
            name: 'RigPulse-v1.1.0-win-x64-portable.zip',
            size: 36000000,
            browser_download_url:
              'https://github.com/dg8-cyber/RigPulse/releases/download/v1.1.0/RigPulse-v1.1.0-win-x64-portable.zip',
          },
          {
            name: 'SHA256SUMS.txt',
            size: 200,
            browser_download_url:
              'https://github.com/dg8-cyber/RigPulse/releases/download/v1.1.0/SHA256SUMS.txt',
          },
        ],
      },
      'dg8-cyber/RigPulse'
    );
    assert.equal(selected.setupAsset?.name, 'RigPulse-v1.1.0-win-x64-Setup.exe');
    assert.equal(selected.portableAsset?.name, 'RigPulse-v1.1.0-win-x64-portable.zip');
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
});
