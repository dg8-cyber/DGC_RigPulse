// What the Safety page says, made from what RigPulse reads: names, sentences, dates, order and filters, and which part of
// the PC each thing belongs to. No React in here. The rules are in security-safety/BUILD.md, the tests in safety.test.mjs.
import {
  type AuditEntry, type DefenderActionStatus, type DefenderExclusionItem, type DefenderExclusionsSnapshot, type DefenderThreatDetectionItem,
  type DefenderThreatHistorySnapshot, type Drive, type FirewallAppRuleItem, type FirewallAppRulesSnapshot, type PrivacyAccessEntry,
  type PrivacyAccessLogSnapshot, type PrivacyCapabilityId, type RevertAllResult, type SecurityCheckItem, type SecurityCheckupSnapshot, type UpdaterStatus,
  countInWords, formatBytes, joinWords,
} from './rigBridge';
import { driveOf, driveParts } from './lights';

/** The name of the page: in the menu, on the way back out of a panel, and in Clean & Tune's link to it. */
export const PAGE = 'Safety';

// ------------------------------------------------------------ addresses

export type PanelId = 'protections' | 'scans' | 'access' | 'undo' | 'rigpulse';
export interface Place { panel: PanelId; tab: string | null }

const ADDRESSES: Array<[string, PanelId, string | null]> = [
  ['security/checkup', 'protections', null],
  ['security/threats', 'scans', 'finds'],
  ['security/exclusions', 'scans', 'exceptions'],
  ['security/firewall', 'access', 'firewall'],
  ['security/privacy', 'access', 'sensors'],
  ['safety', 'undo', 'changes'],
  ['safety/restore', 'undo', 'restore'],
  ['safety/rigpulse', 'rigpulse', null],
];
export const HOME = '#/security';

/** Which panel and tab an address opens, or null for the page alone. */
export function placeOf(hash: string): Place | null {
  const [section = '', tab = ''] = hash.replace(/^#\/?/, '').split('/');
  const found = ADDRESSES.find(([a]) => a === (tab ? `${section}/${tab}` : section)) ?? (section === 'safety' ? ADDRESSES[5] : null);
  return found && { panel: found[1], tab: found[2] };
}
export function addressOf(panel: PanelId, tab?: string | null): string {
  const found = ADDRESSES.find(([, p, t]) => p === panel && (!tab || t === tab)) ?? ADDRESSES.find(([, p]) => p === panel)!;
  return `#/${found[0]}`;
}

// ------------------------------------------------------------ words and dates

const word = (n: number) => countInWords(n).toLowerCase();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Closes a sentence that came without its full stop. */
export const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

const dateOf = (iso: string | null | undefined): Date | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t) : null;
};
const inWords = (d: Date, now: Date, o: Intl.DateTimeFormatOptions) =>
  d.toLocaleDateString('en-GB', { ...o, ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
/** "12 October", and "12 October 2025" when it was another year. */
export const day = (iso: string | null | undefined, now = new Date()) => { const d = dateOf(iso); return d && inWords(d, now, { day: 'numeric', month: 'long' }); };
const month = (d: Date, now: Date) => inWords(d, now, { month: 'long' });
const clock = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** "25 Dec, 18:22". */
export const dayTime = (iso: string | null | undefined, now = new Date()) => { const d = dateOf(iso); return d && `${inWords(d, now, { day: 'numeric', month: 'short' })}, ${clock(d)}`; };
/** "today", "yesterday" or "3 days ago", counted by the calendar. */
export function daysAgo(iso: string | null | undefined, now = new Date()): string | null {
  const d = dateOf(iso);
  if (!d) return null;
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(d)) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}
/** "just now", "5 minutes ago", "today at 14:05", "yesterday at 14:05", or the day and the time. */
export function agoWithTime(iso: string | null | undefined, now = new Date()): string | null {
  const d = dateOf(iso);
  if (!d) return null;
  const min = Math.floor((now.getTime() - d.getTime()) / 6e4);
  if (min < 1) return 'just now';
  if (min < 60) return `${plural(min, 'minute')} ago`;
  const days = daysAgo(iso, now)!;
  return days === 'today' || days === 'yesterday' ? `${days} at ${clock(d)}` : `on ${day(iso, now)} at ${clock(d)}`;
}
/** How long something has been running: "8 seconds", "2 minutes". */
export function lasting(iso: string | null | undefined, now = new Date()): string | null {
  const d = dateOf(iso);
  if (!d) return null;
  const s = Math.max(1, Math.floor((now.getTime() - d.getTime()) / 1000));
  return s < 60 ? plural(s, 'second') : plural(Math.floor(s / 60), 'minute');
}

// ------------------------------------------------------------ the parts of the PC

export type Part = 'cpu' | 'memory' | 'driveC' | 'gpu' | 'driveD' | 'board' | 'network';
/** Their numbers in the part map of the picture. */
export const PART_NUMBER: Record<Part, number> = { cpu: 1, memory: 2, driveC: 3, gpu: 4, driveD: 5, board: 6, network: 7 };
const PART_NAME: Record<Part, string> = { cpu: 'Processor', memory: 'Memory', driveC: 'Drive C:', gpu: 'Graphics card', driveD: 'Drive D:', board: 'Mainboard', network: 'Network' };
export const partName = (part: Part, drives: Drive[]) => {
  const drive = part === 'driveC' || part === 'driveD' ? driveOf(part, drives) : undefined;
  return drive ? `Drive ${drive.drive}` : PART_NAME[part];
};
const NOTHING: Part[] = [];

/** The drive a path is on, when it is one of the two in the picture. */
export function driveOfPath(path: string | null | undefined, drives: Drive[]): Part[] {
  const letter = /^\s*"?([A-Za-z]:)(?=[\\/"]|\s*$)/.exec(path ?? '')?.[1].toUpperCase();
  const part = letter && Object.entries(driveParts(drives)).find(([d]) => d.toUpperCase() === letter)?.[1];
  return part === 'driveC' || part === 'driveD' ? [part] : NOTHING;
}
/** What a scan reads: both drives, or the only one. */
export const scannedDrives = (drives: Drive[]): Part[] => (driveOf('driveD', drives) ? ['driveC', 'driveD'] : ['driveC']);

const CHECK_PART: Record<string, Part> = {
  'security-updates': 'driveC', firewall: 'network', encryption: 'driveC', 'hardware-security': 'board', uac: 'driveC', 'remote-access': 'network',
};
export const partsOfCheck = (id: string, drives: Drive[]): Part[] => (id === 'antivirus' ? scannedDrives(drives) : CHECK_PART[id] ? [CHECK_PART[id]] : NOTHING);
export const partsOfFind = (t: DefenderThreatDetectionItem, drives: Drive[]): Part[] =>
  t.resources.map((r) => driveOfPath(r.target, drives)).find((p) => p.length) ?? NOTHING;
export const partsOfException = (x: DefenderExclusionItem, drives: Drive[]): Part[] =>
  x.type === 'ip' ? ['network'] : x.type === 'path' ? driveOfPath(x.value, drives) : NOTHING;

/** The drives that carry the file of a threat that is still open. */
export const drivesWithThreat = (threats: DefenderThreatHistorySnapshot | undefined, drives: Drive[]): Part[] =>
  [...new Set((threats?.detections ?? []).filter((t) => t.isActive).flatMap((t) => partsOfFind(t, drives)))];
/** What is orange in the picture: the mainboard for Startup security, drive C: for its encryption, a drive for an open threat on it. */
export function orangeParts(checks: SecurityCheckItem[], threats: DefenderThreatHistorySnapshot | undefined, drives: Drive[]): Part[] {
  const own = checks.filter((c) => isWeak(c) && (c.id === 'hardware-security' || c.id === 'encryption')).map((c) => CHECK_PART[c.id]);
  return [...new Set([...own, ...drivesWithThreat(threats, drives)])];
}

// ------------------------------------------------------------ the seven protections

const NAMES: Record<string, { name: string; inText: string; many?: boolean }> = {
  'security-updates': { name: 'Windows updates', inText: 'Windows updates', many: true },
  antivirus: { name: 'Virus protection', inText: 'virus protection' },
  firewall: { name: 'Firewall', inText: 'the firewall' },
  encryption: { name: 'Drive encryption', inText: 'drive encryption' },
  'hardware-security': { name: 'Startup security', inText: 'startup security' },
  uac: { name: 'Admin prompts', inText: 'admin prompts', many: true },
  'remote-access': { name: 'Remote access', inText: 'remote access' },
};
export const isWeak = (c: SecurityCheckItem) => c.status === 'off' || c.status === 'attention';
const isFine = (c: SecurityCheckItem) => c.status === 'protected';
const isUnknown = (c: SecurityCheckItem) => c.status === 'unknown';
export const nameOf = (c: SecurityCheckItem) => NAMES[c.id]?.name ?? c.title;
const inText = (c: SecurityCheckItem) => NAMES[c.id]?.inText ?? c.title;

const TPM = 'the security chip (TPM)';
/** What is off in Startup security, such as "Memory Integrity". Empty when its headline doesn't say. */
function whatIsOff(c: SecurityCheckItem): string[] {
  const names = /([^;]+?) (?:is|are) (?:turned off|off|not enabled)$/.exec(c.headline)?.[1].trim();
  return names ? names.split(' and ').map((n) => (/^TPM\b/.test(n) ? TPM : n)) : [];
}
/** Several checks in one sentence. Startup security is called by what is off in it. */
function together(checks: SecurityCheckItem[]): { names: string; many: boolean } {
  const names = checks.flatMap((c) => { const off = c.id === 'hardware-security' && isWeak(c) ? whatIsOff(c) : []; return off.length ? off : [inText(c)]; });
  return { names: cap(joinWords(names)), many: names.length > 1 || checks.some((c) => NAMES[c.id]?.many) };
}
/** One sentence for each check that is off, one for all that could be better, one for all that gave no answer. */
function sentencesAbout(checks: SecurityCheckItem[]): string {
  const attention = checks.filter((c) => c.status === 'attention'), unknown = checks.filter(isUnknown), a = together(attention);
  return [
    ...checks.filter((c) => c.status === 'off').map((c) => sentence(c.headline)),
    attention.length && `${a.names} ${a.many ? 'are' : 'is'} worth a look.`,
    unknown.length && `${together(unknown).names} could not be checked.`,
  ].filter(Boolean).join(' ');
}

/** The short sentences of the picture. Each one stands in for exactly one sentence of the server; for any other, the server's own shows. */
function shortDate(text: string, now: Date): { day: string; month: string } | null {
  const m = /(\d{1,2}) ([A-Z][a-z]+) (\d{4})/.exec(text);
  return m && { day: `${m[1]} ${m[2]}${Number(m[3]) === now.getFullYear() ? '' : ` ${m[3]}`}`, month: `${m[2]} ${m[3]}` };
}
const hasBadge = (c: SecurityCheckItem, label: string) => c.badges.some((b) => b.label === label);
/** One line about a check that is fine, and whether it says everything its explanation does. */
export function fineText(c: SecurityCheckItem, now = new Date()): { text: string; all: boolean } {
  const e = c.explanation, h = c.headline;
  const updates = /^The last ones were installed on ([^.]+)\. Microsoft makes new ones for [^.]+? until ([^.]+)\.$/.exec(e);
  const last = updates && shortDate(updates[1], now), until = updates && shortDate(updates[2], now);
  if (last && until) return { text: `Last installed ${last.day}. Supported until ${until.month}.`, all: true };
  if (h === 'Windows Defender real-time shield is active' && e === 'Files and downloads are scanned automatically in the background to block malware.') {
    return { text: `Windows Defender checks files as they arrive.${hasBadge(c, 'Tamper Protection: On') ? ' Tamper protection is on.' : ''}`, all: true };
  }
  if (e === 'Incoming network connections are filtered across Private, Public, and Domain networks.') return { text: 'On for private, public and work networks.', all: true };
  if (h === 'Windows asks permission before apps make system changes') return { text: 'Windows asks before an app changes the system.', all: true };
  if (h === 'Remote Desktop & old SMBv1 file sharing are both off') return { text: 'Remote Desktop and old file sharing (SMBv1) are off.', all: true };
  return { text: sentence(h), all: false };
}
/** The card of a check that is worth a look: its headline and what it is about. `saysWhy` when that includes why it matters. */
export function cardText(c: SecurityCheckItem): { title: string; text: string; saysWhy?: true } {
  if (/ is not encrypted$/.test(c.headline) && c.explanation === 'Files on your drive are not encrypted. Strongly recommended for laptops; optional on a locked-down home desktop.') {
    return { title: 'Not encrypted', saysWhy: true, text: 'Encryption protects saved passwords, photos and documents if the PC or the drive is ever stolen. Strongly recommended for laptops, optional on a home desktop.' };
  }
  if (c.headline === 'Secure Boot & TPM are on; Memory Integrity is off' && c.explanation === 'Startup security is active. Turning on Memory Integrity (Core Isolation) adds extra protection against malicious drivers.') {
    return { title: 'Memory Integrity is off', saysWhy: true, text: 'Startup security stops tampering before Windows has finished starting. Memory Integrity adds protection against malicious drivers. Secure Boot and the security chip (TPM) are on.' };
  }
  // why it matters stands at the foot, as for every other check
  return { title: c.headline, text: sentence(c.explanation) };
}
/** "Open Encryption Settings" is a card's button; a row only has room for "Encryption Settings". */
export const windowsPage = (c: SecurityCheckItem) => c.actionLabel.replace(/^Open /, '');

export function splitChecks(checks: SecurityCheckItem[]) {
  return { weak: [...checks.filter((c) => c.status === 'off'), ...checks.filter((c) => c.status === 'attention')], unknown: checks.filter(isUnknown), fine: checks.filter(isFine) };
}
/** The title over the protections. */
export function protectionsTitle(checks: SecurityCheckItem[]): string {
  const { weak, unknown } = splitChecks(checks);
  if (weak.length) return `${countInWords(weak.length)} worth a look`;
  if (unknown.length) return `${countInWords(unknown.length)} could not be checked`;
  return `All ${word(checks.length)} are fine`;
}
/** "Five are fine", over the rows. */
export const areFine = (n: number) => `${countInWords(n)} ${n === 1 ? 'is' : 'are'} fine`;

// ------------------------------------------------------------ the answer

export interface Answer {
  kind: 'offline' | 'failed' | 'checking' | 'threat' | 'off' | 'look' | 'unsure' | 'fine';
  title: string;
  lead: string;
  /** What the orange dot in the menu stands for, while it is there. */
  dot: string | null;
  button: { label: string; does: 'retry' | 'again' | 'protections' | 'threats'; quiet?: boolean } | null;
}
const lookAt = (n: number) => (n === 1 ? 'Look at it' : n === 2 ? 'Look at both' : `Look at all ${word(n)}`);
const fineOf = (total: number, fine: number) => `${countInWords(total)} ${total === 1 ? 'check' : 'checks'}, ${fine === total ? (total === 1 ? 'and it is' : 'all of them') : fine === 0 ? 'none of them' : `${word(fine)} of them`} fine.`;

export function answerOf({ offline, checkup, threats, dot }: {
  offline: boolean;
  checkup: { data?: SecurityCheckupSnapshot; error?: string };
  threats: { data?: DefenderThreatHistorySnapshot; error?: string };
  /** How many things the orange dot in the menu stands for. */
  dot: number;
}): Answer {
  if (offline) return { kind: 'offline', title: 'Safety could not be checked.', lead: 'RigPulse cannot reach your PC right now.', dot: null, button: { label: 'Try again', does: 'retry' } };
  const checks = checkup.data?.checks ?? [];
  if (checkup.error && !checkup.data) return { kind: 'failed', title: 'Safety could not be checked.', lead: sentence(checkup.error), dot: null, button: { label: 'Try again', does: 'again' } };
  const checking: Answer = { kind: 'checking', title: 'Checking your protections.', lead: 'This takes a few seconds.', dot: null, button: null };
  if (!checkup.data) return checking;

  const { weak, unknown, fine } = splitChecks(checks);
  const active = threats.data?.summary.activeCount ?? 0;
  const about = sentencesAbout(checks), count = fineOf(checks.length, fine.length);
  const the = (rest: string) => (dot > 0 ? `The orange dot in the menu stands for ${rest}.` : null);
  const these = the(dot === 1 ? 'this one' : `these ${word(dot)}`);
  if (active > 0) {
    return {
      kind: 'threat',
      title: active === 1 ? 'A threat needs attention.' : `${active} threats need attention.`,
      lead: `Windows Defender has not finished dealing with ${active === 1 ? 'it' : 'them'}.${about ? ` ${about}` : ''}`,
      dot: the(`the ${dot === 1 ? 'one protection' : `${word(dot)} protections`}`),
      button: { label: lookAt(active), does: 'threats' },
    };
  }
  if (weak.length) {
    const off = weak.some((c) => c.status === 'off');
    return { kind: off ? 'off' : 'look', title: off ? 'Not fully protected.' : 'Mostly protected.', lead: `${count} ${about}`, dot: these, button: { label: lookAt(weak.length), does: 'protections' } };
  }
  if (unknown.length || !checks.length) return { kind: 'unsure', title: 'Not everything could be checked.', lead: `${count} ${about}`.trim(), dot: null, button: { label: 'See which', does: 'protections' } };
  // "Protected" also says that no threat is open, so it waits for that answer; a list that can't be read is said
  if (!threats.data && !threats.error) return checking;
  const unread = threats.data ? threats.data.defenderAvailable && !threats.data.historyReadable : true;
  return { kind: 'fine', title: 'Protected.', lead: `${count}${unread ? ' What Windows Defender found could not be read.' : ''}`, dot: null, button: { label: `See all ${word(checks.length)}`, does: 'protections', quiet: true } };
}

// ------------------------------------------------------------ the five lines

export interface State { tone: 'look' | 'ok' | 'live' | 'soft'; icon: 'alert' | 'check' | 'question' | 'camera' | 'microphone' | 'location' | 'scan' | 'undo' | 'download'; text: string }
export interface Line { state: State | null; text: string }
const notChecked: State = { tone: 'soft', icon: 'question', text: 'Could not check' };
const joined = (parts: Array<string | false | null | undefined | 0>) => parts.filter(Boolean).join(' ');

export function protectionsLine(checks: SecurityCheckItem[]): Line {
  if (!checks.length) return { state: null, text: '' };
  const { weak, unknown, fine } = splitChecks(checks);
  const state: State = weak.length ? { tone: 'look', icon: 'alert', text: `${weak.length} worth a look` }
    : unknown.length ? { tone: 'soft', icon: 'question', text: `${unknown.length} not checked` } : { tone: 'ok', icon: 'check', text: 'All fine' };
  const n = fine.length;
  const range = n > 2 ? `, from ${inText(fine[0])} to ${inText(fine[n - 1])}.` : n > 0 ? `: ${joinWords(fine.map(inText))}.` : '';
  const text = !n ? '' : n === checks.length ? `All ${word(n)}${range}` : `${unknown.length ? countInWords(n) : `The other ${word(n)}`} ${n === 1 ? 'is' : 'are'} fine${range}`;
  return { state, text: joined([text, unknown.length > 0 && `${together(unknown).names} could not be checked.`]) };
}

/** "since October", when every find is in the list and has a date. */
function sinceMonth(t: DefenderThreatHistorySnapshot, now: Date): string | null {
  const dates = t.detections.map((x) => dateOf(x.detectedAt));
  if (!dates.length || t.detections.length < t.summary.totalDetections || dates.some((d) => !d)) return null;
  return `since ${month(dates.reduce((a, b) => (a! < b! ? a : b))!, now)}`;
}
const canReadFinds = (t: DefenderThreatHistorySnapshot) => t.defenderAvailable && t.historyReadable;
/** "5 finds since October". */
export function findsTitle(t: DefenderThreatHistorySnapshot, now = new Date()): string {
  const n = t.summary.totalDetections, since = sinceMonth(t, now);
  return n === 0 ? 'No finds on record' : `${plural(n, 'find')}${since ? ` ${since}` : ''}`;
}
/** "4 dealt with, 1 allowed to stay". */
export function findsCount({ summary: s }: DefenderThreatHistorySnapshot): string {
  return [
    s.activeCount && `${s.activeCount} ${s.activeCount === 1 ? 'needs' : 'need'} attention`, s.handledCount && `${s.handledCount} dealt with`, s.allowedCount && `${s.allowedCount} allowed to stay`,
    s.ignoredCount && `${s.ignoredCount} with no action taken`, s.unknownCount && `${s.unknownCount} with an unknown result`,
  ].filter(Boolean).join(', ');
}
export const isHidden = (x: DefenderExclusionsSnapshot) => x.requiresAdmin || x.hiddenByPolicy;
/** The last scan ended with something Windows Defender could not deal with. Its list may not show that. */
const isUnsettled = (job?: DefenderActionStatus) => job?.outcome === 'needs-attention' && !job.running;
/** The title over the finds. */
export function findsHeading(t: DefenderThreatHistorySnapshot, job?: DefenderActionStatus): string {
  const n = t.summary.activeCount;
  if (n > 0) return n === 1 ? 'A threat needs attention' : `${countInWords(n)} threats need attention`;
  if (isUnsettled(job)) return 'The scan needs attention';
  if (!t.defenderAvailable) return 'No answer from Windows Defender';
  return t.historyReadable ? 'No open threats' : t.detections.length ? 'Some finds could not be read' : 'The finds could not be read';
}
export interface Fact { name: string; value: string; small: string | null }
/** The last quick scan, the last full scan, and the virus list. What Windows doesn't say is said, never guessed. */
export function scanFacts({ status: s, defenderAvailable }: DefenderThreatHistorySnapshot, now = new Date()): Fact[] {
  const scan = (name: string, at: string | null, age: number | null): Fact => {
    const ago = daysAgo(at, now) ?? (age === null ? null : age === 0 ? 'today' : `${plural(age, 'day')} ago`);
    return { name, value: ago ? cap(ago) : defenderAvailable ? 'None on record' : 'Not known', small: dayTime(at, now) };
  };
  const age = s.signatureAgeDays;
  return [
    scan('Last quick scan', s.quickScanEndTime, s.quickScanAgeDays),
    scan('Last full scan', s.fullScanEndTime, s.fullScanAgeDays),
    { name: 'Virus list', value: age === null ? 'Not known' : age === 0 ? 'Updated today' : `${plural(age, 'day')} old`, small: s.signatureVersion ? `Version ${s.signatureVersion}` : 'Managed by another antivirus, or offline' },
  ];
}
/** What became of a find. The server gives some of these a capital in every word. */
const RESULTS: Record<string, string> = { 'Needs Attention': 'Needs attention', 'No Action Taken': 'No action taken', 'Result Unknown': 'Result unknown' };
export const resultOf = (t: DefenderThreatDetectionItem) => RESULTS[t.actionLabel] ?? t.actionLabel;
/** How a scan or an update of the virus list went, short enough for one line beside the two buttons. */
export function jobSaid(j: DefenderActionStatus): string {
  const s = j.summary ?? '', caught = /^Quick Scan finished\. Windows Defender caught (\d+ threats?) and says/.exec(s)?.[1];
  if (j.outcome === 'stopped') return `The ${j.action === 'update-definitions' ? 'update' : 'scan'} was stopped before it finished.`;
  if (caught) return `Quick Scan finished. It caught ${caught}.`;
  return /^Quick Scan finished\..* could not read the threat history/.test(s) ? 'Finished, but the finds could not be read.' : sentence(s || 'Finished');
}
/** When a find was, how serious it is, and the program it came with. */
export const findMeta = (t: DefenderThreatDetectionItem, now = new Date()) =>
  [dayTime(t.detectedAt, now), t.severity === 'unknown' ? 'Severity not known' : `${t.severityLabel} severity`, t.processName && `Program: ${t.processName}`];

export function scansLine({ threats, exclusions, job, now = new Date() }: {
  threats: { data?: DefenderThreatHistorySnapshot; error?: string }; exclusions?: DefenderExclusionsSnapshot; job?: DefenderActionStatus; now?: Date;
}): Line {
  const t = threats.data, readable = t && canReadFinds(t);
  const active = t?.summary.activeCount ?? 0;
  const state: State | null = active > 0 ? { tone: 'look', icon: 'alert', text: `${active} ${active === 1 ? 'needs' : 'need'} attention` }
    : job?.running ? { tone: 'live', icon: 'scan', text: job.action === 'update-definitions' ? 'Updating the virus list' : 'Scanning now' }
      : isUnsettled(job) ? { tone: 'look', icon: 'alert', text: 'The scan needs attention' }
        : t ? (readable ? { tone: 'ok', icon: 'check', text: 'No open threats' } : notChecked) : threats.error ? notChecked : null;
  const quick = daysAgo(t?.status.quickScanEndTime, now);
  const { totalDetections: n = 0, allowedCount: stay = 0 } = t?.summary ?? {};
  const x = exclusions && !isHidden(exclusions) ? exclusions.summary.totalCount : null;
  return { state, text: joined([
    quick && `Last quick scan ${quick}.`,
    readable && `${findsTitle(t, now)}${stay ? `, ${n === 1 ? 'allowed to stay' : `${stay} of them allowed to stay`}` : ''}.`,
    x !== null && (x === 0 ? 'There are no exceptions.' : `${plural(x, 'exception')} ${x === 1 ? 'is' : 'are'} never checked.`),
  ]) };
}

export const SENSORS: Array<{ id: PrivacyCapabilityId; name: string; using: string }> = [
  { id: 'camera', name: 'Camera', using: 'the camera' }, { id: 'microphone', name: 'Microphone', using: 'the microphone' }, { id: 'location', name: 'Location', using: 'your location' },
];
/** Who uses what right now: "Discord is using the microphone". One sentence when all in use have the same apps. */
export function usageOf(entries: PrivacyAccessEntry[]): { sensors: typeof SENSORS; sentences: string[] } {
  const used = SENSORS.map((s) => ({ s, apps: [...new Set(entries.filter((e) => e.capability === s.id && e.isActiveNow).map((e) => e.appName))] })).filter((x) => x.apps.length);
  const say = (apps: string[], what: string[]) => `${joinWords(apps)} ${apps.length === 1 ? 'is' : 'are'} using ${joinWords(what)}`;
  const same = used.every((x) => x.apps.join('\n') === used[0].apps.join('\n'));
  return { sensors: used.map((x) => x.s), sentences: !used.length ? [] : same ? [say(used[0].apps, used.map((x) => x.s.using))] : used.map((x) => say(x.apps, [x.s.using])) };
}
export function accessLine(privacy: PrivacyAccessLogSnapshot | undefined, firewall: FirewallAppRulesSnapshot | undefined): Line {
  const use = privacy && usageOf(privacy.entries), open = firewall?.summary.publicUserRules;
  return {
    state: use?.sensors.length ? { tone: 'live', icon: use.sensors[0].id, text: `${cap(joinWords(use.sensors.map((s, i) => (i ? s.name.toLowerCase() : s.name))))} in use` } : null,
    text: joined([
      use && (use.sentences.length ? use.sentences.map(sentence).join(' ') : 'Camera, microphone, and location are not in use.'),
      open !== undefined && (open === 0 ? 'No firewall rule is open on public Wi-Fi.' : `${plural(open, 'firewall rule')} ${open === 1 ? 'is' : 'are'} open on public Wi-Fi.`),
    ]),
  };
}

export const restorePoints = (entries: AuditEntry[]) => entries.filter((e) => e.action === 'create-restore-point' && e.status !== 'failed');
const newest = (entries: AuditEntry[]) => entries.reduce<AuditEntry | null>((a, b) => (!a || Date.parse(b.timestamp) > Date.parse(a.timestamp) ? b : a), null);
export function undoLine(entries: AuditEntry[] | undefined, progress: { done: number; total: number } | null | undefined, now = new Date()): Line {
  if (!entries) return { state: null, text: '' };
  const { can } = undoCounts(entries);
  const first = entries.map((e) => dateOf(e.timestamp)).filter((d): d is Date => d !== null).sort((a, b) => a.getTime() - b.getTime())[0];
  const point = newest(restorePoints(entries)), on = point && day(point.timestamp, now);
  return {
    state: progress ? { tone: 'live', icon: 'undo', text: countUp(progress) } : can ? { tone: 'ok', icon: 'undo', text: `${can} can be undone` } : null,
    text: joined([
      entries.length ? `${plural(entries.length, 'change')}${first ? ` since ${inWords(first, now, { day: 'numeric', month: 'long' })}` : ''}.` : 'No changes yet.',
      point ? on && `Last restore point on ${on}.` : 'No restore point made with RigPulse yet.',
    ]),
  };
}
/** "Undoing 4 of 13". */
export const countUp = ({ done, total }: { done: number; total: number }) => (total > 0 ? `Undoing ${Math.min(done + 1, total)} of ${total}` : 'Undoing all');

const isUpdating = (u: UpdaterStatus) => ['downloading', 'verifying', 'installing'].includes(u.installState.phase);
export function rigpulseState(u: UpdaterStatus | null, updatingTo: string | null = null): State | null {
  if (updatingTo || (u && isUpdating(u))) return { tone: 'live', icon: 'download', text: `Updating to ${updatingTo ?? u!.installState.targetVersion ?? u!.latestVersion ?? 'the new version'}` };
  if (!u) return null;
  if (u.updateAvailable && u.latestVersion) return { tone: 'live', icon: 'download', text: `Version ${u.latestVersion} is ready` };
  if (u.state === 'up-to-date') return { tone: 'ok', icon: 'check', text: 'Up to date' };
  if (u.state === 'error' || u.state === 'offline') return notChecked;
  if (u.state === 'disabled') return { tone: 'soft', icon: 'question', text: 'Not checked' };
  if (u.state === 'waiting-for-files' && u.latestVersion) return { tone: 'soft', icon: 'question', text: `Version ${u.latestVersion} is not ready yet` };
  return null;
}
export const rigpulseLine = (u: UpdaterStatus | null, version: string, isAdmin: boolean | null, updatingTo: string | null = null): Line => ({
  state: rigpulseState(u, updatingTo),
  text: `Version ${version}${isAdmin === null ? '' : `, running as ${isAdmin ? 'administrator' : 'a standard user'}`}. A health report to save or copy.`,
});

// ------------------------------------------------------------ the notes of a new version

export type Note = { is: 'heading' | 'text'; text: string } | { is: 'list'; points: Array<{ text: string; more: string[] }> };

/** A line of Markdown as plain text: code and addresses stay as they are, every other sign goes. \uE002 is where the server stopped: what is still open ends there. */
function withoutSigns(line: string): string {
  const kept: string[] = [], keep = (x: string) => `\uE000${kept.push(x) - 1}\uE001`;
  return line
    // `code`, \* for a real star, and addresses are put aside
    .replace(/(?<!`)(`+)(?!`)(.+?)(?:(?<!`)\1(?!`)|`*(?=\uE002))|\\([!-/:-@[-`{-~])|<?(https?:\/\/(?:\([^\s()\uE002]*(?:\)|(?=\uE002))|[^\s()<>\]*`\uE002])+)>?/g,
      (_, _ticks, code?: string, sign?: string, address?: string) => keep(code?.trim() ?? sign ?? address ?? ''))
    // [text](address), **bold**, *italic* and _italic_
    .replace(/!?\[([^[\]\uE002]*)(?:\]\((?:[^()\uE002]|\([^()\uE002]*\))*(?:\)|(?=\uE002))|\]?(?=\uE002))/g, '$1')
    .replace(/\*\*|~~|`/g, '')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\uE002]*[^\s*\uE002])(?:\*(?![\w*])|(?=\uE002))/g, '$1')
    .replace(/(?<!\w)(_{1,3})(?=\S)([^\uE002]*?[^\s\uE002])(?:\1(?!\w)|_*(?=\uE002))/g, '$2')
    .replace(/(?:[*~]+|(?<!\w)_+|\\|[\uD800-\uDBFF])?\uE002/, '')
    .replace(/\uE000(\d+)\uE001/g, (_, i: string) => kept[Number(i)]).replace(/\s+/g, ' ').trim();
}
/** What GitHub keeps as Markdown, as headings, text, and points with the ones further in below them. The server stops after 2200 characters and puts "..." on a line below. */
export function notesOf(markdown: string): Note[] {
  const isCut = /\n\.{3}\s*$/.test(markdown), rows: Array<{ is: 'heading' | 'text' | 'point'; text: string; from: number }> = [];
  let goesOn = false;
  for (const raw of markdown.replace(/\n\.{3}\s*$/, '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').split('\n')) {
    const line = raw.replace(/^\s*(?:>\s?)+/, '').trimEnd();
    const heading = /^\s{0,3}#{1,6}(?:\s+(.*?))?(?:\s+#+)?$/.exec(line), point = /^(\s*)[-*+](?:\s+(.*))?$/.exec(line);
    // not text: an empty line, a line across, the border of a block of code, and where a [name] leads
    if (!line || /^\s*(?:([-*_=])(?:\s*\1)+|(?:```|~~~).*|\[[^\]]+\]:\s*\S*(?:\s+["'(].*)?)$/.test(line)) { goesOn = false; continue; }
    if (goesOn && !heading && !point && !/^\s*\d+[.)]\s/.test(line)) { rows.at(-1)!.text += ` ${line.trim()}`; continue; }
    if (heading) rows.push({ is: 'heading', text: (heading[1] ?? '').replace(/^\[([^[\]]+)\](?![[(])/, '$1'), from: 0 });
    else rows.push(point ? { is: 'point', text: point[2] ?? '', from: point[1].replace(/\t/g, '    ').length } : { is: 'text', text: line, from: 0 });
    goesOn = !heading;
  }
  if (isCut && rows.length) rows.at(-1)!.text += '\uE002';
  const said = rows.map((x) => ({ ...x, text: withoutSigns(x.text) })).filter((x) => x.text), end = said.at(-1);
  if (isCut && end) end.text += /[.!?:]$/.test(end.text) ? ' …' : '…';

  const notes: Note[] = [];
  let edge = 0;
  for (const { is, text, from } of said) {
    const list = notes.at(-1);
    if (is !== 'point') notes.push({ is, text });
    else if (list?.is === 'list' && from > edge + 1) list.points.at(-1)!.more.push(text);
    else { edge = from; if (list?.is === 'list') list.points.push({ text, more: [] }); else notes.push({ is: 'list', points: [{ text, more: [] }] }); }
  }
  return notes;
}

// ------------------------------------------------------------ the two labels at the PC

export interface PartLabel {
  part: 'board' | 'driveC';
  /** What it is called, what it says, and one line more. `pin` is the short form while a panel is open. */
  eyebrow: string;
  strong: string;
  small: string | null;
  pin: string;
  look: boolean;
  opens: 'threats' | 'hardware-security' | 'encryption';
}
const CHIP = 'the security chip';
function boardLabel(c: SecurityCheckItem): PartLabel {
  const on = [hasBadge(c, 'Secure Boot: On') && 'Secure Boot', c.badges.some((b) => /^TPM.*: Ready$/.test(b.label)) && CHIP, hasBadge(c, 'Memory Integrity: On') && 'Memory Integrity'].filter((x): x is string => Boolean(x));
  const small = on.length ? `${cap(joinWords(on))} ${on.length === 1 ? 'is' : 'are'} on` : null;
  const common = { part: 'board' as const, eyebrow: 'Mainboard', small, opens: 'hardware-security' as const };
  if (isUnknown(c)) return { ...common, strong: 'Startup security not checked', pin: 'Not checked', look: false };
  if (isFine(c)) return { ...common, strong: 'Startup security is on', pin: 'Startup security on', look: false };
  const off = whatIsOff(c).map((n) => (n === TPM ? CHIP : n));
  if (!off.length) return { ...common, strong: c.headline, pin: 'Worth a look', look: true };
  const names = cap(joinWords(off));
  return { ...common, strong: `${names} ${off.length === 1 ? 'is' : 'are'} off`, pin: `${cap(joinWords(off.map((n) => n.replace(/^the /, ''))))} off`, look: true };
}
function driveLabel(c: SecurityCheckItem, laptop: boolean | null, threat: DefenderThreatDetectionItem | null, drives: Drive[]): PartLabel {
  const letter = driveOf('driveC', drives)?.drive ?? /\b([A-Z]:)/.exec(c.headline)?.[1] ?? 'C:';
  const h = c.headline, weak = isWeak(c);
  // the third is how it goes on after "In the file ..., and"
  const [strong, small, also]: [string, string | null, string?] = isUnknown(c) ? ['Encryption not checked', null] : !weak ? ['Encrypted', null]
    : / is not encrypted$/.test(h) ? ['Not encrypted', laptop === null ? null : laptop ? 'Strongly recommended for laptops' : 'Optional on a home desktop', 'the drive is not encrypted']
      : / is paused$/.test(h) ? ['Encryption is paused', 'Resume it in Windows', 'drive encryption is paused']
        : / is currently encrypting$/.test(h) ? ['Still encrypting', 'It finishes in the background', 'the drive is still encrypting']
          : / is waiting to activate$/.test(h) ? ['Encryption has not started', 'Windows waits for a sign-in or a saved recovery key', 'drive encryption has not started']
            : /can't encrypt /.test(h) ? ["Can't be encrypted", 'This Windows does not offer it', "the drive can't be encrypted"] : [h, null];
  const common = { part: 'driveC' as const, eyebrow: `Drive ${letter}` };
  if (threat) {
    const file = threat.resources.find((r) => (r.kind === 'File' || r.kind === 'Archive') && driveOfPath(r.target, drives)[0] === 'driveC')?.target.split(/[\\/]/).filter(Boolean).at(-1);
    return { ...common, strong: 'A threat is on it', small: file ? `In the file ${file}${weak ? `, and ${also ?? h}` : ''}` : weak ? strong : null, pin: 'A threat is on it', look: true, opens: 'threats' };
  }
  return { ...common, strong, small, pin: strong, look: weak, opens: 'encryption' };
}
/** The mainboard's and drive C:'s. Nothing before there is an answer. */
export function labelsOf(checks: SecurityCheckItem[], threats: DefenderThreatHistorySnapshot | undefined, drives: Drive[], laptop: boolean | null): PartLabel[] {
  const board = checks.find((c) => c.id === 'hardware-security'), drive = checks.find((c) => c.id === 'encryption');
  const threat = threats?.detections.find((t) => t.isActive && partsOfFind(t, drives)[0] === 'driveC') ?? null;
  return [board && boardLabel(board), drive && driveLabel(drive, laptop, threat, drives)].filter((x): x is PartLabel => Boolean(x));
}

// ------------------------------------------------------------ exceptions of the virus scanner

export type ExceptionFilter = 'all' | 'high' | DefenderExclusionItem['type'];
const EXCEPTION_KINDS: Array<[ExceptionFilter, string]> = [['all', 'All'], ['high', 'High risk'], ['path', 'Folders'], ['extension', 'File types'], ['process', 'Apps'], ['ip', 'Addresses']];
export const fitsException = (x: DefenderExclusionItem, f: ExceptionFilter) => f === 'all' || (f === 'high' ? x.risk === 'high' : x.type === f);
/** Only the kinds there are, and the one that is chosen. */
export const exceptionFilters = (list: DefenderExclusionItem[], chosen: ExceptionFilter) =>
  EXCEPTION_KINDS.map(([id, name]) => ({ id, name, count: list.filter((x) => fitsException(x, id)).length })).filter((x) => x.count > 0 || x.id === 'all' || x.id === chosen);
/** The title over the exceptions. */
export function exceptionsHeading(x: DefenderExclusionsSnapshot): string {
  if (x.requiresAdmin) return 'Only administrators see these';
  if (x.hiddenByPolicy) return 'Windows hides the exceptions';
  const n = x.summary.totalCount;
  return n === 0 ? 'No exceptions' : `${plural(n, 'exception')} ${n === 1 ? 'is' : 'are'} never checked`;
}

// ------------------------------------------------------------ rules of the firewall

export type RuleFilter = 'public' | 'gone' | 'blocked' | 'all' | 'windows';
export const fitsRule = (r: FirewallAppRuleItem, f: RuleFilter) =>
  f === 'windows' ? r.isSystemRule : !r.isSystemRule && (f === 'all' || (f === 'public' ? r.enabled && r.allowsPublic : f === 'gone' ? r.isOrphaned : !r.enabled));
/** The counts of the whole list, also when it is too long to show all of it. */
export function ruleFilters({ summary: s }: FirewallAppRulesSnapshot): Array<{ id: RuleFilter; name: string; count: number }> {
  return [
    { id: 'public', name: 'Public Wi-Fi', count: s.publicUserRules }, { id: 'gone', name: 'App is gone', count: s.orphanedUserRules }, { id: 'blocked', name: 'Blocked', count: s.userRules - s.enabledUserRules },
    { id: 'all', name: 'All', count: s.userRules }, { id: 'windows', name: 'Windows', count: s.systemRules },
  ];
}
export const firewallTitle = (n: number) => (n === 0 ? 'No rule is open on public Wi-Fi' : `${plural(n, 'rule')} open on public Wi-Fi`);

/** One program of an app: its rule for TCP and for UDP, or one rule for something else. */
export interface RuleRow { key: string; /** What the rules of one row have in common: name, file and networks. */ program: string; name: string; tcp: FirewallAppRuleItem | null; udp: FirewallAppRuleItem | null; other: FirewallAppRuleItem | null; rules: FirewallAppRuleItem[] }
export interface RuleGroup { key: string; app: string; rows: RuleRow[] }
/** The rules by app, in the order they come. TCP and UDP of one program share a row; a third rule gets a row of its own. */
export function groupRules(rules: FirewallAppRuleItem[]): RuleGroup[] {
  const groups = new Map<string, RuleGroup>();
  for (const r of rules) {
    const key = `${r.isSystemRule ? 'windows' : 'app'}:${r.appName.toLowerCase()}`;
    let g = groups.get(key);
    if (!g) groups.set(key, g = { key, app: r.appName, rows: [] });
    const slot = r.protocol === 'TCP' ? 'tcp' : r.protocol === 'UDP' ? 'udp' : 'other';
    const program = [r.displayName, (r.resolvedPath ?? r.program).toLowerCase(), r.profiles.join()].join('|');
    let row = slot === 'other' ? undefined : g.rows.find((x) => x.program === program && !x.other && !x[slot]);
    if (!row) g.rows.push(row = { key: `${program}|${g.rows.length}`, program, name: r.displayName, tcp: null, udp: null, other: null, rules: [] });
    row[slot] = r; row.rules.push(r);
  }
  return [...groups.values()];
}
/** "App is gone, rule still open", or who makes it. */
export function makerOf(rules: FirewallAppRuleItem[]): { text: string; look: boolean } {
  const r = rules[0];
  if (r.isSystemRule) return { text: 'Protected by Windows', look: false };
  if (rules.some((x) => x.isOrphaned)) return rules.some((x) => x.isOrphaned && x.enabled) ? { text: 'App is gone, rule still open', look: true } : { text: 'App is gone, rule is blocked', look: false };
  return { text: r.publisher ?? 'Maker unknown', look: false };
}
const NETWORKS: Record<string, string> = { Private: 'private', Public: 'public', Domain: 'work', Any: 'all', Unknown: 'unknown' };
export function networksOf(r: FirewallAppRuleItem): string {
  const names = [...new Set(r.profiles.map((p) => NETWORKS[p] ?? p.toLowerCase()))];
  if (names.includes('all') || ['private', 'public', 'work'].every((n) => names.includes(n))) return 'All: private, public, and work networks';
  return names.length ? `${cap(joinWords(names))} networks` : 'Not known';
}
/** What a list of rules is about. With one app or none left in it, it says what is true of any. That the firewall is on is only said when its check says so. */
export function rulesSay(f: RuleFilter, firewallOn: boolean, apps: number): string {
  const many = apps > 1;
  if (f === 'gone') return many ? 'These apps were removed or moved, but their rules are still here.' : 'Rules can stay behind when an app is removed or moved.';
  if (f === 'blocked') return many ? 'These rules are off, so nobody can connect to these apps through them.' : 'A rule that is off lets nobody connect to its app.';
  if (f === 'windows') return 'These belong to Windows. They are locked, so nothing that Windows needs can be turned off.';
  if (f === 'all') return 'Every rule an app has in the firewall. On means that others can connect to it.';
  const on = firewallOn ? 'The firewall is on. ' : '';
  return many ? `${on}These apps ${firewallOn ? 'still ' : ''}let others connect to them, even in a café or a hotel.` : `${on}An open rule lets others connect to its app, even in a café or a hotel.`;
}
/** What a row is called: the app, and under it the name of a further program or, when that is the same, its networks. */
export const rowName = (g: RuleGroup, i: number) => {
  const row = g.rows[i], seen = [g.app, ...g.rows.slice(0, i).map((x) => x.name)].map((x) => x.toLowerCase());
  return i === 0 ? g.app : seen.includes(row.name.toLowerCase()) ? networksOf(row.rules[0]) : row.name;
};
export const portOf = (r: FirewallAppRuleItem) => (/^any$/i.test(r.localPort) ? 'Any' : r.localPort);
/** What one line says about both rules of a row, or what each one says when they differ. */
export function ofBoth(rules: FirewallAppRuleItem[], say: (r: FirewallAppRuleItem) => string): string[] {
  const all = rules.map(say);
  return all.every((x) => x === all[0]) ? all.slice(0, 1) : rules.map((r, i) => `${r.protocol}: ${all[i]}`);
}

// ------------------------------------------------------------ camera, microphone, location

/** The apps of one sensor: in use now, then the last use first, then those that never used it. */
export function appsOf(entries: PrivacyAccessEntry[], id: PrivacyCapabilityId): { used: PrivacyAccessEntry[]; never: PrivacyAccessEntry[] } {
  const own = entries.filter((e) => e.capability === id), at = (e: PrivacyAccessEntry) => dateOf(e.lastUsedAt)?.getTime() ?? 0;
  const used = own.filter((e) => e.hasUsed || e.isActiveNow).sort((a, b) => Number(b.isActiveNow) - Number(a.isActiveNow) || at(b) - at(a));
  return { used, never: own.filter((e) => !used.includes(e)).sort((a, b) => a.appName.localeCompare(b.appName)) };
}
/** The title over the three sensors: who uses what, or that nothing is in use. */
export function sensorsHeading(entries: PrivacyAccessEntry[]): string {
  const { sensors, sentences } = usageOf(entries);
  if (!sentences.length) return 'Nothing is in use now';
  return sentences.length === 1 ? sentences[0] : `${cap(joinWords(sensors.map((s) => s.name.toLowerCase())))} are in use`;
}
/** When an app last used a sensor: "In use now", "Today, 14:05", "25 Dec, 18:22", or "Never used it". */
export function lastUse(e: PrivacyAccessEntry, now = new Date()): string {
  if (e.isActiveNow) return 'In use now';
  const d = dateOf(e.lastUsedAt), days = daysAgo(e.lastUsedAt, now);
  if (!d) return e.hasUsed ? 'Used, time not known' : 'Never used it';
  return days === 'today' || days === 'yesterday' ? `${cap(days)}, ${clock(d)}` : dayTime(e.lastUsedAt, now)!;
}
/** The box about one app: what kind it is, whether it may, and since when or when it last used the sensor. */
export function aboutApp(e: PrivacyAccessEntry, now = new Date()): string[] {
  const from = dateOf(e.lastUsedStartAt), days = daysAgo(e.lastUsedStartAt, now), last = agoWithTime(e.lastUsedStopAt ?? e.lastUsedAt, now);
  const since = from && (days === 'today' ? clock(from) : days === 'yesterday' ? `yesterday at ${clock(from)}` : `${day(e.lastUsedStartAt, now)} at ${clock(from)}`);
  const use = e.isActiveNow ? (since ? `In use since ${since}` : 'In use now') : last ? `Last used ${last}` : e.hasUsed ? 'Used, time not known' : 'Never used it';
  return [e.isPackaged ? 'Microsoft Store app' : 'Desktop app', permissionOf(e), use];
}
/** "Allowed", "Blocked", or "Blocked for desktop apps". */
export function accessOf(c: PrivacyAccessLogSnapshot['capabilities'][PrivacyCapabilityId] | undefined): string {
  if (!c || c.accessState === 'unknown') return 'Not known whether Windows allows it';
  if (c.accessState === 'blocked') return 'Blocked in Windows';
  return c.desktopAccessState === 'blocked' ? 'Blocked for desktop apps' : 'Allowed in Windows';
}
const PERMISSIONS: Record<string, string> = { allow: 'Allowed', deny: 'Denied', prompt: 'Asks first', 'allowed (desktop)': 'Allowed, like every desktop app' };
export const permissionOf = (e: PrivacyAccessEntry) => PERMISSIONS[e.permission.toLowerCase()] ?? e.permission;

// ------------------------------------------------------------ changes and their undo

export const canUndo = (e: AuditEntry) => e.reversible && e.status !== 'reverted';
/** The firewall and the virus scanner are left out of Undo all: each of those is undone by itself. */
export const isSecurityChange = (e: AuditEntry) => e.action === 'toggle-firewall-rule' || e.action === 'remove-defender-exclusion';
export function undoCounts(entries: AuditEntry[]) {
  const can = entries.filter(canUndo), of = (action: string) => can.filter((e) => e.action === action).length;
  return { all: entries.length, can: can.length, bulk: can.filter((e) => !isSecurityChange(e)).length, firewall: of('toggle-firewall-rule'), exceptions: of('remove-defender-exclusion') };
}
/** The title over the changes. */
export const changesHeading = ({ all, can }: { all: number; can: number }) => (can ? `${plural(can, 'change')} can be undone` : all ? 'Nothing left to undo' : 'No changes yet');
/** "Leaves the 2 firewall changes and the removed exception alone." */
export function leavesAlone({ firewall, exceptions }: { firewall: number; exceptions: number }): string | null {
  const parts = [firewall && (firewall === 1 ? 'the firewall change' : `the ${firewall} firewall changes`), exceptions && (exceptions === 1 ? 'the removed exception' : `the ${exceptions} removed exceptions`)].filter(Boolean) as string[];
  return parts.length ? `Leaves ${joinWords(parts)} alone.` : null;
}
/** Why there is no Undo on a change. */
export const whyNoUndo = (e: AuditEntry, now = new Date()) =>
  (e.status === 'reverted' ? `Undone${day(e.revertedAt, now) ? ` ${day(e.revertedAt, now)}` : ''}` : e.status === 'failed' ? 'Did not work' : "Can't be undone");
/** How Undo all went: how many, how many were left alone, and which ones failed and why. */
export function undoneSaid(r: RevertAllResult, nameOf?: (id: string) => string | undefined): { ok: boolean; text: string; failures: string[] } {
  const left = r.leftAloneCount, skipped = r.skippedSecurityCount ?? 0;
  return {
    ok: r.failedCount === 0,
    text: joined([
      r.failedCount > 0 ? `${r.revertedCount} of ${r.totalAttempted} undone, ${r.failedCount} failed.` : r.revertedCount > 0 ? `${r.revertedCount} undone.` : 'Nothing was undone.',
      left > 0 && `${left} left alone, because the setting has changed since. Use Undo next to ${left === 1 ? 'it' : 'each one'} if you still want to go back.`,
      skipped > 0 && `${plural(skipped, 'security change')} left alone: undo ${skipped === 1 ? 'it by itself' : 'those one by one'}.`,
    ]),
    failures: r.failures.map((f) => `${nameOf?.(f.id) ?? f.summary}: ${f.error}`),
  };
}

/** Short names for eight settings: what it is, and what applying it does. `part` when it isn't Windows on drive C:. */
const TWEAKS: Record<string, [string, 'on' | 'off', Part?]> = {
  'bing-start-search': ['Web results in Start', 'off'], 'win11-start-recommendations': ['Tips in the Start menu', 'off'], 'game-dvr': ['Background game recording', 'off'],
  'hw-gpu-scheduling': ['GPU scheduling', 'on', 'gpu'], 'win11-taskbar-end-task': ['Close stuck apps from the taskbar', 'on'], 'delivery-opt': ['Sharing updates with other PCs', 'off', 'network'],
  'transparency-fx': ['Transparency effects', 'off'], 'background-apps': ['Store apps in the background', 'off'],
};
const APPS: Record<string, string> = { 'Git.Git': 'Git', 'VideoLAN.VLC': 'VLC', 'Microsoft.Edge': 'Microsoft Edge', '7zip.7zip': '7-Zip', 'Microsoft.PowerToys': 'PowerToys' };
const WINGET: Record<string, [string, string]> = { 'winget-upgrade': ['Updated', 'Update tried'], 'winget-install': ['Installed', 'Install tried'], 'winget-uninstall': ['Uninstalled', 'Uninstall tried'] };
const WINDOWS_CHECKS: Record<string, string> = { 'sfc-verify': 'Windows files', 'sfc-scan': 'Windows files', 'dism-check': 'Windows image', 'dism-scan': 'Windows image', 'dism-restore': 'Windows image' };
const HEALTH: Record<string, string> = { healthy: 'Checked, all fine', repaired: 'Repaired', repairable: 'Checked, needs a repair', corrupted: 'Checked, damaged', 'needs-reboot': 'Needs a restart' };
const PRIORITIES = ['Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High', 'RealTime'];

const quoted = (s: string) => /"(.+?)"(?= \(| startup| power plan| package| via|$)/.exec(s)?.[1] ?? /"([^"]+)"/.exec(s)?.[1];
/** Windows adds a number to some names of its own: "MicrosoftEdgeAutoLaunch_8C1F2A". */
const tidy = (s: string) => s.replace(/_[0-9A-F]{6,}$/i, '').replace(/^MicrosoftEdgeAutoLaunch$/, 'Microsoft Edge auto launch');
const field = (o: unknown, key: string): unknown => (o && typeof o === 'object' ? (o as Record<string, unknown>)[key] : undefined);
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export interface Said { name: string; what: string; parts: Part[] }
/** One change in plain words: what it was about, what happened to it, and the part of the PC it touched. What it doesn't know
 *  keeps the words of its own entry. */
export function sayChange(h: AuditEntry, drives: Drive[]): Said {
  const own: Said = { name: h.summary, what: '', parts: ['driveC'] };
  const name = quoted(h.summary), on = field(h.after, 'enabled');
  const c = (n: string | null | undefined, what: string | null | undefined, parts: Part[] = ['driveC']): Said => (n && what ? { name: n, what, parts } : { ...own, parts });
  const process = h.target.replace(/ \(PID \d+\)$/, '');
  switch (h.action) {
    case 'toggle-startup': return c(name && tidy(name), typeof on === 'boolean' ? `Startup turned ${on ? 'on' : 'off'}` : null);
    case 'toggle-scheduled-task': return c(name, typeof on === 'boolean' ? `Scheduled task turned ${on ? 'on' : 'off'}` : null);
    case 'set-service-startup': return c(name, { Disabled: 'Service turned off', Manual: 'Service starts only when needed', Automatic: 'Service starts with Windows' }[String(field(h.after, 'startType'))]);
    case 'apply-tweak': case 'reset-tweak': {
      const applied = h.action === 'apply-tweak', short = TWEAKS[h.target];
      if (short) return c(short[0], applied ? `Turned ${short[1]}` : 'Back to the Windows default', [short[2] ?? 'driveC']);
      return c(name, applied ? 'Setting applied' : 'Back to the Windows default');
    }
    case 'set-power-plan': { const plan = text(field(h.after, 'name')); return c('Power plan', plan && `Set to ${plan}`, ['cpu']); }
    case 'unlock-ultimate-power': return c('Power plan', name && `${name} added to the list`, ['cpu']);
    case 'toggle-firewall-rule': return c(text(field(h.before, 'displayName')) ?? h.summary.split(': ').slice(1).join(': '), typeof on === 'boolean' ? `${on ? 'Allowed' : 'Blocked'} in the firewall` : null, ['network']);
    case 'remove-defender-exclusion': {
      const type = field(h.before, 'type'), value = text(field(h.before, 'value'));
      return c(value, 'Checked for viruses again', type === 'ip' ? ['network'] : type === 'path' ? driveOfPath(value, drives) : NOTHING);
    }
    case 'clean-caches': { const freed = field(h.after, 'totalBytesFreed'); return c('Cleaning', typeof freed === 'number' ? `${formatBytes(freed, 1)} deleted` : null); }
    case 'create-restore-point': return c('Restore point', name && `“${name}”`);
    case 'app_update': { const v = text(field(h.after, 'version')); return h.status === 'failed' ? own : c('RigPulse', v && `Updated to ${v}`); }
    case 'winget-upgrade': case 'winget-install': case 'winget-uninstall': return c(APPS[h.target] ?? h.target, WINGET[h.action][h.status === 'failed' ? 1 : 0]);
    case 'backup-drivers': { const n = field(h.after, 'count'); return c('Driver backup', typeof n === 'number' ? `${plural(n, 'driver')} saved` : null); }
    case 'terminate': return c(process, 'Closed', NOTHING);
    case 'set-priority': {
      const [from, to] = [field(h.before, 'priority'), field(h.after, 'priority')].map((p) => PRIORITIES.indexOf(String(p)));
      return c(process, from < 0 || to < 0 || from === to ? null : to === 2 ? 'Normal priority again' : to > from ? 'Given more priority' : 'Given less priority', ['cpu']);
    }
    case 'flush-dns': return c('DNS cache', 'Emptied', NOTHING);
    case 'reset-winsock': return c('Network settings (Winsock)', 'Reset', ['network']);
    default: {
      const health = WINDOWS_CHECKS[h.action] && HEALTH[String(field(h.after, 'health'))];
      return WINDOWS_CHECKS[h.action] ? c(WINDOWS_CHECKS[h.action], health, NOTHING) : own;
    }
  }
}
/** The name a restore point was given. */
export const nameOfPoint = (e: AuditEntry) => /"(.+)"(?: \(#\d+\))?$/.exec(e.summary)?.[1] ?? e.summary;
