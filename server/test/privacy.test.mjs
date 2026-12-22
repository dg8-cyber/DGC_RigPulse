import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// The last test makes a whole report, but only looks at the saved history. So nothing is asked of
// Windows here, which would take 15 seconds and slow down the tests that do need an answer.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/server/lib/ps.mjs')) return nextLoad(url, context);
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        export * from '${url}?real';
        const noAnswer = async () => ({ ok: false, data: null, stdout: '', stderr: '', error: 'No answer.' });
        export { noAnswer as runExe, noAnswer as runPowerShell, noAnswer as runPowerShellJson };
        export const checkIsAdmin = async () => false;
        export const checkIsAdminStrict = checkIsAdmin;
      `,
    };
  },
});

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-privacy-'));
process.env.DGC_RIGPULSE_DATA_DIR = path.join(tmp, 'data');
process.env.DGC_RIGPULSE_ADMIN_DIR = path.join(tmp, 'admin');

const { redactAdapterNames, redactPaths, redactPowerPlan, redactProblemDevice, redactText } =
  await import('../lib/privacy.mjs');
const { formatHealthReportMarkdown, generateSystemHealthReport, sanitizeHealthReport } =
  await import('../lib/report.mjs');
const { appendAuditEntry } = await import('../lib/audit-store.mjs');

describe('Hide personal details', () => {
  after(() => fs.rm(tmp, { recursive: true, force: true }));

  it('hides names in every kind of path', () => {
    const cases = {
      'C:\\Users\\Sam Smith': 'C:\\Users\\<USER>',
      'C:\\Users\\Sam\\Downloads\\Divorce papers': 'C:\\Users\\<USER>\\Downloads\\<FOLDER>',
      'C:/Users/Sam/Documents': 'C:/Users/<USER>/Documents',
      'C:\\\\Users\\\\Sam\\\\Desktop': 'C:\\\\Users\\\\<USER>\\\\Desktop',
      'D:\\Sam Smith\\Taxes\\2024': 'D:\\<FOLDER>',
      'D:\\Sam Smith\\Downloads\\*': 'D:\\<FOLDER>\\Downloads\\*',
      'D:\\Sam\\Smith tool.exe': 'D:\\<FOLDER>\\<FILE>.exe',
      '%USERPROFILE%\\Sam Smith\\*.exe': '%USERPROFILE%\\<FOLDER>\\*.exe',
      '\\\\NAS-SMITH\\Family Photos': '\\\\<SERVER>\\<SHARE>',
      '\\\\NAS-SMITH\\Users\\Sam\\*': '\\\\<SERVER>\\<SHARE>\\<USER>\\*',
      '//nas-smith/photos/2024': '//<SERVER>/<SHARE>/<FOLDER>',
      '\\\\?\\UNC\\NAS-SMITH\\Photos': '\\\\?\\UNC\\<SERVER>\\<SHARE>',
      '\\\\?\\C:\\Users\\Sam': '\\\\?\\C:\\Users\\<USER>',
      'Copied "D:\\Sam\\a" to C:\\Users\\Sam\\b': 'Copied "D:\\<FOLDER>" to C:\\Users\\<USER>\\<FOLDER>',
      'C:\\Windows\\x.log, D:\\Sam Smith': 'C:\\Windows\\x.log, D:\\<FOLDER>',
    };
    for (const [input, expected] of Object.entries(cases)) {
      assert.equal(redactPaths(input), expected);
      assert.equal(redactPaths(expected), expected, 'a second pass changes nothing');
    }
  });

  it('keeps paths that only have names from Windows or an app, and text that is not a path', () => {
    for (const text of [
      'D:\\',
      'C:\\Users\\Public\\Documents',
      'C:\\Windows\\System32\\cmd.exe',
      'C:\\Program Files (x86)\\Steam\\steam.exe',
      '%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
      'https://example.com/downloads/setup',
      'HKLM:\\SOFTWARE\\Microsoft',
      'Drive C: is not encrypted and/or paused',
    ]) {
      assert.equal(redactPaths(text), text);
    }
  });

  it('hides network addresses and the PC name in text, but not times or versions', () => {
    assert.equal(
      redactText('2001:db8:85a3::8a2e:370:7334, fe80::1%12, ::ffff:203.0.113.9, 203.0.113.9'),
      '[REDACTED-IP], [REDACTED-IP], [REDACTED-IP], [REDACTED-IP]'
    );
    assert.equal(
      redactText('AA-BB-CC-DD-EE-FF or aa:bb:cc:dd:ee:ff on SMITH-PC', 'Smith-PC'),
      '[REDACTED-MAC] or [REDACTED-MAC] on [REDACTED-HOST]'
    );
    const plain = 'Version 10.0.26100.1 at 12:30:45 on 2026-12-22';
    assert.equal(redactText(plain), plain);
  });

  it('shows what kind of device has a problem without the name someone gave it', () => {
    const shown = (deviceName, deviceId) => {
      const device = redactProblemDevice({ deviceName, deviceId, errorCode: 10, status: 'Error' });
      assert.deepEqual([device.errorCode, device.status], [10, 'Error']);
      return [device.deviceName, device.deviceId];
    };
    assert.deepEqual(shown("Sam's AirPods", 'BTHENUM\\DEV_A1B2C3D4E5F6\\7&2F&0&A1B2C3D4E5F6'), [
      'Bluetooth device [REDACTED-NAME]',
      'BTHENUM\\DEV_[REDACTED-MAC]\\[REDACTED-INSTANCE]',
    ]);
    const service = '{0000180F-0000-1000-8000-00805F9B34FB}_DEV_VID&01000A_PID&014C_REV&0100';
    assert.deepEqual(shown("Sam's Watch", `BTHLEDEVICE\\${service}_818B4B0BACE6\\8&4C&0&0020`), [
      'Bluetooth device [REDACTED-NAME]',
      `BTHLEDEVICE\\${service}_[REDACTED-MAC]\\[REDACTED-INSTANCE]`,
    ]);
    assert.deepEqual(shown("Sam's Galaxy", 'USB\\VID_04E8&PID_6860\\R58M12ABCDE'), [
      'USB device VID_04E8&PID_6860 [REDACTED-NAME]',
      'USB\\VID_04E8&PID_6860\\[REDACTED-INSTANCE]',
    ]);
    assert.equal(shown("Sam's Printer", 'SWD\\PRINTENUM\\{1}')[0], 'Printer [REDACTED-NAME]');
    assert.equal(shown("Sam's TV", 'SWD\\DAFUPNPPROVIDER\\UUID:1')[0], 'Device [REDACTED-NAME]');
    assert.equal(shown("Sam's thing", null)[0], 'Device [REDACTED-NAME]');

    for (const [name, id] of [
      ['PCI Simple Communications Controller', 'PCI\\VEN_8086&DEV_A13A\\3&1158&0&B0'],
      ['Unknown USB Device (Device Descriptor Request Failed)', 'USB\\VID_0000&PID_0002\\5&2C&0&9'],
    ]) {
      assert.equal(shown(name, id)[0], name);
    }
  });

  it('keeps the standard names of network connections and power plans only', () => {
    for (const name of ['Ethernet 2', 'Wi-Fi', 'Local Area Connection* 1', 'vEthernet (WSL)']) {
      assert.deepEqual(redactAdapterNames({ name, description: 'Intel' }), { name, description: 'Intel' });
    }
    assert.deepEqual(redactAdapterNames({ name: "Sam's Wi-Fi", description: 'Intel AX211' }), {
      name: '[REDACTED-NAME]',
      description: 'Intel AX211',
    });
    assert.deepEqual(redactAdapterNames({ name: 'Contoso', description: 'Contoso VPN' }), {
      name: '[REDACTED-NAME]',
      description: '[REDACTED-NAME]',
    });

    const balanced = 'Ausbalanciert (381b4222-f694-41f0-9685-ff5bb260df2e)';
    const unlocked = 'Ultimate Performance (0b8c2f6e-3f0b-4c55-9d5e-2a1f7f1f0001)';
    assert.equal(redactPowerPlan(balanced), balanced);
    assert.equal(redactPowerPlan(unlocked), unlocked);
    assert.equal(redactPowerPlan("Sam's plan (0b8c2f6e-3f0b-4c55-9d5e-2a1f7f1f0002)"), 'Custom plan [REDACTED-NAME]');
    assert.equal(redactPowerPlan(null), null);
  });

  it('leaves no personal detail in the report, and changes nothing when the option is off', () => {
    const history = [
      ['security', 'remove-defender-exclusion', 'Removed Windows Defender path exclusion: D:\\Smith'],
      ['task', 'toggle-scheduled-task', 'Disabled scheduled task "Back up Smith photos" (\\)'],
      ['tweak', 'apply-tweak', 'Applied "Game Mode" (AutoGameModeEnabled: 0 -> 1)'],
    ];
    const raw = {
      system: { hostname: 'SMITH-PC' },
      hardware: { network: [{ name: 'Smith Wi-Fi', description: 'Intel AX211', mac: 'AA-BB-CC-DD-EE-FF' }] },
      optimizer: { activePowerPlan: 'Smith plan (0b8c2f6e-3f0b-4c55-9d5e-2a1f7f1f0002)' },
      network: {
        adapters: [
          {
            name: 'Smith Wi-Fi',
            description: 'Intel AX211',
            status: 'Up',
            ipv6: '2001:db8::9',
            dnsServers: ['192.168.1.1', '1.1.1.1', '203.0.113.53'],
          },
        ],
      },
      security: {
        checkup: { checks: [{ id: 'x', title: 'X', status: 'off', headline: 'SMITH-PC is at risk' }] },
        exclusions: {
          highRiskItems: [
            { type: 'path', value: '\\\\NAS-SMITH\\Smith photos\\*' },
            { type: 'path', value: 'D:\\Smith\\*' },
            { type: 'process', value: 'D:\\Smith\\*.exe' },
            { type: 'process', value: 'powershell.exe' },
            { type: 'ip', value: '2001:db8::9' },
          ],
        },
      },
      drivers: {
        summary: { total: 1 },
        problems: [{ deviceName: 'Smith phone', deviceId: 'USB\\VID_04E8&PID_6860\\SMITH1', errorCode: 28 }],
      },
      audit: {
        recentEntries: history.map(([category, action, summary]) => ({ category, action, summary })),
      },
    };
    const secrets = /smith|2001:db8|192\.168|203\.0|AA-BB/i;

    const hidden = sanitizeHealthReport(raw, { redactPrivacy: true });
    const text = formatHealthReportMarkdown(hidden);
    assert.doesNotMatch(JSON.stringify(hidden), secrets);
    assert.doesNotMatch(text, secrets);
    assert.ok(text.includes('High-risk path: `\\\\<SERVER>\\<SHARE>\\*`'));
    assert.ok(text.includes('High-risk process: `powershell.exe`'));
    assert.ok(text.includes('**Adapter (Intel AX211):** Up · DNS: [REDACTED-LAN-DNS], 1.1.1.1, [REDACTED-DNS]'));
    assert.deepEqual(hidden.audit.recentSummaries, [
      'security: remove-defender-exclusion [REDACTED-DETAILS]',
      'task: toggle-scheduled-task [REDACTED-DETAILS]',
      history[2][2],
    ]);

    const full = sanitizeHealthReport(raw, { redactPrivacy: false });
    assert.equal(full.system.hostname, 'SMITH-PC');
    assert.equal(full.optimizer.activePowerPlan, raw.optimizer.activePowerPlan);
    assert.equal(full.hardware.network[0].mac, 'AA-BB-CC-DD-EE-FF');
    assert.deepEqual(full.network.adapters[0].dnsServers, raw.network.adapters[0].dnsServers);
    assert.deepEqual(full.security.exclusions.highRiskItems, raw.security.exclusions.highRiskItems);
    assert.deepEqual(full.drivers.problems, raw.drivers.problems);
    assert.deepEqual(full.audit.recentSummaries, history.map(([, , summary]) => summary));
  });

  it('hides the names in the saved history when it makes a real report', async () => {
    await appendAuditEntry({
      category: 'safety',
      action: 'create-restore-point',
      summary: 'Created System Restore Point "Before Smith birthday" (#12)',
      reversible: false,
    });
    const hidden = await generateSystemHealthReport({ format: 'json' });
    assert.equal(hidden.redacted, true);
    assert.deepEqual(JSON.parse(hidden.content).audit.recentSummaries, [
      'safety: create-restore-point [REDACTED-DETAILS]',
    ]);
  });
});
