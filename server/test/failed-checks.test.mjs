import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// A check that fails must never look like good news. The app's real code runs here, but `win` answers in
// place of PowerShell and winget. The last tests use the real PowerShell, with one Windows command broken.
const win = { isAdmin: true, answer: null, winget: null, brokenCommand: null };
globalThis.fakeWindows = win;
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/server/lib/ps.mjs')) return nextLoad(url, context);
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        import { runPowerShellJson as realPowerShellJson } from '${url}?real';
        export * from '${url}?real';
        const win = globalThis.fakeWindows;
        export const runExe = async () => win.winget;
        export const runPowerShellJson = async (script, options) =>
          win.brokenCommand
            ? realPowerShellJson(win.brokenCommand + '\\n' + script, options)
            : { ok: true, data: win.answer, error: null };
        export const checkIsAdmin = async () => win.isAdmin;
        export const checkIsAdminStrict = async () => win.isAdmin;
      `,
    };
  },
});

const { getNetworkDiagnostics, getReliabilityDiagnostics } = await import('../lib/diagnostics.mjs');
const { getDefenderExclusions, getDefenderThreatHistory } = await import('../lib/security.mjs');
const { getDriverInventory, scanWingetUpgrades } = await import('../lib/drivers.mjs');
const { isVirtualizationEnabled } = await import('../lib/hardware.mjs');
const { setAccountContextForTests } = await import('../lib/account-context.mjs');
const { formatHealthReportMarkdown, sanitizeHealthReport } = await import('../lib/report.mjs');
const { runPowerShellJson } = await import('../lib/ps.mjs?real');
setAccountContextForTests({ status: 'same' });

describe('A failed check is never shown as good news', () => {
  it('Crash History says which logs it could not read', async () => {
    const crash = {
      recordId: 1,
      logName: 'Application',
      eventId: 1000,
      provider: 'Application Error',
      timestamp: '2026-12-20T10:00:00.000Z',
      properties: ['game.exe', '1.0', '', 'game.dll', '1.0', '', 'c0000005'],
      message: '',
    };
    const check = (data) => {
      win.answer = { events: [], unreadable: [], minidumps: [], minidumpsReadable: true, ...data };
      return getReliabilityDiagnostics({ days: 7 });
    };

    const readable = await check({});
    assert.equal(readable.summary.status, 'stable');
    assert.match(readable.summary.verdict, /^No crashes/);

    const partly = await check({ unreadable: ['bsod-power'], minidumpsReadable: false });
    assert.equal(partly.summary.status, 'unknown');
    assert.deepEqual(partly.unreadable, ['bsod-power']);
    assert.equal(partly.minidumpsReadable, false);
    assert.match(partly.summary.verdict, /could not read .*blue screens/);

    const partlyWithCrash = await check({ events: [crash], unreadable: ['bsod-power', 'driver-hw', 'driver-hw'] });
    assert.equal(partlyWithCrash.summary.status, 'attention');
    assert.deepEqual(partlyWithCrash.unreadable, ['bsod-power', 'driver-hw']);
    assert.match(partlyWithCrash.summary.verdict, /1 app crash.*There may be more/);

    const nothing = await check({ unreadable: ['bsod-power', 'driver-hw', 'app-crash'] });
    assert.equal(nothing.ok, false);
    assert.match(nothing.error, /could not read the Windows crash logs/);
  });

  it('Threat History only calls a threat handled when Windows says it is', async () => {
    const cases = [
      // ThreatStatusID, CleaningActionID, ActionSuccess, IsActive, outcome, label
      [2, 1, true, false, 'handled', 'Cleaned'],
      [3, 2, true, false, 'handled', 'Quarantined'],
      [4, 3, true, false, 'handled', 'Removed'],
      [6, 10, true, false, 'handled', 'Blocked'],
      [0, 2, true, false, 'handled', 'Quarantined'],
      [5, 6, true, true, 'allowed', 'Allowed'],
      [7, 9, true, false, 'allowed', 'Restored'],
      [0, 9, true, false, 'ignored', 'No Action Taken'],
      [1, 9, false, false, 'ignored', 'No Action Taken'],
      [0, 8, true, false, 'unknown', 'Result Unknown'],
      [42, 2, true, false, 'unknown', 'Result Unknown'],
      [1, 9, true, true, 'attention', 'Needs Attention'], // the first half minute after Windows catches a file
      [1, 2, true, false, 'attention', 'Needs Attention'],
      [3, 2, false, false, 'attention', 'Needs Attention'],
      [3, 2, true, true, 'attention', 'Needs Attention'],
      [103, 2, true, false, 'attention', 'Needs Attention'],
    ];
    win.answer = {
      defenderAvailable: true,
      historyReadable: true,
      status: {},
      threats: cases.map(([, , , isActive], i) => ({ threatId: `${i}`, threatName: `Threat ${i}`, isActive })),
      detections: cases.map(([statusId, cleaningActionId, actionSuccess], i) => ({
        detectionId: `${i}`,
        threatId: `${i}`,
        statusId,
        cleaningActionId,
        actionSuccess,
        initialDetectionTime: `2026-12-01T10:00:${10 + i}.000Z`,
      })),
    };
    const history = await getDefenderThreatHistory();
    assert.deepEqual(
      history.detections
        .toSorted((a, b) => a.id - b.id)
        .map(({ outcome, actionLabel, actionNote }) => [outcome, actionLabel, Boolean(actionNote)]),
      cases.map(([, , , , outcome, label]) => [outcome, label, outcome !== 'handled'])
    );
    assert.deepEqual(history.summary, {
      totalDetections: 16,
      activeCount: 5,
      allowedCount: 2,
      ignoredCount: 2,
      unknownCount: 2,
      handledCount: 5,
    });
    // What may still be on the PC comes first.
    assert.deepEqual(
      history.detections.map(({ outcome }) => outcome === 'attention' || outcome === 'handled' ? outcome : 'other'),
      [...Array(5).fill('attention'), ...Array(6).fill('other'), ...Array(5).fill('handled')]
    );

    win.answer = { defenderAvailable: true, historyReadable: false, status: {}, threats: [], detections: [] };
    assert.equal((await getDefenderThreatHistory()).historyReadable, false);
  });

  it('Antivirus Exclusions tells a hidden list and switched-off protection from "no exclusions"', async () => {
    const check = (list, realTimeProtectionEnabled = true) => {
      win.answer = { paths: list, extensions: list, processes: list, ips: list, realTimeProtectionEnabled };
      return getDefenderExclusions();
    };

    for (const [answer, expected] of [
      [true, true],
      [false, false],
      [null, null],
    ]) {
      const none = await check([], answer);
      assert.equal(none.summary.totalCount, 0);
      assert.equal(none.hiddenByPolicy, false);
      assert.equal(none.realTimeEnabled, expected);
    }

    for (const sentence of [
      'N/A: Administrators are not allowed to view exclusions',
      'Administratoren dürfen Ausschlüsse nicht anzeigen', // the same answer in another language
    ]) {
      const hidden = await check([sentence]);
      assert.equal(hidden.hiddenByPolicy, true);
      assert.equal(hidden.requiresAdmin, false);
      assert.deepEqual(hidden.exclusions, []);
    }

    win.answer = null;
    assert.equal((await getDefenderExclusions()).ok, false);

    win.isAdmin = false;
    const standardUser = await getDefenderExclusions();
    win.isAdmin = true;
    assert.equal(standardUser.requiresAdmin, true);
    assert.equal(standardUser.hiddenByPolicy, false);
  });

  it('App Updates only says "no updates" when winget clearly did', async () => {
    const NOTHING = 'No installed package found matching input criteria.';
    const TABLE = [
      'Name                 Id                      Version Available',
      '--------------------------------------------------------------',
    ];
    win.isAdmin = false; // an administrator's winget is first looked up in a protected folder
    const check = async (lines, exitCode = 0) => {
      win.winget = {
        ok: exitCode === 0,
        exitCode,
        stdout: ['   - ', '  ███████▒▒▒  1024 KB / 4.10 MB\r  ██████████  100%', '', ...lines].join('\r\n'),
        stderr: exitCode === 0 ? '' : 'Command failed: winget upgrade --source winget',
      };
      const res = await scanWingetUpgrades();
      assert.equal(res.wingetAvailable, true);
      return res;
    };
    const isNone = async (...args) => {
      const res = await check(...args);
      assert.equal(res.ok, true, res.error);
      assert.deepEqual(res.upgrades, []);
    };
    const isError = async (pattern, ...args) => {
      const res = await check(...args);
      assert.equal(res.ok, false);
      assert.match(res.error, pattern);
    };

    await isNone([NOTHING]);
    await isNone(['Es wurde kein installiertes Paket gefunden, das den Eingabekriterien entspricht.'], 0x8a150014);
    await isNone([NOTHING, '3 package(s) have version numbers that cannot be determined. Use --include-unknown to see all results.']);

    await isError(/no clear answer/, []);
    // What winget answers without a connection (including decimal HTTP / WinInet status codes).
    await isError(/no clear answer.*Failed in attempting/, ['Failed in attempting to update the source: winget', NOTHING], 0x8a150014);
    await isError(/no clear answer.*HTTP 503/, ['Failed when searching source: winget (HTTP 503)', NOTHING], 0x8a15002b);
    await isError(/no clear answer.*12007/, ['WinInet error 12007 while contacting CDN', NOTHING], 0x8a15002b);
    await isError(/no clear answer.*0x8a15000f/, ['0x8a15000f : Data required by the source is missing'], 0x8a15000f);
    await isError(/no clear answer/, [NOTHING], 0x8a15000f);
    await isError(/found updates/, ['Naam Iets', '--------------------', '7-Zip 7zip.7zip']);
    await isError(/found updates/, [...TABLE, 'A very long app      Some.Very.Long.Package… 1.0     2.0', '1 upgrades available.']);

    const mixed = await check([
      ...TABLE,
      'A very long app      Some.Very.Long.Package… 1.0     2.0',
      '7-Zip                7zip.7zip               24.07   24.09',
      '2 upgrades available.',
    ]);
    assert.deepEqual(mixed.upgrades.map(({ id }) => id), ['7zip.7zip']);
    assert.equal(mixed.unreadableCount, 1);

    win.isAdmin = true;
    win.answer = { appsFolder: 'C:\\Program Files\\WindowsApps', installed: true, folder: 'C:\\Elsewhere' };
    const notStarted = await scanWingetUpgrades();
    assert.equal(notStarted.ok, false);
    assert.match(notStarted.error, /^RigPulse could not start winget/);
  });

  it('Drivers names every faulty device, and says when Windows would not list them', async () => {
    const check = async (problems) => {
      win.answer = { drivers: [], problems };
      return getDriverInventory();
    };

    const faulty = await check([
      { deviceName: 'USB Camera', deviceId: 'USB\\VID_1&PID_2\\3', errorCode: 43, status: 'Error' },
      { deviceName: null, deviceId: 'PCI\\VEN_1&DEV_2\\3', errorCode: 28, status: 'Error' },
      { deviceName: 'Odd Device', deviceId: 'ROOT\\ODD\\0000', errorCode: 999, status: 'Error' },
    ]);
    assert.equal(faulty.summary.errors, 3);
    assert.deepEqual(
      faulty.problems.map(({ deviceName, meaning }) => [deviceName, meaning]),
      [
        ['USB Camera', 'It reported a fault, so Windows stopped it.'],
        ['Unknown device', 'It has no driver.'],
        ['Odd Device', 'Windows reports a problem with it.'],
      ]
    );
    assert.ok(faulty.problems.every(({ nextStep }) => nextStep));

    assert.equal((await check([])).summary.errors, 0);
    const unknown = await check(null);
    assert.equal(unknown.summary.errors, null);

    const report = (drivers) => formatHealthReportMarkdown(sanitizeHealthReport({ drivers }));
    assert.match(report(faulty), /USB device .* \(Code 43\): It reported a fault/); // the report hides given names
    assert.match(report(unknown), /Errors: could not be checked/);
  });

  it('Drivers takes the date from the registry entry with the same INF file and version', async () => {
    const driver = (deviceName, infName, version) => ({ deviceName, deviceClass: 'DISPLAY', infName, version, isSigned: true });
    win.answer = {
      drivers: [
        driver('AMD Radeon RX 7900 XTX', 'oem12.inf', '32.0.23033.1002'),
        driver('AMD Radeon RX 6600', 'OEM12.INF', '32.0.21030.2001'),
        driver('Not in the registry', 'oem13.inf', '32.0.23033.1002'),
      ],
      dates: [
        { infName: 'oem12.inf', version: '32.0.21030.2001', date: '2025-08-05' },
        { infName: 'oem12.inf', version: '32.0.23033.1002', date: '2026-03-09' },
      ],
      problems: [],
    };
    const { drivers } = await getDriverInventory();
    assert.deepEqual(Object.fromEntries(drivers.map(({ deviceName, date }) => [deviceName, date])), {
      'AMD Radeon RX 7900 XTX': '2026-03-09',
      'AMD Radeon RX 6600': '2025-08-05',
      'Not in the registry': null,
    });
  });

  it('Drivers flags graphics drivers after 180 days, and network and sound drivers after two years', async () => {
    const healthAfter = async (days, deviceClass) => {
      const file = { infName: 'oem1.inf', version: '1.0' };
      const date = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
      win.answer = { drivers: [{ deviceName: 'Device', deviceClass, isSigned: true, ...file }], dates: [{ ...file, date }], problems: [] };
      return (await getDriverInventory()).drivers[0].health;
    };
    for (const [deviceClass, days] of [['DISPLAY', 180], ['NET', 730], ['MEDIA', 730]]) {
      assert.equal(await healthAfter(days, deviceClass), 'healthy');
      assert.equal(await healthAfter(days + 1, deviceClass), 'aging');
    }
  });

  it('Network Adapters tells "none" from a list that Windows did not give', async () => {
    const check = async (network) => {
      win.answer = { network, tcp: null, dnsCacheCount: null };
      const diagnostics = await getNetworkDiagnostics();
      assert.equal(diagnostics.ok, true); // the repairs stay on the screen
      assert.deepEqual(diagnostics.adapters, []);
      const report = formatHealthReportMarkdown(sanitizeHealthReport({ network: diagnostics }));
      return [diagnostics.adaptersReadable, report.includes('**Network Adapters:** Could not check')];
    };
    assert.deepEqual(await check(null), [false, true]);
    assert.deepEqual(
      await check({ cards: [], interfaces: [], addresses: [], routers: [], dnsServers: [] }),
      [true, false]
    );
  });

  it('Network Adapters shows every connection when Windows gives two adapters the same number', async () => {
    // What one of GitHub's machines answered, where RigPulse had said "No active adapters found".
    const card = (number, name, description, linkSpeed) => ({ number, name, description, status: 'Up', linkSpeed });
    const IPV4 = 2;
    const IPV6 = 23;
    win.answer = {
      network: {
        cards: [
          card(10, 'Ethernet 4', 'Microsoft Azure Network Adapter', '10 Gbps'),
          card(10, 'vEthernet (nat)', 'Hyper-V Virtual Ethernet Adapter', '10 Gbps'),
          card(14, 'Ethernet 3', 'Microsoft Hyper-V Network Adapter #3', '200 Gbps'),
        ],
        interfaces: [
          { number: 10, name: 'vEthernet (nat)', family: IPV6, dhcp: false },
          { number: 14, name: 'Ethernet 3', family: IPV6, dhcp: true },
          { number: 1, name: 'Loopback Pseudo-Interface 1', family: IPV6, dhcp: false },
          { number: 10, name: 'vEthernet (nat)', family: IPV4, dhcp: false },
          { number: 14, name: 'Ethernet 3', family: IPV4, dhcp: true },
          { number: 1, name: 'Loopback Pseudo-Interface 1', family: IPV4, dhcp: false },
        ],
        addresses: [
          { number: 1, family: IPV6, address: '::1' },
          { number: 10, family: IPV4, address: '172.20.240.1' },
          { number: 14, family: IPV4, address: '10.1.0.101' },
          { number: 1, family: IPV4, address: '127.0.0.1' },
        ],
        routers: [{ number: 14, address: '10.1.0.1' }],
        dnsServers: [
          { number: 10, addresses: [] },
          { number: 14, addresses: ['168.63.129.16'] },
        ],
      },
      tcp: null,
      dnsCacheCount: null,
    };
    const { adapters } = await getNetworkDiagnostics();
    assert.deepEqual(adapters, [
      {
        interfaceIndex: 14,
        name: 'Ethernet 3',
        description: 'Microsoft Hyper-V Network Adapter #3',
        status: 'Up',
        linkSpeed: '200 Gbps',
        ipv4: '10.1.0.101',
        ipv6: null,
        gateway: '10.1.0.1',
        dnsServers: ['168.63.129.16'],
        dhcpEnabled: true,
      },
      {
        interfaceIndex: 10,
        name: 'vEthernet (nat)',
        description: 'Hyper-V Virtual Ethernet Adapter',
        status: 'Up',
        linkSpeed: '10 Gbps',
        ipv4: '172.20.240.1',
        ipv6: null,
        gateway: null,
        dnsServers: [],
        dhcpEnabled: false,
      },
    ]);
  });

  it('Virtualization counts as on while Windows itself is using it', () => {
    const check = (virtualizationFirmwareEnabled, hypervisorPresent) =>
      isVirtualizationEnabled({ virtualizationFirmwareEnabled, hypervisorPresent });
    assert.equal(check(true, false), true);
    assert.equal(check(false, true), true);
    assert.equal(check(false, false), false);
    assert.equal(check(false, null), null);
    assert.equal(check(null, false), null);
  });
});

describe('A broken Windows command is noticed', { skip: process.platform !== 'win32' }, () => {
  // Reads this PC through the real PowerShell and changes nothing. The function gets called instead of the
  // Windows command with the same name, and passes on everything it does not break.
  const breakWhen = (command, module, parameters, condition) =>
    `function ${command} { [CmdletBinding()] param(${parameters}) if (${condition}) { throw 'Access is denied.' } ${module}\\${command} @PSBoundParameters }`;
  const withBroken = async (command, run) => {
    win.brokenCommand = command;
    try {
      return await run();
    } finally {
      win.brokenCommand = null;
    }
  };

  it('Crash History', async () => {
    const isAppLog = "$FilterXml.OuterXml -match 'Application Error'";
    const history = await withBroken(
      breakWhen('Get-WinEvent', 'Microsoft.PowerShell.Diagnostics', '[xml]$FilterXml, [int]$MaxEvents', isAppLog),
      () => getReliabilityDiagnostics({ days: 7 })
    );
    assert.deepEqual(history.unreadable, ['app-crash']); // the other logs were read, even if they are empty
  });

  it('Threat History', async () => {
    // Load the module first, or Windows puts its own command back over this one.
    const history = await withBroken(
      "Import-Module Defender; function Get-MpThreatDetection { throw 'Access is denied.' }",
      () => getDefenderThreatHistory()
    );
    assert.equal(history.historyReadable, false);
  });

  it('Device errors', async () => {
    const isDeviceList = "$ClassName -eq 'Win32_PnPEntity'";
    const inventory = await withBroken(
      breakWhen('Get-CimInstance', 'CimCmdlets', '[Parameter(Position = 0)][string]$ClassName, [string]$Filter, [string[]]$Property', isDeviceList),
      () => getDriverInventory()
    );
    assert.equal(inventory.summary.errors, null);
    assert.ok(inventory.drivers.length > 0); // the rest still works
  });

  it('Driver dates', async () => {
    // With British settings, Windows reads "3-9-2026" (9 March) as 3 September. Here, it gets every date wrong.
    const inventory = await withBroken(
      `function Get-CimInstance {
        [CmdletBinding()] param([Parameter(Position = 0)][string]$ClassName, [string]$Filter, [string[]]$Property)
        CimCmdlets\\Get-CimInstance @PSBoundParameters | Add-Member DriverDate ([DateTime]'2001-02-03') -Force -PassThru
      }`,
      () => getDriverInventory()
    );
    const registry = await runPowerShellJson(`
      $drivers = Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class' -ErrorAction SilentlyContinue |
        Get-ChildItem -ErrorAction SilentlyContinue |
        ForEach-Object { [PSCustomObject]@{ id = "$($_.GetValue('InfPath')) $($_.GetValue('DriverVersion'))"; text = $_.GetValue('DriverDate') } }
      $drivers | ConvertTo-Json -Compress
    `);
    const texts = new Map(registry.data.map(({ id, text }) => [id.toLowerCase(), text]));
    assert.ok(inventory.drivers.some(({ date }) => date));
    for (const { deviceName, infName, version, date } of inventory.drivers) {
      const [month, day, year] = texts.get(`${infName} ${version}`.toLowerCase())?.split('-') ?? [];
      assert.equal(date, year ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` : null, deviceName);
    }
  });

  it('Network Adapters', async () => {
    const withAdapters = (answer) =>
      withBroken(
        `function Get-CimInstance {
          [CmdletBinding()] param([Parameter(Position = 0)][string]$ClassName, [string]$Namespace, [string]$Filter, [string[]]$Property)
          if ($ClassName -eq 'MSFT_NetAdapter') { ${answer} }
          else { CimCmdlets\\Get-CimInstance @PSBoundParameters }
        }`,
        () => getNetworkDiagnostics()
      );

    const failed = await withAdapters("throw 'The data is invalid.'");
    assert.equal(failed.adaptersReadable, false);
    assert.ok(failed.tcp); // the rest still works

    // Every adapter shares its number with another one, which has no connection.
    const twins = await withAdapters(
      "CimCmdlets\\Get-CimInstance @PSBoundParameters | ForEach-Object { [PSCustomObject]@{ InterfaceIndex = $_.InterfaceIndex; Name = 'Twin' }; $_ }"
    );
    assert.ok(twins.adapters.length > 0);
    assert.ok(twins.adapters.every(({ name }) => name !== 'Twin'));
  });
});
