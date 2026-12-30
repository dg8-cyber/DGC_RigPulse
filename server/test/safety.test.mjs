// What the Safety page says, checked against the made-up PCs and against every headline the server can send.
// Run with: node --test server/test/safety.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const safetyImgDir = path.resolve(repoRoot, 'src/components/your-pc/safety-img');
const esbuild = createRequire(import.meta.url)('esbuild');

/** Bundles a TS file in memory. './rigBridge' becomes only its helpers without React, and the pictures of the scenes stay out. */
async function importTs(relPath) {
  const res = await esbuild.build({
    entryPoints: [path.resolve(repoRoot, relPath)], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent',
    define: { __APP_VERSION__: '"1.6.5"', __BUILT_DESIGNS__: 'null' },
    plugins: [{
      name: 'without-the-page',
      setup(build) {
        build.onResolve({ filter: /^\.\/rigBridge$/ }, () => ({ path: 'rig', namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ resolveDir: repoRoot, contents: "export * from './src/lib/format'; export { countInWords } from './src/lib/pcChecks';" }));
        build.onResolve({ filter: /\?raw$/ }, (a) => ({ path: path.resolve(a.resolveDir, a.path.slice(0, -4)), namespace: 'raw-text' }));
        build.onLoad({ filter: /.*/, namespace: 'raw-text' }, (a) => ({ contents: fs.readFileSync(a.path, 'utf8'), loader: 'text' }));
        build.onLoad({ filter: /your-pc[\\/](safety-)?scene\.ts$/ }, (a) => ({ loader: 'ts', contents: fs.readFileSync(a.path, 'utf8').replace(/import\.meta\.glob\([\s\S]*?\) as/g, '{} as') }));
      },
    }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(res.outputFiles[0].text).toString('base64')}`);
}

const D = await importTs('src/components/your-pc/safety-data.ts');
globalThis.window ??= { location: { search: '', hash: '' } };
const { fixtureFor } = await importTs('server/test/fixtures/safety-fixtures.ts');
const PC = { typical: fixtureFor('typical'), healthy: fixtureFor('healthy'), trouble: fixtureFor('trouble') };
const drivesOf = (pc) => pc.disks.map((d) => ({ ...d, usedPct: 50, freePct: 50, tone: 'ok' }));
const C_D = drivesOf(PC.typical), C_ONLY = drivesOf(PC.healthy);
const now = new Date();
const daysBack = (n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n, 12).toISOString();
const long = (iso) => D.day(iso, now);

const answer = (pc, more = {}) => D.answerOf({ offline: false, checkup: { data: pc?.security }, threats: { data: pc?.threats }, dot: pc ? pc.security.checks.filter(D.isWeak).length : 0, ...more });
const withChecks = (pc, change) => ({ ...pc, security: { ...pc.security, checks: pc.security.checks.map((c) => ({ ...c, ...(change[c.id] ?? {}) })) } });
const noThreat = (pc) => ({ ...pc, threats: PC.typical.threats });

test('every address opens its panel and tab, and every panel and tab has its address', () => {
  for (const [hash, panel, tab] of [
    ['#/security/checkup', 'protections', null], ['#/security/threats', 'scans', 'finds'], ['#/security/exclusions', 'scans', 'exceptions'], ['#/security/firewall', 'access', 'firewall'],
    ['#/security/privacy', 'access', 'sensors'], ['#/safety', 'undo', 'changes'], ['#/safety/restore', 'undo', 'restore'], ['#/safety/rigpulse', 'rigpulse', null],
  ]) {
    assert.deepEqual(D.placeOf(hash), { panel, tab }, hash);
    assert.equal(D.addressOf(panel, tab), hash);
  }
  for (const hash of ['#/security', '#/security/', '#/security/nothing', '#/overview', '']) assert.equal(D.placeOf(hash), null, hash);
  assert.deepEqual(D.placeOf('#/safety/nothing'), { panel: 'undo', tab: 'changes' });
  assert.equal(D.addressOf('scans'), '#/security/threats');
});

test('the answer: the first line of the plan that fits', () => {
  assert.deepEqual(answer(PC.typical), {
    kind: 'look', title: 'Mostly protected.', lead: 'Seven checks, five of them fine. Drive encryption and Memory Integrity are worth a look.',
    dot: 'The orange dot in the menu stands for these two.', button: { label: 'Look at both', does: 'protections' },
  });
  assert.deepEqual(answer(PC.healthy), { kind: 'fine', title: 'Protected.', lead: 'Seven checks, all of them fine.', dot: null, button: { label: 'See all seven', does: 'protections', quiet: true } });
  const t = answer(PC.trouble);
  assert.equal(t.title, 'A threat needs attention.');
  assert.equal(t.lead, 'Windows Defender has not finished dealing with it. Windows no longer gets security fixes. Real-time antivirus protection is turned off.');
  assert.equal(t.dot, 'The orange dot in the menu stands for the two protections.');
  assert.deepEqual(t.button, { label: 'Look at it', does: 'threats' });

  const off = answer(noThreat(PC.trouble));
  assert.equal(off.title, 'Not fully protected.');
  assert.equal(off.lead, 'Seven checks, five of them fine. Windows no longer gets security fixes. Real-time antivirus protection is turned off.');
  assert.equal(answer(PC.trouble, { offline: true }).lead, 'RigPulse cannot reach your PC right now.');
  assert.deepEqual(answer(null, { checkup: { error: 'Windows gave no answer' } }).lead, 'Windows gave no answer.');
  assert.deepEqual(answer(null, { checkup: {} }).title, 'Checking your protections.');
  // an old answer stays when asking again failed
  assert.equal(answer(PC.typical, { checkup: { data: PC.typical.security, error: 'Too slow' } }).title, 'Mostly protected.');

  const two = { ...PC.trouble, threats: { ...PC.trouble.threats, summary: { ...PC.trouble.threats.summary, activeCount: 2 } } };
  assert.equal(answer(two).title, '2 threats need attention.');
  assert.equal(answer(two).button.label, 'Look at both');
  assert.match(answer(two).lead, /^Windows Defender has not finished dealing with them\. /);

  const blind = withChecks(PC.healthy, { firewall: { status: 'unknown', headline: 'Could not read Firewall profiles' } });
  assert.deepEqual(answer(blind), { kind: 'unsure', title: 'Not everything could be checked.', lead: 'Seven checks, six of them fine. The firewall could not be checked.', dot: null, button: { label: 'See which', does: 'protections' } });
  const both = withChecks(PC.typical, { firewall: { status: 'unknown' }, uac: { status: 'attention', headline: 'Admin prompts are silenced ("Never notify")' } });
  assert.equal(answer(both).lead, 'Seven checks, three of them fine. Drive encryption, Memory Integrity, and admin prompts are worth a look. The firewall could not be checked.');
  assert.equal(answer(both).button.label, 'Look at all three');
  assert.equal(answer(both).dot, 'The orange dot in the menu stands for these three.');
  assert.equal(answer(withChecks(PC.healthy, { uac: { status: 'attention' } })).lead, 'Seven checks, six of them fine. Admin prompts are worth a look.');
  assert.equal(answer(withChecks(PC.healthy, { uac: { status: 'attention' } })).dot, 'The orange dot in the menu stands for this one.');
});

test('"Protected" waits for the list of threats, and says when that list can not be read', () => {
  assert.equal(answer(PC.healthy, { threats: {} }).title, 'Checking your protections.');
  assert.equal(answer(PC.typical, { threats: {} }).title, 'Mostly protected.');
  assert.equal(answer(PC.healthy, { threats: { error: 'x' } }).lead, 'Seven checks, all of them fine. What Windows Defender found could not be read.');
  assert.equal(answer({ ...PC.healthy, threats: { ...PC.healthy.threats, historyReadable: false } }).lead, 'Seven checks, all of them fine. What Windows Defender found could not be read.');
  assert.equal(answer({ ...PC.healthy, threats: { ...PC.healthy.threats, defenderAvailable: false } }).lead, 'Seven checks, all of them fine.');
});

test('the five lines of the typical PC read as in the plan', () => {
  const pc = PC.typical;
  assert.deepEqual(D.protectionsLine(pc.security.checks), { state: { tone: 'look', icon: 'alert', text: '2 worth a look' }, text: 'The other five are fine, from Windows updates to remote access.' });
  const scans = D.scansLine({ threats: { data: pc.threats }, exclusions: pc.exclusions });
  assert.deepEqual(scans.state, { tone: 'ok', icon: 'check', text: 'No open threats' });
  assert.match(scans.text, /^Last quick scan (2|3) days ago\. 5 finds since [A-Z][a-z]+( \d{4})?, 1 of them allowed to stay\. 8 exceptions are never checked\.$/);
  assert.deepEqual(D.accessLine(pc.privacy, pc.firewall.snapshot), { state: { tone: 'live', icon: 'microphone', text: 'Microphone in use' }, text: 'Discord is using the microphone. 12 firewall rules are open on public Wi-Fi.' });
  const oldest = pc.history.at(-1).timestamp, point = pc.history.find((h) => h.action === 'create-restore-point').timestamp;
  assert.deepEqual(D.undoLine(pc.history, null), { state: { tone: 'ok', icon: 'undo', text: '16 can be undone' }, text: `42 changes since ${long(oldest)}. Last restore point on ${long(point)}.` });
  const upd = { state: 'up-to-date', updateAvailable: false, installState: { phase: 'idle' } };
  assert.deepEqual(D.rigpulseLine(upd, '1.6.5', true), { state: { tone: 'ok', icon: 'check', text: 'Up to date' }, text: 'Version 1.6.5, running as administrator. A health report to save or copy.' });
});

test('what is not known is left out of the lines', () => {
  assert.deepEqual(D.protectionsLine([]), { state: null, text: '' });
  assert.deepEqual(D.scansLine({ threats: {} }), { state: null, text: '' });
  assert.deepEqual(D.scansLine({ threats: { error: 'x' } }), { state: { tone: 'soft', icon: 'question', text: 'Could not check' }, text: '' });
  assert.deepEqual(D.accessLine(undefined, undefined), { state: null, text: '' });
  assert.deepEqual(D.undoLine(undefined, null), { state: null, text: '' });
  assert.deepEqual(D.rigpulseLine(null, '1.6.5', null), { state: null, text: 'Version 1.6.5. A health report to save or copy.' });
  // a list that is hidden is not "0 exceptions", and a scan that never ran is not "never"
  const s = D.scansLine({ threats: { data: { ...PC.healthy.threats, status: { ...PC.healthy.threats.status, quickScanEndTime: null } } }, exclusions: PC.healthy.exclusions });
  assert.doesNotMatch(s.text, /exception|never|quick/i);
  const unread = D.scansLine({ threats: { data: { ...PC.typical.threats, historyReadable: false } } });
  assert.equal(unread.state.text, 'Could not check');
  assert.doesNotMatch(unread.text, /find/);
});

test('the lines on the other PCs, and while something runs', () => {
  assert.deepEqual(D.protectionsLine(PC.healthy.security.checks), { state: { tone: 'ok', icon: 'check', text: 'All fine' }, text: 'All seven, from Windows updates to remote access.' });
  const blind = withChecks(PC.typical, { firewall: { status: 'unknown' } }).security.checks;
  assert.equal(D.protectionsLine(blind).text, 'Four are fine, from Windows updates to remote access. The firewall could not be checked.');
  assert.deepEqual(D.scansLine({ threats: { data: PC.trouble.threats } }).state, { tone: 'look', icon: 'alert', text: '1 needs attention' });
  assert.equal(D.scansLine({ threats: { data: PC.typical.threats }, job: { running: true, action: 'quick-scan' } }).state.text, 'Scanning now');
  assert.deepEqual(D.scansLine({ threats: { data: PC.typical.threats }, job: { running: false, outcome: 'needs-attention' } }).state, { tone: 'look', icon: 'alert', text: 'The scan needs attention' });
  assert.equal(D.scansLine({ threats: { data: PC.typical.threats }, job: { running: true, action: 'update-definitions' } }).state.text, 'Updating the virus list');
  assert.equal(D.accessLine(PC.trouble.privacy, undefined).text, 'Discord and VideoConverterPro are using the microphone.');
  const quiet = D.accessLine(PC.healthy.privacy, { summary: { publicUserRules: 1 } });
  assert.deepEqual(quiet, { state: null, text: 'Camera, microphone, and location are not in use. 1 firewall rule is open on public Wi-Fi.' });
  assert.equal(D.undoLine(PC.typical.history, { done: 3, total: 13 }).state.text, 'Undoing 4 of 13');
  assert.match(D.undoLine(PC.healthy.history, null).text, /No restore point made with RigPulse yet\.$/);
  const u = (more) => D.rigpulseState({ state: 'up-to-date', updateAvailable: false, latestVersion: null, installState: { phase: 'idle' }, ...more })?.text;
  assert.equal(u({ state: 'update-available', updateAvailable: true, latestVersion: '1.7.0' }), 'Version 1.7.0 is ready');
  assert.equal(u({ state: 'offline' }), 'Could not check');
  assert.equal(u({ state: 'disabled' }), 'Not checked');
  assert.equal(u({ state: 'no-release' }), undefined);
  assert.equal(u({ state: 'waiting-for-files', latestVersion: '1.7.0' }), 'Version 1.7.0 is not ready yet');
  assert.equal(u({ installState: { phase: 'downloading', targetVersion: '1.7.0' } }), 'Updating to 1.7.0');
});

test('several sensors in use', () => {
  const e = (capability, appName) => ({ capability, appName, isActiveNow: true, hasUsed: true });
  assert.deepEqual(D.usageOf([e('camera', 'Zoom'), e('microphone', 'Zoom')]).sentences, ['Zoom is using the camera and the microphone']);
  assert.deepEqual(D.usageOf([e('camera', 'Zoom'), e('microphone', 'Discord')]).sentences, ['Zoom is using the camera', 'Discord is using the microphone']);
  assert.equal(D.accessLine({ entries: [e('location', 'Maps'), e('camera', 'Zoom')] }, undefined).state.text, 'Camera and location in use');
});

test('the labels at the PC', () => {
  const [board, drive] = D.labelsOf(PC.typical.security.checks, PC.typical.threats, C_D, false);
  assert.deepEqual(board, { part: 'board', eyebrow: 'Mainboard', strong: 'Memory Integrity is off', small: 'Secure Boot and the security chip are on', pin: 'Memory Integrity off', look: true, opens: 'hardware-security' });
  assert.deepEqual(drive, { part: 'driveC', eyebrow: 'Drive C:', strong: 'Not encrypted', small: 'Optional on a home desktop', pin: 'Not encrypted', look: true, opens: 'encryption' });
  assert.equal(D.labelsOf(PC.typical.security.checks, undefined, C_D, true)[1].small, 'Strongly recommended for laptops');
  assert.equal(D.labelsOf(PC.typical.security.checks, undefined, C_D, null)[1].small, null);
  const fine = D.labelsOf(PC.healthy.security.checks, PC.healthy.threats, C_ONLY, true);
  assert.deepEqual(fine.map((x) => [x.strong, x.small, x.look]), [['Startup security is on', 'Secure Boot and Memory Integrity are on', false], ['Encrypted', null, false]]);
  // an open threat on drive C: is what its light stands for
  const threat = D.labelsOf(PC.trouble.security.checks, PC.trouble.threats, drivesOf(PC.trouble), false)[1];
  assert.deepEqual([threat.strong, threat.small, threat.look, threat.opens], ['A threat is on it', 'In the file updater.dll', true, 'threats']);
  assert.deepEqual(D.labelsOf([], undefined, C_D, false), []);
});

test('a threat on drive C: and what else is wrong with the drive read as one sentence', () => {
  const drives = drivesOf(PC.trouble), said = (checks, threats) => D.labelsOf(checks, threats, drives, false)[1].small;
  const encryption = (headline) => withChecks(PC.trouble, { encryption: { status: 'off', headline, badges: [] } }).security.checks;
  for (const [headline, end] of [
    ['System drive (C:) is not encrypted', 'the drive is not encrypted'], ['Drive encryption on C: is paused', 'drive encryption is paused'], ['Drive C: is currently encrypting', 'the drive is still encrypting'],
    ['Device encryption on C: is waiting to activate', 'drive encryption has not started'], ["Windows can't encrypt C: on this PC", "the drive can't be encrypted"], ['Something new about C:', 'Something new about C:'],
  ]) assert.equal(said(encryption(headline), PC.trouble.threats), `In the file updater.dll, and ${end}`);
  // only a file is called one: a threat can also be a program that ran, or a place in the registry
  const at = (...resources) => ({ ...PC.trouble.threats, detections: PC.trouble.threats.detections.map((d) => ({ ...d, resources: resources.map(([kind, target]) => ({ kind, target })) })) });
  assert.equal(said(PC.trouble.security.checks, at(['Archive', 'C:\\Users\\Alex\\Downloads\\tools.zip'])), 'In the file tools.zip');
  assert.equal(said(PC.trouble.security.checks, at(['Command', 'C:\\Windows\\System32\\cmd.exe /c start x.exe'], ['File', 'C:\\Temp\\x.exe'])), 'In the file x.exe');
  assert.equal(said(PC.trouble.security.checks, at(['Command', 'C:\\Windows\\System32\\cmd.exe /c start x.exe'])), null);
  assert.equal(said(encryption('Drive encryption on C: is paused'), at(['Command', 'C:\\Windows\\System32\\cmd.exe /c start x.exe'])), 'Encryption is paused');
});

test('what is orange in the PC', () => {
  assert.deepEqual(D.orangeParts(PC.typical.security.checks, PC.typical.threats, C_D), ['driveC', 'board']);
  assert.deepEqual(D.orangeParts(PC.healthy.security.checks, PC.healthy.threats, C_ONLY), []);
  assert.deepEqual(D.orangeParts(PC.trouble.security.checks, PC.trouble.threats, drivesOf(PC.trouble)), ['driveC']);
});

test('every headline of Startup security and drive encryption has a name and a label', () => {
  const check = (id, status, headline, badges = []) => ({ id, title: id, status, headline, explanation: 'x', whyItMatters: 'y', settingId: 's', actionLabel: 'Open It', badges });
  const lead = (c) => D.answerOf({ offline: false, checkup: { data: { checks: [c] } }, threats: { data: PC.healthy.threats }, dot: 1 }).lead;
  const label = (c) => { const [l] = D.labelsOf([c], undefined, C_D, false); return [l.strong, l.pin]; };
  for (const [headline, status, names, strong, pin] of [
    ['Secure Boot & TPM are on; Memory Integrity is off', 'attention', 'Memory Integrity is worth a look.', 'Memory Integrity is off', 'Memory Integrity off'],
    ['Secure Boot is on; Memory Integrity is off', 'attention', 'Memory Integrity is worth a look.', 'Memory Integrity is off', 'Memory Integrity off'],
    ['Secure Boot is turned off', 'attention', 'Secure Boot is worth a look.', 'Secure Boot is off', 'Secure Boot off'],
    ['TPM security chip is not enabled', 'attention', 'The security chip (TPM) is worth a look.', 'The security chip is off', 'Security chip off'],
    ['Memory Integrity is turned off', 'attention', 'Memory Integrity is worth a look.', 'Memory Integrity is off', 'Memory Integrity off'],
    ['Secure Boot and TPM are turned off', 'off', 'Secure Boot and TPM are turned off.', 'Secure Boot and the security chip are off', 'Secure Boot and security chip off'],
  ]) {
    const c = check('hardware-security', status, headline);
    assert.equal(lead(c), `One check, none of them fine. ${names}`);
    assert.deepEqual(label(c), [strong, pin], headline);
  }
  for (const [headline, strong] of [
    ['System drive (C:) is not encrypted', 'Not encrypted'], ['Drive encryption on C: is paused', 'Encryption is paused'], ['Drive C: is currently encrypting', 'Still encrypting'],
    ['Device encryption on C: is waiting to activate', 'Encryption has not started'], ["Windows can't encrypt C: on this PC", "Can't be encrypted"],
  ]) assert.equal(label(check('encryption', 'attention', headline))[0], strong);
  assert.equal(label(check('encryption', 'unknown', 'Could not confirm encryption on C:'))[0], 'Encryption not checked');
  assert.equal(label(check('hardware-security', 'unknown', 'Could not read hardware security status'))[0], 'Startup security not checked');
});

test('short sentences stand in only for the sentence they were written for', () => {
  const texts = Object.fromEntries(PC.typical.security.checks.map((c) => [c.id, D.fineText(c, now).text]));
  assert.match(texts['security-updates'], /^Last installed \d{1,2} [A-Z][a-z]+( \d{4})?\. Supported until October 2027\.$/);
  assert.equal(texts.antivirus, 'Windows Defender checks files as they arrive. Tamper protection is on.');
  assert.equal(texts.firewall, 'On for private, public and work networks.');
  assert.equal(texts.uac, 'Windows asks before an app changes the system.');
  assert.equal(texts['remote-access'], 'Remote Desktop and old file sharing (SMBv1) are off.');
  const own = (headline, explanation = 'Something else.') => D.fineText({ id: 'x', headline, explanation, badges: [] }, now);
  assert.deepEqual(own('Bitdefender is protecting this PC'), { text: 'Bitdefender is protecting this PC.', all: false });
  assert.deepEqual(own('Remote Desktop is off (old SMBv1 status unavailable)'), { text: 'Remote Desktop is off (old SMBv1 status unavailable).', all: false });
  assert.deepEqual(own('Admin prompts set to maximum protection ("Always notify")'), { text: 'Admin prompts set to maximum protection ("Always notify").', all: false });

  const card = (id) => D.cardText(PC.typical.security.checks.find((c) => c.id === id));
  assert.equal(card('encryption').title, 'Not encrypted');
  assert.equal(card('hardware-security').title, 'Memory Integrity is off');
  assert.deepEqual(D.cardText({ headline: 'Secure Boot is turned off', explanation: 'Consider enabling Secure Boot in Windows Security or BIOS for stronger hardware protection.', whyItMatters: 'Stops rootkits.' }),
    { title: 'Secure Boot is turned off', text: 'Consider enabling Secure Boot in Windows Security or BIOS for stronger hardware protection.' });
  assert.equal(D.protectionsTitle(PC.typical.security.checks), 'Two worth a look');
  assert.equal(D.protectionsTitle(PC.healthy.security.checks), 'All seven are fine');
  assert.equal(D.protectionsTitle(withChecks(PC.healthy, { uac: { status: 'unknown' } }).security.checks), 'One could not be checked');
});

test('where things are in the PC', () => {
  assert.deepEqual(D.driveOfPath('C:\\Users\\Alex', C_D), ['driveC']);
  assert.deepEqual(D.driveOfPath('d:\\Games', C_D), ['driveD']);
  assert.deepEqual(D.driveOfPath('D:', C_D), ['driveD']);
  for (const path of ['E:\\Other', '%TEMP%\\x', '.vhdx', '192.168.1.40', '', null, 'http://a.b/c']) assert.deepEqual(D.driveOfPath(path, C_D), [], String(path));
  assert.deepEqual(D.driveOfPath('D:\\Games', C_ONLY), []);
  assert.deepEqual(D.partsOfCheck('antivirus', C_D), ['driveC', 'driveD']);
  assert.deepEqual(D.partsOfCheck('antivirus', C_ONLY), ['driveC']);
  assert.deepEqual(['security-updates', 'firewall', 'encryption', 'hardware-security', 'uac', 'remote-access'].flatMap((id) => D.partsOfCheck(id, C_D)), ['driveC', 'network', 'driveC', 'board', 'driveC', 'network']);
  const keygen = PC.typical.threats.detections.find((t) => t.outcome === 'allowed');
  assert.deepEqual(D.partsOfFind(keygen, C_D), ['driveD']);
  const x = (type, value) => D.partsOfException({ type, value }, C_D);
  assert.deepEqual([x('path', 'D:\\Epic'), x('ip', '192.168.1.40'), x('extension', '.vhdx'), x('process', 'node.exe')], [['driveD'], ['network'], [], []]);
});

test('finds, exceptions and rules are counted as the plan says', () => {
  assert.equal(D.findsCount(PC.typical.threats), '4 dealt with, 1 allowed to stay');
  assert.equal(D.findsCount(PC.trouble.threats), '1 needs attention, 3 dealt with, 1 allowed to stay, 2 with no action taken');
  const long = { ...PC.typical.threats, summary: { ...PC.typical.threats.summary, totalDetections: 60 } };
  assert.equal(D.findsTitle(long, now), '60 finds');
  assert.equal(D.findsTitle({ detections: [], summary: { totalDetections: 0 } }, now), 'No finds on record');
  const kinds = D.exceptionFilters(PC.typical.exclusions.exclusions, 'all').map((x) => `${x.count} ${x.name}`);
  assert.deepEqual(kinds, ['8 All', '1 High risk', '4 Folders', '1 File types', '2 Apps', '1 Addresses']);
  assert.ok(!D.exceptionFilters(PC.trouble.exclusions.exclusions, 'all').some((x) => x.id === 'ip'));
  assert.ok(D.exceptionFilters(PC.trouble.exclusions.exclusions, 'ip').some((x) => x.id === 'ip'), 'the chosen kind stays');
  assert.deepEqual(D.ruleFilters(PC.typical.firewall.snapshot).map((x) => `${x.count} ${x.name}`), ['12 Public Wi-Fi', '10 App is gone', '7 Blocked', '39 All', '20 Windows']);
  for (const pc of Object.values(PC)) {
    for (const { id, count } of D.ruleFilters(pc.firewall.snapshot)) assert.equal(pc.firewall.snapshot.rules.filter((r) => D.fitsRule(r, id)).length, count, id);
  }
  assert.equal(D.firewallTitle(12), '12 rules open on public Wi-Fi');
  assert.equal(D.firewallTitle(1), '1 rule open on public Wi-Fi');
});

test('rules are grouped by app: one row for TCP and UDP, more programs below', () => {
  const rules = PC.typical.firewall.snapshot.rules;
  const open = D.groupRules(rules.filter((r) => D.fitsRule(r, 'public')));
  assert.equal(open.length, 6);
  assert.ok(open.every((g) => g.rows.length === 1 && g.rows[0].tcp && g.rows[0].udp && !g.rows[0].other));
  const steam = D.groupRules(rules).find((g) => g.app === 'Steam');
  assert.deepEqual(steam.rows.map((r) => [r.name, r.rules.length]), [['Steam', 2], ['Steam Web Helper', 2]]);
  const all = D.groupRules(rules);
  assert.equal(all.flatMap((g) => g.rows.flatMap((r) => r.rules)).length, rules.length, 'no rule gets lost');
  assert.equal(new Set(all.flatMap((g) => g.rows.map((r) => r.key))).size, all.flatMap((g) => g.rows).length, 'keys are unique');
  const r = { ...rules[0], isOrphaned: false };
  const mixed = D.groupRules([r, { ...r, name: 'b' }, { ...r, name: 'c', protocol: 'ANY' }, { ...r, name: 'd', protocol: 'UDP', profiles: ['Public'] }]);
  assert.deepEqual(mixed[0].rows.map((x) => [x.tcp?.name, x.udp?.name, x.other?.name].filter(Boolean).length), [1, 1, 1, 1]);
  assert.deepEqual(D.makerOf([{ ...r, isOrphaned: true, enabled: true }]), { text: 'App is gone, rule still open', look: true });
  assert.deepEqual(D.makerOf([{ ...r, isOrphaned: true, enabled: false }]), { text: 'App is gone, rule is blocked', look: false });
  assert.equal(D.makerOf([{ ...r, publisher: null }]).text, 'Maker unknown');
  assert.equal(D.networksOf({ profiles: ['Private', 'Public'] }), 'Private and public networks');
  assert.equal(D.networksOf({ profiles: ['Domain', 'Private', 'Public'] }), 'All: private, public, and work networks');
  assert.deepEqual(D.ofBoth([{ protocol: 'TCP', localPort: '80' }, { protocol: 'UDP', localPort: 'Any' }], D.portOf), ['TCP: 80', 'UDP: Any']);
});

test('apps of a sensor: in use first, then the newest, then those that never used it', () => {
  for (const pc of Object.values(PC)) {
    for (const { id } of D.SENSORS) {
      const { used, never } = D.appsOf(pc.privacy.entries, id);
      assert.equal(used.length + never.length, pc.privacy.entries.filter((e) => e.capability === id).length);
      const order = used.map((e) => (e.isActiveNow ? Infinity : Date.parse(e.lastUsedAt)));
      assert.deepEqual(order, [...order].sort((a, b) => b - a));
    }
  }
  assert.equal(D.accessOf({ accessState: 'allowed', desktopAccessState: 'blocked' }), 'Blocked for desktop apps');
  assert.equal(D.accessOf({ accessState: 'blocked' }), 'Blocked in Windows');
  assert.equal(D.accessOf(undefined), 'Not known whether Windows allows it');
});

test('changes in plain words', () => {
  const said = PC.typical.history.map((h) => { const s = D.sayChange(h, C_D); return [s.name, s.what, s.parts.join('+')].join(' | '); });
  assert.deepEqual(said, [
    'Notepad | Closed | ', 'Spotify | Startup turned off | driveC', 'Git | Updated | driveC', 'RigPulse | Updated to 1.6.5 | driveC', 'Cleaning | 1.3 GB deleted | driveC',
    'Web results in Start | Turned off | driveC', 'Tips in the Start menu | Turned off | driveC', 'Background game recording | Turned off | driveC', 'Power plan | Set to High performance | cpu',
    'Windows image | Checked, all fine | ', 'OBS Studio | Blocked in the firewall | network', 'EpicGamesLauncher | Closed | ', 'Adobe Acrobat Update Task | Scheduled task turned off | driveC',
    'Bonjour Service | Service turned off | driveC', 'DNS cache | Emptied | ', 'VLC | Updated | driveC', 'GPU scheduling | Turned on | gpu', 'Restore point | “DGC_RigPulse Safety Checkpoint” | driveC',
    'Adobe CCXProcess | Startup turned off | driveC', 'Cleaning | 3.8 GB deleted | driveC', 'Microsoft Edge | Update tried | driveC', 'Zoom Scheduled Update | Scheduled task turned off | driveC',
    'Discord | Startup turned off | driveC', 'Close stuck apps from the taskbar | Turned on | driveC', 'Sharing updates with other PCs | Turned off | network', 'chrome | Closed | ', 'obs64 | Given more priority | cpu',
    'Zoom Meetings | Blocked in the firewall | network', 'Driver backup | 24 drivers saved | driveC', '7-Zip | Updated | driveC', 'D:\\Downloads | Checked for viruses again | driveD',
    'Microsoft Edge auto launch | Startup turned off | driveC', 'JetBrains Toolbox Refresh | Scheduled task turned off | driveC', 'Transparency effects | Turned off | driveC', 'Cleaning | 611.5 MB deleted | driveC',
    'RigPulse | Updated to 1.6.4 | driveC', 'Windows files | Checked, all fine | ', 'Steam Client Service | Service starts only when needed | driveC', 'Store apps in the background | Turned off | driveC',
    'PowerToys | Updated | driveC', 'Restore point | “Before the first changes” | driveC', 'Cleaning | 2.2 GB deleted | driveC',
  ]);
  // names come from the quotes of the summary, not from the technical target
  assert.equal(D.sayChange(PC.trouble.history.find((h) => h.target === 'MBAMService'), C_D).name, 'Malwarebytes Service');

  const say = (e) => { const s = D.sayChange({ target: 't', before: null, after: null, status: 'applied', ...e }, C_D); return [s.name, s.what, s.parts.join('+')].join(' | '); };
  assert.equal(say({ action: 'toggle-startup', summary: 'Enabled startup item "Spotify" (HKCU)', after: { enabled: true } }), 'Spotify | Startup turned on | driveC');
  assert.equal(say({ action: 'toggle-firewall-rule', summary: 'Enabled inbound firewall rule: OBS Studio', before: { displayName: 'OBS Studio' }, after: { enabled: true } }), 'OBS Studio | Allowed in the firewall | network');
  assert.equal(say({ action: 'reset-tweak', target: 'hw-gpu-scheduling', summary: 'Reset "Hardware-Accelerated GPU Scheduling" (HwSchMode: 2 -> unset)' }), 'GPU scheduling | Back to the Windows default | gpu');
  assert.equal(say({ action: 'apply-tweak', target: 'fast-startup-off', summary: 'Applied "Turn Off Fast Startup" (HiberbootEnabled: 1 -> 0)' }), 'Turn Off Fast Startup | Setting applied | driveC');
  assert.equal(say({ action: 'unlock-ultimate-power', summary: 'Unlocked hidden "Ultimate Performance" power plan' }), 'Power plan | Ultimate Performance added to the list | cpu');
  assert.equal(say({ action: 'winget-install', target: 'Mozilla.Firefox', summary: 'Installed latest "Mozilla.Firefox" via official Winget repository' }), 'Mozilla.Firefox | Installed | driveC');
  assert.equal(say({ action: 'app_update', status: 'failed', summary: 'The update to version 1.7.0 did not finish.', after: { version: '1.6.5' } }), 'The update to version 1.7.0 did not finish. |  | driveC');
  assert.equal(say({ action: 'sfc-verify', summary: 'SFC System File Verify (Read-Only): Stopped before it finished.', after: { health: 'stopped' } }), 'SFC System File Verify (Read-Only): Stopped before it finished. |  | ');
  assert.equal(say({ action: 'something-new', summary: 'Did something new' }), 'Did something new |  | driveC');
  assert.equal(say({ action: 'create-restore-point', summary: 'Created System Restore Point "My "best" point" (#7)' }), 'Restore point | “My "best" point” | driveC');
  assert.equal(D.nameOfPoint({ summary: 'Created System Restore Point "My "best" point" (#7)' }), 'My "best" point');
});

test('what can be undone, what Undo all leaves alone, and how it went', () => {
  assert.deepEqual(D.undoCounts(PC.typical.history), { all: 42, can: 16, bulk: 13, firewall: 2, exceptions: 1 });
  assert.equal(D.leavesAlone({ firewall: 2, exceptions: 1 }), 'Leaves the 2 firewall changes and the removed exception alone.');
  assert.equal(D.leavesAlone({ firewall: 1, exceptions: 0 }), 'Leaves the firewall change alone.');
  assert.equal(D.leavesAlone({ firewall: 0, exceptions: 3 }), 'Leaves the 3 removed exceptions alone.');
  assert.equal(D.leavesAlone({ firewall: 0, exceptions: 0 }), null);
  assert.equal(D.whyNoUndo({ status: 'applied' }), "Can't be undone");
  assert.equal(D.whyNoUndo({ status: 'failed' }), 'Did not work');
  assert.equal(D.whyNoUndo({ status: 'reverted', revertedAt: daysBack(1) }, now), `Undone ${long(daysBack(1))}`);
  const r = { totalAttempted: 13, revertedCount: 13, failedCount: 0, leftAloneCount: 0, revertedIds: [], failures: [] };
  assert.deepEqual(D.undoneSaid(r), { ok: true, text: '13 undone.', failures: [] });
  assert.deepEqual(D.undoneSaid({ ...r, skippedSecurityCount: 3 }).text, '13 undone. 3 security changes left alone: undo those one by one.');
  assert.deepEqual(D.undoneSaid({ ...r, revertedCount: 10, failedCount: 2, leftAloneCount: 1, failures: [{ id: '1', summary: 'A', error: 'no.' }, { id: '2', summary: 'B', error: 'also no.' }] }),
    { ok: false, text: '10 of 13 undone, 2 failed. 1 left alone, because the setting has changed since. Use Undo next to it if you still want to go back.', failures: ['A: no.', 'B: also no.'] });
  // a change that failed is called what its row is called
  assert.deepEqual(D.undoneSaid({ ...r, failedCount: 1, failures: [{ id: '1', summary: 'Turned off startup app: Spotify', error: 'no.' }] }, (id) => (id === '1' ? 'Spotify' : undefined)).failures, ['Spotify: no.']);
});

test('the titles of the panels are the answer', () => {
  assert.equal(D.findsHeading(PC.typical.threats), 'No open threats');
  assert.equal(D.findsHeading(PC.trouble.threats), 'A threat needs attention');
  const t = PC.typical.threats, active = (n) => ({ ...t, summary: { ...t.summary, activeCount: n } });
  assert.equal(D.findsHeading(active(3)), 'Three threats need attention');
  // without an answer nothing is said to be fine
  assert.equal(D.findsHeading({ ...t, defenderAvailable: false }), 'No answer from Windows Defender');
  assert.equal(D.findsHeading({ ...t, historyReadable: false }), 'Some finds could not be read');
  assert.equal(D.findsHeading({ ...t, historyReadable: false, detections: [] }), 'The finds could not be read');
  assert.equal(D.findsHeading({ ...active(1), historyReadable: false }), 'A threat needs attention');
  const job = { running: false, outcome: 'needs-attention' };
  assert.equal(D.findsHeading(t, job), 'The scan needs attention');
  assert.equal(D.findsHeading(t, { ...job, running: true }), 'No open threats');
  assert.equal(D.findsHeading(active(1), job), 'A threat needs attention');
  assert.equal(D.exceptionsHeading(PC.typical.exclusions), '8 exceptions are never checked');
  assert.equal(D.exceptionsHeading(PC.healthy.exclusions), 'Only administrators see these');
  const x = PC.typical.exclusions, count = (n) => ({ ...x, summary: { ...x.summary, totalCount: n } });
  assert.equal(D.exceptionsHeading(count(1)), '1 exception is never checked');
  assert.equal(D.exceptionsHeading(count(0)), 'No exceptions');
  assert.equal(D.exceptionsHeading({ ...x, hiddenByPolicy: true }), 'Windows hides the exceptions');
  assert.equal(D.sensorsHeading(PC.typical.privacy.entries), 'Discord is using the microphone');
  assert.equal(D.sensorsHeading(PC.healthy.privacy.entries), 'Nothing is in use now');
  const e = PC.typical.privacy.entries.find((y) => y.isActiveNow);
  assert.equal(D.sensorsHeading([e, { ...e, capability: 'camera' }]), 'Discord is using the camera and the microphone');
  assert.equal(D.sensorsHeading([e, { ...e, capability: 'camera', appName: 'Zoom' }]), 'Camera and microphone are in use');
  assert.equal(D.changesHeading({ all: 42, can: 16 }), '16 changes can be undone');
  assert.equal(D.changesHeading({ all: 42, can: 1 }), '1 change can be undone');
  assert.equal(D.changesHeading({ all: 42, can: 0 }), 'Nothing left to undo');
  assert.equal(D.changesHeading({ all: 0, can: 0 }), 'No changes yet');
});

test('scans and finds: what Windows does not say is never guessed', () => {
  const s = { quickScanEndTime: daysBack(2), quickScanAgeDays: 2, fullScanEndTime: null, fullScanAgeDays: null, signatureAgeDays: 0, signatureVersion: '1.2.3' };
  const say = (status, defenderAvailable = true) => D.scanFacts({ status, defenderAvailable }, now).map((f) => `${f.name}: ${f.value} | ${f.small}`);
  assert.deepEqual(say(s), [`Last quick scan: 2 days ago | ${D.dayTime(daysBack(2), now)}`, 'Last full scan: None on record | null', 'Virus list: Updated today | Version 1.2.3']);
  assert.deepEqual(say({ ...s, quickScanEndTime: null, quickScanAgeDays: 0, fullScanAgeDays: 9, signatureAgeDays: null, signatureVersion: null }),
    ['Last quick scan: Today | null', 'Last full scan: 9 days ago | null', 'Virus list: Not known | Managed by another antivirus, or offline']);
  assert.equal(say({ ...s, signatureAgeDays: 1 })[2], 'Virus list: 1 day old | Version 1.2.3');
  assert.equal(say(s, false)[1], 'Last full scan: Not known | null');
  const d = { detectedAt: daysBack(3), severity: 'high', severityLabel: 'High', processName: 'explorer.exe' };
  assert.deepEqual(D.findMeta(d, now), [D.dayTime(daysBack(3), now), 'High severity', 'Program: explorer.exe']);
  assert.deepEqual(D.findMeta({ ...d, severity: 'unknown', severityLabel: 'Unknown', processName: null }, now), [D.dayTime(daysBack(3), now), 'Severity not known', null]);
});

test('what became of a find: every word of the server, without a capital in the middle', () => {
  const said = ['Cleaned', 'Quarantined', 'Removed', 'Blocked', 'Needs Attention', 'Allowed', 'Restored', 'No Action Taken', 'Stopped', 'Result Unknown'].map((actionLabel) => D.resultOf({ actionLabel }));
  assert.deepEqual(said, ['Cleaned', 'Quarantined', 'Removed', 'Blocked', 'Needs attention', 'Allowed', 'Restored', 'No action taken', 'Stopped', 'Result unknown']);
});

test('how a scan or an update went, in one line', () => {
  const said = (action, outcome, summary) => D.jobSaid({ running: false, action, outcome, summary });
  assert.equal(said('quick-scan', 'stopped', 'Windows Defender Quick Scan was stopped before it finished.'), 'The scan was stopped before it finished.');
  assert.equal(said('update-definitions', 'stopped', 'Virus Definition Update was stopped before it finished.'), 'The update was stopped before it finished.');
  assert.equal(said('quick-scan', 'clean', 'Quick Scan finished. No threats found.'), 'Quick Scan finished. No threats found.');
  assert.equal(said('update-definitions', 'clean', 'Virus definitions are up to date.'), 'Virus definitions are up to date.');
  assert.equal(said('quick-scan', 'clean', 'Quick Scan finished. Windows Defender caught 1 threat and says nothing more is needed. Details are listed below.'), 'Quick Scan finished. It caught 1 threat.');
  assert.equal(said('quick-scan', 'clean', 'Quick Scan finished. Windows Defender caught 12 threats and says nothing more is needed. Details are listed below.'), 'Quick Scan finished. It caught 12 threats.');
  // finished, but nobody knows what it found: never "no threats"
  assert.equal(said('quick-scan', 'clean', "Quick Scan finished. Windows Defender says nothing needs your attention, but RigPulse could not read the threat history, so it can't tell whether something was found and removed."), 'Finished, but the finds could not be read.');
  assert.equal(said('quick-scan', 'clean', null), 'Finished.');
});

test('the notes of a new version: headings, points, points further in, and plain text', () => {
  const text = (s) => ({ is: 'text', text: s }), heading = (s) => ({ is: 'heading', text: s }), list = (...points) => ({ is: 'list', points: points.map(([t, ...more]) => ({ text: t, more })) });
  assert.deepEqual(D.notesOf('- Faster checks\n- Clearer words on the security screen\n- Fixes'), [list(['Faster checks'], ['Clearer words on the security screen'], ['Fixes'])]);
  assert.deepEqual(D.notesOf([
    '<!-- Release notes generated using configuration in .github/release.yml at main -->', '', "## What's Changed", '* Fix the *tray* icon by @someone in https://github.com/someone/DGC_RigPulse/pull/12', '* Read [the `guide`](https://example.com/a_(b)) first', '',
    '### [1.6.8] - 2026-12-26', '- **Bold `code/*.mjs` part** (`iaStor*`, `<b>`): a [link](docs/A_b.md "Title") and _more_ of DGC_RigPulse, old_name_', '  - further in, ~~gone~~ and \\*star\\*', '    goes on here', '  * ***both*** and __strong__ C:\\Program Files\\dist', '- the next', '',
    '---', '', '> A quote', '', 'Plain text', 'in two lines.', '1. First', '2. Second', '', '```powershell', 'winget upgrade x', '```', '[1.6.8]: https://github.com/x/y', '', '**Full Changelog**: https://github.com/someone/DGC_RigPulse/compare/v1.6.7...v1.6.8',
  ].join('\r\n')), [
    heading("What's Changed"), list(['Fix the tray icon by @someone in https://github.com/someone/DGC_RigPulse/pull/12'], ['Read the guide first']),
    heading('1.6.8 - 2026-12-26'), list(['Bold code/*.mjs part (iaStor*, <b>): a link and more of DGC_RigPulse, old_name_', 'further in, gone and *star* goes on here', 'both and strong C:\\Program Files\\dist'], ['the next']),
    text('A quote'), text('Plain text in two lines.'), text('1. First'), text('2. Second'), text('winget upgrade x'), text('Full Changelog: https://github.com/someone/DGC_RigPulse/compare/v1.6.7...v1.6.8'),
  ]);
  for (const nothing of ['', '\n\n', '---', '-', '#', '<!-- only a comment -->']) assert.deepEqual(D.notesOf(nothing), [], JSON.stringify(nothing));
});

test('notes that were cut off end with "…", and no sign is left of what was open there', () => {
  const words = (notes) => notes.flatMap((n) => (n.is === 'list' ? n.points.flatMap((p) => [p.text, ...p.more]) : [n.text]));
  const whole = '### Added\n- **Bold text** (`server/lib/*.mjs`): a [link to it](https://example.com/a_(b)) by https://example.com/x_y, *one*, _two_, \\*star\\* and ~~three~~.\n  - **Further `in`**: the end';
  const full = words(D.notesOf(whole)).join(' ');
  assert.equal(full, 'Added Bold text (server/lib/*.mjs): a link to it by https://example.com/x_y, one, two, *star* and three. Further in: the end');
  for (let i = 6; i < whole.length; i++) {
    const said = words(D.notesOf(`${whole.slice(0, i)}\n...`)), all = said.join(' ');
    assert.ok(all.endsWith('…') && all.indexOf('…') === all.length - 1, `${i}: ${all}`);
    assert.ok(full.startsWith(all.replace(/ ?…$/, '')), `${i}: ${all}`);
  }
  assert.deepEqual(D.notesOf('- One.\n- Two\n...'), [{ is: 'list', points: [{ text: 'One.', more: [] }, { text: 'Two…', more: [] }] }]);
  assert.deepEqual(D.notesOf('All of it.\n...'), [{ is: 'text', text: 'All of it. …' }]);
});

test('an app at a sensor: when, since when, and what it may do', () => {
  const e = { isActiveNow: false, hasUsed: true, isPackaged: false, permission: 'allow', permissionState: 'allow', lastUsedAt: daysBack(3), lastUsedStartAt: daysBack(3), lastUsedStopAt: daysBack(3) };
  assert.equal(D.lastUse(e, now), D.dayTime(daysBack(3), now));
  assert.equal(D.lastUse({ ...e, lastUsedAt: daysBack(1) }, now), 'Yesterday, 12:00');
  assert.equal(D.lastUse({ ...e, isActiveNow: true }, now), 'In use now');
  assert.equal(D.lastUse({ ...e, lastUsedAt: null }, now), 'Used, time not known');
  assert.equal(D.lastUse({ ...e, lastUsedAt: null, hasUsed: false }, now), 'Never used it');
  const about = (more) => { const [kind, , use] = D.aboutApp({ ...e, ...more }, now); return [kind, use]; };
  assert.deepEqual(about({}), ['Desktop app', `Last used ${D.agoWithTime(daysBack(3), now)}`]);
  assert.deepEqual(about({ isPackaged: true, isActiveNow: true, lastUsedStartAt: daysBack(1), lastUsedStopAt: null }), ['Microsoft Store app', 'In use since yesterday at 12:00']);
  assert.deepEqual(about({ isActiveNow: true, lastUsedStartAt: null }), ['Desktop app', 'In use now']);
  assert.deepEqual(about({ hasUsed: false, lastUsedAt: null, lastUsedStartAt: null, lastUsedStopAt: null }), ['Desktop app', 'Never used it']);
});

test('the firewall is only said to be on when its check says so', () => {
  for (const n of [0, 1, 6]) {
    assert.match(D.rulesSay('public', true, n), /^The firewall is on\. /);
    assert.doesNotMatch(D.rulesSay('public', false, n), /firewall is on/);
    for (const f of ['gone', 'blocked', 'windows', 'all']) assert.equal(D.rulesSay(f, true, n), D.rulesSay(f, false, n));
  }
  // nothing is said about "these apps" when there are none
  for (const f of ['public', 'gone', 'blocked']) { assert.match(D.rulesSay(f, true, 2), /[Tt]hese/); assert.doesNotMatch(D.rulesSay(f, true, 0), /[Tt]hese/); }
  // the first row has the name of the app, a further program its own, and a second row of the same program its networks
  const r = { ...PC.typical.firewall.snapshot.rules[0], isOrphaned: false }, two = { ...r, name: 'b', profiles: ['Domain'] };
  const g = { app: 'Steam', rows: [{ name: 'Steam', rules: [r] }, { name: 'Steam Web Helper', rules: [r] }, { name: 'steam', rules: [two] }] };
  assert.deepEqual([0, 1, 2].map((i) => D.rowName(g, i)), ['Steam', 'Steam Web Helper', D.networksOf(two)]);
});

test('dates by the calendar, with the year only when it is another one', () => {
  const at = new Date(2026, 11, 26, 9, 30);
  const d = (...a) => new Date(...a).toISOString();
  assert.equal(D.day(d(2026, 9, 12, 23), at), '12 October');
  assert.equal(D.day(d(2025, 9, 12, 23), at), '12 October 2025');
  assert.equal(D.day(null, at), null);
  assert.equal(D.day('nonsense', at), null);
  assert.equal(D.dayTime(d(2026, 11, 25, 18, 22), at), '25 Dec, 18:22');
  assert.equal(D.daysAgo(d(2026, 11, 26, 1), at), 'today');
  assert.equal(D.daysAgo(d(2026, 11, 25, 23, 59), at), 'yesterday');
  assert.equal(D.daysAgo(d(2026, 11, 24, 0, 1), at), '2 days ago');
  assert.equal(D.daysAgo(d(2026, 11, 27), at), 'today');
  assert.equal(D.agoWithTime(d(2026, 11, 26, 9, 29, 40), at), 'just now');
  assert.equal(D.agoWithTime(d(2026, 11, 26, 9, 25), at), '5 minutes ago');
  assert.equal(D.agoWithTime(d(2026, 11, 26, 7, 5), at), 'today at 07:05');
  assert.equal(D.agoWithTime(d(2026, 9, 12, 14, 5), at), 'on 12 October at 14:05');
  assert.equal(D.lasting(d(2026, 11, 26, 9, 29, 52), at), '8 seconds');
  assert.equal(D.lasting(d(2026, 11, 26, 9, 27), at), '3 minutes');
});

// ------------------------------------------------------------ the picture of the PC

/** Width, height and the RGBA bytes of a png without interlace, as in your-pc.test.mjs. */
function readPng(file) {
  const buf = fs.readFileSync(file), idat = [];
  let w = 0, h = 0;
  for (let pos = 8; pos < buf.length;) {
    const len = buf.readUInt32BE(pos), type = buf.toString('ascii', pos + 4, pos + 8);
    if (type === 'IHDR') { w = buf.readUInt32BE(pos + 8); h = buf.readUInt32BE(pos + 12); }
    if (type === 'IDAT') idat.push(buf.subarray(pos + 8, pos + 8 + len));
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), n = raw.length / h - 1, bpp = n / w, out = Buffer.alloc(h * n);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (n + 1)];
    for (let x = 0; x < n; x++) {
      const a = x >= bpp ? out[y * n + x - bpp] : 0, b = y ? out[(y - 1) * n + x] : 0, c = x >= bpp && y ? out[(y - 1) * n + x - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      out[y * n + x] = raw[y * (n + 1) + 1 + x] + guess;
    }
  }
  return { w, h, bpp, data: out };
}

test('safety-scene.ts: every point is on the part it names, in both pictures', async () => {
  const S = await importTs('src/components/your-pc/safety-scene.ts');
  for (const shot of ['base', 'base-wide']) {
    const m = JSON.parse(fs.readFileSync(path.join(safetyImgDir, `${shot}.json`), 'utf8'));
    const png = readPng(path.join(safetyImgDir, m.id)), [w, h] = S.FRAME[shot];
    const partAt = (x, y) => Math.floor(png.data[(Math.floor(y / h * png.h) * png.w + Math.floor(x / w * png.w)) * png.bpp] / 32);
    for (const [part, spot] of Object.entries(S.SPOT)) {
      const [x, y] = S.onPicture(shot, spot);
      // the mainboard's point is on its strip of light, which starts where the map of the board ends
      const hit = part === 'board' ? partAt(x, y) || partAt(x - .01 * h, y) : partAt(x, y);
      assert.equal(hit, D.PART_NUMBER[part], `${shot}: ${part} at ${Math.round(x)},${Math.round(y)}`);
    }
  }
});

test('safety-scene.ts: a view means the same place in the other picture', async () => {
  const S = await importTs('src/components/your-pc/safety-scene.ts');
  const view = { s: 1.02, tx: -606, ty: -18 };
  const other = S.viewIn(view, 'base', 'base-wide');
  for (const spot of Object.values(S.SPOT)) {
    const [x, y] = S.onPicture('base', spot), [x2, y2] = S.onPicture('base-wide', spot);
    assert.ok(Math.abs(view.s * x + view.tx - (other.s * x2 + other.tx)) < .01 && Math.abs(view.s * y + view.ty - (other.s * y2 + other.ty)) < .01);
  }
  assert.equal(S.viewIn(view, 'base', 'base'), view);
});

test('safety-scene.ts: the light follows what is worth a look and what is pointed at', async () => {
  const S = await importTs('src/components/your-pc/safety-scene.ts');
  const numbers = { cpu: 13.4, memory: 41, driveC: 81, gpu: null, driveD: 60 };
  const rest = S.lightOf({ numbers, orange: ['driveC', 'board'], hover: [], dim: 1, offline: false });
  assert.equal(rest.dim, 0, 'nothing goes down while nothing is pointed at');
  assert.deepEqual(rest.board.tint, rest.parts.driveC.tint);
  assert.equal(rest.parts.cpu.value, .13, 'whole percents');
  assert.equal(rest.parts.gpu.on, 0, 'not measured: dark');
  const fine = S.lightOf({ numbers, orange: [], hover: ['network'], dim: 1, offline: false });
  assert.notDeepEqual(fine.board.tint, rest.board.tint);
  assert.notDeepEqual(fine.parts.driveC.tint, rest.parts.driveC.tint);
  assert.deepEqual([fine.hover, fine.dim], [[7], 1]);
  const off = S.lightOf({ numbers, orange: ['driveC'], hover: ['driveC'], dim: 1, offline: true });
  assert.deepEqual([off.fans, off.board.on, off.parts.driveC.on, off.hover.length, off.dim], [0, 0, 0, 0, 0]);
});
