// What the light in the PC says: the live numbers, the findings, the checks and the slow check.
import type { Drive, PcFinding, Signal, Slow, SlowCheckFinding } from '../shared/rig';
import { ORANGE, PARTS, PART_INDEX, led, type Look, type PartId, type PartLight } from './scene';

const WHITE: [number, number, number] = [1, 1, 1];
const BLUE = led(1.6);

/** Which part a finding of the Overview belongs to, if any. */
export function partOfFinding(f: PcFinding, drives: Drive[], models: string[] = []): PartId | null {
  // a failing drive is named by its model; the first two disks are C: and D: in the picture
  if (/^drive:\d+$/.test(f.id)) {
    const i = models.findIndex((m) => m && f.detail.includes(m));
    return i === 0 ? 'driveC' : i === 1 ? 'driveD' : null;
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
export function partsOfSlow(findings: SlowCheckFinding[], drives: Drive[]): PartId[] {
  const out = new Set<PartId>();
  const map = driveParts(drives);
  for (const f of findings) {
    if (f.level === 'low') continue;
    if (f.area === 'processor' || f.area === 'apps') out.add('cpu');
    if (f.area === 'memory') out.add('memory');
    if (f.area === 'graphics') out.add('gpu');
    if (f.area === 'drives' || f.area === 'space' || f.area === 'health') {
      const named = Object.keys(map).find((d) => `${f.title} ${f.detail}`.includes(d));
      out.add(named ? map[named] : 'driveC');
    }
  }
  return [...out];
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
  const blamed = slow.result && slow.result.state === 'slowed' ? partsOfSlow(slow.result.findings, drives) : null;
  const parts = Object.fromEntries(PARTS.map((id) => {
    const v = values[id];
    const known = v !== null && !offline && checked >= (order.indexOf(id) + 1) / (order.length + 1);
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
  const running = slow.running && !slow.result;
  return {
    room: 1,
    fans: offline ? 0 : blamed ? .15 : 1,
    parts,
    hover: hover ? [PART_INDEX[hover]] : blamed ? blamed.map((p) => PART_INDEX[p]) : [],
    dim: hover ? 1 : blamed ? .85 : 0,
    reveal: running ? .1 + slow.progress * .75 : -1,
    low: running ? .1 : 1,
  };
}
