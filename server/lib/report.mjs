import { buildLiveTelemetrySnapshot, getStaticProfile } from './telemetry.mjs';
import { getHardwareInventory } from './hardware.mjs';
import {
  getPowerPlans,
  getStartupItems,
  getTweaksStatus,
  getWindowsOsInfo,
} from './optimizer.mjs';
import { getIntegrityOverview, getNetworkDiagnostics } from './diagnostics.mjs';
import { getDriverInventory } from './drivers.mjs';
import { getDefenderExclusions, getSecurityCheckup } from './security.mjs';
import { readAuditEntries } from './audit-store.mjs';
import { getAppVersion } from './updater.mjs';

const PRIVATE_IP_RE =
  /^(?:(?:(?:::ffff:)?(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.))|fe80:|fc[0-9a-f]{2}:|fd[0-9a-f]{2}:|::1$)/i;

const EMBEDDED_IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g;

export function redactUserPath(value) {
  if (typeof value !== 'string' || !value) return value;
  return value.replace(/([a-zA-Z]:[\\/]Users[\\/])([^\\/:*?"<>|\r\n]+)/gi, '$1<USER>');
}

function redactFreeformText(value, hostname) {
  if (typeof value !== 'string' || !value) return value;
  let out = redactUserPath(value).replace(EMBEDDED_IPV4_RE, '[REDACTED-IP]');
  if (typeof hostname === 'string' && hostname.trim().length >= 2) {
    const escaped = hostname.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), '[REDACTED-HOST]');
  }
  return out;
}

function redactDeviceId(deviceId) {
  if (typeof deviceId !== 'string' || !deviceId) return deviceId;
  // Preserve bus + VID/PID hardware class while redacting trailing instance serial segment
  const parts = deviceId.split('\\');
  if (parts.length >= 3) {
    return `${parts[0]}\\${parts[1]}\\[REDACTED-INSTANCE]`;
  }
  return deviceId;
}

function redactIpValue(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  return '[REDACTED-IP]';
}

function redactDnsList(list) {
  if (!Array.isArray(list)) return [];
  return list.map((ip) => (PRIVATE_IP_RE.test(String(ip || '').trim()) ? '[REDACTED-LAN-DNS]' : ip));
}

function formatGiB(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 GB';
  const gib = n / 1024 ** 3;
  return `${gib >= 100 ? gib.toFixed(0) : gib.toFixed(1)} GB`;
}

export function sanitizeHealthReport(raw, { redactPrivacy = true } = {}) {
  const redact = Boolean(redactPrivacy);
  const system = {
    appVersion: raw.system?.appVersion || '0.0.0',
    generatedAt: raw.system?.generatedAt || new Date().toISOString(),
    redacted: redact,
    hostname: redact ? '[REDACTED]' : raw.system?.hostname || 'Unknown',
    isAdmin: Boolean(raw.system?.isAdmin),
    osLabel: raw.system?.osLabel || 'Windows',
    osCaption: raw.system?.osCaption || 'Windows',
    osVersion: raw.system?.osVersion || '',
    osBuild: raw.system?.osBuild || '',
    architecture: raw.system?.architecture || '',
    hasBattery: Boolean(raw.system?.hasBattery),
  };

  const hardware = raw.hardware
    ? {
        cpu: raw.hardware.cpu || null,
        motherboard: raw.hardware.motherboard || null,
        gpus: Array.isArray(raw.hardware.gpus) ? raw.hardware.gpus : [],
        memory: raw.hardware.memory || null,
        storage: Array.isArray(raw.hardware.storage) ? raw.hardware.storage : [],
        batteries: Array.isArray(raw.hardware.batteries) ? raw.hardware.batteries : [],
        network: (Array.isArray(raw.hardware.network) ? raw.hardware.network : []).map((n) => ({
          ...n,
          mac: redact ? '[REDACTED-MAC]' : n.mac ?? null,
        })),
      }
    : null;

  const network = raw.network
    ? {
        tcp: raw.network.tcp || null,
        dnsCacheCount: raw.network.dnsCacheCount ?? null,
        adapters: (Array.isArray(raw.network.adapters) ? raw.network.adapters : []).map((a) => ({
          name: a.name,
          description: a.description,
          status: a.status,
          linkSpeed: a.linkSpeed,
          dhcpEnabled: a.dhcpEnabled ?? null,
          ipv4: redact ? redactIpValue(a.ipv4) : a.ipv4 ?? null,
          ipv6: redact ? redactIpValue(a.ipv6) : a.ipv6 ?? null,
          gateway: redact ? redactIpValue(a.gateway) : a.gateway ?? null,
          dnsServers: redact ? redactDnsList(a.dnsServers) : a.dnsServers ?? [],
        })),
      }
    : null;

  const optimizer = raw.optimizer
    ? {
        activePowerPlan: raw.optimizer.activePowerPlan || null,
        tweaksOptimized: Number(raw.optimizer.tweaksOptimized) || 0,
        tweaksSupported: Number(raw.optimizer.tweaksSupported) || 0,
        optimizedTweakIds: Array.isArray(raw.optimizer.optimizedTweakIds)
          ? raw.optimizer.optimizedTweakIds
          : [],
        startupEnabledCount: Number(raw.optimizer.startupEnabledCount) || 0,
        startupTotalCount: Number(raw.optimizer.startupTotalCount) || 0,
      }
    : null;

  const integrity = raw.integrity
    ? {
        pendingReboot: raw.integrity.pendingReboot || null,
        recentRuns: Array.isArray(raw.integrity.recentRuns) ? raw.integrity.recentRuns : [],
      }
    : null;

  const drivers = raw.drivers
    ? {
        summary: raw.drivers.summary || null,
        problems: (Array.isArray(raw.drivers.problems) ? raw.drivers.problems : []).map((p) =>
          p && typeof p === 'object'
            ? {
                ...p,
                ...(redact && typeof p.deviceId === 'string'
                  ? { deviceId: redactDeviceId(p.deviceId) }
                  : {}),
              }
            : p
        ),
      }
    : null;

  const audit = raw.audit
    ? {
        totalEntries: Number(raw.audit.totalEntries) || 0,
        revertibleEntries: Number(raw.audit.revertibleEntries) || 0,
        revertedEntries: Number(raw.audit.revertedEntries) || 0,
        recentSummaries: (Array.isArray(raw.audit.recentSummaries)
          ? raw.audit.recentSummaries
          : []
        ).map((s) => (redact ? redactFreeformText(s, raw.system?.hostname) : s)),
      }
    : null;

  const security = raw.security
    ? {
        checkup: raw.security.checkup
          ? {
              scorePct:
                typeof raw.security.checkup.scorePct === 'number'
                  ? raw.security.checkup.scorePct
                  : null,
              overallStatus: raw.security.checkup.overallStatus || 'unknown',
              verdict: redact
                ? redactFreeformText(raw.security.checkup.verdict || '', raw.system?.hostname)
                : raw.security.checkup.verdict || '',
              protectedCount: Number(raw.security.checkup.protectedCount) || 0,
              attentionCount: Number(raw.security.checkup.attentionCount) || 0,
              offCount: Number(raw.security.checkup.offCount) || 0,
              unknownCount: Number(raw.security.checkup.unknownCount) || 0,
              checks: (Array.isArray(raw.security.checkup.checks)
                ? raw.security.checkup.checks
                : []
              ).map((c) => ({
                id: c.id,
                title: c.title,
                status: c.status,
                headline: redact
                  ? redactFreeformText(c.headline || '', raw.system?.hostname)
                  : c.headline || '',
              })),
            }
          : null,
        exclusions: raw.security.exclusions
          ? {
              requiresAdmin: Boolean(raw.security.exclusions.requiresAdmin),
              totalCount: Number(raw.security.exclusions.totalCount) || 0,
              highRiskCount: Number(raw.security.exclusions.highRiskCount) || 0,
              reviewCount: Number(raw.security.exclusions.reviewCount) || 0,
              highRiskItems: (Array.isArray(raw.security.exclusions.highRiskItems)
                ? raw.security.exclusions.highRiskItems
                : []
              ).map((item) => ({
                type: item.type,
                value: redact
                  ? item.type === 'ip'
                    ? '[REDACTED-IP]'
                    : redactFreeformText(String(item.value || ''), raw.system?.hostname)
                  : String(item.value || ''),
              })),
            }
          : null,
      }
    : null;

  return {
    system,
    telemetry: raw.telemetry || null,
    hardware,
    optimizer,
    security,
    integrity,
    network,
    drivers,
    audit,
  };
}

export function formatHealthReportMarkdown(report) {
  const lines = [];
  const s = report.system;
  lines.push(`# DGC_RigPulse System Health Report`);
  lines.push('');
  lines.push(`- **Generated:** ${s.generatedAt}`);
  lines.push(`- **DGC_RigPulse Version:** v${s.appVersion}`);
  lines.push(`- **Privacy Redaction:** ${s.redacted ? 'Enabled (Hostname, IPs, MACs, User Paths redacted)' : 'Off'}`);
  lines.push(`- **Host:** ${s.hostname}`);
  lines.push(`- **OS:** ${s.osCaption}${s.osBuild ? ` (Build ${s.osBuild})` : ''}${s.architecture ? ` · ${s.architecture}` : ''}`);
  lines.push(`- **Privilege Mode:** ${s.isAdmin ? 'Administrator' : 'Standard User'}`);
  lines.push('');

  if (report.hardware) {
    const hw = report.hardware;
    lines.push(`## Hardware & Firmware`);
    if (hw.cpu) {
      lines.push(
        `- **CPU:** ${hw.cpu.name} (${hw.cpu.cores}C / ${hw.cpu.threads}T${hw.cpu.socket ? `, ${hw.cpu.socket}` : ''})`
      );
    }
    if (hw.motherboard) {
      const boardName = [hw.motherboard.manufacturer, hw.motherboard.product]
        .filter(Boolean)
        .join(' ');
      const secBits = [];
      if (hw.motherboard.secureBoot !== null && hw.motherboard.secureBoot !== undefined) {
        secBits.push(`Secure Boot ${hw.motherboard.secureBoot ? 'On' : 'Off'}`);
      }
      if (hw.motherboard.tpmPresent) {
        secBits.push(`TPM ${hw.motherboard.tpmReady ? 'Ready' : 'Present'}`);
      }
      lines.push(
        `- **Motherboard:** ${boardName || 'Unknown'}${hw.motherboard.biosVersion ? ` (BIOS ${hw.motherboard.biosVersion})` : ''}${secBits.length > 0 ? ` — ${secBits.join(', ')}` : ''}`
      );
    }
    if (hw.memory) {
      const firstMod = hw.memory.modules?.[0];
      const modCount = hw.memory.modules?.length || 0;
      lines.push(
        `- **Memory:** ${formatGiB(hw.memory.totalInstalledBytes)} ${firstMod?.typeLabel || 'RAM'}${firstMod?.speedMhz ? ` @ ${firstMod.speedMhz} MT/s` : ''}${modCount > 0 ? ` (${modCount} modules)` : ''}`
      );
    }
    for (const gpu of hw.gpus || []) {
      lines.push(
        `- **GPU:** ${gpu.name} (${formatGiB(gpu.vramBytes)} VRAM${gpu.driverVersion ? `, Driver ${gpu.driverVersion}` : ''}${gpu.resolution ? `, ${gpu.resolution}${gpu.refreshRateHz ? ` @ ${gpu.refreshRateHz} Hz` : ''}` : ''})`
      );
    }
    lines.push('');

    if (hw.storage?.length > 0) {
      lines.push(`## Physical Drives & SMART Health`);
      for (const d of hw.storage) {
        const smartBits = [];
        if (d.smart?.status === 'available') {
          if (d.smart.healthRemainingPct !== null) smartBits.push(`${d.smart.healthRemainingPct}% life`);
          if (d.smart.temperatureC !== null) smartBits.push(`${d.smart.temperatureC}°C`);
          if (d.smart.powerOnHours !== null) smartBits.push(`${d.smart.powerOnHours}h POH`);
          if (d.smart.uncorrectedErrors !== null) {
            smartBits.push(`${d.smart.uncorrectedErrors} uncorrected errors`);
          }
        }
        lines.push(
          `- **${d.model}** (${formatGiB(d.sizeBytes)}, ${d.busType} ${d.mediaType}) — ${d.healthStatus}${smartBits.length > 0 ? ` · ${smartBits.join(', ')}` : ''}`
        );
      }
      lines.push('');
    }

    if (hw.batteries?.length > 0) {
      lines.push(`## Battery Health`);
      for (const b of hw.batteries) {
        const bits = [b.statusLabel];
        if (b.chargePct !== null) bits.push(`${b.chargePct}% charge`);
        if (b.healthPct !== null) bits.push(`${b.healthPct}% health (${b.wearPct}% wear)`);
        if (b.fullChargedCapacityMwh && b.designCapacityMwh) {
          bits.push(
            `${(b.fullChargedCapacityMwh / 1000).toFixed(1)} Wh / ${(b.designCapacityMwh / 1000).toFixed(1)} Wh`
          );
        }
        if (b.cycleCount !== null) bits.push(`${b.cycleCount} cycles`);
        lines.push(`- **${b.name}:** ${bits.join(' · ')}`);
      }
      lines.push('');
    }
  }

  if (report.telemetry) {
    const t = report.telemetry;
    lines.push(`## Live Telemetry Snapshot`);
    lines.push(`- **CPU Load:** ${t.cpuPct}%`);
    lines.push(`- **Memory Usage:** ${formatGiB(t.memUsedBytes)} / ${formatGiB(t.memTotalBytes)} (${t.memUsedPct}%)`);
    if (t.gpuName) {
      const gpuBits = [];
      if (t.gpuUtilPct !== null) gpuBits.push(`${t.gpuUtilPct}% load`);
      if (t.gpuVramUsedMb !== null && t.gpuVramTotalMb !== null) {
        gpuBits.push(`${t.gpuVramUsedMb} / ${t.gpuVramTotalMb} MB VRAM`);
      }
      if (t.gpuTempC !== null) gpuBits.push(`${t.gpuTempC}°C`);
      lines.push(`- **GPU (${t.gpuName}):** ${gpuBits.length > 0 ? gpuBits.join(' · ') : 'Active'}`);
    }
    lines.push('');
  }

  if (report.optimizer) {
    const o = report.optimizer;
    lines.push(`## Optimizer & Startup State`);
    lines.push(`- **Active Power Plan:** ${o.activePowerPlan || 'Unknown'}`);
    lines.push(`- **Curated Tweaks Optimized:** ${o.tweaksOptimized} / ${o.tweaksSupported}`);
    if (o.optimizedTweakIds.length > 0) {
      lines.push(`- **Active Tweak IDs:** \`${o.optimizedTweakIds.join('`, `')}\``);
    }
    lines.push(`- **Startup Apps Enabled:** ${o.startupEnabledCount} / ${o.startupTotalCount}`);
    lines.push('');
  }

  if (report.security) {
    lines.push(`## PC Security Summary`);
    if (report.security.checkup) {
      const sc = report.security.checkup;
      const counts = [`Protected: ${sc.protectedCount}`, `Attention: ${sc.attentionCount}`, `Off: ${sc.offCount}`];
      if (sc.unknownCount > 0) counts.push(`Unverified: ${sc.unknownCount}`);
      lines.push(
        `- **Security Score:** ${sc.scorePct !== null ? `${sc.scorePct}%` : 'Unknown'} (${sc.overallStatus}) — ${counts.join(', ')}`
      );
      if (sc.verdict) {
        lines.push(`- **Verdict:** ${sc.verdict}`);
      }
      for (const c of sc.checks || []) {
        lines.push(`- **${c.title}:** [${c.status}] ${c.headline}`);
      }
    }
    if (report.security.exclusions) {
      const ex = report.security.exclusions;
      if (ex.requiresAdmin) {
        lines.push(`- **Windows Defender Exclusions:** Administrator permission required to inspect`);
      } else {
        lines.push(
          `- **Windows Defender Exclusions:** ${ex.totalCount} total (${ex.highRiskCount} high-risk, ${ex.reviewCount} to review)`
        );
        for (const item of (ex.highRiskItems || []).slice(0, 10)) {
          lines.push(`  - High-risk ${item.type}: \`${item.value}\``);
        }
      }
    }
    lines.push('');
  }

  if (report.integrity || report.network) {
    lines.push(`## System Integrity & Network`);
    if (report.integrity?.pendingReboot) {
      const { rebootPending } = report.integrity.pendingReboot;
      const rebootText = rebootPending ? 'Yes' : rebootPending === false ? 'No' : 'Could not check';
      lines.push(`- **Pending Windows Reboot:** ${rebootText}`);
    }
    if (report.network?.tcp) {
      lines.push(
        `- **TCP Stack:** Auto-Tuning=${report.network.tcp.autoTuningLevel}, Congestion=${report.network.tcp.congestionProvider}, ECN=${report.network.tcp.ecnCapability}`
      );
    }
    for (const adapter of report.network?.adapters || []) {
      const dns = adapter.dnsServers?.length ? ` · DNS: ${adapter.dnsServers.join(', ')}` : '';
      lines.push(
        `- **Adapter (${adapter.name}):** ${adapter.status}${adapter.linkSpeed ? ` (${adapter.linkSpeed})` : ''}${dns}`
      );
    }
    lines.push('');
  }

  if (report.drivers?.summary) {
    const ds = report.drivers.summary;
    lines.push(`## Driver Health Summary`);
    lines.push(
      `- **Total Signed Drivers Audited:** ${ds.total} (Healthy: ${ds.healthy}, Aging: ${ds.aging}, Unsigned: ${ds.unsigned}, Errors: ${ds.errors})`
    );
    if (report.drivers.problems?.length > 0) {
      for (const p of report.drivers.problems.slice(0, 10)) {
        lines.push(`- **Problem Device:** ${p.deviceName} (Code ${p.errorCode})`);
      }
    }
    lines.push('');
  }

  if (report.audit) {
    const a = report.audit;
    lines.push(`## Audit & Rollback Summary`);
    lines.push(
      `- **Logged Actions:** ${a.totalEntries} total (${a.revertibleEntries} active revertible, ${a.revertedEntries} reverted)`
    );
    lines.push('');
  }

  return lines.join('\n').trim() + '\n';
}

export async function generateSystemHealthReport({
  format = 'markdown',
  redactPrivacy = true,
} = {}) {
  const cleanFormat = format === 'json' ? 'json' : 'markdown';
  const generatedAt = new Date().toISOString();
  const osInfo = getWindowsOsInfo();

  const [
    profileRes,
    hardwareRes,
    plansRes,
    tweaksRes,
    startupRes,
    securityCheckupRes,
    securityExclusionsRes,
    integrityRes,
    networkRes,
    driversRes,
    auditRes,
  ] = await Promise.allSettled([
    getStaticProfile(),
    getHardwareInventory(false),
    getPowerPlans(),
    getTweaksStatus(),
    getStartupItems(),
    getSecurityCheckup(),
    getDefenderExclusions(),
    getIntegrityOverview(),
    getNetworkDiagnostics(),
    getDriverInventory(),
    readAuditEntries(),
  ]);

  const profile = profileRes.status === 'fulfilled' ? profileRes.value : null;
  const hardware = hardwareRes.status === 'fulfilled' ? hardwareRes.value : null;
  const plans = plansRes.status === 'fulfilled' && plansRes.value.ok ? plansRes.value.plans : [];
  const tweaksData = tweaksRes.status === 'fulfilled' && tweaksRes.value.ok ? tweaksRes.value : null;
  const startupItems =
    startupRes.status === 'fulfilled' && startupRes.value.ok ? startupRes.value.items : [];
  const securityCheckupData =
    securityCheckupRes.status === 'fulfilled' && securityCheckupRes.value?.ok
      ? securityCheckupRes.value
      : null;
  const securityExclusionsData =
    securityExclusionsRes.status === 'fulfilled' && securityExclusionsRes.value?.ok
      ? securityExclusionsRes.value
      : null;
  const integrityData = integrityRes.status === 'fulfilled' ? integrityRes.value : null;
  const networkData =
    networkRes.status === 'fulfilled' && networkRes.value.ok ? networkRes.value : null;
  const driversData =
    driversRes.status === 'fulfilled' && driversRes.value.ok ? driversRes.value : null;
  const auditEntries = auditRes.status === 'fulfilled' ? auditRes.value : [];

  const live = buildLiveTelemetrySnapshot();
  const activePlan = plans.find((p) => p.active);
  const supportedTweaks = (tweaksData?.tweaks || []).filter((t) => t.supported);
  const optimizedTweaks = supportedTweaks.filter((t) => t.isOptimized);

  const rawReport = {
    system: {
      appVersion: getAppVersion(),
      generatedAt,
      hostname: profile?.hostname || 'Unknown',
      isAdmin: Boolean(profile?.isAdmin ?? hardware?.isAdmin),
      osLabel: osInfo.label,
      osCaption: hardware?.os?.caption || profile?.osCaption || osInfo.label,
      osVersion: hardware?.os?.version || profile?.osVersion || osInfo.release,
      osBuild: hardware?.os?.build || profile?.osBuild || (osInfo.build ? String(osInfo.build) : ''),
      architecture: hardware?.os?.architecture || profile?.arch || '',
      hasBattery: Boolean(profile?.hasBattery || (hardware?.batteries?.length ?? 0) > 0),
    },
    telemetry: {
      cpuPct: live.cpu.totalPct,
      memUsedBytes: live.memory.usedBytes,
      memTotalBytes: live.memory.totalBytes,
      memUsedPct: live.memory.usedPct,
      gpuName: live.gpu.name || null,
      gpuUtilPct: live.gpu.utilizationPct,
      gpuVramUsedMb: live.gpu.vramUsedMb,
      gpuVramTotalMb: live.gpu.vramTotalMb,
      gpuTempC: live.gpu.tempC,
      uptimeSeconds: live.uptimeSeconds,
    },
    hardware,
    optimizer: {
      activePowerPlan: activePlan ? `${activePlan.name} (${activePlan.guid})` : null,
      tweaksOptimized: optimizedTweaks.length,
      tweaksSupported: supportedTweaks.length,
      optimizedTweakIds: optimizedTweaks.map((t) => t.id),
      startupEnabledCount: startupItems.filter((i) => i.enabled).length,
      startupTotalCount: startupItems.length,
    },
    security:
      securityCheckupData || securityExclusionsData
        ? {
            checkup: securityCheckupData
              ? {
                  scorePct: securityCheckupData.summary?.scorePct ?? null,
                  overallStatus: securityCheckupData.summary?.overallStatus || 'unknown',
                  verdict: securityCheckupData.summary?.verdict || '',
                  protectedCount: securityCheckupData.summary?.protectedCount ?? 0,
                  attentionCount: securityCheckupData.summary?.attentionCount ?? 0,
                  offCount: securityCheckupData.summary?.offCount ?? 0,
                  unknownCount: securityCheckupData.summary?.unknownCount ?? 0,
                  checks: (securityCheckupData.checks || []).map((c) => ({
                    id: c.id,
                    title: c.title,
                    status: c.status,
                    headline: c.headline,
                  })),
                }
              : null,
            exclusions: securityExclusionsData
              ? {
                  requiresAdmin: Boolean(securityExclusionsData.requiresAdmin),
                  totalCount: securityExclusionsData.summary?.totalCount ?? 0,
                  highRiskCount: securityExclusionsData.summary?.highRiskCount ?? 0,
                  reviewCount: securityExclusionsData.summary?.reviewCount ?? 0,
                  highRiskItems: (securityExclusionsData.exclusions || [])
                    .filter((e) => e.risk === 'high')
                    .slice(0, 15)
                    .map((e) => ({ type: e.type, value: e.value })),
                }
              : null,
          }
        : null,
    integrity: integrityData
      ? {
          pendingReboot: integrityData.pendingReboot,
          recentRuns: (integrityData.actions || [])
            .filter((a) => a.lastResult)
            .map((a) => ({
              id: a.id,
              title: a.title,
              health: a.lastResult.health,
              summary: a.lastResult.summary,
              ranAt: a.lastResult.ranAt,
            })),
        }
      : null,
    network: networkData
      ? {
          tcp: networkData.tcp,
          dnsCacheCount: networkData.dnsCacheCount,
          adapters: networkData.adapters,
        }
      : null,
    drivers: driversData
      ? {
          summary: driversData.summary,
          problems: driversData.problems,
        }
      : null,
    audit: {
      totalEntries: auditEntries.length,
      revertibleEntries: auditEntries.filter((e) => e.reversible && e.status !== 'reverted').length,
      revertedEntries: auditEntries.filter((e) => e.status === 'reverted').length,
      recentSummaries: auditEntries.slice(0, 10).map((e) => e.summary),
    },
  };

  const report = sanitizeHealthReport(rawReport, { redactPrivacy });
  const dateTag = generatedAt.slice(0, 10);
  const ext = cleanFormat === 'json' ? 'json' : 'md';
  const filename = `DGC_RigPulse-HealthReport-${dateTag}${report.system.redacted ? '-sanitized' : ''}.${ext}`;
  const content =
    cleanFormat === 'json' ? JSON.stringify(report, null, 2) + '\n' : formatHealthReportMarkdown(report);
  const contentType =
    cleanFormat === 'json'
      ? 'application/json; charset=utf-8'
      : 'text/markdown; charset=utf-8';

  return {
    ok: true,
    format: cleanFormat,
    filename,
    contentType,
    redacted: report.system.redacted,
    generatedAt,
    content,
    report,
  };
}
