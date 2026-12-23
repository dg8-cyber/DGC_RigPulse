import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildSecurityCheckup } from '../lib/security.mjs';
import { checkSecurityUpdates } from '../lib/windows-support.mjs';

const TODAY = '2026-12-23T12:00:00Z';
const HOME = 'Core';

/** What the check says about a PC that installed its last fixes `age` days before `today`. */
function check({ today = TODAY, age = 14, ...windows }) {
  const now = Date.parse(today);
  const lastFixesAt = age === null ? null : new Date(now - age * 86_400_000).toISOString();
  return checkSecurityUpdates({ edition: HOME, extended: null, lastFixesAt, ...windows }, now);
}
const windows11 = (more) => check({ build: 26200, revision: 9999, release: '25H2', ...more });
const windows10 = (more) => check({ build: 19045, revision: 6456, release: '22H2', age: 434, ...more });
const enrolled = { extended: { home: 3, work: [0, null, 0] }, revision: 7900, age: 14 };

describe('Windows Security Updates', () => {
  it('says when the last fixes were installed, and until when there are new ones', () => {
    const { status, explanation, badges } = windows11();
    assert.equal(status, 'protected');
    assert.equal(
      explanation,
      'The last ones were installed on 9 December 2026. Microsoft makes new ones for Windows 11 25H2 until 12 October 2027.'
    );
    assert.deepEqual(badges, [
      { label: 'Windows 11 25H2', tone: 'ok' },
      { label: 'Last Fixes: 14d ago', tone: 'ok' },
    ]);
  });

  it('knows that the same version ends later at work than at home', () => {
    const endsFor = (edition) => {
      const { status, explanation } = check({ build: 26100, release: '24H2', edition });
      return `${status}: ${explanation.match(/\d+ \w+ \d{4}(?=\.)/g).at(-1)}`;
    };
    assert.equal(endsFor('Core'), 'off: 13 October 2026');
    assert.equal(endsFor('CoreSingleLanguage'), 'off: 13 October 2026');
    assert.equal(endsFor('Professional'), 'off: 13 October 2026');
    assert.equal(endsFor('Enterprise'), 'protected: 12 October 2027');
    assert.equal(endsFor('Education'), 'protected: 12 October 2027');
    assert.equal(endsFor('EnterpriseS'), 'protected: 9 October 2029');
    assert.equal(endsFor('IoTEnterpriseS'), 'protected: 10 October 2034');
  });

  it('warns 60 days before the end, and still counts the last day', () => {
    assert.equal(windows11({ today: '2027-08-13T12:00:00Z' }).status, 'protected');
    const soon = windows11({ today: '2027-08-15T12:00:00Z' });
    assert.equal(soon.status, 'attention');
    assert.equal(soon.headline, 'Windows soon gets no more security fixes');
    assert.equal(soon.reason, 'Support for Windows 11 25H2 ends on 12 October 2027.');
    assert.equal(windows11({ today: '2027-10-12T20:00:00Z' }).status, 'attention');
    const ended = windows11({ today: '2027-10-13T12:00:00Z' });
    assert.equal(ended.status, 'off');
    assert.equal(ended.headline, 'Windows no longer gets security fixes');
    assert.equal(ended.reason, 'Support for Windows 11 25H2 ended on 12 October 2027.');
  });

  it('makes no claim about Windows Server and versions that it does not know', () => {
    for (const windows of [
      { build: 26100, release: '24H2', edition: 'ServerDatacenter' },
      { build: 29900, release: '28H2' },
      { build: 0, release: '' },
    ]) {
      const { status, explanation, badges } = check(windows);
      assert.equal(status, 'protected');
      assert.match(explanation, /doesn't know yet until when/);
      assert.deepEqual(badges, [{ label: 'Last Fixes: 14d ago', tone: 'ok' }]);
    }
  });

  it('warns when no fixes have come for a while', () => {
    const statusAfter = (age, edition = HOME) => windows11({ age, edition }).status;
    assert.equal(statusAfter(60), 'protected');
    assert.equal(statusAfter(61), 'attention');
    assert.equal(statusAfter(181), 'off');
    assert.equal(windows11({ age: 61 }).headline, 'Windows has had no security fixes for 61 days');
    // Two months of fixes at work may not show up as a monthly update
    assert.equal(statusAfter(100, 'Enterprise'), 'protected');
    assert.equal(statusAfter(121, 'Enterprise'), 'attention');
  });

  it('tells people with Windows 10 how to get fixes again', () => {
    const home = windows10();
    assert.equal(home.status, 'off');
    assert.match(home.explanation, /^Support for Windows 10 ended on 14 October 2025\. .*enroll in Extended Security Updates/);
    assert.ok(home.badges.some(({ label }) => label === 'Extended Updates: Off'));
    const school = windows10({ edition: 'Education' });
    assert.equal(school.status, 'off');
    assert.match(school.explanation, /ask your work or school/);
    // The sign-up closes with the last fixes
    assert.doesNotMatch(windows10({ today: '2027-10-14T12:00:00Z' }).explanation, /enroll/);
  });

  it('recognizes a Windows 10 that gets Extended Security Updates', () => {
    const home = windows10(enrolled);
    assert.equal(home.status, 'protected');
    assert.match(home.explanation, /for Windows 10 22H2 until 12 October 2027\.$/);
    assert.ok(home.badges.some(({ label }) => label === 'Extended Updates: On'));
    assert.equal(windows10({ ...enrolled, extended: { home: 5, work: [] } }).status, 'protected');
    const work = { ...enrolled, extended: { home: 1, work: [1, null, 0] }, edition: 'Enterprise' };
    assert.match(windows10(work).explanation, /until 10 October 2028\.$/);
    // New fixes prove it as well, but late ones from before the end don't
    assert.equal(windows10({ ...enrolled, extended: null }).status, 'protected');
    assert.equal(windows10({ ...enrolled, extended: null, revision: 6466 }).status, 'off');
    assert.equal(windows10({ ...enrolled, extended: null, age: 90 }).status, 'off');
    // Only 22H2 gets them
    assert.equal(windows10({ ...enrolled, build: 19044, release: '21H2' }).status, 'off');
  });

  it('warns again when the Extended Security Updates end', () => {
    const soon = windows10({ ...enrolled, today: '2027-09-20T12:00:00Z' });
    assert.equal(soon.status, 'attention');
    assert.equal(soon.reason, 'Extended support for Windows 10 ends on 12 October 2027.');
    const ended = windows10({ ...enrolled, today: '2027-10-14T12:00:00Z' });
    assert.equal(ended.status, 'off');
    assert.equal(ended.explanation, 'Extended support for Windows 10 ended on 12 October 2027. Move to Windows 11 if this PC can run it.');
  });

  it('never takes a missing answer for good news', () => {
    for (const result of [checkSecurityUpdates(null), checkSecurityUpdates({}), windows11({ age: null })]) {
      assert.equal(result.status, 'unknown');
    }
    assert.equal(check({ build: 26100, release: '24H2', age: null }).status, 'off');
  });

  it('only lists second Tuesdays, because Microsoft ends its support on those', () => {
    for (const build of [28000, 26300, 26200, 26100, 22631, 22621, 22000, 19045, 19044, 17763, 14393]) {
      for (const edition of ['Core', 'Enterprise', 'EnterpriseS', 'IoTEnterpriseS']) {
        const day = /until (\d.+)\.$/.exec(check({ build, edition, today: '2020-01-01T12:00:00Z' }).explanation)?.[1];
        if (!day) continue; // This edition doesn't exist
        const date = new Date(`${day} UTC`);
        assert.equal(date.getUTCDay(), 2, `${build} ${edition}: ${day}`);
        assert.ok(date.getUTCDate() >= 8 && date.getUTCDate() <= 14, `${build} ${edition}: ${day}`);
      }
    }
  });

  it('counts in the score of the Security Checkup', () => {
    const everythingOn = {
      defender: { antivirusEnabled: true, realTimeProtectionEnabled: true, isTamperProtected: true, signatureAgeDays: 0 },
      firewall: ['Domain', 'Private', 'Public'].map((name) => ({ name, enabled: true })),
      bitlocker: { driveLetter: 'C:', protectionStatus: 1 },
      hardwareSecurity: { secureBoot: true, tpmReady: true, memoryIntegrity: true },
      uac: { enableLua: 1, consentPromptBehaviorAdmin: 5 },
      remoteAccess: { fDenyTSConnections: 1, smb1Enabled: false },
    };
    const ended = { build: 22631, release: '23H2', edition: HOME, lastFixesAt: '2025-11-12T09:00:00Z' };
    const { checks, summary } = buildSecurityCheckup({ ...everythingOn, windows: ended });
    assert.equal(checks[0].id, 'security-updates');
    assert.deepEqual([summary.scorePct, summary.protectedCount, summary.offCount], [86, 6, 1]);
    assert.equal(summary.verdict, 'Action recommended — Windows no longer gets security fixes.');

    const remoteDesktop = { fDenyTSConnections: 0, smb1Enabled: true };
    const twoProblems = buildSecurityCheckup({ ...everythingOn, windows: ended, uac: { enableLua: 0 }, remoteAccess: remoteDesktop });
    assert.match(
      twoProblems.summary.verdict,
      /^Action recommended — Windows no longer gets security fixes, and \d important Windows defenses? (is|are) turned off\.$/
    );
  });
});
