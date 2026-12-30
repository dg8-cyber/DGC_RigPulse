import type {
  ActiveSocketsSnapshot,
  AuditEntry,
  CleanerTarget,
  CuratedTweak,
  DefenderExclusionsSnapshot,
  DefenderThreatHistorySnapshot,
  DiskItem,
  DriverInventoryResult,
  FirewallAppRuleItem,
  FirewallAppRulesSnapshot,
  HardwareInventory,
  IntegrityActionItem,
  NetworkActionMeta,
  NetworkDiagSnapshot,
  OptimizerPreset,
  PowerPlan,
  PrivacyAccessLogSnapshot,
  ReliabilitySnapshot,
  RunningApp,
  ScheduledTaskItem,
  SecurityCheckupSnapshot,
  SlowCheckResult,
  StartupItem,
  SystemProfile,
  ThirdPartyServiceItem,
  WindowsOsInfo,
  WindowsUpdateDriver,
  WingetUpgradeItem,
} from '../../../src/types/rigpulse';
import raw from './fixtures.json?raw';

export type Scenario = 'typical' | 'healthy' | 'trouble' | 'checking' | 'offline';

export interface DemoTweak
  extends Omit<CuratedTweak, 'isOptimized' | 'canApply' | 'companionStates' | 'recommendedValue'> {
  recommendedValue: number;
  onByDefault?: boolean;
  companionValues?: Array<{
    registryPath: string;
    valueName: string;
    recommendedValue: number | null;
    defaultValue?: number | null;
    requiresAdmin?: boolean;
  }>;
  /** What the companion values are now, in the same order. */
  companions: Array<number | null>;
}

type RiskWords = Pick<FirewallAppRuleItem, 'risk' | 'riskLabel' | 'riskReason'>;

export type PresetBase = Pick<
  OptimizerPreset,
  'id' | 'title' | 'badge' | 'description' | 'tweakIds' | 'preferredPlan' | 'recommendedForBattery'
> &
  Partial<Pick<OptimizerPreset, 'isCustom' | 'createdAt' | 'updatedAt'>>;

export interface PcFixture {
  seed: number;
  uptimeSeconds: number;
  usableRamBytes: number;
  linkSpeedBps: number;
  adapterName: string;
  osInfo: WindowsOsInfo;
  rebootPending: boolean;
  profile: SystemProfile;
  disks: DiskItem[];
  hardware: HardwareInventory;
  security: SecurityCheckupSnapshot;
  threats: DefenderThreatHistorySnapshot;
  firewall: {
    snapshot: FirewallAppRulesSnapshot;
    on: Record<string, RiskWords>;
    off: Record<string, RiskWords>;
  };
  exclusions: DefenderExclusionsSnapshot;
  privacy: PrivacyAccessLogSnapshot;
  crashes: Record<string, ReliabilitySnapshot>;
  sockets: ActiveSocketsSnapshot;
  network: NetworkDiagSnapshot;
  drivers: DriverInventoryResult & { ok: true };
  windowsUpdates: WindowsUpdateDriver[];
  winget: WingetUpgradeItem[];
  startup: StartupItem[];
  tasks: ScheduledTaskItem[];
  services: ThirdPartyServiceItem[];
  plans: PowerPlan[];
  tweaks: DemoTweak[];
  apps: RunningApp[];
  slowCheck: SlowCheckResult;
  cleaner: CleanerTarget[];
  history: AuditEntry[];
}

interface Fixtures {
  generatedAt: string;
  presets: PresetBase[];
  integrityActions: Array<Omit<IntegrityActionItem, 'lastResult'> & { runningTitle: string }>;
  networkActions: NetworkActionMeta[];
  settings: Record<string, string>;
  pcs: Record<string, PcFixture>;
}

const TIME = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
// Dates that mean something on their own and must stay as they are
const FIXED_DAYS = new Set(['biosDate', 'installDate']);

/** Moves every time in the fixtures, so that "2 days ago" is always 2 days ago. */
function readFixtures(): Fixtures {
  const madeAt = Date.parse(/"generatedAt":"([^"]+)"/.exec(raw)?.[1] ?? '');
  const shift = Date.now() - madeAt;
  const move = (iso: string) => new Date(Date.parse(iso) + shift).toISOString();
  return JSON.parse(raw, (key, value) => {
    if (typeof value !== 'string') return value;
    if (TIME.test(value)) return move(value);
    if (DAY.test(value) && !FIXED_DAYS.has(key) && value !== '2006-06-21') return move(value).slice(0, 10);
    return value.replace(/\{\{date:([^}]+)\}\}/g, (_, iso: string) =>
      new Date(move(iso)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
    );
  });
}

export const fixtures = readFixtures();

export const fixtureFor = (scenario: Scenario): PcFixture =>
  fixtures.pcs[scenario === 'healthy' || scenario === 'trouble' ? scenario : 'typical'];
