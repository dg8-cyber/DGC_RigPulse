export type NavSection =
  | 'overview'
  | 'hardware'
  | 'cleaner'
  | 'optimizer'
  | 'security'
  | 'diagnostics'
  | 'drivers'
  | 'safety';

/** The tabs of other screens that a button can open directly. */
export type LinkedTab = 'caches' | 'storage' | 'tweaks' | 'startup' | 'tasks' | 'services' | 'checkup' | 'threats' | 'exclusions' | 'firewall' | 'privacy' | 'restore' | 'rigpulse' | 'network' | 'reliability';

export interface GpuStaticInfo {
  name: string;
  driverVersion: string | null;
  driverDate: string | null;
  vramBytes: number;
  vendor: string | null;
}

export interface SystemProfile {
  hostname: string;
  platform: string;
  arch: string;
  isAdmin: boolean;
  osCaption: string;
  osVersion: string;
  osBuild: string;
  cpuName: string;
  cpuCores: number;
  cpuThreads: number;
  cpuMaxMhz: number;
  totalRamBytes: number;
  boardManufacturer: string;
  boardProduct: string;
  biosVersion: string;
  biosDate: string | null;
  hasBattery?: boolean;
  gpus: GpuStaticInfo[];
}

/** Compares the Windows account the service runs as with the one that is signed in. */
export interface AccountStatus {
  status: 'same' | 'different' | 'unknown';
  personalFeaturesAvailable: boolean;
  title: string | null;
  lines: string[];
  reason: string | null;
}

export type SignatureStatus = 'verified' | 'unsigned' | 'invalid' | 'unknown';

/** One of the programs that an app consists of. */
export interface AppProgram {
  pid: number;
  name: string;
  memoryBytes: number;
  /** Null when Windows did not say it. */
  priority: string | null;
  startTime: string | null;
  signatureStatus: SignatureStatus;
  signerName: string | null;
  /** No other program of the app has started it. When all of these end, the app is closed. */
  isMain: boolean;
  isProtected: boolean;
}

export interface RunningApp {
  id: string;
  /** The name people know it by, such as "Google Chrome". */
  name: string;
  /** "own" is RigPulse itself. */
  kind: 'app' | 'browser' | 'sync' | 'service' | 'windows' | 'own';
  memoryBytes: number;
  canClose: boolean;
  programCount: number;
  /** Only the biggest ones, with the main programs first. */
  programs: AppProgram[];
}

export interface DiskItem {
  drive: string;
  label: string;
  totalBytes: number;
  freeBytes: number;
}

export interface DiskIoMetrics {
  readBytesPerSec: number;
  writeBytesPerSec: number;
  totalBytesPerSec: number;
  /** How much of the time the busiest drive was working. Null until it has been measured. */
  activePct: number | null;
  sampledAt: string | null;
}

export interface NetworkIoMetrics {
  rxBytesPerSec: number;
  txBytesPerSec: number;
  totalBytesPerSec: number;
  rxBitsPerSec: number;
  txBitsPerSec: number;
  totalBitsPerSec: number;
  activeAdapter: string | null;
  linkSpeedBps: number | null;
  sampledAt: string | null;
}

export interface TelemetrySnapshot {
  timestamp: string;
  uptimeSeconds: number;
  cpu: {
    totalPct: number;
    perCore: number[];
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPct: number;
    cachedBytes: number | null;
    committedBytes: number | null;
  };
  gpu: {
    name: string;
    utilizationPct: number | null;
    vramUsedMb: number | null;
    vramTotalMb: number | null;
    tempC: number | null;
    source: string;
  };
  diskIo?: DiskIoMetrics;
  networkIo?: NetworkIoMetrics;
  disks: DiskItem[];
  /** The apps that use the most memory. */
  apps: RunningApp[];
}

export interface CleanerTarget {
  id: string;
  name: string;
  category: 'system' | 'gpu' | 'browser' | 'dev';
  risk: 'safe' | 'moderate';
  requiresAdmin: boolean;
  description: string;
  paths: string[];
  exists: boolean;
  ok?: boolean;
  bytes: number;
  files: number;
  truncated: boolean;
  /** Why this can't be cleaned right now, for example while Windows is updating. */
  blockedReason?: string | null;
}

export interface CleanerScanResult {
  scannedAt: string;
  totalReclaimableBytes: number;
  targets: CleanerTarget[];
}

export interface WindowsOsInfo {
  release: string;
  build: number | null;
  family: 'win11' | 'win10' | 'legacy' | 'unknown';
  label: string;
}

export interface PowerPlan {
  guid: string;
  name: string;
  active: boolean;
}

export interface PowerPlansResponse {
  ok: true;
  plans: PowerPlan[];
  hasUltimatePerformance: boolean;
  supportsUltimateUnlock: boolean;
  osInfo?: WindowsOsInfo;
}

export interface StartupItem {
  id: string;
  scope: 'HKCU' | 'HKLM';
  runKey: 'Run' | 'Run32' | 'StartupFolder' | 'StoreApp';
  name: string;
  displayName: string;
  command: string;
  enabled: boolean;
  requiresAdmin: boolean;
  executablePath?: string | null;
  targetExists?: boolean | null;
  fileSizeBytes?: number | null;
  publisher?: string | null;
  fileDescription?: string | null;
  signatureStatus?: SignatureStatus;
  signerName?: string | null;
  impact: 'high' | 'medium' | 'low' | 'orphaned' | null;
  impactReason: string | null;
}

export interface StartupItemsResponse {
  ok: true;
  items: StartupItem[];
  storeAppsRead: boolean;
}

export interface ScheduledTaskItem {
  id: string;
  taskName: string;
  taskPath: string;
  state: string;
  enabled: boolean;
  author: string | null;
  description: string | null;
  action: string;
  lastRunTime: string | null;
  nextRunTime: string | null;
  requiresAdmin: boolean;
}

export interface ThirdPartyServiceItem {
  name: string;
  displayName: string;
  state: string;
  startType: 'Automatic' | 'Manual' | 'Disabled';
  pathName: string;
  company: string | null;
  description: string | null;
  // Recognized by name, so null can also mean that RigPulse doesn't know it.
  kind: 'security' | 'anti-cheat' | null;
  requiresAdmin: boolean;
}

export interface CuratedTweakCompanionState {
  registryPath: string;
  valueName: string;
  requiresAdmin: boolean;
  enforced: boolean;
  exists: boolean;
  currentValue: number | null;
  recommendedValue: number | null;
  isOptimized: boolean;
}

export interface CuratedTweak {
  id: string;
  title: string;
  category: string;
  risk: 'safe' | 'moderate';
  requiresAdmin: boolean;
  rebootRequired: boolean;
  desktopOnly?: boolean;
  minBuild?: number;
  maxBuild?: number;
  osSupportLabel?: string;
  description: string;
  // What someone will notice, in plain words.
  effect: string;
  registryPath: string;
  valueName: string;
  recommendedValue: number;
  defaultValue: number | null;
  recommendedLabel: string;
  defaultLabel: string;
  currentValue: number | null;
  exists: boolean;
  // Also true without a value of its own, when that is what Windows does by default.
  isOptimized: boolean;
  companionStates?: CuratedTweakCompanionState[];
  supported: boolean;
  unsupportedReason: string | null;
  canApply: boolean;
}

export interface OptimizerPreset {
  id: string;
  title: string;
  badge: string;
  description: string;
  tweakIds: string[];
  preferredPlan: 'high' | 'balanced' | null;
  recommendedForBattery: boolean;
  isCustom?: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
  // Exactly what applying it changes on this PC right now, and what it leaves out.
  changes: Array<{ id: string; title: string; effect: string; rebootRequired: boolean }>;
  skipped: Array<{ id: string; title: string; reason: string }>;
  powerPlanChange: { from: string | null; to: string } | null;
  applicableCount: number;
  optimizedCount: number;
  pendingCount: number;
  adminSkippedCount: number;
  batterySkippedCount: number;
  /** Tweaks from another version of RigPulse */
  unknownTweakCount: number;
  requiresReboot: boolean;
}

export interface PresetApplyResult {
  ok: true;
  presetId: string;
  presetTitle: string;
  applied: Array<{ id: string; title: string }>;
  alreadyOptimized: Array<{ id: string; title: string }>;
  skipped: Array<{ id: string; title: string; reason: string }>;
  failed: Array<{ id: string; title: string; error: string }>;
  powerPlanSwitched: string | null;
  rebootRequired: boolean;
}

export interface RevertResult {
  ok: true;
  revertedId: string;
  alsoRevertedIds: string[];
}

export interface AuditHistory {
  ok: true;
  entries: AuditEntry[];
  dataDir: string;
  // null when Undo All isn't running.
  undoAllProgress: { done: number; total: number } | null;
}

export interface RevertAllResult {
  ok: true;
  totalAttempted: number;
  revertedCount: number;
  failedCount: number;
  skippedSecurityCount?: number;
  leftAloneCount: number;
  revertedIds: string[];
  failures: Array<{ id: string; summary: string; error: string }>;
}

export interface RunningJob {
  id: string;
  kind: string;
  title: string;
  startedAt: string;
  /** What stopping leaves behind. Null when the job can't be stopped. */
  stopNote: string | null;
  stopping: boolean;
}

export interface IntegrityRunResult {
  actionId: string;
  title: string;
  mode: 'read-only' | 'repair';
  ranAt: string;
  durationMs: number;
  exitCode: number;
  health:
    | 'healthy'
    | 'repairable'
    | 'repaired'
    | 'corrupted'
    | 'needs-reboot'
    | 'error'
    | 'stopped'
    | 'unknown';
  summary: string;
  output: string;
}

export interface IntegrityActionItem {
  id: string;
  title: string;
  commandPreview: string;
  mode: 'read-only' | 'repair';
  estimatedTime: string;
  requiresAdmin: boolean;
  description: string;
  lastResult: IntegrityRunResult | null;
}

export interface IntegrityOverview {
  ok: true;
  isAdmin: boolean;
  osInfo: WindowsOsInfo;
  /** Each value is null when Windows could not be checked. */
  pendingReboot: {
    rebootPending: boolean | null;
    cbsPending: boolean | null;
    windowsUpdatePending: boolean | null;
    pendingFileRenames: boolean | null;
  };
  runningJob: { actionId: string; startedAt: string } | null;
  actions: IntegrityActionItem[];
}

export interface NetworkAdapterDiag {
  interfaceIndex: number;
  name: string;
  description: string;
  status: string;
  linkSpeed: string;
  ipv4: string | null;
  ipv6: string | null;
  gateway: string | null;
  dnsServers: string[];
  dhcpEnabled: boolean | null;
}

export interface TcpGlobalSettings {
  autoTuningLevel: string;
  congestionProvider: string;
  ecnCapability: string;
  timestamps: string;
  scalingHeuristics: string;
  initialRtoMs: number | null;
}

export interface NetworkActionMeta {
  id: string;
  title: string;
  commandPreview: string;
  requiresAdmin: boolean;
  rebootRequired: boolean;
  description: string;
}

export interface NetworkDiagSnapshot {
  ok: true;
  scannedAt: string;
  isAdmin: boolean;
  /** False when Windows did not say which adapters there are. The list is empty then. */
  adaptersReadable: boolean;
  adapters: NetworkAdapterDiag[];
  tcp: TcpGlobalSettings | null;
  dnsCacheCount: number | null;
  actions: NetworkActionMeta[];
}

export interface NetworkPingTarget {
  id: string;
  label: string;
  host: string;
  kind: 'lan' | 'internet';
  sent: number;
  received: number;
  lossPct: number;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
  jitterMs: number | null;
  status: 'good' | 'degraded' | 'unreachable';
}

export interface DnsBenchmarkItem {
  domain: string;
  ok: boolean;
  latencyMs: number;
  resolvedAddress: string | null;
  recordCount: number;
  error: string | null;
}

export interface NetworkProbeResult {
  ok: true;
  pingError?: string | null;
  probedAt: string;
  summary: {
    gatewayMs: number | null;
    avgInternetMs: number | null;
    avgDnsMs: number | null;
    dnsOkCount: number;
    dnsTotalCount: number;
  };
  pingTargets: NetworkPingTarget[];
  dnsResults: DnsBenchmarkItem[];
}

export type ReliabilityCategory = 'bsod-power' | 'app-crash' | 'driver-hw';
export type ReliabilitySeverity = 'critical' | 'error' | 'warning';

export interface ReliabilityEventItem {
  id: string;
  timestamp: string | null;
  logName: string;
  eventId: number;
  provider: string;
  category: ReliabilityCategory;
  severity: ReliabilitySeverity;
  title: string;
  targetApp: string | null;
  faultingModule: string | null;
  errorCode: string | null;
  summary: string;
  details: string;
  /** What else Windows wrote about the same crash. */
  otherEntries?: ReliabilityEventItem[];
}

export interface ReliabilityMinidumpItem {
  name: string;
  modifiedAt: string | null;
  sizeBytes: number;
}

export interface ReliabilitySnapshot {
  ok: true;
  scannedAt: string;
  days: number;
  /** Event categories whose Windows log could not be read. Their counts are not a real zero. */
  unreadable: ReliabilityCategory[];
  minidumpsReadable: boolean;
  summary: {
    totalEvents: number;
    bsodPowerCount: number;
    appCrashCount: number;
    driverHardwareCount: number;
    minidumpCount: number;
    status: 'stable' | 'attention' | 'critical' | 'unknown';
    verdict: string;
    topCrashingApps: Array<{ name: string; count: number }>;
  };
  minidumps: ReliabilityMinidumpItem[];
  events: ReliabilityEventItem[];
}

export type SocketProtocol = 'TCP' | 'UDP';
export type SocketScope = 'loopback' | 'lan' | 'wildcard' | 'external';

export interface ActiveSocketItem {
  id: string;
  protocol: SocketProtocol;
  state: string;
  scope: SocketScope;
  localAddress: string;
  localPort: number;
  remoteAddress: string | null;
  remotePort: number | null;
  pid: number;
  processName: string;
  executablePath: string | null;
  company: string | null;
  serviceHint: string | null;
  isSystemProcess: boolean;
}

export interface ActiveSocketsSnapshot {
  ok: true;
  scannedAt: string;
  isAdmin: boolean;
  truncated: boolean;
  unreadable?: Array<'tcp' | 'udp'>;
  summary: {
    totalSockets: number;
    listeningCount: number;
    establishedCount: number;
    udpCount: number;
    externalCount: number;
    wildcardListeningCount: number;
    wildcardTcpListeningCount: number;
    uniqueProcesses: number;
  };
  sockets: ActiveSocketItem[];
}

export interface StorageDriveSummary {
  drive: string;
  rootPath: string;
  label: string;
  fileSystem: string | null;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPct: number;
  freePct: number;
}

export interface StorageQuickShortcut {
  id: string;
  label: string;
  path: string;
  category: 'user' | 'system' | 'apps';
}

export interface StorageSystemHog {
  id: string;
  label: string;
  path: string;
  bytes: number;
  kind: 'file' | 'directory';
  note: string;
}

export interface StorageOverview {
  ok: true;
  scannedAt: string;
  drives: StorageDriveSummary[];
  shortcuts: StorageQuickShortcut[];
  systemHogs: StorageSystemHog[];
}

export interface StorageEntryItem {
  name: string;
  path: string;
  kind: 'directory' | 'file';
  bytes: number;
  fileCount: number;
  dirCount: number;
  sharePct: number;
  modifiedAt: string | null;
  truncated: boolean;
  accessDenied: boolean;
}

export interface StorageLargeFileItem {
  name: string;
  path: string;
  relativePath: string;
  bytes: number;
  extension: string | null;
  modifiedAt: string | null;
}

export interface StorageAnalysisResult {
  ok: true;
  scannedAt: string;
  rootPath: string;
  parentPath: string | null;
  driveRoot: string;
  durationMs: number;
  totalBytes: number;
  directFilesBytes: number;
  scannedFiles: number;
  scannedDirs: number;
  skippedDirs: number;
  truncated: boolean;
  truncatedReason: 'time-limit' | 'entry-limit' | null;
  children: StorageEntryItem[];
  largestFiles: StorageLargeFileItem[];
}

export interface DriverEntry {
  deviceName: string;
  deviceClass: string;
  manufacturer: string | null;
  provider: string | null;
  version: string | null;
  date: string | null;
  infName: string | null;
  isSigned: boolean;
  deviceId: string;
  ageDays: number | null;
  hasProblem: boolean;
  isMicrosoftInbox?: boolean;
  health: 'healthy' | 'aging' | 'unsigned' | 'error';
}

export interface VendorLink {
  vendor: string;
  category: string;
  label: string;
  url: string;
}

export interface DriverInventoryResult {
  scannedAt: string;
  summary: {
    total: number;
    healthy: number;
    aging: number;
    unsigned: number;
    /** Null when Windows would not say which devices have errors. */
    errors: number | null;
  };
  problems: Array<{
    deviceName: string;
    deviceId: string;
    errorCode: number;
    status: string;
    meaning: string;
    nextStep: string;
  }>;
  drivers: DriverEntry[];
  vendorLinks: VendorLink[];
}

export interface WindowsUpdateDriver {
  title: string;
  driverClass: string | null;
  manufacturer: string | null;
  model: string | null;
  versionDate: string | null;
  maxDownloadBytes: number;
  isOptional: boolean;
  rebootRequired: boolean;
}

export interface WingetUpgradeItem {
  name: string;
  id: string;
  currentVersion: string;
  availableVersion: string;
  source: string;
  kind: 'runtime' | 'app';
  upgradeStrategy?: 'upgrade' | 'side-by-side' | 'self-updated';
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  category: string;
  action: string;
  target: string;
  summary: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reversible: boolean;
  revertedAt: string | null;
  // 'pending': saved before the change was made, but the result was never confirmed.
  status: 'pending' | 'applied' | 'reverted' | 'failed';
  details: string | null;
}

export interface StorageSmartMetrics {
  status: 'available' | 'requires-admin' | 'unavailable';
  temperatureC: number | null;
  temperatureMaxC: number | null;
  thermalStatus: 'normal' | 'warm' | 'hot' | null;
  wearPct: number | null;
  healthRemainingPct: number | null;
  wearStatus: 'healthy' | 'warning' | 'critical' | null;
  powerOnHours: number | null;
  readErrorsTotal: number | null;
  readErrorsUncorrected: number | null;
  writeErrorsTotal: number | null;
  writeErrorsUncorrected: number | null;
  uncorrectedErrors: number | null;
  readLatencyMaxMs: number | null;
  writeLatencyMaxMs: number | null;
  flushLatencyMaxMs: number | null;
  startStopCycleCount: number | null;
}

export interface BatteryHealthInfo {
  name: string;
  manufacturer: string | null;
  chargePct: number | null;
  statusLabel: string;
  isCharging: boolean;
  isPluggedIn: boolean;
  designCapacityMwh: number | null;
  fullChargedCapacityMwh: number | null;
  healthPct: number | null;
  wearPct: number | null;
  healthStatus: 'healthy' | 'fair' | 'degraded' | 'unknown';
  cycleCount: number | null;
  estimatedRunTimeMin: number | null;
  voltageMv: number | null;
  chemistryLabel: string | null;
}

export interface HardwareInventory {
  scannedAt: string;
  isAdmin?: boolean;
  error?: string | null;
  cpu: {
    name: string;
    manufacturer: string;
    socket: string;
    cores: number;
    threads: number;
    maxClockMhz: number;
    l2CacheKb: number | null;
    l3CacheKb: number | null;
    /** Null when Windows did not say. */
    virtualizationEnabled: boolean | null;
  };
  motherboard: {
    manufacturer?: string;
    product?: string;
    version?: string;
    systemModel?: string;
    biosVendor?: string;
    biosVersion?: string;
    biosDate?: string | null;
    secureBoot?: boolean | null;
    tpmPresent?: boolean | null;
    tpmReady?: boolean | null;
  };
  os: {
    caption: string;
    version: string;
    build: string;
    architecture: string;
    installDate: string | null;
  };
  gpus: Array<{
    name: string;
    vendor: string | null;
    driverVersion: string | null;
    driverDate: string | null;
    vramBytes: number;
    resolution: string | null;
    refreshRateHz: number | null;
    videoProcessor: string | null;
    status: string | null;
  }>;
  memory: {
    totalInstalledBytes: number;
    usableBytes: number;
    modules: Array<{
      slot: string | null;
      bank: string | null;
      manufacturer: string | null;
      partNumber: string | null;
      capacityBytes: number;
      speedMhz: number | null;
      typeLabel: string;
      formFactorLabel: string;
    }>;
  };
  storage: Array<{
    deviceId?: string | null;
    model: string;
    mediaType: string;
    busType: string;
    sizeBytes: number;
    healthStatus: string;
    operationalStatus: string;
    firmwareVersion: string | null;
    driveLetters?: string[];
    smart?: StorageSmartMetrics;
  }>;
  batteries?: BatteryHealthInfo[];
  network: Array<{
    name: string;
    description: string;
    status: string;
    linkSpeed: string | null;
    mac: string | null;
  }>;
}

export interface HealthReportExportResponse {
  ok: true;
  format: 'markdown' | 'json';
  filename: string;
  contentType: string;
  redacted: boolean;
  generatedAt: string;
  content: string;
}

export interface UpdaterInstallState {
  phase: 'idle' | 'downloading' | 'verifying' | 'installing' | 'error';
  targetVersion: string | null;
  progressPct: number;
  bytesDownloaded: number;
  totalBytes: number;
  message: string | null;
  error: string | null;
}

export interface LastUpdateResult {
  outcome: 'installed' | 'failed';
  version: string;
  message: string;
}

export interface UpdaterStatus {
  ok: true;
  currentVersion: string;
  repo: string;
  installMode: 'installed' | 'portable' | 'scoop' | 'source';
  autoCheckUpdates: boolean;
  lastCheckedAt: string | null;
  state:
    | 'up-to-date'
    | 'update-available'
    | 'waiting-for-files'
    | 'no-release'
    | 'disabled'
    | 'offline'
    | 'error';
  updateAvailable: boolean;
  latestVersion: string | null;
  releaseName: string | null;
  releaseUrl: string;
  publishedAt: string | null;
  releaseNotes: string;
  canAutoInstall: boolean;
  hasChecksums: boolean;
  assetName: string | null;
  assetSize: number;
  installState: UpdaterInstallState;
  message: string;
}

export type SecurityCheckStatus = 'protected' | 'attention' | 'off' | 'unknown';
export type SecurityBadgeTone = 'ok' | 'warn' | 'danger' | 'neutral';

export interface SecurityCheckBadge {
  label: string;
  tone: SecurityBadgeTone;
}

export interface SecurityCheckItem {
  id: string;
  title: string;
  status: SecurityCheckStatus;
  headline: string;
  /** The part of the explanation that fits on the Overview. Only the security updates have it. */
  reason?: string;
  explanation: string;
  whyItMatters: string;
  settingId: string;
  actionLabel: string;
  badges: SecurityCheckBadge[];
  meta?: {
    signatureLastUpdated?: string | null;
    signatureAgeDays?: number | null;
    quickScanAgeDays?: number | null;
  };
}

export interface SecurityCheckupSnapshot {
  ok: true;
  scannedAt: string;
  isAdmin: boolean;
  summary: {
    scorePct: number;
    overallStatus: 'protected' | 'attention' | 'off';
    verdict: string;
    totalChecks: number;
    protectedCount: number;
    attentionCount: number;
    offCount: number;
    unknownCount: number;
  };
  checks: SecurityCheckItem[];
}

export type DefenderExclusionType = 'path' | 'extension' | 'process' | 'ip';
export type DefenderExclusionRisk = 'high' | 'review';

export interface DefenderExclusionItem {
  id: string;
  type: DefenderExclusionType;
  value: string;
  risk: DefenderExclusionRisk;
  riskLabel: string;
  reason: string;
}

export interface DefenderExclusionsSnapshot {
  ok: true;
  scannedAt: string;
  isAdmin: boolean;
  requiresAdmin: boolean;
  /** A Windows policy hides the list even from administrators. */
  hiddenByPolicy: boolean;
  /** Null when RigPulse could not check whether real-time protection is on. */
  realTimeEnabled: boolean | null;
  summary: {
    totalCount: number;
    highRiskCount: number;
    reviewCount: number;
    pathCount: number;
    extensionCount: number;
    processCount: number;
    ipCount: number;
  };
  exclusions: DefenderExclusionItem[];
}

export type PrivacyCapabilityId = 'camera' | 'microphone' | 'location';

export interface PrivacyCapabilitySummary {
  id: PrivacyCapabilityId;
  label: string;
  accessState: 'allowed' | 'blocked' | 'unknown';
  desktopAccessState?: 'allowed' | 'blocked' | 'unknown';
  settingId: string;
  totalApps: number;
  usedAppsCount: number;
  activeNowCount: number;
}

export interface PrivacyAccessEntry {
  id: string;
  capability: PrivacyCapabilityId;
  capabilityLabel: string;
  appName: string;
  rawName: string;
  executablePath: string | null;
  isPackaged: boolean;
  permission: string;
  isActiveNow: boolean;
  hasUsed: boolean;
  lastUsedStartAt: string | null;
  lastUsedStopAt: string | null;
  lastUsedAt: string | null;
}

export interface PrivacyAccessLogSnapshot {
  ok: true;
  scannedAt: string;
  truncated?: boolean;
  summary: {
    totalEntries: number;
    usedTotal: number;
    activeNowTotal: number;
    cameraUsedCount: number;
    microphoneUsedCount: number;
    locationUsedCount: number;
  };
  capabilities: Record<PrivacyCapabilityId, PrivacyCapabilitySummary>;
  entries: PrivacyAccessEntry[];
}

export interface DefenderThreatResource {
  kind: string;
  target: string;
}

export interface DefenderThreatDetectionItem {
  id: string;
  threatName: string;
  severity: 'low' | 'moderate' | 'high' | 'severe' | 'unknown';
  severityLabel: string;
  /** Only "handled" means the threat is gone or blocked. */
  outcome: 'attention' | 'allowed' | 'ignored' | 'unknown' | 'handled';
  actionLabel: string;
  actionNote: string | null;
  actionSuccess: boolean;
  isActive: boolean;
  detectedAt: string | null;
  remediatedAt: string | null;
  processName: string | null;
  resources: DefenderThreatResource[];
}

export interface DefenderThreatHistorySnapshot {
  ok: true;
  scannedAt: string;
  defenderAvailable: boolean;
  /** False when Windows would not hand over its threat history. An empty list then means nothing. */
  historyReadable: boolean;
  status: {
    antivirusEnabled: boolean | null;
    realTimeEnabled: boolean | null;
    signatureVersion: string | null;
    signatureAgeDays: number | null;
    signatureLastUpdated: string | null;
    quickScanEndTime: string | null;
    quickScanAgeDays: number | null;
    fullScanEndTime: string | null;
    fullScanAgeDays: number | null;
  };
  summary: {
    totalDetections: number;
    activeCount: number;
    allowedCount: number;
    ignoredCount: number;
    unknownCount: number;
    handledCount: number;
  };
  detections: DefenderThreatDetectionItem[];
}

export interface DefenderActionStatus {
  ok: true;
  running: boolean;
  action: 'quick-scan' | 'update-definitions' | null;
  label: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  outcome: 'idle' | 'running' | 'clean' | 'needs-attention' | 'error' | 'stopped';
  summary: string | null;
  exitCode: number | null;
  outputLines: string[];
}

export interface FirewallAppRuleItem {
  name: string;
  displayName: string;
  appName: string;
  program: string;
  resolvedPath: string | null;
  publisher: string | null;
  enabled: boolean;
  profiles: string[];
  allowsPublic: boolean;
  protocol: string;
  localPort: string;
  targetExists: boolean | null;
  isOrphaned: boolean;
  isSystemRule: boolean;
  canToggle: boolean;
  risk: 'high' | 'review' | 'safe';
  riskLabel: string;
  riskReason: string;
}

export interface FirewallAppRulesSnapshot {
  ok: true;
  scannedAt: string;
  isAdmin: boolean;
  truncated?: boolean;
  summary: {
    totalRules: number;
    userRules: number;
    enabledUserRules: number;
    publicUserRules: number;
    orphanedUserRules: number;
    systemRules: number;
  };
  rules: FirewallAppRuleItem[];
}

export type SlowCheckLevel = 'high' | 'medium' | 'low';

export type SlowCheckAction =
  | { kind: 'open'; label: string; section: NavSection; tab?: LinkedTab }
  | {
      kind: 'end-task';
      label: string;
      appName: string;
      pid: number;
      processName: string;
      startTime: string;
    };

/** Something that holds the PC back, or a small thing that is worth knowing. */
export interface SlowCheckFinding {
  area: string;
  level: SlowCheckLevel;
  title: string;
  detail: string;
  advice: string;
  actions: SlowCheckAction[];
  /** The apps that used the most of it, if apps are behind it. */
  apps?: Array<{ name: string; file: string; amount: string; sharePct: number }>;
}

/** The answer to "Why is my PC slow?". The worst finding comes first. */
export interface SlowCheckResult {
  checkedAt: string;
  state: 'slowed' | 'fine' | 'unknown';
  title: string;
  detail: string | null;
  note: string | null;
  actions: SlowCheckAction[];
  findings: SlowCheckFinding[];
  /** Everything that was looked at. The value is null where Windows gave no answer. */
  areas: Array<{
    id: string;
    label: string;
    value: string | null;
    level: SlowCheckLevel | 'ok' | 'unknown';
  }>;
  /** How much of the processor RigPulse itself used during the check. */
  ownPct: number | null;
}
