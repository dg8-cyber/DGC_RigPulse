// What the light in the PC says: the live numbers, the findings, the checks and the slow check.
import type { Drive, PcFinding, Signal, Slow, SlowCheckFinding } from '../shared/rig';
import { ORANGE, PARTS, PART_INDEX, led, type Look, type PartId, type PartLight } from './scene';

const WHITE: [number, number, number] = [1, 1, 1];
const BLUE = led(1.6);

function mentionsDrive(text: string, drive: string): boolean {
  const letter = drive.replace(/:$/, '').replace(/[^A-Za-z]/g, '');
  if (!letter) return false;
  return new RegExp(`(?:^|[\\s(])${letter}:(?=$|[\\s),.])`, 'i').test(text);
}
function hasExplicitDrive(text: string): boolean {
  return /(?:^|[\s(])[A-Za-z]:(?=$|[\s),.])/.test(text);
}

/** Which part a finding of the Overview belongs to, if any. */
export function partOfFinding(f: PcFinding, drives: Drive[], models: string[] = []): PartId | null {
  // a failing drive is named by its model; the first two disks are C: and D: in the picture
  if (/^drive:\d+$/.test(f.id)) {
    const matches = models
      .map((m, i) => ({ m: m.trim(), i }))
      .filter(({ m }) => m.length > 0 && f.detail.includes(m))
      .sort((a, b) => b.m.length - a.m.length);
    if (!matches.length) return null;
    // Duplicate models cannot be unambiguously assigned to C: vs D:
    const best = matches[0];
    if (matches.some((x) => x.i !== best.i && x.m === best.m)) return null;
    return best.i === 0 ? 'driveC' : best.i === 1 ? 'driveD' : null;
  }
  const drive = /^space:(.+)$/.exec(f.id)?.[1];
  if (!drive) return null;
  return driveParts(drives)[drive] ?? null;
}

/** The first two drives are the two in the picture: C: on the board, D: at the front. */
export function driveParts(drives: Drive[]): Record<string, PartId> {
  const c = drives.find((d) => /^C:/i.test(d.drive)) ?? drives[0];
  const d = drives.find((x) => x !== c);
  const map: Record<string, PartId> = {};
  if (c) map[c.drive] = 'driveC';
  if (d) map[d.drive] = 'driveD';
  return map;
}
export function driveOf(part: 'driveC' | 'driveD', drives: Drive[]): Drive | undefined {
  const map = driveParts(drives);
  return drives.find((d) => map[d.drive] === part);
}

/** Which parts the slow check blames. */
function partOfSlow(f: SlowCheckFinding, drives: Drive[]): PartId | null {
  if (f.area === 'processor' || f.area === 'apps') return 'cpu';
  if (f.area === 'memory') return 'memory';
  if (f.area === 'graphics') return 'gpu';
  if (f.area === 'drives' || f.area === 'space' || f.area === 'health') {
    const text = `${f.title} ${f.detail}`;
    const map = driveParts(drives);
    const named = Object.keys(map).find((d) => mentionsDrive(text, d));
    if (named) return map[named];
    // If an explicit drive letter was named (e.g. E:) that isn't C: or D:, don't wrongly blame C:
    return hasExplicitDrive(text) ? null : 'driveC';
  }
  return null;
}

export function partsOfSlow(findings: SlowCheckFinding[], drives: Drive[]): PartId[] {
  return [...new Set(findings.filter((f) => f.level !== 'low').map((f) => partOfSlow(f, drives)).filter((p): p is PartId => p !== null))];
}

/** Why a part is orange when its number is not the trouble itself: a few words that go under the number. */
export function reasonsFor(findings: PcFinding[], slow: SlowCheckFinding[] | null, drives: Drive[], models: string[]): Partial<Record<PartId, string>> {
  const out: Partial<Record<PartId, string>> = {};
  for (const f of findings) { const p = /^drive:/.test(f.id) ? partOfFinding(f, drives, models) : null; if (p) out[p] = 'May be failing'; }
  for (const f of slow ?? []) {
    if (f.level === 'low') continue;
    const p = partOfSlow(f, drives);
    if (!p || out[p] || f.area === 'space') continue;
    const busy = /busy (\d+%) of the time/.exec(f.detail)?.[1];
    const app = /^(.+?) is (?:using most of|keeping)/.exec(f.title)?.[1];
    out[p] = f.area === 'health' ? 'May be failing'
      : busy ? `Busy ${busy} of the time`
      : app ? `Mostly ${app}`
      : f.area === 'apps' ? (/not responding|stopped responding/i.test(f.title) ? 'Not responding' : 'Slowing your PC')
      : /running slower/i.test(f.title) ? 'Running slow'
      : /device or its driver/i.test(f.title) ? 'Driver overhead'
      : f.area === 'memory' ? 'Almost full'
      : 'At its limit';
  }
  return out;
}

interface Inputs {
  signals: Signal[];
  drives: Drive[];
  findings: PcFinding[];
  offline: boolean;
  /** 0 to 1: how many of the checks have answered. */
  checked: number;
  slow: Slow;
  hover: PartId | null;
  /** The disks' models, in the order of the hardware list. */
  models: string[];
}

export function lightsFor({ signals, drives, findings, offline, checked, slow, hover, models }: Inputs): Look {
  const load = (id: Signal['id']) => signals.find((s) => s.id === id)?.load ?? null;
  const drive = (part: 'driveC' | 'driveD') => driveOf(part, drives);
  const look = new Set(findings.map((f) => partOfFinding(f, drives, models)).filter(Boolean));
  const values: Record<PartId, number | null> = {
    cpu: load('cpu'),
    memory: load('memory'),
    gpu: load('gpu'),
    driveC: drive('driveC')?.usedPct ?? null,
    driveD: drive('driveD')?.usedPct ?? null,
  };
  // While the checks run, the parts come on one after another as answers come in
  const order: PartId[] = ['cpu', 'memory', 'gpu', 'driveC', 'driveD'];
  const blamed = !offline && slow.result && slow.result.state === 'slowed' ? partsOfSlow(slow.result.findings, drives) : null;
  const parts = Object.fromEntries(PARTS.map((id) => {
    const v = values[id];
    const known = typeof v === 'number' && Number.isFinite(v) && !offline && checked >= (order.indexOf(id) + 1) / (order.length + 1);
    const resting = blamed ? (blamed.includes(id) ? 1 : .12) : 1;
    const orange = look.has(id) || Boolean(blamed?.includes(id));
    const light: PartLight = {
      on: known ? resting : 0,
      value: known ? Math.max(.02, Math.min(1, v / 100)) : 0,
      tint: id === 'driveC' ? (orange ? ORANGE : BLUE) : orange ? ORANGE : WHITE,
      recolor: id === 'driveC' || orange ? 1 : 0,
    };
    return [id, light];
  })) as Record<PartId, PartLight>;
  const running = !offline && slow.running && !slow.result;
  return {
    room: running ? .45 : 1,
    fans: offline ? 0 : blamed ? .15 : 1,
    parts,
    hover: offline ? [] : hover ? [PART_INDEX[hover]] : blamed ? blamed.map((p) => PART_INDEX[p]) : [],
    dim: offline ? 0 : hover ? 1 : blamed ? .85 : 0,
    reveal: running ? .1 + slow.progress * .75 : -1,
    low: running ? .1 : 1,
    unlit: offline ? 0 : 1,
  };
}
