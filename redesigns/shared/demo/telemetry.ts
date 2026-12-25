import type { DiskItem, RunningApp, TelemetrySnapshot } from '../../../src/types/rigpulse';
import type { Scenario } from '../params';
import type { PcFixture } from './fixtures';
import { seeded } from './random';

const MB = 1024 ** 2;
export const SAMPLE_MS = 1500;

interface Load {
  cpu: number;
  /** In percent of the memory, before any app is closed. */
  memory: number;
  gpu: number;
  temp: number;
  /** Bytes per second. */
  disk: number;
  diskBusy: number;
  /** Bits per second. */
  network: number;
  /** How likely it is that a burst of work starts with a reading. */
  bursts: number;
}

const LOADS: Record<'typical' | 'healthy' | 'trouble', Load> = {
  typical: { cpu: 13, memory: 62, gpu: 10, temp: 47, disk: 10 * MB, diskBusy: 6, network: 11e6, bursts: 0.02 },
  healthy: { cpu: 7, memory: 41, gpu: 4, temp: 43, disk: 2.4 * MB, diskBusy: 2, network: 4e6, bursts: 0.015 },
  trouble: { cpu: 80, memory: 91, gpu: 34, temp: 74, disk: 46 * MB, diskBusy: 41, network: 5.5e6, bursts: 0.03 },
};

/** An app that keeps a drive busy. */
export interface DriveWork {
  disk: number;
  diskBusy: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Makes one reading after another. Each value wanders around its usual level and sometimes jumps. */
export function createTelemetry(scenario: Scenario, pc: PcFixture) {
  const load = LOADS[scenario === 'healthy' || scenario === 'trouble' ? scenario : 'typical'];
  const random = seeded(pc.seed * 97);
  const spread = () => random() + random() - 1;
  const { cpuThreads, gpus } = pc.profile;
  const total = pc.usableRamBytes;
  const vramMb = Math.round(gpus[0].vramBytes / MB);
  const appsAtStart = pc.apps.reduce((sum, app) => sum + app.memoryBytes, 0);
  const isHeavy = load.cpu > 50;

  const drift = { cpu: 0, memory: 0, gpu: 0, temp: 0, disk: 0, network: 0 };
  const habit = Array.from({ length: cpuThreads }, () => 0.6 + random() * 0.8);
  let burst = 0;
  let download = 0;
  const drive: DriveWork = { disk: load.disk, diskBusy: load.diskBusy };

  return function next(at: number, uptimeSeconds: number, disks: DiskItem[], apps: RunningApp[], work: DriveWork | null = null): TelemetrySnapshot {
    drive.disk += ((work ?? load).disk - drive.disk) * 0.65;
    drive.diskBusy += ((work ?? load).diskBusy - drive.diskBusy) * 0.65;
    for (const key of Object.keys(drift) as Array<keyof typeof drift>) drift[key] = drift[key] * 0.86 + spread() * 0.34;
    burst = burst > 0.05 ? burst * 0.72 : random() < load.bursts ? 0.6 + random() * 0.4 : 0;
    download = download > 0.05 ? download * 0.9 : random() < 0.012 ? 0.5 + random() * 0.5 : 0;

    const cpuPct = clamp(load.cpu * (1 + drift.cpu * (isHeavy ? 0.14 : 0.5)) + burst * (isHeavy ? 16 : 34), 1, 100);
    const perCore = habit.map((share) => Math.round(clamp(cpuPct * share * (1 + spread() * 0.45), 0, 100)));
    const closed = appsAtStart - apps.reduce((sum, app) => sum + app.memoryBytes, 0);
    const usedBytes = clamp((load.memory / 100) * total * (1 + drift.memory * 0.014) + burst * 0.008 * total - closed, 0.12 * total, 0.985 * total);
    const gpuPct = Math.round(clamp(load.gpu * (1 + drift.gpu * 0.45) + burst * 18, 0, 100));
    const diskBytes = Math.max(20_000, drive.disk * (1 + drift.disk * (work ? 0.3 : 0.7)) * (0.75 + random() * 0.5) + burst * 210 * MB * (isHeavy ? 0.25 : 1));
    const readShare = clamp(0.58 + drift.temp * 0.3, 0.15, 0.9);
    const bits = clamp(load.network * (1 + drift.network * 0.75) * (0.8 + random() * 0.4) + download * 0.16 * pc.linkSpeedBps, 24_000, pc.linkSpeedBps * 0.94);
    const down = bits * clamp(0.86 + drift.network * 0.1, 0.5, 0.97);
    const sampledAt = new Date(at).toISOString();

    return {
      timestamp: sampledAt,
      uptimeSeconds: Math.round(uptimeSeconds),
      cpu: { totalPct: Math.round(cpuPct), perCore },
      memory: {
        totalBytes: total,
        usedBytes: Math.round(usedBytes),
        freeBytes: Math.round(total - usedBytes),
        usedPct: Math.round((usedBytes / total) * 100),
        cachedBytes: Math.round((total - usedBytes) * 0.72),
        committedBytes: Math.round(usedBytes * 1.34),
      },
      gpu: {
        name: gpus[0].name,
        utilizationPct: gpuPct,
        vramUsedMb: Math.round(vramMb * clamp(0.14 + load.gpu / 160 + drift.gpu * 0.01, 0.05, 0.97)),
        vramTotalMb: vramMb,
        tempC: Math.round(load.temp + drift.temp * 1.6 + burst * 4),
        source: /nvidia/i.test(gpus[0].name) ? 'nvidia-smi' : 'performance-counters',
      },
      diskIo: {
        readBytesPerSec: Math.round(diskBytes * readShare),
        writeBytesPerSec: Math.round(diskBytes * (1 - readShare)),
        totalBytesPerSec: Math.round(diskBytes),
        activePct: Math.round(clamp(drive.diskBusy * (1 + drift.disk * (work ? 0.15 : 0.4)) + burst * 30, 0, 100)),
        sampledAt,
      },
      networkIo: {
        rxBytesPerSec: Math.round(down / 8),
        txBytesPerSec: Math.round((bits - down) / 8),
        totalBytesPerSec: Math.round(bits / 8),
        rxBitsPerSec: Math.round(down),
        txBitsPerSec: Math.round(bits - down),
        totalBitsPerSec: Math.round(bits),
        activeAdapter: pc.adapterName,
        linkSpeedBps: pc.linkSpeedBps,
        sampledAt,
      },
      disks: disks.map((disk) => ({ ...disk })),
      apps,
    };
  };
}
