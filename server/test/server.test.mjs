import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';

import { parsePowerCfgList } from '../lib/optimizer.mjs';
import { parseWingetUpgradeOutput, buildOfficialVendorLinks } from '../lib/drivers.mjs';
import { createRigPulseServer } from '../index.mjs';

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

  const ready = new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  after(() => {
    server.close();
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

  it('returns health and rejects invalid cleaner/winget inputs safely', async () => {
    await ready;
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.service, 'rigpulse');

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
  });
});
