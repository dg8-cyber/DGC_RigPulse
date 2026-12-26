// What the Hardware screen shows, made from what RigPulse reads: the parts in the order of the list, the drive letters
// matched to the physical drives, the warnings, and the spec sheet that "Copy PC specs" puts on the clipboard.
import { type Drive, type HardwareInventory, formatBytes } from './rigBridge';

export type Kind = 'cpu' | 'board' | 'memory' | 'gpu' | 'drive' | 'network' | 'battery';
export type Disk = HardwareInventory['storage'][number];
export type Battery = NonNullable<HardwareInventory['batteries']>[number];

export interface DiskInfo {
  disk: Disk;
  /** Its place in RigPulse's list of physical drives. */
  index: number;
  /** The drive letters on it, when the sizes match without doubt. */
  volumes: Drive[];
}

export interface HwRow {
  id: string;
  kind: Kind;
  /** Its number in the map of the picture (1 processor ... 7 network), or 0 when it is not in the picture. */
  part: number;
  name: string;
  /** The short name of the model, for the list. */
  model: string;
  look: boolean;
  /** A few words on why it is worth a look, as in "getting full". */
  reason?: string;
  disk?: DiskInfo;
  battery?: Battery;
}

/** Where each part's pin sits in the 3D scene, and on which side its label goes. From hardware/a.html. */
export const PIN_POINTS: Record<number, { p: [number, number, number]; left: boolean }> = {
  1: { p: [-.9, 3.2, -.2], left: true },
  6: { p: [.22, 2.43, -.53], left: false },
  2: { p: [-.12, 3.02, -.12], left: false },
  4: { p: [-1.48, 1.5, .86], left: true },
  3: { p: [-.5, 2.2, -.44], left: true },
  5: { p: [1.15, 1.08, 1.03], left: false },
  7: { p: [-1.64, 2.62, -.47], left: true },
};

/** Matches Windows drive letters to their physical drives: uses exact OS partition-to-disk mapping when available,
 *  falling back to size matching only when partition mapping was not reported (e.g. legacy/mock data). */
export function matchDisks(storage: Disk[], volumes: Drive[]): DiskInfo[] {
  const info: DiskInfo[] = storage.map((disk, index) => ({ disk, index, volumes: [] }));
  const byLetter = new Map(volumes.map((v) => [v.drive.toUpperCase(), v]));
  const matched = new Set<string>();
  const hasPartitionMap = storage.some((d) => Array.isArray(d.driveLetters));

  if (hasPartitionMap) {
    for (const item of info) {
      for (const letter of item.disk.driveLetters ?? []) {
        const key = letter.toUpperCase();
        const vol = byLetter.get(key);
        if (vol && !matched.has(key)) {
          item.volumes.push(vol);
          matched.add(key);
        }
      }
    }
    // Only fall back to size matching for physical disks whose partition map was not provided
    for (const v of volumes) {
      const key = v.drive.toUpperCase();
      if (matched.has(key)) continue;
      const fits = info.filter(
        ({ disk }) =>
          !Array.isArray(disk.driveLetters) &&
          disk.sizeBytes > 0 &&
          v.totalBytes <= disk.sizeBytes * 1.002 &&
          v.totalBytes >= disk.sizeBytes * 0.9
      );
      if (fits.length === 1 && fits[0].volumes.length === 0) {
        fits[0].volumes.push(v);
        matched.add(key);
      }
    }
    return info;
  }

  for (const v of volumes) {
    const fits = info.filter(({ disk }) => disk.sizeBytes > 0 && v.totalBytes <= disk.sizeBytes * 1.002 && v.totalBytes >= disk.sizeBytes * 0.9);
    if (fits.length === 1 && fits[0].volumes.length === 0) fits[0].volumes.push(v);
  }
  return info;
}

const ORDINAL = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth'];
const TB = 1024 ** 4;
/** Sizes are rounded as the Overview rounds them. */
const sizeOf = (b: number) => formatBytes(b, b >= TB ? 1 : 0);
/** "Samsung SSD 980 PRO 500GB" becomes "Samsung 980 PRO": the brand and the model, without the kind and the size. */
export function shortDisk(model: string): string {
  const s = model.replace(/\b(SSD|HDD|NVMe)\b/gi, '').replace(/\b\d+(\.\d+)?\s?(GB|TB)\b/gi, '').replace(/\s+/g, ' ').trim();
  // Crucial names its drives by part number: "Crucial CT2000MX500SSD1" is a Crucial MX500, "CT2000P3PSSD8" is a Crucial P3 Plus
  const crucial = /^(Crucial\s+)?CT\d+(MX|BX|P)(\d+)(P)?(?=SSD|\b)/i.exec(s);
  if (crucial) return `Crucial ${crucial[2].toUpperCase()}${crucial[3]}${crucial[4] ? ' Plus' : ''}`;
  return s || model;
}
export const shortCpu = (name: string) => name.replace(/\s+\d+-Core Processor$/i, '').replace(/\((R|TM)\)/g, '').replace(/\s+CPU\s+@.*$/i, '').replace(/\s+/g, ' ').trim();
export const shortNet = (d: string) => d.replace(/\s+Family Controller$/i, '').replace(/^Realtek PCIe /i, 'Realtek ').replace(/\(R\)/g, '').trim();
export const boardName = (hw: HardwareInventory) => hw.motherboard.product || hw.motherboard.systemModel || 'Mainboard';
export const makerOf = (m: string | undefined) =>
  (m ?? '')
    .replace(/^ASUSTeK COMPUTER INC\.?$/i, 'ASUS')
    .replace(/^Micro-Star International\b.*$/i, 'MSI')
    .replace(/\s+(Technology|Corporation|Co\.,? Ltd\.?|Inc\.?)\b.*$/i, '')
    .trim();
export const boardModel = (hw: HardwareInventory) => [makerOf(hw.motherboard.manufacturer), hw.motherboard.product].filter(Boolean).join(' ') || hw.motherboard.systemModel || '—';

/** The adapter that carries the traffic: the first one that is up. */
export const mainAdapter = (hw: HardwareInventory) => hw.network.find((n) => /^up$/i.test(n.status)) ?? hw.network[0];

/** Why a drive is worth a look, if it is. */
export function diskReason(d: DiskInfo): string | undefined {
  if (/^(warning|unhealthy)$/i.test(d.disk.healthStatus)) return 'may be failing';
  const s = d.disk.smart;
  if (s?.wearStatus === 'critical') return 'almost worn out';
  if (s?.thermalStatus === 'hot') return 'running hot';
  const full = d.volumes.map((v) => v.freePct).sort((a, b) => a - b)[0];
  if (full !== undefined && full < 10) return 'almost full';
  if (full !== undefined && full < 20) return 'getting full';
  if (s?.wearStatus === 'warning') return 'wearing out';
  return undefined;
}

export function rowsOf(hw: HardwareInventory, volumes: Drive[]): HwRow[] {
  const rows: HwRow[] = [];
  rows.push({ id: 'cpu', kind: 'cpu', part: 1, name: 'Processor', model: shortCpu(hw.cpu.name), look: false });
  const secureOff = hw.motherboard.secureBoot === false;
  rows.push({ id: 'board', kind: 'board', part: 6, name: 'Mainboard', model: boardModel(hw), look: secureOff, reason: secureOff ? 'Secure Boot off' : undefined });
  const mods = hw.memory.modules;
  const same = mods.length > 0 && mods.every((m) => m.capacityBytes === mods[0].capacityBytes);
  const type = mods[0]?.typeLabel ?? '';
  rows.push({ id: 'memory', kind: 'memory', part: 2, name: 'Memory', model: same && mods.length > 1 ? `${mods.length} × ${formatBytes(mods[0].capacityBytes, 0)} ${type}`.trim() : `${formatBytes(hw.memory.totalInstalledBytes, 0)} ${type}`.trim(), look: false });
  hw.gpus.forEach((g, i) => {
    const bad = g.status !== null && !/^(ok|working)$/i.test(g.status);
    rows.push({ id: `gpu:${i}`, kind: 'gpu', part: i === 0 ? 4 : 0, name: hw.gpus.length > 1 ? `Graphics ${i + 1}` : 'Graphics', model: g.name, look: bad, reason: bad ? `says “${g.status}”` : undefined });
  });
  // the drive with C: on it is the one on the board in the picture; the next one stands at the front
  const disks = matchDisks(hw.storage, volumes);
  const letter = (d: DiskInfo) => d.volumes[0]?.drive.toUpperCase() ?? '';
  const sorted = [...disks].sort((a, b) => {
    const la = letter(a), lb = letter(b);
    if (la && !lb) return -1;
    if (!la && lb) return 1;
    if (la < lb) return -1;
    if (la > lb) return 1;
    return a.index - b.index;
  });
  sorted.forEach((d, i) => {
    const reason = diskReason(d);
    const name = d.volumes.length ? `Drive ${d.volumes.map((v) => v.drive).join(' ')}` : sorted.length > 1 ? `${ORDINAL[i] ?? `Drive ${i + 1}`}${ORDINAL[i] ? ' drive' : ''}` : 'Drive';
    rows.push({ id: `disk:${d.index}`, kind: 'drive', part: i === 0 ? 3 : i === 1 ? 5 : 0, name, model: shortDisk(d.disk.model), look: Boolean(reason), reason, disk: d });
  });
  if (hw.network.length) {
    const up = hw.network.some((n) => /^up$/i.test(n.status));
    rows.push({ id: 'network', kind: 'network', part: 7, name: 'Network', model: shortNet(mainAdapter(hw).description || mainAdapter(hw).name), look: !up, reason: up ? undefined : 'not connected' });
  }
  (hw.batteries ?? []).forEach((b, i) => {
    const worn = b.healthStatus === 'degraded';
    rows.push({ id: `battery:${i}`, kind: 'battery', part: 0, name: (hw.batteries ?? []).length > 1 ? `Battery ${i + 1}` : 'Battery', model: b.name, look: worn, reason: worn ? 'worn' : undefined, battery: b });
  });
  return rows;
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
export const inWords = (n: number) => WORDS[n] ?? String(n);

/** The sentence under the title: how many parts, and which ones to watch. */
export function summaryOf(rows: HwRow[]): string {
  const looks = rows.filter((r) => r.look);
  const broken = looks.filter((r) => r.reason === 'may be failing' || r.reason?.startsWith('says'));
  const start = `${inWords(rows.length)} parts${broken.length ? '' : ', all working'}.`;
  if (looks.length === 0) return `${start} Nothing needs a look.`;
  if (looks.length === 1) return `${start} ${looks[0].name} is the one to watch: it ${said(looks[0].reason ?? '')}.`;
  const parts = looks.map((r) => `${r.name} ${said(r.reason ?? '')}`);
  return `${start} ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}.`;
}
/** A reason as the end of a sentence: "getting full" becomes "is getting full". */
const said = (reason: string) => (/^(may|says)\b/.test(reason) ? reason : /^Secure Boot/.test(reason) ? `has ${reason}` : `is ${reason}`);

export function scannedAgo(iso: string | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const min = Math.max(0, Math.floor((now - t) / 60000));
  if (min < 1) return 'Scanned just now';
  if (min < 60) return `Scanned ${min === 1 ? 'a minute' : `${min} minutes`} ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `Scanned ${h === 1 ? 'an hour' : `${h} hours`} ago`;
  return `Scanned ${new Date(t).toLocaleDateString()}`;
}

// ------------------------------------------------------------ the spec sheet, word for word that of today's Hardware view

const formatWh = (mwh: number | null) => (mwh === null || !Number.isFinite(mwh) || mwh <= 0 ? '—' : `${(mwh / 1000).toFixed(1)} Wh`);

export function specSheet(hw: HardwareInventory): string {
  const gpuLines = hw.gpus
    .map((g) => `- **GPU:** ${g.name} (${g.vramBytes > 0 ? `${formatBytes(g.vramBytes, 0)} VRAM` : 'Shared VRAM'}${g.resolution ? `, ${g.resolution}${g.refreshRateHz ? ` @ ${g.refreshRateHz} Hz` : ''}` : ''})`)
    .join('\n');
  const speed = hw.memory.modules[0]?.speedMhz;
  const memType = hw.memory.modules[0]?.typeLabel || 'RAM';
  const board = [hw.motherboard.manufacturer, hw.motherboard.product].filter(Boolean).join(' ');
  const storageLines = hw.storage
    .map((d) => {
      const bits: string[] = [];
      if (d.smart?.status === 'available') {
        if (d.smart.healthRemainingPct !== null) bits.push(`${d.smart.healthRemainingPct}% life`);
        if (d.smart.temperatureC !== null) bits.push(`${d.smart.temperatureC}°C`);
      }
      return `- **Storage:** ${d.model} (${formatBytes(d.sizeBytes, 0)} ${d.busType} ${d.mediaType}${bits.length > 0 ? `, ${bits.join(', ')}` : ''})`;
    })
    .join('\n');
  const dimms = hw.memory.modules.length > 0 ? ` (${hw.memory.modules.length} stick${hw.memory.modules.length === 1 ? '' : 's'})` : '';
  const batteryLines = (hw.batteries ?? [])
    .map((b) => {
      const bits: string[] = [];
      if (b.healthPct !== null) bits.push(`${b.healthPct}% health`);
      if (b.fullChargedCapacityMwh !== null && b.designCapacityMwh !== null) bits.push(`${formatWh(b.fullChargedCapacityMwh)} / ${formatWh(b.designCapacityMwh)}`);
      if (b.cycleCount !== null) bits.push(`${b.cycleCount} cycles`);
      return `- **Battery:** ${b.name}${bits.length > 0 ? ` (${bits.join(', ')})` : ''}`;
    })
    .join('\n');
  return [
    '### PC Specifications',
    `- **CPU:** ${hw.cpu.name} (${hw.cpu.cores}C / ${hw.cpu.threads}T)`,
    gpuLines,
    `- **Memory:** ${formatBytes(hw.memory.totalInstalledBytes, 0)} ${memType}${speed ? ` @ ${speed} MT/s` : ''}${dimms}`,
    `- **Motherboard:** ${board || 'Unknown'}${hw.motherboard.biosVersion ? ` (BIOS ${hw.motherboard.biosVersion})` : ''}`,
    storageLines,
    batteryLines,
    `- **OS:** ${hw.os.caption || 'Windows'}${hw.os.build ? ` (Build ${hw.os.build})` : ''}`,
  ].filter(Boolean).join('\n');
}

export { formatWh, sizeOf };
