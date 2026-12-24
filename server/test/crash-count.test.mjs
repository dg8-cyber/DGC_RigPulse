import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeReliabilitySnapshot } from '../lib/diagnostics.mjs';

// One crash can leave three entries in the Windows log: 41 and 6008 about the sudden restart, and 1001 about the
// blue screen. `at` is when Windows wrote an entry, in seconds.
const START = Date.parse('2026-12-24T13:51:00Z');
let recordId = 1000;
const write = (eventId, provider, at, properties, message) => ({
  recordId: (recordId += 1),
  logName: 'System',
  eventId,
  provider,
  timestamp: new Date(START + at * 1000).toISOString(),
  properties,
  message,
});
const restarted = (at, code = 0) =>
  write(41, 'Microsoft-Windows-Kernel-Power', at, [String(code)], 'The system has rebooted without cleanly shutting down first.');
const wasOff = (at) =>
  write(6008, 'EventLog', at, ['13:50:51', '24/12/2026'], 'The previous system shutdown at 13:50:51 on 24/12/2026 was unexpected.');
const blueScreen = (at, code) =>
  write(1001, 'Microsoft-Windows-WER-SystemErrorReporting', at, [`${code} (0x1, 0x2, 0x3, 0x4)`], `The computer has rebooted from a bugcheck.  The bugcheck was: ${code} (0x1, 0x2, 0x3, 0x4).`);
const appCrash = (at) => ({
  ...write(1000, 'Application Error', at, ['game.exe', '1.0', '', 'game.dll', '1.0', '', 'c0000005'], ''),
  logName: 'Application',
});

/** Which entries the app takes for one crash each, the newest crash first. */
function listCrashes(...entries) {
  const { summary, events } = normalizeReliabilitySnapshot(entries, { days: 7 });
  const crashes = events.filter(({ category }) => category === 'bsod-power');
  assert.equal(summary.bsodPowerCount, crashes.length);
  assert.equal(summary.totalEvents, events.length);
  return crashes.map((crash) => [crash, ...(crash.otherEntries ?? [])].map(({ eventId }) => eventId).join(' '));
}

describe('The number of crashes', () => {
  it('counts one blue screen once, and keeps everything that Windows wrote about it', () => {
    const entries = [appCrash(300), wasOff(12), blueScreen(9, '0x00000020'), restarted(0, 0x20), appCrash(-60)];
    const { summary, events } = normalizeReliabilitySnapshot(entries, { days: 7 });
    assert.equal(summary.bsodPowerCount, 1);
    assert.equal(summary.appCrashCount, 2);
    assert.equal(summary.totalEvents, 3);
    assert.match(summary.verdict, /\(1 BSOD\/unexpected reboot\)/);

    assert.deepEqual(events.map(({ eventId }) => eventId), [1000, 1001, 1000]);
    const [, crash] = events;
    assert.equal(crash.title, 'Windows BugCheck / BSOD (0x00000020)');
    assert.deepEqual(
      crash.otherEntries.map(({ eventId, details }) => [eventId, details]),
      [
        [41, 'The system has rebooted without cleanly shutting down first.'],
        [6008, 'The previous system shutdown at 13:50:51 on 24/12/2026 was unexpected.'],
      ]
    );
  });

  // What Windows Server 2025 and 2022 wrote when they were really crashed several times in a row
  it('counts crashes that follow each other quickly one by one', () => {
    // It crashed again while it was starting, before it had written everything about the first crash
    assert.deepEqual(
      listCrashes(wasOff(4), restarted(15, 0x80), wasOff(20), blueScreen(22, '0x00000080')),
      ['1001 41 6008', '6008']
    );
    // Two minutes apart, with a different entry missing each time
    assert.deepEqual(
      listCrashes(
        wasOff(4), blueScreen(7, '0xc0000420'),
        restarted(162, 0x80), wasOff(166), blueScreen(169, '0x00000080'),
        restarted(295, 0xc0000420), blueScreen(302, '0x00000080'),
        restarted(433, 0x80), wasOff(436), blueScreen(439, '0x00000080')
      ),
      ['1001 41 6008', '1001 41', '1001 41 6008', '1001 6008']
    );
    // Power that fails twice
    assert.deepEqual(listCrashes(restarted(0), wasOff(5), restarted(38), wasOff(42)), ['41 6008', '41 6008']);
  });

  it('copes with entries that are missing or late', () => {
    assert.deepEqual(listCrashes(restarted(0), wasOff(12)), ['41 6008']);
    assert.deepEqual(listCrashes(restarted(0, 0x9f), blueScreen(8, '0x0000009f')), ['1001 41']);
    for (const entry of [restarted(0), wasOff(0), blueScreen(0, '0x00000020')]) {
      assert.deepEqual(listCrashes(entry), [String(entry.eventId)]);
    }
    // Windows first had to save a crash report as large as the memory
    assert.deepEqual(listCrashes(restarted(0, 0x20), wasOff(40), blueScreen(1500, '0x00000020')), ['1001 41 6008']);
  });

  it('never puts crashes from different times together', () => {
    const day = 86_400;
    assert.deepEqual(listCrashes(restarted(0), wasOff(day)), ['6008', '41']);
    assert.deepEqual(listCrashes(wasOff(0), restarted(3 * day, 0x20), blueScreen(3 * day + 9, '0x00000020')), ['1001 41', '6008']);
  });
});
