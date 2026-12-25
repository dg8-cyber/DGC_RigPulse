import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  checkIsAdmin,
  checkIsAdminStrict,
  escapePsSingleQuoted,
  explainNoAnswer,
  runPowerShellJson,
} from './ps.mjs';
import { getPersonalFeaturesBlock } from './account-context.mjs';
import { makeRecordedChange } from './audit-store.mjs';
import { startJob } from './jobs.mjs';
import { checkSecurityUpdates } from './windows-support.mjs';

const FILETIME_EPOCH_OFFSET = 116444736000000000n;
const FILETIME_TICKS_PER_MS = 10000n;
const MIN_VALID_UNIX_MS = Date.UTC(2015, 0, 1);
const MAX_FUTURE_DRIFT_MS = 365 * 24 * 60 * 60 * 1000;
const UINT32_MAX_SENTINEL = 4294967295;
// Windows answers "N/A: Must be an administrator to view exclusions" to standard users, and "N/A:
// Administrators are not allowed to view exclusions" when a policy hides the list from everyone.
const DEFENDER_HIDDEN_LIST_RE = /^n\/a:/i;

const EXCLUSION_TYPES = new Set(['path', 'extension', 'process', 'ip']);

// Strictly allowlisted native Windows Settings / Security targets (zero arbitrary URI/command execution)
export const ALLOWED_SECURITY_SETTINGS = Object.freeze({
  'windows-security': {
    label: 'Windows Security',
    kind: 'uri',
    target: 'windowsdefender://',
  },
  'virus-protection': {
    label: 'Virus & Threat Protection',
    kind: 'uri',
    target: 'windowsdefender://threat',
  },
  firewall: {
    label: 'Firewall & Network Protection',
    kind: 'uri',
    target: 'windowsdefender://network',
  },
  'device-security': {
    label: 'Core Isolation & Device Security',
    kind: 'uri',
    target: 'windowsdefender://coreisolation',
  },
  encryption: {
    label: 'Device Encryption / BitLocker',
    kind: 'uri',
    target: 'ms-settings:deviceencryption',
  },
  'remote-desktop': {
    label: 'Remote Desktop Settings',
    kind: 'uri',
    target: 'ms-settings:remotedesktop',
  },
  'optional-features': {
    label: 'Windows Features',
    kind: 'exe',
    target: 'OptionalFeatures.exe',
  },
  'windows-update': {
    label: 'Windows Update',
    kind: 'uri',
    target: 'ms-settings:windowsupdate',
  },
  uac: {
    label: 'User Account Control Settings',
    kind: 'exe',
    target: 'UserAccountControlSettings.exe',
  },
  'privacy-camera': {
    label: 'Camera Privacy Settings',
    kind: 'uri',
    target: 'ms-settings:privacy-webcam',
    personal: true,
  },
  'privacy-microphone': {
    label: 'Microphone Privacy Settings',
    kind: 'uri',
    target: 'ms-settings:privacy-microphone',
    personal: true,
  },
  'privacy-location': {
    label: 'Location Privacy Settings',
    kind: 'uri',
    target: 'ms-settings:privacy-location',
    personal: true,
  },
  'startup-apps': {
    label: 'Startup Apps Settings',
    kind: 'uri',
    target: 'ms-settings:startupapps',
    personal: true,
  },
});

const HIGH_RISK_EXCLUSION_EXTENSIONS = new Set([
  'exe',
  'dll',
  'sys',
  'ps1',
  'psm1',
  'bat',
  'cmd',
  'vbs',
  'vbe',
  'js',
  'jse',
  'wsf',
  'wsh',
  'hta',
  'msi',
  'msp',
  'scr',
  'com',
  'pif',
  'cpl',
  'jar',
  'lnk',
  'iso',
  'img',
  'zip',
  'rar',
  '7z',
  '*',
]);

const HIGH_RISK_EXCLUSION_PROCESSES = new Set([
  'powershell.exe',
  'pwsh.exe',
  'cmd.exe',
  'wscript.exe',
  'cscript.exe',
  'mshta.exe',
  'rundll32.exe',
  'regsvr32.exe',
  'certutil.exe',
  'bitsadmin.exe',
  'msiexec.exe',
  'explorer.exe',
  'svchost.exe',
  'conhost.exe',
  'regasm.exe',
  'regsvcs.exe',
  'msbuild.exe',
  'curl.exe',
  'tar.exe',
  '*',
]);

const FRIENDLY_APP_OVERRIDES = {
  'msedge.exe': 'Microsoft Edge',
  'chrome.exe': 'Google Chrome',
  'brave.exe': 'Brave Browser',
  'firefox.exe': 'Mozilla Firefox',
  'opera.exe': 'Opera Browser',
  'vivaldi.exe': 'Vivaldi Browser',
  'discord.exe': 'Discord',
  'discordptb.exe': 'Discord PTB',
  'discordcanary.exe': 'Discord Canary',
  'slack.exe': 'Slack',
  'zoom.exe': 'Zoom',
  'teams.exe': 'Microsoft Teams',
  'ms-teams.exe': 'Microsoft Teams',
  'obs64.exe': 'OBS Studio',
  'obs32.exe': 'OBS Studio',
  'steam.exe': 'Steam',
  'steamwebhelper.exe': 'Steam',
  'nvidia broadcast.exe': 'NVIDIA Broadcast',
  'nvcontainer.exe': 'NVIDIA Container',
  'code.exe': 'Visual Studio Code',
  'spotify.exe': 'Spotify',
  'whatsapp.exe': 'WhatsApp',
  'telegram.exe': 'Telegram',
  'signal.exe': 'Signal',
  'skype.exe': 'Skype',
  'audacity.exe': 'Audacity',
  'voicemeeter.exe': 'Voicemeeter',
  'voicemeeterpro.exe': 'Voicemeeter Banana',
  'voicemeeter8.exe': 'Voicemeeter Potato',
  'webex.exe': 'Cisco Webex',
};

const FRIENDLY_PACKAGED_OVERRIDES = {
  'microsoft.windowscamera': 'Windows Camera',
  'microsoft.windowscommunicationsapps': 'Mail & Calendar',
  'microsoft.outlookforwindows': 'Outlook',
  'microsoft.gamingapp': 'Xbox App',
  'microsoft.gamingservices': 'Xbox Gaming Services',
  'microsoft.xboxgamingoverlay': 'Xbox Game Bar',
  'microsoft.bingweather': 'MSN Weather',
  'microsoft.windowsmaps': 'Windows Maps',
  'microsoft.windowsfeedbackhub': 'Feedback Hub',
  'microsoft.windowssoundrecorder': 'Sound Recorder',
  'microsoft.yourphone': 'Phone Link',
  'microsoft.teams': 'Microsoft Teams',
  'msteams': 'Microsoft Teams',
  'microsoft.microsoftofficehub': 'Microsoft 365',
  'microsoft.gethelp': 'Get Help',
  'microsoft.screensketch': 'Snipping Tool',
  'microsoft.copilot': 'Microsoft Copilot',
  'windows.immersivecontrolpanel': 'Windows Settings',
  'microsoft.windows.search': 'Windows Search',
  'microsoft.windows.shellexperiencehost': 'Windows Shell',
  'microsoft.lockapp': 'Windows Lock Screen',
  '5319275a.whatsappdesktop': 'WhatsApp',
  'spotifyab.spotifymusic': 'Spotify',
};

function toArray(val) {
  if (val === null || val === undefined) return [];
  return Array.isArray(val) ? val : [val];
}

function toBooleanOrNull(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  return null;
}

function sanitizeAgeDays(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0 || n >= UINT32_MAX_SENTINEL || n > 36500) {
    return null;
  }
  return Math.trunc(n);
}

/**
 * Converts a Windows FILETIME (100-nanosecond ticks since 1601-01-01 UTC) to an ISO timestamp.
 * Uses BigInt to avoid IEEE-754 floating-point precision loss on 18-digit integers.
 */
export function filetimeToIso(rawValue, nowMs = Date.now()) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return null;
  let ft;
  try {
    if (typeof rawValue === 'bigint') {
      ft = rawValue;
    } else if (typeof rawValue === 'number') {
      if (!Number.isFinite(rawValue) || rawValue <= 0) return null;
      ft = BigInt(Math.trunc(rawValue));
    } else if (typeof rawValue === 'string') {
      const cleaned = rawValue.trim();
      if (!/^\d+$/.test(cleaned)) return null;
      ft = BigInt(cleaned);
    } else {
      return null;
    }
  } catch {
    return null;
  }
  if (ft <= FILETIME_EPOCH_OFFSET) return null;
  const unixMsBig = (ft - FILETIME_EPOCH_OFFSET) / FILETIME_TICKS_PER_MS;
  const unixMs = Number(unixMsBig);
  if (!Number.isFinite(unixMs)) return null;
  if (unixMs < MIN_VALID_UNIX_MS || unixMs > nowMs + MAX_FUTURE_DRIFT_MS) return null;
  const date = new Date(unixMs);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseFiletimeBigInt(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return 0n;
  try {
    if (typeof rawValue === 'bigint') return rawValue > 0n ? rawValue : 0n;
    if (typeof rawValue === 'number') {
      return Number.isFinite(rawValue) && rawValue > 0 ? BigInt(Math.trunc(rawValue)) : 0n;
    }
    if (typeof rawValue === 'string' && /^\d+$/.test(rawValue.trim())) {
      return BigInt(rawValue.trim());
    }
  } catch {
    return 0n;
  }
  return 0n;
}

/**
 * Decodes Windows SecurityCenter2 AntiVirusProduct productState bitmask.
 */
export function decodeAvProductState(productState) {
  const n = Number(productState);
  if (!Number.isFinite(n) || n < 0) {
    return { enabled: false, upToDate: false };
  }
  const state = n >>> 0;
  const scannerNibble = (state >> 12) & 0x0f;
  const definitionByte = state & 0xff;
  return {
    enabled: scannerNibble === 1,
    upToDate: definitionByte === 0,
  };
}

/**
 * Classifies a Windows Defender exclusion into plain-English risk levels.
 */
export function classifyDefenderExclusion(type, rawValue) {
  const cleanType = typeof type === 'string' ? type.trim().toLowerCase() : '';
  const value = String(rawValue ?? '').trim();
  if (!EXCLUSION_TYPES.has(cleanType) || !value) {
    return {
      risk: 'review',
      riskLabel: 'Review',
      reason: 'Custom antivirus exclusion.',
    };
  }

  if (cleanType === 'path') {
    const norm = value.replace(/\//g, '\\').replace(/\\+$/, '');
    const lower = norm.toLowerCase();

    if (lower.includes('*') || lower.includes('?')) {
      return {
        risk: 'high',
        riskLabel: 'High Risk',
        reason: 'Uses a wildcard path — lets files across multiple folders skip antivirus scans.',
      };
    }
    if (/^[a-z]:$/i.test(lower) || lower === '' || lower === '\\') {
      return {
        risk: 'high',
        riskLabel: 'High Risk',
        reason: `Excludes an entire drive (${norm}\\) — malware anywhere on this drive would be ignored.`,
      };
    }
    if (/^[a-z]:\\users$/i.test(lower) || /^[a-z]:\\users\\[^\\]+$/i.test(lower) || lower === '%userprofile%') {
      return {
        risk: 'high',
        riskLabel: 'High Risk',
        reason: 'Excludes your entire user profile folder — a common target for infostealers.',
      };
    }
    if (
      /\\downloads$/i.test(lower) ||
      /\\downloads\\/i.test(lower) ||
      lower === '%userprofile%\\downloads' ||
      lower.startsWith('%userprofile%\\downloads\\')
    ) {
      return {
        risk: 'high',
        riskLabel: 'High Risk',
        reason: 'Excludes your Downloads folder or a file inside it — downloads from the web skip antivirus scanning.',
      };
    }
    if (
      /\\appdata(?:\\(?:local|roaming|locallow))?$/i.test(lower) ||
      /\\appdata\\local\\temp(?:\\|$)/i.test(lower) ||
      /\\temp$/i.test(lower) ||
      /\\tmp$/i.test(lower) ||
      /^%(?:appdata|localappdata|temp|tmp)%(?:\\|$)/i.test(lower)
    ) {
      return {
        risk: 'high',
        riskLabel: 'High Risk',
        reason: 'Excludes a broad AppData or Temp folder — malware commonly hides and runs here.',
      };
    }
    if (
      /^[a-z]:\\(?:windows|windows\\system32|windows\\syswow64|programdata|program files|program files \(x86\))$/i.test(
        lower
      ) ||
      /\\desktop$/i.test(lower) ||
      /\\documents$/i.test(lower)
    ) {
      return {
        risk: 'high',
        riskLabel: 'High Risk',
        reason: 'Excludes a broad Windows or personal folder — overly wide exclusions weaken protection.',
      };
    }
    return {
      risk: 'review',
      riskLabel: 'Review',
      reason: 'Specific folder or file excluded from scanning — keep only if you recognize and trust it.',
    };
  }

  if (cleanType === 'extension') {
    const ext = value.replace(/^\.+/, '').toLowerCase();
    if (HIGH_RISK_EXCLUSION_EXTENSIONS.has(ext) || ext.includes('*')) {
      return {
        risk: 'high',
        riskLabel: 'High Risk',
        reason: `Skips scanning all .${ext === '*' ? '*' : ext} files — attackers frequently abuse executable and script exclusions.`,
      };
    }
    return {
      risk: 'review',
      riskLabel: 'Review',
      reason: `Skips scanning .${ext} files across your PC — verify you intentionally added this file type.`,
    };
  }

  if (cleanType === 'process') {
    const base = path.win32.basename(value.replace(/\//g, '\\')).toLowerCase();
    if (HIGH_RISK_EXCLUSION_PROCESSES.has(base) || value.includes('*')) {
      return {
        risk: 'high',
        riskLabel: 'High Risk',
        reason: `Excludes ${base || value} — malware commonly abuses built-in Windows tools to bypass antivirus.`,
      };
    }
    return {
      risk: 'review',
      riskLabel: 'Review',
      reason: 'Files opened by this program skip real-time scans — keep only if you recognize the app.',
    };
  }

  // IP exclusions
  if (
    value === '*' ||
    value === '0.0.0.0' ||
    value.endsWith('/0') ||
    value.endsWith('/8') ||
    value === '::/0'
  ) {
    return {
      risk: 'high',
      riskLabel: 'High Risk',
      reason: 'Excludes a very wide network address range from Defender network inspection.',
    };
  }
  return {
    risk: 'review',
    riskLabel: 'Review',
    reason: 'Network address excluded from Defender inspection — keep only if you recognize it.',
  };
}

/**
 * Formats a friendly app display name from a CapabilityAccessManager registry entry.
 */
export function formatPrivacyAppName(rawKey, { isPackaged = false, fileDescription = null } = {}) {
  const raw = String(rawKey ?? '').trim();
  if (!raw) {
    return { appName: 'Unknown App', executablePath: null, processName: null };
  }

  if (!isPackaged) {
    const decodedPath = raw.replace(/#/g, '\\');
    const base = path.win32.basename(decodedPath);
    const lowerBase = base.toLowerCase();
    const override = FRIENDLY_APP_OVERRIDES[lowerBase];
    const cleanDesc =
      typeof fileDescription === 'string' && fileDescription.trim().length >= 2
        ? fileDescription.trim()
        : null;
    const stem = base.replace(/\.exe$/i, '');
    const appName = override || cleanDesc || stem || decodedPath;
    return {
      appName,
      executablePath: decodedPath,
      processName: stem.toLowerCase() || null,
    };
  }

  // Packaged Microsoft Store / UWP app (e.g. Microsoft.WindowsCamera_8wekyb3d8bbwe)
  const stripped = raw.replace(/_[a-z0-9]{10,16}$/i, '');
  const lowerStripped = stripped.toLowerCase();
  if (FRIENDLY_PACKAGED_OVERRIDES[lowerStripped]) {
    return {
      appName: FRIENDLY_PACKAGED_OVERRIDES[lowerStripped],
      executablePath: null,
      processName: null,
    };
  }

  const parts = stripped.split('.').filter(Boolean);
  let label = parts.length > 1 ? parts[parts.length - 1] : stripped;
  label = label
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    appName: label || stripped,
    executablePath: null,
    processName: null,
  };
}

/**
 * Builds the plain-English PC Security Checkup scorecard from raw Windows telemetry.
 */
export function buildSecurityCheckup(raw = {}, { isAdmin = false } = {}) {
  // Windows itself comes first, because no other protection makes up for missing security fixes
  const updates = checkSecurityUpdates(raw.windows);
  const checks = [updates];

  // 1. Antivirus & Real-Time Protection
  const mp = raw.defender && typeof raw.defender === 'object' ? raw.defender : {};
  const avProducts = toArray(raw.avProducts)
    .filter((p) => p && typeof p.displayName === 'string' && p.displayName.trim())
    .map((p) => ({
      name: p.displayName.trim(),
      ...decodeAvProductState(p.productState),
    }));
  const thirdPartyActive = avProducts.find(
    (p) => p.enabled && !/windows defender|microsoft defender/i.test(p.name)
  );
  const wscDefender = avProducts.find((p) => /windows defender|microsoft defender/i.test(p.name));
  const avEnabled = toBooleanOrNull(mp.antivirusEnabled);
  const rtpEnabled = toBooleanOrNull(mp.realTimeProtectionEnabled);
  const tamperEnabled = toBooleanOrNull(mp.isTamperProtected);
  const sigAgeDays = sanitizeAgeDays(mp.signatureAgeDays);
  const quickScanAgeDays = sanitizeAgeDays(mp.quickScanAgeDays);
  const sigUpdatedAt =
    typeof mp.signatureLastUpdated === 'string' && mp.signatureLastUpdated.trim()
      ? mp.signatureLastUpdated.trim()
      : null;

  let avStatus = 'unknown';
  let avHeadline = 'Could not read antivirus status';
  let avDetail = 'Open Windows Security to confirm real-time virus protection is turned on.';
  const avBadges = [];

  if (thirdPartyActive) {
    avStatus = thirdPartyActive.upToDate ? 'protected' : 'attention';
    avHeadline = `${thirdPartyActive.name} is protecting this PC`;
    avDetail = thirdPartyActive.upToDate
      ? 'Real-time protection is managed by your installed third-party antivirus and definitions are up to date.'
      : 'Your third-party antivirus is active, but Windows reports its virus definitions may be out of date.';
    avBadges.push({ label: thirdPartyActive.name, tone: 'ok' });
    if (!thirdPartyActive.upToDate) {
      avBadges.push({ label: 'Definitions Outdated', tone: 'warn' });
    }
  } else if (avEnabled === true && rtpEnabled === true) {
    const staleSigs = sigAgeDays !== null && sigAgeDays > 7;
    const tamperOff = tamperEnabled === false;
    avStatus = staleSigs || tamperOff ? 'attention' : 'protected';
    avHeadline =
      avStatus === 'protected'
        ? 'Windows Defender real-time shield is active'
        : tamperOff && staleSigs
          ? `Tamper Protection is off and virus definitions are ${sigAgeDays} days old`
          : tamperOff
            ? 'Antivirus is on, but Tamper Protection is off'
            : `Virus definitions are ${sigAgeDays} days old`;
    avDetail =
      avStatus === 'protected'
        ? 'Files and downloads are scanned automatically in the background to block malware.'
        : tamperOff && staleSigs
          ? 'Turn on Tamper Protection and check for virus definition updates in Windows Security.'
          : tamperOff
            ? 'Turn on Tamper Protection in Windows Security so malware cannot silently disable your antivirus.'
            : 'Open Windows Security and check for virus definition updates to stay protected against new threats.';
    avBadges.push({ label: 'Real-Time: On', tone: 'ok' });
    if (tamperEnabled === true) {
      avBadges.push({ label: 'Tamper Protection: On', tone: 'ok' });
    } else if (tamperEnabled === false) {
      avBadges.push({ label: 'Tamper Protection: Off', tone: 'warn' });
    }
    if (sigAgeDays !== null) {
      avBadges.push({
        label: sigAgeDays === 0 ? 'Definitions: Today' : `Definitions: ${sigAgeDays}d old`,
        tone: staleSigs ? 'warn' : 'ok',
      });
    }
    if (quickScanAgeDays !== null) {
      avBadges.push({
        label: quickScanAgeDays === 0 ? 'Last Scan: Today' : `Last Scan: ${quickScanAgeDays}d ago`,
        tone: 'neutral',
      });
    }
  } else if (avEnabled === false || rtpEnabled === false) {
    avStatus = 'off';
    avHeadline = 'Real-time antivirus protection is turned off';
    avDetail =
      'Without real-time scanning, malicious downloads and infostealers can run unchecked. Turn it back on in Windows Security.';
    avBadges.push({ label: 'Real-Time: Off', tone: 'danger' });
    if (tamperEnabled === false) {
      avBadges.push({ label: 'Tamper Protection: Off', tone: 'warn' });
    }
  } else if (wscDefender) {
    if (wscDefender.enabled) {
      avStatus = wscDefender.upToDate ? 'protected' : 'attention';
      avHeadline = wscDefender.upToDate
        ? 'Windows Defender is protecting this PC'
        : 'Windows Defender is on, but virus definitions may be out of date';
      avDetail = wscDefender.upToDate
        ? 'Windows Security reports Defender is active and up to date.'
        : 'Open Windows Security and check for virus definition updates.';
      avBadges.push({ label: 'Windows Defender: On', tone: 'ok' });
      if (!wscDefender.upToDate) {
        avBadges.push({ label: 'Definitions Outdated', tone: 'warn' });
      }
    } else {
      avStatus = 'off';
      avHeadline = 'Windows Defender appears to be turned off';
      avDetail = 'Open Windows Security to confirm real-time virus protection is active.';
      avBadges.push({ label: 'Windows Defender: Off', tone: 'danger' });
    }
  }

  checks.push({
    id: 'antivirus',
    title: 'Antivirus & Real-Time Shield',
    status: avStatus,
    headline: avHeadline,
    explanation: avDetail,
    whyItMatters: 'Blocks ransomware, trojans, and password stealers before they can run.',
    settingId: 'virus-protection',
    actionLabel: 'Open Virus Protection',
    badges: avBadges,
    meta: {
      signatureLastUpdated: sigUpdatedAt,
      signatureAgeDays: sigAgeDays,
      quickScanAgeDays,
    },
  });

  // 2. Windows Firewall (with third-party FirewallProduct awareness)
  const fwProducts = toArray(raw.firewallProducts)
    .filter((p) => p && typeof p.displayName === 'string' && p.displayName.trim())
    .map((p) => ({
      name: p.displayName.trim(),
      ...decodeAvProductState(p.productState),
    }));
  const thirdPartyFirewall = fwProducts.find(
    (p) => p.enabled && !/windows firewall|windows defender firewall|microsoft defender firewall/i.test(p.name)
  );
  const fwProfiles = toArray(raw.firewall)
    .filter((p) => p && typeof p.name === 'string')
    .map((p) => ({
      name: p.name.trim(),
      enabled: toBooleanOrNull(p.enabled) === true,
    }));

  let fwStatus = 'unknown';
  let fwHeadline = 'Could not read Firewall profiles';
  let fwDetail = 'Open Windows Security to verify your network firewall is active.';
  let fwBadges = fwProfiles.map((p) => ({
    label: `${p.name}: ${p.enabled ? 'On' : 'Off'}`,
    tone: p.enabled ? 'ok' : 'danger',
  }));

  if (thirdPartyFirewall) {
    fwStatus = 'protected';
    fwHeadline = `${thirdPartyFirewall.name} is managing your firewall`;
    fwDetail = 'Incoming network connections are filtered by your installed third-party firewall.';
    fwBadges = [{ label: `${thirdPartyFirewall.name}: Active`, tone: 'ok' }];
  } else if (fwProfiles.length > 0) {
    const enabledCount = fwProfiles.filter((p) => p.enabled).length;
    const disabledNames = fwProfiles.filter((p) => !p.enabled).map((p) => p.name);
    if (enabledCount === fwProfiles.length) {
      fwStatus = 'protected';
      fwHeadline = 'All Windows Firewall profiles are active';
      fwDetail = 'Incoming network connections are filtered across Private, Public, and Domain networks.';
    } else if (enabledCount === 0) {
      fwStatus = 'off';
      fwHeadline = 'Windows Firewall is completely turned off';
      fwDetail = 'Your PC is accepting unsolicited inbound traffic. Turn Windows Firewall back on immediately.';
    } else {
      fwStatus = 'attention';
      fwHeadline = `Firewall is off for ${disabledNames.join(', ')} network${disabledNames.length > 1 ? 's' : ''}`;
      fwDetail = 'Keep all three firewall profiles enabled so coffee-shop Wi-Fi and untrusted networks stay blocked.';
    }
  }

  checks.push({
    id: 'firewall',
    title: 'Windows Firewall',
    status: fwStatus,
    headline: fwHeadline,
    explanation: fwDetail,
    whyItMatters: 'Blocks unauthorized incoming connections and network attacks from other devices.',
    settingId: 'firewall',
    actionLabel: 'Open Firewall Settings',
    badges: fwBadges,
  });

  // 3. Drive Encryption (BitLocker / Device Encryption)
  const bl = raw.bitlocker && typeof raw.bitlocker === 'object' ? raw.bitlocker : {};
  const systemDrive =
    typeof bl.driveLetter === 'string' && bl.driveLetter.trim() ? bl.driveLetter.trim() : 'C:';
  const blProtection = typeof bl.protectionStatus === 'number' ? bl.protectionStatus : null;
  const blConversion = typeof bl.conversionStatus === 'number' ? bl.conversionStatus : null;
  const blShellCode = typeof bl.shellCode === 'number' ? bl.shellCode : null;

  let encStatus = 'unknown';
  let encHeadline = `Could not confirm encryption on ${systemDrive}`;
  let encDetail = 'Open Windows Device Encryption settings to check BitLocker status.';
  const encBadges = [];

  // Shell System.Volume.BitLockerProtection codes (Microsoft does not document them; these match Windows' own property list):
  // 1=On, 2=Off, 3=Encrypting, 4=Decrypting, 5=Suspended, 6=Locked, 7=NotEncryptable, 8=WaitingForActivation
  if (blProtection === 1 || blShellCode === 1) {
    encStatus = 'protected';
    encHeadline = `System drive (${systemDrive}) is encrypted`;
    encDetail = 'Your files are scrambled at rest so nobody can read your drive if the PC is lost or stolen.';
    encBadges.push({ label: `${systemDrive} Encrypted`, tone: 'ok' });
  } else if (blShellCode === 5) {
    encStatus = 'attention';
    encHeadline = `Drive encryption on ${systemDrive} is paused`;
    encDetail = 'BitLocker protection is currently suspended. Resume protection in Windows settings.';
    encBadges.push({ label: `${systemDrive} Paused`, tone: 'warn' });
  } else if (blConversion === 2 || blShellCode === 3) {
    encStatus = 'attention';
    encHeadline = `Drive ${systemDrive} is currently encrypting`;
    encDetail = 'Encryption is still in progress and will finish automatically in the background.';
    encBadges.push({ label: 'Encrypting...', tone: 'warn' });
  } else if (blShellCode === 8) {
    encStatus = 'attention';
    encHeadline = `Device encryption on ${systemDrive} is waiting to activate`;
    encDetail = 'Sign in with a Microsoft account or back up your recovery key to finish turning on protection.';
    encBadges.push({ label: 'Waiting for Key Backup', tone: 'warn' });
  } else if (blShellCode === 7) {
    encStatus = 'attention';
    encHeadline = `Windows can't encrypt ${systemDrive} on this PC`;
    encDetail =
      'Your files are not encrypted, so someone who takes this PC could read them. Some Windows Home and older PCs do not offer drive encryption.';
    encBadges.push({ label: `${systemDrive} Not Encrypted`, tone: 'warn' });
  } else if (blProtection === 0 || blShellCode === 2 || blShellCode === 4) {
    encStatus = 'attention';
    encHeadline = `System drive (${systemDrive}) is not encrypted`;
    encDetail =
      'Files on your drive are not encrypted. Strongly recommended for laptops; optional on a locked-down home desktop.';
    encBadges.push({ label: `${systemDrive} Not Encrypted`, tone: 'warn' });
  }

  checks.push({
    id: 'encryption',
    title: 'Drive Encryption (BitLocker)',
    status: encStatus,
    headline: encHeadline,
    explanation: encDetail,
    whyItMatters: 'Protects saved passwords, photos, and documents if your PC or SSD is ever stolen.',
    settingId: 'encryption',
    actionLabel: 'Open Encryption Settings',
    badges: encBadges,
  });

  // 4. Hardware Protection (Secure Boot, TPM 2.0, Core Isolation / Memory Integrity)
  const hw = raw.hardwareSecurity && typeof raw.hardwareSecurity === 'object' ? raw.hardwareSecurity : {};
  const secureBoot = toBooleanOrNull(hw.secureBoot);
  const tpmReady = toBooleanOrNull(hw.tpmReady);
  const memoryIntegrity = toBooleanOrNull(hw.memoryIntegrity);
  const tpmSpec =
    typeof hw.tpmSpecVersion === 'string' && hw.tpmSpecVersion.trim()
      ? hw.tpmSpecVersion.split(',')[0].trim()
      : null;

  const hwBadges = [];
  if (secureBoot !== null) {
    hwBadges.push({
      label: `Secure Boot: ${secureBoot ? 'On' : 'Off'}`,
      tone: secureBoot ? 'ok' : 'warn',
    });
  }
  if (tpmReady !== null) {
    hwBadges.push({
      label: tpmReady ? `TPM${tpmSpec ? ` ${tpmSpec}` : ''}: Ready` : 'TPM: Off',
      tone: tpmReady ? 'ok' : 'warn',
    });
  } else if (!isAdmin) {
    hwBadges.push({ label: 'TPM: Run as Admin to check', tone: 'neutral' });
  }
  if (memoryIntegrity !== null) {
    hwBadges.push({
      label: `Memory Integrity: ${memoryIntegrity ? 'On' : 'Off'}`,
      tone: memoryIntegrity ? 'ok' : 'neutral',
    });
  }

  let hwStatus = 'unknown';
  let hwHeadline = 'Could not read hardware security status';
  let hwDetail = 'Open Core Isolation in Windows Security to inspect hardware protections.';

  if (secureBoot === true && tpmReady === true && memoryIntegrity === true) {
    hwStatus = 'protected';
    hwHeadline = 'Secure Boot, TPM, and Memory Integrity are all active';
    hwDetail = 'Your PC verifies Windows at startup and isolates core system memory against rootkits.';
  } else if (!isAdmin && secureBoot === true && tpmReady === null && memoryIntegrity === true) {
    hwStatus = 'protected';
    hwHeadline = 'Secure Boot & Memory Integrity are active';
    hwDetail =
      'Startup security and Memory Integrity are on. Run as Administrator if you also want RigPulse to verify TPM chip status directly.';
  } else if (secureBoot === true && (tpmReady === true || (!isAdmin && tpmReady === null)) && memoryIntegrity === false) {
    hwStatus = 'attention';
    hwHeadline =
      tpmReady === true
        ? 'Secure Boot & TPM are on; Memory Integrity is off'
        : 'Secure Boot is on; Memory Integrity is off';
    hwDetail =
      'Startup security is active. Turning on Memory Integrity (Core Isolation) adds extra protection against malicious drivers.';
  } else if (secureBoot === false && tpmReady === false) {
    hwStatus = 'off';
    hwHeadline = 'Secure Boot and TPM are turned off';
    hwDetail = 'Enabling UEFI Secure Boot and TPM 2.0 in BIOS protects Windows from low-level startup tampering.';
  } else if (secureBoot !== null || tpmReady !== null || memoryIntegrity !== null) {
    const offList = [];
    if (secureBoot === false) offList.push('Secure Boot');
    if (tpmReady === false) offList.push('TPM 2.0');
    if (memoryIntegrity === false) offList.push('Memory Integrity');
    if (offList.length === 0) {
      hwStatus = 'protected';
      hwHeadline = 'Detected hardware protections are active';
      hwDetail =
        'All readable hardware startup checks are on. Run as Administrator to verify remaining hardware details.';
    } else {
      hwStatus = 'attention';
      hwHeadline =
        secureBoot === false
          ? 'Secure Boot is turned off'
          : tpmReady === false
            ? 'TPM security chip is not enabled'
            : `${offList.join(' and ')} ${offList.length === 1 ? 'is' : 'are'} turned off`;
      hwDetail = `Consider enabling ${offList.join(' and ')} in Windows Security or BIOS for stronger hardware protection.`;
    }
  }

  checks.push({
    id: 'hardware-security',
    title: 'Hardware & Startup Security',
    status: hwStatus,
    headline: hwHeadline,
    explanation: hwDetail,
    whyItMatters: 'Stops rootkits and tampering before Windows even finishes starting up.',
    settingId: 'device-security',
    actionLabel: 'Open Device Security',
    badges: hwBadges,
  });

  // 5. Admin Permission Prompts (UAC)
  const uac = raw.uac && typeof raw.uac === 'object' ? raw.uac : {};
  const enableLua = typeof uac.enableLua === 'number' ? uac.enableLua : null;
  const promptAdmin = typeof uac.consentPromptBehaviorAdmin === 'number' ? uac.consentPromptBehaviorAdmin : null;

  let uacStatus = 'unknown';
  let uacHeadline = 'Could not read Admin Prompt (UAC) settings';
  let uacDetail = 'Open User Account Control settings to verify Windows asks before system changes.';
  const uacBadges = [];

  if (enableLua === 1) {
    if (promptAdmin === 0) {
      uacStatus = 'attention';
      uacHeadline = 'Admin prompts are silenced ("Never notify")';
      uacDetail =
        'Apps can elevate to Administrator without asking you first. Set UAC back to the default recommended level.';
      uacBadges.push({ label: 'UAC: Never Notify', tone: 'warn' });
    } else if (promptAdmin === null) {
      uacStatus = 'attention';
      uacHeadline = 'Admin prompts are enabled, but notification level could not be verified';
      uacDetail = 'Open User Account Control settings to confirm Windows notifies you before apps make system changes.';
      uacBadges.push({ label: 'UAC: On (Level Unknown)', tone: 'neutral' });
    } else {
      uacStatus = 'protected';
      uacHeadline =
        promptAdmin === 2
          ? 'Admin prompts set to maximum protection ("Always notify")'
          : 'Windows asks permission before apps make system changes';
      uacDetail = 'User Account Control (UAC) prevents silent unauthorized installs and system modifications.';
      uacBadges.push({
        label: promptAdmin === 2 ? 'UAC: Always Notify' : 'UAC: Default Safe',
        tone: 'ok',
      });
    }
  } else if (enableLua === 0) {
    uacStatus = 'off';
    uacHeadline = 'User Account Control (UAC) is turned off';
    uacDetail =
      'Any program you run can silently take full Administrator control of Windows. Turn UAC back on.';
    uacBadges.push({ label: 'UAC: Disabled', tone: 'danger' });
  }

  checks.push({
    id: 'uac',
    title: 'Admin Permission Prompts (UAC)',
    status: uacStatus,
    headline: uacHeadline,
    explanation: uacDetail,
    whyItMatters: 'Stops apps and malware from silently taking Administrator control without your approval.',
    settingId: 'uac',
    actionLabel: 'Open UAC Settings',
    badges: uacBadges,
  });

  // 6. Remote Access & Legacy File Sharing (RDP & SMBv1)
  const remote = raw.remoteAccess && typeof raw.remoteAccess === 'object' ? raw.remoteAccess : {};
  // fDenyTSConnections === 1 means RDP is DISABLED (safe); 0 means RDP is ENABLED
  const rdpDisabled =
    typeof remote.fDenyTSConnections === 'number' ? remote.fDenyTSConnections !== 0 : null;
  const smb1Enabled = toBooleanOrNull(remote.smb1Enabled);

  let remoteStatus = 'unknown';
  let remoteHeadline = 'Could not read Remote Access settings';
  let remoteDetail = 'Open Remote Desktop settings to verify remote access is off when not needed.';
  const remoteBadges = [];

  if (rdpDisabled !== null) {
    remoteBadges.push({
      label: rdpDisabled ? 'Remote Desktop: Off' : 'Remote Desktop: On',
      tone: rdpDisabled ? 'ok' : 'warn',
    });
  }
  if (smb1Enabled !== null) {
    remoteBadges.push({
      label: smb1Enabled ? 'Old SMBv1: Enabled' : 'Old SMBv1: Off',
      tone: smb1Enabled ? 'danger' : 'ok',
    });
  }

  let remoteSettingId = 'remote-desktop';
  let remoteActionLabel = 'Open Remote Settings';

  if (smb1Enabled === true) {
    remoteStatus = 'off';
    remoteHeadline = 'Old SMBv1 file sharing is turned on';
    remoteDetail =
      'SMBv1 is an outdated 1990s protocol targeted by ransomware worms. Open Windows Features and uncheck "SMB 1.0/CIFS File Sharing Support".';
    remoteSettingId = 'optional-features';
    remoteActionLabel = 'Open Windows Features';
  } else if (rdpDisabled === false) {
    remoteStatus = 'attention';
    remoteHeadline = 'Remote Desktop (RDP) is turned on';
    remoteDetail =
      'If you do not actively connect to this PC remotely, turning off Remote Desktop reduces your attack surface.';
  } else if (rdpDisabled === true && smb1Enabled === false) {
    remoteStatus = 'protected';
    remoteHeadline = 'Remote Desktop & old SMBv1 file sharing are both off';
    remoteDetail = 'No unnecessary remote desktop or outdated Windows file-sharing doors are left open.';
  } else if (rdpDisabled === true && smb1Enabled === null) {
    remoteStatus = 'protected';
    remoteHeadline = 'Remote Desktop is off (old SMBv1 status unavailable)';
    remoteDetail = 'Remote Desktop is turned off. Windows did not report SMBv1 status on this account.';
    remoteBadges.push({ label: 'Old SMBv1: Unknown', tone: 'neutral' });
  }

  checks.push({
    id: 'remote-access',
    title: 'Remote Access & Old File Sharing',
    status: remoteStatus,
    headline: remoteHeadline,
    explanation: remoteDetail,
    whyItMatters: 'Keeps remote login ports and outdated file-sharing protocols closed when you do not need them.',
    settingId: remoteSettingId,
    actionLabel: remoteActionLabel,
    badges: remoteBadges,
  });

  // Scorecard summary
  let protectedCount = 0;
  let attentionCount = 0;
  let offCount = 0;
  let unknownCount = 0;
  let scoreTotal = 0;
  let scoredCount = 0;

  for (const check of checks) {
    if (check.status === 'protected') {
      protectedCount += 1;
      scoreTotal += 100;
      scoredCount += 1;
    } else if (check.status === 'attention') {
      attentionCount += 1;
      scoreTotal += 60;
      scoredCount += 1;
    } else if (check.status === 'off') {
      offCount += 1;
      scoreTotal += 0;
      scoredCount += 1;
    } else {
      unknownCount += 1;
    }
  }

  const scorePct = scoredCount > 0 ? Math.round(scoreTotal / scoredCount) : 0;
  let overallStatus = 'protected';
  let verdict = 'Your PC’s core Windows protections are active.';
  if (offCount > 0) {
    overallStatus = 'off';
    const turnedOff = offCount - (updates.status === 'off' ? 1 : 0);
    const problems = [
      updates.status === 'off' && updates.headline,
      turnedOff === 1 && '1 important Windows defense is turned off',
      turnedOff > 1 && `${turnedOff} important Windows defenses are turned off`,
    ].filter(Boolean);
    verdict = `Action recommended — ${problems.join(', and ')}.`;
  } else if (attentionCount > 0) {
    overallStatus = 'attention';
    verdict =
      attentionCount === 1
        ? 'Mostly protected — 1 thing is worth a quick look.'
        : `Mostly protected — ${attentionCount} things are worth a quick look.`;
  } else if (unknownCount === checks.length) {
    overallStatus = 'attention';
    verdict = 'Could not read Windows security status. Try refreshing or running as Administrator.';
  } else if (unknownCount > 0) {
    overallStatus = 'attention';
    verdict =
      unknownCount === 1
        ? 'Checks that loaded look good, but 1 protection could not be verified.'
        : `Checks that loaded look good, but ${unknownCount} protections could not be verified.`;
  }

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    isAdmin: Boolean(isAdmin),
    summary: {
      scorePct,
      overallStatus,
      verdict,
      totalChecks: checks.length,
      protectedCount,
      attentionCount,
      offCount,
      unknownCount,
    },
    checks,
  };
}

/**
 * Normalizes raw Windows Defender exclusions from Get-MpPreference.
 */
export function normalizeDefenderExclusions(raw = {}, { isAdmin = false } = {}) {
  const buckets = [
    { type: 'path', values: toArray(raw.paths) },
    { type: 'extension', values: toArray(raw.extensions) },
    { type: 'process', values: toArray(raw.processes) },
    { type: 'ip', values: toArray(raw.ips) },
  ];

  // In other languages the sentence differs, but it is still the same single text in all four lists.
  const firstRaw = buckets[0].values[0];
  const first = typeof firstRaw === 'string' ? firstRaw.trim() : '';
  const looksLikePolicyNotice =
    first.length >= 8 &&
    /\s/.test(first) &&
    !/[*?]/.test(first) &&
    !/^(?:[a-zA-Z]:[\\/]|\\\\|%[a-zA-Z0-9_()-]+%)/.test(first) &&
    !/^[0-9a-fA-F:.]+(?:\/\d+)?$/.test(first);
  const sameTextEverywhere =
    looksLikePolicyNotice &&
    buckets.every(({ values }) => values.length === 1 && values[0] === firstRaw);
  let listHidden = false;
  const seen = new Set();
  const exclusions = [];

  for (const bucket of buckets) {
    for (const rawVal of bucket.values) {
      if (typeof rawVal !== 'string') continue;
      const val = rawVal.trim();
      if (!val) continue;
      if (sameTextEverywhere || DEFENDER_HIDDEN_LIST_RE.test(val)) {
        listHidden = true;
        continue;
      }
      const dedupeKey = `${bucket.type}:${val.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const classification = classifyDefenderExclusion(bucket.type, val);
      exclusions.push({
        id: `${bucket.type}:${val}`,
        type: bucket.type,
        value: val,
        risk: classification.risk,
        riskLabel: classification.riskLabel,
        reason: classification.reason,
      });
    }
  }

  // Sort High Risk first, then by type and value
  const riskOrder = { high: 0, review: 1 };
  exclusions.sort(
    (a, b) =>
      (riskOrder[a.risk] ?? 9) - (riskOrder[b.risk] ?? 9) ||
      a.type.localeCompare(b.type) ||
      a.value.localeCompare(b.value)
  );

  if (isAdmin && !listHidden && exclusions.length === 0 && Boolean(raw.accessDenied)) {
    return {
      ok: false,
      error:
        (typeof raw.error === 'string' && raw.error.trim()) ||
        'Could not read Windows Defender exclusions. Defender may be disabled or managed by another antivirus.',
    };
  }

  const requiresAdmin = !isAdmin && (listHidden || (exclusions.length === 0 && Boolean(raw.accessDenied)));
  const highRiskCount = exclusions.filter((e) => e.risk === 'high').length;
  const reviewCount = exclusions.length - highRiskCount;

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    isAdmin: Boolean(isAdmin),
    requiresAdmin,
    hiddenByPolicy: Boolean(isAdmin) && listHidden,
    realTimeEnabled: toBooleanOrNull(raw.realTimeProtectionEnabled),
    summary: {
      totalCount: exclusions.length,
      highRiskCount,
      reviewCount,
      pathCount: exclusions.filter((e) => e.type === 'path').length,
      extensionCount: exclusions.filter((e) => e.type === 'extension').length,
      processCount: exclusions.filter((e) => e.type === 'process').length,
      ipCount: exclusions.filter((e) => e.type === 'ip').length,
    },
    exclusions,
  };
}

/**
 * Normalizes Camera, Microphone, and Location privacy logs from CapabilityAccessManager\ConsentStore.
 */
export function normalizePrivacyLog(raw = {}, { nowMs = Date.now() } = {}) {
  const runningSet = new Set(
    toArray(raw.runningProcesses)
      .filter((p) => typeof p === 'string' && p.trim())
      .map((p) => p.trim().toLowerCase())
  );

  const capabilityDefs = [
    {
      id: 'camera',
      storeKey: 'webcam',
      label: 'Camera',
      settingId: 'privacy-camera',
    },
    {
      id: 'microphone',
      storeKey: 'microphone',
      label: 'Microphone',
      settingId: 'privacy-microphone',
    },
    {
      id: 'location',
      storeKey: 'location',
      label: 'Location',
      settingId: 'privacy-location',
    },
  ];

  const capabilities = {};
  const entries = [];
  const rawCaps = raw.capabilities && typeof raw.capabilities === 'object' ? raw.capabilities : {};

  for (const def of capabilityDefs) {
    const capData = rawCaps[def.storeKey] || rawCaps[def.id] || {};
    const userMaster = typeof capData.userMaster === 'string' ? capData.userMaster.trim() : null;
    const systemMaster = typeof capData.systemMaster === 'string' ? capData.systemMaster.trim() : null;
    const desktopMaster = typeof capData.desktopMaster === 'string' ? capData.desktopMaster.trim() : null;

    let accessState = 'unknown';
    if (
      (systemMaster && systemMaster.toLowerCase() === 'deny') ||
      (userMaster && userMaster.toLowerCase() === 'deny')
    ) {
      accessState = 'blocked';
    } else if (
      (userMaster && userMaster.toLowerCase() === 'allow') ||
      (systemMaster && systemMaster.toLowerCase() === 'allow')
    ) {
      accessState = 'allowed';
    }

    let desktopAccessState = 'unknown';
    if (accessState === 'blocked' || (desktopMaster && desktopMaster.toLowerCase() === 'deny')) {
      desktopAccessState = 'blocked';
    } else if (desktopMaster && desktopMaster.toLowerCase() === 'allow') {
      desktopAccessState = 'allowed';
    } else if (accessState === 'allowed') {
      desktopAccessState = 'allowed';
    }

    const capApps = toArray(capData.apps);
    let activeNowCount = 0;
    let usedRecentlyCount = 0;
    const seenCapApps = new Set();

    for (const app of capApps) {
      if (!app || typeof app.rawName !== 'string' || !app.rawName.trim()) continue;
      const isPackaged = Boolean(app.isPackaged);
      const dedupeKey = `${def.id}:${isPackaged ? 'pkg' : 'np'}:${app.rawName.trim().toLowerCase()}`;
      if (seenCapApps.has(dedupeKey)) continue;
      seenCapApps.add(dedupeKey);

      const startFt = parseFiletimeBigInt(app.lastUsedStart);
      const stopFt = parseFiletimeBigInt(app.lastUsedStop);
      const lastUsedStartAt = filetimeToIso(startFt, nowMs);
      const lastUsedStopAt = filetimeToIso(stopFt, nowMs);

      // Windows sets LastUsedTimeStop = 0 while a sensor is actively open.
      // Cross-check running process (for desktop apps) or recent start (<12h) to avoid stale crashed-app ghosts.
      const formatted = formatPrivacyAppName(app.rawName, {
        isPackaged,
        fileDescription: app.fileDescription || null,
      });

      const startMs = lastUsedStartAt ? Date.parse(lastUsedStartAt) : NaN;
      const startedRecently = Number.isFinite(startMs) && nowMs - startMs < 12 * 60 * 60 * 1000;
      const processIsRunning =
        !isPackaged && formatted.processName ? runningSet.has(formatted.processName) : false;

      const isActiveNow =
        startFt > 0n &&
        stopFt === 0n &&
        lastUsedStartAt !== null &&
        startedRecently &&
        (isPackaged
          ? true
          : formatted.processName && runningSet.size > 0
            ? processIsRunning
            : true);

      const lastUsedAt =
        lastUsedStopAt && stopFt >= startFt ? lastUsedStopAt : lastUsedStartAt || lastUsedStopAt;
      const hasUsed = Boolean(lastUsedAt);
      const rawPermission =
        typeof app.permission === 'string' && app.permission.trim()
          ? app.permission.trim()
          : isPackaged
            ? 'Prompt'
            : 'Allowed (Desktop)';

      if (isActiveNow) activeNowCount += 1;
      if (hasUsed) usedRecentlyCount += 1;

      entries.push({
        id: dedupeKey,
        capability: def.id,
        capabilityLabel: def.label,
        appName: formatted.appName,
        rawName: app.rawName.trim(),
        executablePath: formatted.executablePath,
        isPackaged,
        permission: rawPermission,
        isActiveNow,
        hasUsed,
        lastUsedStartAt,
        lastUsedStopAt,
        lastUsedAt,
      });
    }

    capabilities[def.id] = {
      id: def.id,
      label: def.label,
      accessState,
      desktopAccessState,
      settingId: def.settingId,
      totalApps: seenCapApps.size,
      usedAppsCount: usedRecentlyCount,
      activeNowCount,
    };
  }

  // Sort: Active Now first, then most recent usage descending, then alphabetical
  entries.sort((a, b) => {
    if (a.isActiveNow !== b.isActiveNow) return a.isActiveNow ? -1 : 1;
    const aMs = a.lastUsedAt ? Date.parse(a.lastUsedAt) : 0;
    const bMs = b.lastUsedAt ? Date.parse(b.lastUsedAt) : 0;
    if (bMs !== aMs) return bMs - aMs;
    return a.appName.localeCompare(b.appName);
  });

  const activeNowTotal = entries.filter((e) => e.isActiveNow).length;
  const usedTotal = entries.filter((e) => e.hasUsed).length;

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    truncated: entries.length > 250,
    summary: {
      totalEntries: entries.length,
      usedTotal,
      activeNowTotal,
      cameraUsedCount: capabilities.camera.usedAppsCount,
      microphoneUsedCount: capabilities.microphone.usedAppsCount,
      locationUsedCount: capabilities.location.usedAppsCount,
    },
    capabilities,
    entries: entries.slice(0, 250),
  };
}

let securityCheckupInFlight = null;

/**
 * Live Windows inspection: PC Security Checkup.
 */
export async function getSecurityCheckup() {
  if (securityCheckupInFlight) return securityCheckupInFlight;
  const run = getSecurityCheckupImpl();
  securityCheckupInFlight = run;
  try {
    return await run;
  } finally {
    if (securityCheckupInFlight === run) securityCheckupInFlight = null;
  }
}

async function getSecurityCheckupImpl() {
  const isAdmin = await checkIsAdmin();
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    $isAdmin = $${isAdmin ? 'true' : 'false'}
    $sysDrive = if ($env:SystemDrive) { $env:SystemDrive } else { 'C:' }

    # 1. Windows Defender status + SecurityCenter2 registered AV products
    $def = @{
      antivirusEnabled = $null
      realTimeProtectionEnabled = $null
      isTamperProtected = $null
      signatureAgeDays = $null
      signatureLastUpdated = $null
      quickScanAgeDays = $null
    }
    try {
      $mp = Get-CimInstance -Namespace root\\Microsoft\\Windows\\Defender -ClassName MSFT_MpComputerStatus -ErrorAction Stop
      if ($mp) {
        $def.antivirusEnabled = $mp.AntivirusEnabled
        $def.realTimeProtectionEnabled = $mp.RealTimeProtectionEnabled
        $def.isTamperProtected = $mp.IsTamperProtected
        $def.signatureAgeDays = $mp.AntivirusSignatureAge
        $def.quickScanAgeDays = $mp.QuickScanAge
        if ($mp.AntivirusSignatureLastUpdated) {
          $def.signatureLastUpdated = ([datetime]$mp.AntivirusSignatureLastUpdated).ToUniversalTime().ToString('o')
        }
      }
    } catch {}

    $avProducts = @()
    try {
      $sc = Get-CimInstance -Namespace root\\SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction Stop
      foreach ($p in @($sc)) {
        if ($p -and $p.displayName) {
          $avProducts += [PSCustomObject]@{
            displayName = [string]$p.displayName
            productState = [uint32]$p.productState
          }
        }
      }
    } catch {}

    # 2. Windows Firewall profiles + SecurityCenter2 third-party firewalls
    $fwProducts = @()
    try {
      $scFw = Get-CimInstance -Namespace root\\SecurityCenter2 -ClassName FirewallProduct -ErrorAction Stop
      foreach ($p in @($scFw)) {
        if ($p -and $p.displayName) {
          $fwProducts += [PSCustomObject]@{
            displayName = [string]$p.displayName
            productState = [uint32]$p.productState
          }
        }
      }
    } catch {}

    $fw = @()
    try {
      $profiles = Get-CimInstance -Namespace root\\StandardCimv2 -ClassName MSFT_NetFirewallProfile -ErrorAction Stop
      foreach ($fp in @($profiles)) {
        if ($fp -and $fp.Name) {
          $fw += [PSCustomObject]@{
            name = [string]$fp.Name
            enabled = ([string]$fp.Enabled -eq 'True' -or [int]$fp.Enabled -eq 1)
          }
        }
      }
    } catch {}

    # 3. BitLocker / Device Encryption (WMI when Admin + Shell ExtendedProperty fallback for standard users)
    $bl = @{
      driveLetter = $sysDrive
      protectionStatus = $null
      conversionStatus = $null
      shellCode = $null
    }
    if ($isAdmin) {
      try {
        $vol = Get-CimInstance -Namespace root\\CIMV2\\Security\\MicrosoftVolumeEncryption -ClassName Win32_EncryptableVolume -Filter ("DriveLetter='" + $sysDrive.Replace("'", "''") + "'") -ErrorAction Stop
        if ($vol) {
          $bl.protectionStatus = [int]$vol.ProtectionStatus
          $bl.conversionStatus = [int]$vol.ConversionStatus
        }
      } catch {}
    }
    if ($bl.protectionStatus -ne 1) {
      try {
        $shell = New-Object -ComObject Shell.Application
        $ns = $shell.NameSpace($sysDrive)
        if ($ns -and $ns.Self) {
          $code = $ns.Self.ExtendedProperty('System.Volume.BitLockerProtection')
          if ($null -ne $code) { $bl.shellCode = [int]$code }
        }
      } catch {}
    }

    # 4. Hardware Security: Secure Boot, TPM, Memory Integrity (HVCI)
    $secureBoot = $null
    try {
      $sbVal = Confirm-SecureBootUEFI -ErrorAction Stop
      $secureBoot = [bool]$sbVal
    } catch {
      try {
        $sbReg = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\SecureBoot\\State' -Name UEFISecureBootEnabled -ErrorAction Stop).UEFISecureBootEnabled
        if ($null -ne $sbReg) { $secureBoot = ([int]$sbReg -eq 1) }
      } catch {}
    }

    $tpmReady = $null
    $tpmSpec = $null
    if ($isAdmin) {
      try {
        $tpm = Get-CimInstance -Namespace root\\CIMV2\\Security\\MicrosoftTpm -ClassName Win32_Tpm -ErrorAction Stop
        if ($tpm) {
          $tpmReady = [bool]($tpm.IsEnabled_InitialValue -and $tpm.IsActivated_InitialValue)
          $tpmSpec = [string]$tpm.SpecVersion
        }
      } catch {}
    }
    if ($null -eq $tpmReady) {
      try {
        $tpmReg = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\TPM\\WMI' -ErrorAction Stop
        if ($tpmReg) {
          if ($tpmReg.TaskReadyForAttestation -eq 1 -or $tpmReg.TaskReadyForStorage -eq 1 -or $tpmReg.TpmBackedDeviceID -eq 1) {
            $tpmReady = $true
          }
        }
      } catch {}
    }

    $memoryIntegrity = $null
    try {
      $dg = Get-CimInstance -Namespace root\\Microsoft\\Windows\\DeviceGuard -ClassName Win32_DeviceGuard -ErrorAction Stop
      if ($dg) {
        $running = @($dg.SecurityServicesRunning)
        $memoryIntegrity = ($running -contains 2)
      }
    } catch {
      try {
        $hvci = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\DeviceGuard\\Scenarios\\HypervisorEnforcedCodeIntegrity' -Name Enabled -ErrorAction Stop).Enabled
        if ($null -ne $hvci) { $memoryIntegrity = ([int]$hvci -eq 1) }
      } catch {}
    }

    # 5. Admin Permission Prompts (UAC)
    $uac = @{
      enableLua = $null
      consentPromptBehaviorAdmin = $null
    }
    try {
      $uacReg = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -Name EnableLUA, ConsentPromptBehaviorAdmin -ErrorAction Stop
      if ($null -ne $uacReg.EnableLUA) { $uac.enableLua = [int]$uacReg.EnableLUA }
      if ($null -ne $uacReg.ConsentPromptBehaviorAdmin) { $uac.consentPromptBehaviorAdmin = [int]$uacReg.ConsentPromptBehaviorAdmin }
    } catch {}

    # 6. Remote Access (RDP & SMBv1)
    $remote = @{
      fDenyTSConnections = $null
      smb1Enabled = $null
    }
    try {
      $rdpReg = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server' -Name fDenyTSConnections -ErrorAction Stop
      if ($null -ne $rdpReg.fDenyTSConnections) { $remote.fDenyTSConnections = [int]$rdpReg.fDenyTSConnections }
    } catch {}
    try {
      $smb = Get-SmbServerConfiguration -ErrorAction Stop
      if ($null -ne $smb.EnableSMB1Protocol) { $remote.smb1Enabled = [bool]$smb.EnableSMB1Protocol }
    } catch {
      try {
        $smbReg = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\LanmanServer\\Parameters' -Name SMB1 -ErrorAction Stop).SMB1
        if ($null -ne $smbReg) { $remote.smb1Enabled = ([int]$smbReg -ne 0) }
      } catch {}
    }

    # 7. Version of Windows, Extended Security Updates for Windows 10, and the last monthly update
    $windows = @{
      build = $null
      revision = $null
      edition = $null
      release = $null
      extended = $null
      lastFixesAt = $null
    }
    try {
      $versionKey = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
      $version = Get-ItemProperty $versionKey -ErrorAction Stop
      $windows.build = [int]$version.CurrentBuildNumber
      $windows.revision = [int]$version.UBR
      $windows.edition = [string]$version.EditionID
      $windows.release = if ($version.DisplayVersion) { [string]$version.DisplayVersion } else { [string]$version.ReleaseId }
      $esu = Get-ItemProperty "$versionKey\\SoftwareProtectionPlatform\\ESU" -ErrorAction Stop
      $windows.extended = @{
        home = $esu.Win10ConsumerESUStatus
        work = @($esu.Win10CommercialKeybasedESUEligible, $esu.Win10CommercialW365ESUEligible, $esu.Win10CommercialAzureESUEligible)
      }
    } catch {}
    $packages = $null
    try {
      $packages = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\Packages')
      if ($packages) {
        $newest = 0
        foreach ($name in @($packages.GetSubKeyNames()) -like 'Package_for_RollupFix*') {
          $package = $packages.OpenSubKey($name)
          if (-not $package) { continue }
          try {
            if ($package.GetValue('CurrentState') -ge 112) { # Installed
              $installedAt = [int64]$package.GetValue('InstallTimeHigh') * 4294967296 + ([int64]$package.GetValue('InstallTimeLow') -band 4294967295)
              if ($installedAt -gt $newest) { $newest = $installedAt }
            }
          } finally {
            $package.Dispose()
          }
        }
        if ($newest -gt 0) { $windows.lastFixesAt = [datetime]::FromFileTimeUtc($newest).ToString('o') }
      }
    } catch {} finally {
      if ($packages) { $packages.Dispose() }
    }

    [PSCustomObject]@{
      windows = $windows
      defender = $def
      avProducts = $avProducts
      firewallProducts = $fwProducts
      firewall = $fw
      bitlocker = $bl
      hardwareSecurity = @{
        secureBoot = $secureBoot
        tpmReady = $tpmReady
        tpmSpecVersion = $tpmSpec
        memoryIntegrity = $memoryIntegrity
      }
      uac = $uac
      remoteAccess = $remote
    } | ConvertTo-Json -Depth 5 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 30000 });
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || 'Could not inspect Windows Security status.',
    };
  }
  return buildSecurityCheckup(res.data || {}, { isAdmin });
}

let defenderExclusionsInFlight = null;

/**
 * Live Windows inspection: Windows Defender Exclusions Audit.
 */
export async function getDefenderExclusions() {
  if (defenderExclusionsInFlight) return defenderExclusionsInFlight;
  const run = getDefenderExclusionsImpl();
  defenderExclusionsInFlight = run;
  try {
    return await run;
  } finally {
    if (defenderExclusionsInFlight === run) defenderExclusionsInFlight = null;
  }
}

async function getDefenderExclusionsImpl({ includeStatus = true } = {}) {
  const isAdmin = await checkIsAdmin();
  if (!isAdmin) {
    return normalizeDefenderExclusions({ accessDenied: true }, { isAdmin: false });
  }

  const statusLine = includeStatus
    ? 'try { $realTime = (Get-MpComputerStatus).RealTimeProtectionEnabled } catch {}'
    : '';
  const script = `
    $ErrorActionPreference = 'Stop'
    $realTime = $null
    ${statusLine}
    try {
      $pref = Get-MpPreference
      if (-not $pref) { throw 'Windows Defender did not return its settings.' }
      [PSCustomObject]@{
        accessDenied = $false
        realTimeProtectionEnabled = $realTime
        paths = @($pref.ExclusionPath | Where-Object { $_ })
        extensions = @($pref.ExclusionExtension | Where-Object { $_ })
        processes = @($pref.ExclusionProcess | Where-Object { $_ })
        ips = @($pref.ExclusionIpAddress | Where-Object { $_ })
      } | ConvertTo-Json -Depth 4 -Compress
    } catch {
      [PSCustomObject]@{
        accessDenied = $true
        error = $_.Exception.Message
        paths = @()
        extensions = @()
        processes = @()
        ips = @()
      } | ConvertTo-Json -Depth 4 -Compress
    }
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 12000 });
  if (!res.ok || !res.data) {
    return {
      ok: false,
      error: res.error || 'Could not read Windows Defender exclusions.',
    };
  }
  return normalizeDefenderExclusions(res.data, { isAdmin: true });
}

const EXCLUSION_PARAM_MAP = {
  path: '-ExclusionPath',
  extension: '-ExclusionExtension',
  process: '-ExclusionProcess',
  ip: '-ExclusionIpAddress',
};

const inFlightExclusionRemovals = new Set();

/**
 * Removes a verified live Windows Defender exclusion (Admin-only, reversible via Audit Rollback Center).
 */
export async function removeDefenderExclusion({ type, value } = {}, { skipAudit = false } = {}) {
  const cleanType = typeof type === 'string' ? type.trim().toLowerCase() : '';
  const cleanValue = typeof value === 'string' ? value.trim() : '';

  if (!EXCLUSION_TYPES.has(cleanType)) {
    return { ok: false, status: 400, error: 'Invalid exclusion type.' };
  }
  if (!cleanValue || cleanValue.length > 512 || /[\x00-\x1f]/.test(cleanValue)) {
    return { ok: false, status: 400, error: 'Invalid exclusion value.' };
  }

  let isAdmin = false;
  try {
    isAdmin = await checkIsAdminStrict();
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: err instanceof Error ? err.message : 'Unable to verify Administrator privileges.',
    };
  }
  if (!isAdmin) {
    return {
      ok: false,
      status: 403,
      error: 'Administrator privileges are required to remove Windows Defender exclusions.',
    };
  }

  const lockKey = `${cleanType}:${cleanValue.toLowerCase()}`;
  if (inFlightExclusionRemovals.has(lockKey)) {
    return {
      ok: false,
      status: 409,
      error: 'This antivirus exclusion is already being removed.',
    };
  }
  inFlightExclusionRemovals.add(lockKey);

  try {
    // Verify the exclusion actually exists in the live Defender list before removing (skip unused Get-MpComputerStatus)
    const current = await getDefenderExclusionsImpl({ includeStatus: false });
    if (!current.ok) {
      return { ok: false, status: 500, error: current.error || 'Could not inspect current exclusions.' };
    }
    const exactMatch = current.exclusions.find(
      (item) => item.type === cleanType && item.value.toLowerCase() === cleanValue.toLowerCase()
    );
    if (!exactMatch) {
      return {
        ok: false,
        status: 404,
        error: 'That Windows Defender exclusion is no longer present.',
      };
    }

    const isListed = (snapshot) =>
      snapshot.exclusions.some(
        (item) => item.type === cleanType && item.value.toLowerCase() === exactMatch.value.toLowerCase()
      );
    const param = EXCLUSION_PARAM_MAP[cleanType];
    const escaped = escapePsSingleQuoted(exactMatch.value);
    const change = async () => {
      const script = `
      $ErrorActionPreference = 'Stop'
      Remove-MpPreference ${param} '${escaped}'
      [PSCustomObject]@{ ok = $true } | ConvertTo-Json -Compress
    `;
      const res = await runPowerShellJson(script, { timeoutMs: 12000 });
      if (!res.ok) {
        return {
          ok: false,
          status: 500,
          error:
            res.error ||
            'Windows Defender blocked removing this exclusion (it may be enforced by organization policy or Tamper Protection).',
        };
      }

      // Confirm the exclusion was actually removed (Group Policy exclusions can silently persist after exit 0)
      const afterCheck = await getDefenderExclusionsImpl({ includeStatus: false });
      if (afterCheck.ok && isListed(afterCheck)) {
        return {
          ok: false,
          status: 500,
          error:
            'Windows kept this exclusion active. It may be managed by Group Policy or Tamper Protection.',
        };
      }
      return {
        ok: true,
        removed: { type: cleanType, value: exactMatch.value },
      };
    };
    if (skipAudit) return await change();

    return await makeRecordedChange(
      {
        category: 'security',
        action: 'remove-defender-exclusion',
        target: `${cleanType}:${exactMatch.value}`,
        summary: `Removed Windows Defender ${cleanType} exclusion: ${exactMatch.value}`,
        before: { type: cleanType, value: exactMatch.value },
        after: { removed: true },
        reversible: true,
        details: exactMatch.reason,
      },
      {
        change,
        isUnchanged: async () => {
          const now = await getDefenderExclusionsImpl({ includeStatus: false });
          return now.ok && isListed(now);
        },
      }
    );
  } finally {
    inFlightExclusionRemovals.delete(lockKey);
  }
}

/**
 * Restores a previously removed Windows Defender exclusion (used by Safety & Updates Rollback Center).
 */
export async function restoreDefenderExclusion({ type, value } = {}) {
  const cleanType = typeof type === 'string' ? type.trim().toLowerCase() : '';
  const cleanValue = typeof value === 'string' ? value.trim() : '';

  if (!EXCLUSION_TYPES.has(cleanType) || !cleanValue || cleanValue.length > 512 || /[\x00-\x1f]/.test(cleanValue)) {
    return { ok: false, error: 'Invalid saved Windows Defender exclusion rollback entry.' };
  }

  let isAdmin = false;
  try {
    isAdmin = await checkIsAdminStrict();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to verify Administrator privileges.',
    };
  }
  if (!isAdmin) {
    return {
      ok: false,
      error: 'Administrator privileges are required to restore a Windows Defender exclusion.',
    };
  }

  const param = EXCLUSION_PARAM_MAP[cleanType];
  const escaped = escapePsSingleQuoted(cleanValue);
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-MpPreference ${param} '${escaped}'
    [PSCustomObject]@{ ok = $true } | ConvertTo-Json -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 12000 });
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || 'Failed to restore Windows Defender exclusion.',
    };
  }
  return { ok: true };
}

let privacyAccessLogInFlight = null;

/**
 * Live Windows inspection: Camera, Microphone & Location Privacy Log.
 */
export async function getPrivacyAccessLog() {
  if (privacyAccessLogInFlight) return privacyAccessLogInFlight;
  const run = getPrivacyAccessLogImpl();
  privacyAccessLogInFlight = run;
  try {
    return await run;
  } finally {
    if (privacyAccessLogInFlight === run) privacyAccessLogInFlight = null;
  }
}

async function getPrivacyAccessLogImpl() {
  const blocked = await getPersonalFeaturesBlock();
  if (blocked) return blocked;
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    $running = @(Get-Process | ForEach-Object { $_.ProcessName } | Select-Object -Unique)
    $metaCache = @{}
    $caps = @{}

    foreach ($cap in @('webcam', 'microphone', 'location')) {
      $hkcuBase = "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\$cap"
      $hklmBase = "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\$cap"

      $userMaster = (Get-ItemProperty -LiteralPath $hkcuBase -Name Value).Value
      $sysMaster = (Get-ItemProperty -LiteralPath $hklmBase -Name Value).Value

      $apps = New-Object System.Collections.ArrayList

      # Desktop (NonPackaged) apps
      $npPath = "$hkcuBase\\NonPackaged"
      $desktopMaster = $null
      if (Test-Path -LiteralPath $npPath) {
        $desktopMaster = (Get-ItemProperty -LiteralPath $npPath -Name Value).Value
        foreach ($item in @(Get-ChildItem -LiteralPath $npPath)) {
          $props = Get-ItemProperty -LiteralPath $item.PSPath
          $startStr = if ($null -ne $props.LastUsedTimeStart) { [string]$props.LastUsedTimeStart } else { $null }
          $stopStr = if ($null -ne $props.LastUsedTimeStop) { [string]$props.LastUsedTimeStop } else { $null }
          $exePath = $item.PSChildName -replace '#', '\\'
          $fileDesc = $null
          if ($exePath -match '^[A-Za-z]:\\\\') {
            $metaKey = $exePath.ToLowerInvariant()
            if ($metaCache.ContainsKey($metaKey)) {
              $fileDesc = $metaCache[$metaKey]
            } else {
              if (Test-Path -LiteralPath $exePath -PathType Leaf) {
                try {
                  $vi = (Get-Item -LiteralPath $exePath -Force).VersionInfo
                  if ($vi.ProductName -and $vi.ProductName.Trim().Length -ge 2 -and $vi.ProductName -notmatch '^Microsoft® Windows® Operating System$') {
                    $fileDesc = $vi.ProductName.Trim()
                  } elseif ($vi.FileDescription -and $vi.FileDescription.Trim().Length -ge 2) {
                    $fileDesc = $vi.FileDescription.Trim()
                  }
                } catch {}
              }
              $metaCache[$metaKey] = $fileDesc
            }
          }
          [void]$apps.Add([PSCustomObject]@{
            rawName = [string]$item.PSChildName
            isPackaged = $false
            permission = if ($props.Value) { [string]$props.Value } else { $null }
            lastUsedStart = $startStr
            lastUsedStop = $stopStr
            fileDescription = $fileDesc
          })
        }
      }

      # Packaged (Microsoft Store / UWP) apps
      if (Test-Path -LiteralPath $hkcuBase) {
        foreach ($item in @(Get-ChildItem -LiteralPath $hkcuBase | Where-Object { $_.PSChildName -ne 'NonPackaged' })) {
          $props = Get-ItemProperty -LiteralPath $item.PSPath
          $startStr = if ($null -ne $props.LastUsedTimeStart) { [string]$props.LastUsedTimeStart } else { $null }
          $stopStr = if ($null -ne $props.LastUsedTimeStop) { [string]$props.LastUsedTimeStop } else { $null }
          [void]$apps.Add([PSCustomObject]@{
            rawName = [string]$item.PSChildName
            isPackaged = $true
            permission = if ($props.Value) { [string]$props.Value } else { $null }
            lastUsedStart = $startStr
            lastUsedStop = $stopStr
            fileDescription = $null
          })
        }
      }

      $caps[$cap] = [PSCustomObject]@{
        userMaster = if ($userMaster) { [string]$userMaster } else { $null }
        systemMaster = if ($sysMaster) { [string]$sysMaster } else { $null }
        desktopMaster = if ($desktopMaster) { [string]$desktopMaster } else { $null }
        apps = @($apps)
      }
    }

    [PSCustomObject]@{
      runningProcesses = $running
      capabilities = $caps
    } | ConvertTo-Json -Depth 6 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 30000 });
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || 'Could not read Windows Camera, Microphone & Location privacy log.',
    };
  }
  return normalizePrivacyLog(res.data || {});
}

/**
 * Opens an allowlisted native Windows Security or Privacy settings screen.
 * Strictly allowlisted — never accepts arbitrary URIs, paths, or commands.
 */
export async function openSecuritySetting(settingId) {
  const cleanId = typeof settingId === 'string' ? settingId.trim() : '';
  const entry = Object.prototype.hasOwnProperty.call(ALLOWED_SECURITY_SETTINGS, cleanId)
    ? ALLOWED_SECURITY_SETTINGS[cleanId]
    : null;

  if (!entry) {
    return { ok: false, status: 400, error: `Unknown Windows setting shortcut "${cleanId}".` };
  }
  if (entry.personal) {
    const blocked = await getPersonalFeaturesBlock();
    if (blocked) return blocked;
  }

  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const exe =
    entry.kind === 'exe'
      ? path.join(sysRoot, 'System32', entry.target)
      : path.join(sysRoot, 'explorer.exe');
  const args = entry.kind === 'exe' ? [] : [entry.target];

  return await new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    try {
      const child = spawn(exe, args, {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: false,
      });
      child.once('error', (err) => {
        finish({
          ok: false,
          status: 500,
          error: explainNoAnswer(exe, err),
        });
      });
      child.once('spawn', () => {
        child.unref();
        finish({ ok: true, settingId: cleanId, label: entry.label });
      });
    } catch (err) {
      finish({
        ok: false,
        status: 500,
        error: explainNoAnswer(exe, err) || `Could not open ${entry.label}.`,
      });
    }
  });
}

// ============================================================================
// Security Phase 2: Authenticode Helpers, Defender Quick Scan & Threat History,
// and Windows Firewall App Rules Audit (with strict OS protection + rollback)
// ============================================================================

/**
 * Extracts the Common Name (CN) from an X.500 certificate subject string cleanly.
 */
export function parseAuthenticodeSignerName(subject) {
  if (typeof subject !== 'string' || !subject.trim()) return null;
  const s = subject.trim();
  const len = s.length;
  let i = 0;

  while (i < len) {
    while (i < len && (s[i] === ' ' || s[i] === ',' || s[i] === ';')) i += 1;
    const keyStart = i;
    while (i < len && s[i] !== '=' && s[i] !== ',' && s[i] !== ';') i += 1;
    if (i >= len || s[i] !== '=') {
      while (i < len && s[i] !== ',' && s[i] !== ';') i += 1;
      continue;
    }
    const key = s.slice(keyStart, i).trim().toUpperCase();
    i += 1; // skip '='
    while (i < len && s[i] === ' ') i += 1;

    let value = '';
    if (i < len && s[i] === '"') {
      i += 1;
      while (i < len) {
        if (s[i] === '"') {
          if (i + 1 < len && s[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        if (s[i] === '\\' && i + 1 < len) {
          value += s[i + 1];
          i += 2;
          continue;
        }
        value += s[i];
        i += 1;
      }
      while (i < len && s[i] !== ',' && s[i] !== ';') i += 1;
    } else {
      while (i < len && s[i] !== ',' && s[i] !== ';') {
        if (s[i] === '\\' && i + 1 < len) {
          value += s[i + 1];
          i += 2;
          continue;
        }
        value += s[i];
        i += 1;
      }
      value = value.trim();
    }

    if ((key === 'CN' || key === 'OID.2.5.4.3' || key === '2.5.4.3') && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

/**
 * Normalizes Windows Get-AuthenticodeSignature status & signer subject into plain-English fields.
 */
export function normalizeAuthenticodeStatus(rawStatus, rawSubject = null) {
  const clean = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  const signerName = parseAuthenticodeSignerName(rawSubject);

  if (clean === 'valid') {
    return { signatureStatus: 'verified', signerName };
  }
  if (clean === 'notsigned') {
    return { signatureStatus: 'unsigned', signerName: null };
  }
  if (
    clean === 'hashmismatch' ||
    clean === 'nottrusted' ||
    clean === 'incompatible' ||
    clean === 'unknownerror' ||
    clean === 'notsupportedfileformat'
  ) {
    return {
      signatureStatus: clean === 'notsupportedfileformat' ? 'unknown' : 'invalid',
      signerName,
    };
  }
  return { signatureStatus: 'unknown', signerName };
}

function parsePsDateIso(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const msDateMatch = trimmed.match(/^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/i);
    if (msDateMatch) {
      const ms = Number(msDateMatch[1]);
      if (!Number.isFinite(ms) || ms <= 0) return null;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return new Date(parsed).toISOString();
    }
  }
  return null;
}

const THREAT_SEVERITY_MAP = {
  1: { level: 'low', label: 'Low' },
  2: { level: 'moderate', label: 'Moderate' },
  4: { level: 'high', label: 'High' },
  5: { level: 'severe', label: 'Severe' },
};

// Only the "handled" outcome may be shown as safe. The note says what the others mean for this PC.
const THREAT_RESULTS = {
  cleaned: { outcome: 'handled', label: 'Cleaned', note: null },
  quarantined: { outcome: 'handled', label: 'Quarantined', note: null },
  removed: { outcome: 'handled', label: 'Removed', note: null },
  blocked: { outcome: 'handled', label: 'Blocked', note: null },
  attention: {
    outcome: 'attention',
    label: 'Needs Attention',
    note: 'Windows Defender has not finished dealing with this. Refresh in a minute, and if this stays, open Windows Security to see what it recommends.',
  },
  allowed: {
    outcome: 'allowed',
    label: 'Allowed',
    note: 'This was allowed to stay, so Windows Defender does not block it. Only keep it if you trust it.',
  },
  restored: {
    outcome: 'allowed',
    label: 'Restored',
    note: 'This was taken back out of quarantine, so it may be on this PC again. Only keep it if you trust it.',
  },
  ignored: {
    outcome: 'ignored',
    label: 'No Action Taken',
    note: 'Windows Defender found this but did nothing about it, so it may still be on this PC.',
  },
  abandoned: {
    outcome: 'ignored',
    label: 'Stopped',
    note: 'Windows Defender stopped handling this — often because the file was already removed or skipped.',
  },
  unknown: {
    outcome: 'unknown',
    label: 'Result Unknown',
    note: 'Windows did not say what happened to this. Look it up in Protection History.',
  },
};

// ThreatStatusID is what became of the threat. 7 is not in Microsoft's list, but it is what Windows records
// after a file is restored from quarantine. 106 is Abandoned (e.g. file already gone or skipped); other 100+ values are failures.
const THREAT_STATUS_RESULTS = {
  2: 'cleaned',
  3: 'quarantined',
  4: 'removed',
  5: 'allowed',
  6: 'blocked',
  7: 'restored',
};

// CleaningActionID is what Windows Defender tried to do. It only decides when there is no status.
const THREAT_ACTION_RESULTS = {
  1: 'cleaned',
  2: 'quarantined',
  3: 'removed',
  6: 'allowed',
  9: 'ignored',
  10: 'blocked',
};

function resolveThreatResult({ statusId, actionId, actionSuccess, isActive }) {
  let key;
  if (statusId === 0) key = THREAT_ACTION_RESULTS[actionId] || 'unknown';
  else if (statusId === 1) key = actionId === 9 ? 'ignored' : 'attention';
  else if (statusId === 106) key = 'abandoned';
  else if (statusId >= 100) key = 'attention';
  else key = THREAT_STATUS_RESULTS[statusId] || 'unknown';

  const result = THREAT_RESULTS[key];
  const actionFailed = !actionSuccess && actionId !== 9 && actionId !== 6;
  return result.outcome !== 'allowed' && (isActive || actionFailed) ? THREAT_RESULTS.attention : result;
}

function cleanThreatResource(rawRes) {
  if (typeof rawRes !== 'string') return null;
  const trimmed = rawRes.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  const prefixMatch = trimmed.match(/^([a-zA-Z]+):_(.+)$/);
  const kind = prefixMatch ? prefixMatch[1].toLowerCase() : 'item';
  const body = (prefixMatch ? prefixMatch[2] : trimmed).trim();
  const compact = body.length > 180 ? `${body.slice(0, 177)}...` : body;
  const kindLabel =
    kind === 'file'
      ? 'File'
      : kind === 'cmdline'
        ? 'Command'
        : kind === 'process'
          ? 'Process'
          : kind === 'regkey' || kind === 'regvalue'
            ? 'Registry'
            : kind === 'containerfile'
              ? 'Archive'
              : 'Item';
  return { kind: kindLabel, target: compact };
}

/**
 * Normalizes Windows Defender scan status, virus definitions, and threat detection history.
 */
export function normalizeThreatHistory(raw = {}) {
  const status = raw.status && typeof raw.status === 'object' ? raw.status : {};
  const defenderAvailable = Boolean(raw.defenderAvailable);

  const threatCatalog = new Map();
  for (const t of toArray(raw.threats)) {
    if (!t || t.threatId === null || t.threatId === undefined) continue;
    threatCatalog.set(String(t.threatId), {
      name: typeof t.threatName === 'string' && t.threatName.trim() ? t.threatName.trim() : null,
      severityId: Number(t.severityId) || 0,
      isActive: Boolean(t.isActive),
    });
  }

  const seenIds = new Set();
  const detections = [];

  for (const d of toArray(raw.detections)) {
    if (!d || typeof d !== 'object') continue;
    const threatIdKey = d.threatId !== null && d.threatId !== undefined ? String(d.threatId) : '';
    const catalog = threatCatalog.get(threatIdKey) || null;
    const detectedAt = parsePsDateIso(d.initialDetectionTime);
    const remediatedAt = parsePsDateIso(d.remediationTime) || parsePsDateIso(d.lastStatusChangeTime);
    const id =
      (typeof d.detectionId === 'string' && d.detectionId.trim()) ||
      `${threatIdKey || 'threat'}:${detectedAt || detections.length}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const sevId = Number(d.severityId) || catalog?.severityId || 0;
    const sevInfo = THREAT_SEVERITY_MAP[sevId] || { level: 'unknown', label: 'Severity Unknown' };
    const actionSuccess = d.actionSuccess !== false;
    const result = resolveThreatResult({
      statusId: Number(d.statusId) || 0,
      actionId: Number(d.cleaningActionId) || 0,
      actionSuccess,
      isActive: Boolean(catalog?.isActive),
    });

    const resources = toArray(d.resources)
      .map(cleanThreatResource)
      .filter(Boolean)
      .slice(0, 3);

    const threatName =
      (typeof d.threatName === 'string' && d.threatName.trim()) ||
      catalog?.name ||
      (threatIdKey ? `Threat #${threatIdKey}` : 'Detected Threat');

    const processName =
      typeof d.processName === 'string' &&
      d.processName.trim() &&
      d.processName.trim().toLowerCase() !== 'unknown'
        ? d.processName.trim()
        : null;

    detections.push({
      id,
      threatName,
      severity: sevInfo.level,
      severityLabel: sevInfo.label,
      outcome: result.outcome,
      actionLabel: result.label,
      actionNote: result.note,
      actionSuccess,
      isActive: result.outcome === 'attention',
      detectedAt,
      remediatedAt,
      processName,
      resources,
    });
  }

  // Anything that may still be on this PC comes first, so the cap below never hides it behind handled items.
  const outcomeOrder = { attention: 0, allowed: 1, ignored: 1, unknown: 1, handled: 2 };
  detections.sort((a, b) => {
    if (outcomeOrder[a.outcome] !== outcomeOrder[b.outcome]) {
      return outcomeOrder[a.outcome] - outcomeOrder[b.outcome];
    }
    const aMs = a.detectedAt ? Date.parse(a.detectedAt) : 0;
    const bMs = b.detectedAt ? Date.parse(b.detectedAt) : 0;
    return bMs - aMs;
  });

  const countOf = (outcome) => detections.filter((d) => d.outcome === outcome).length;

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    defenderAvailable,
    historyReadable: raw.historyReadable !== false,
    status: {
      antivirusEnabled: toBooleanOrNull(status.antivirusEnabled),
      realTimeEnabled: toBooleanOrNull(status.realTimeProtectionEnabled),
      signatureVersion:
        typeof status.signatureVersion === 'string' && status.signatureVersion.trim()
          ? status.signatureVersion.trim()
          : null,
      signatureAgeDays: sanitizeAgeDays(status.signatureAgeDays),
      signatureLastUpdated: parsePsDateIso(status.signatureLastUpdated),
      quickScanEndTime: parsePsDateIso(status.quickScanEndTime),
      quickScanAgeDays: sanitizeAgeDays(status.quickScanAgeDays),
      fullScanEndTime: parsePsDateIso(status.fullScanEndTime),
      fullScanAgeDays: sanitizeAgeDays(status.fullScanAgeDays),
    },
    summary: {
      totalDetections: detections.length,
      activeCount: countOf('attention'),
      allowedCount: countOf('allowed'),
      ignoredCount: countOf('ignored'),
      unknownCount: countOf('unknown'),
      handledCount: countOf('handled'),
    },
    detections: detections.slice(0, 40),
  };
}

let defenderThreatsInFlight = null;

/**
 * Live Windows inspection: Windows Defender scan timestamps, virus definition status, and threat history.
 */
export async function getDefenderThreatHistory() {
  if (defenderThreatsInFlight) return defenderThreatsInFlight;
  const run = getDefenderThreatHistoryImpl();
  defenderThreatsInFlight = run;
  try {
    return await run;
  } finally {
    if (defenderThreatsInFlight === run) defenderThreatsInFlight = null;
  }
}

async function getDefenderThreatHistoryImpl() {
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    $available = $false
    $st = @{
      antivirusEnabled = $null
      realTimeProtectionEnabled = $null
      signatureVersion = $null
      signatureAgeDays = $null
      signatureLastUpdated = $null
      quickScanEndTime = $null
      quickScanAgeDays = $null
      fullScanEndTime = $null
      fullScanAgeDays = $null
    }
    try {
      $mp = Get-CimInstance -Namespace root\\Microsoft\\Windows\\Defender -ClassName MSFT_MpComputerStatus -ErrorAction Stop
      if ($mp) {
        $available = $true
        $st.antivirusEnabled = $mp.AntivirusEnabled
        $st.realTimeProtectionEnabled = $mp.RealTimeProtectionEnabled
        $st.signatureVersion = [string]$mp.AntivirusSignatureVersion
        $st.signatureAgeDays = $mp.AntivirusSignatureAge
        $st.quickScanAgeDays = $mp.QuickScanAge
        $st.fullScanAgeDays = $mp.FullScanAge
        if ($mp.AntivirusSignatureLastUpdated) {
          $st.signatureLastUpdated = ([datetime]$mp.AntivirusSignatureLastUpdated).ToUniversalTime().ToString('o')
        }
        if ($mp.QuickScanEndTime) {
          $st.quickScanEndTime = ([datetime]$mp.QuickScanEndTime).ToUniversalTime().ToString('o')
        }
        if ($mp.FullScanEndTime) {
          $st.fullScanEndTime = ([datetime]$mp.FullScanEndTime).ToUniversalTime().ToString('o')
        }
      }
    } catch {}

    $threats = @()
    try {
      foreach ($t in @(Get-CimInstance -Namespace root\\Microsoft\\Windows\\Defender -ClassName MSFT_MpThreat -ErrorAction Stop)) {
        if ($null -ne $t.ThreatID) {
          $threats += [PSCustomObject]@{
            threatId = [string]$t.ThreatID
            threatName = [string]$t.ThreatName
            severityId = [int]$t.SeverityID
            isActive = [bool]$t.IsActive
          }
        }
      }
    } catch {}

    $dets = @()
    $historyReadable = $false
    try {
      $overrideDetFn = Get-Item Function:\\Get-MpThreatDetection -ErrorAction SilentlyContinue
      if ($overrideDetFn -and -not $overrideDetFn.ModuleName) {
        $rawDets = @(Get-MpThreatDetection -ErrorAction Stop | Sort-Object InitialDetectionTime -Descending | Select-Object -First 200)
      } else {
        $rawDets = @(Get-CimInstance -Namespace root\\Microsoft\\Windows\\Defender -ClassName MSFT_MpThreatDetection -ErrorAction Stop | Sort-Object InitialDetectionTime -Descending | Select-Object -First 200)
      }
      foreach ($d in $rawDets) {
        $resList = @()
        foreach ($r in @($d.Resources | Select-Object -First 3)) {
          if ($null -ne $r) {
            $s = [string]$r
            if ($s.Length -gt 240) { $s = $s.Substring(0, 240) }
            $resList += $s
          }
        }
        $dets += [PSCustomObject]@{
          detectionId = if ($d.DetectionID) { [string]$d.DetectionID } else { $null }
          threatId = if ($null -ne $d.ThreatID) { [string]$d.ThreatID } else { $null }
          statusId = if ($null -ne $d.ThreatStatusID) { [int]$d.ThreatStatusID } else { 0 }
          cleaningActionId = if ($null -ne $d.CleaningActionID) { [int]$d.CleaningActionID } else { 0 }
          actionSuccess = [bool]$d.ActionSuccess
          processName = if ($d.ProcessName) { [string]$d.ProcessName } else { $null }
          initialDetectionTime = if ($d.InitialDetectionTime) { ([datetime]$d.InitialDetectionTime).ToUniversalTime().ToString('o') } else { $null }
          remediationTime = if ($d.RemediationTime) { ([datetime]$d.RemediationTime).ToUniversalTime().ToString('o') } else { $null }
          lastStatusChangeTime = if ($d.LastThreatStatusChangeTime) { ([datetime]$d.LastThreatStatusChangeTime).ToUniversalTime().ToString('o') } else { $null }
          resources = $resList
        }
      }
      $historyReadable = $true
    } catch {}

    [PSCustomObject]@{
      defenderAvailable = $available
      historyReadable = $historyReadable
      status = $st
      threats = $threats
      detections = $dets
    } | ConvertTo-Json -Depth 5 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 30000 });
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || 'Could not inspect Windows Defender threat history.',
    };
  }
  return normalizeThreatHistory(res.data || {});
}

// ============================================================================
// Native Windows Defender Quick Scan & Virus Definition Updates (Non-Blocking)
// ============================================================================

const ALLOWED_DEFENDER_ACTIONS = Object.freeze({
  'quick-scan': {
    label: 'Windows Defender Quick Scan',
    runningTitle: 'Scanning for viruses',
    stopNote: 'Files that have not been checked yet stay unchecked. You can start a new scan at any time.',
    args: ['-Scan', '-ScanType', '1'],
    cancelArgs: ['-Scan', '-Cancel'],
  },
  'update-definitions': {
    label: 'Virus Definition Update',
    runningTitle: 'Updating the virus list',
    stopNote: 'Windows Defender keeps using the virus list it already has.',
    args: ['-SignatureUpdate'],
  },
});

let defenderActionState = {
  running: false,
  action: null,
  label: null,
  startedAt: null,
  finishedAt: null,
  outcome: 'idle',
  summary: null,
  exitCode: null,
  outputLines: [],
};

/**
 * Finds the command tool of the Windows Defender version that is in use. Windows updates Defender in a
 * folder of its own, and the copy in Program Files stays as old as Windows itself. The folder comes from
 * the registry, where only administrators can change it. It is not searched for, because RigPulse may
 * run as administrator and would start whatever another program had put there.
 */
async function resolveMpCmdRunPath() {
  const inUse = await runPowerShellJson(
    `[PSCustomObject]@{
      folder = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows Defender').InstallLocation
    } | ConvertTo-Json -Compress`
  );
  const builtIn = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Windows Defender');
  for (const folder of [inUse.data?.folder, builtIn]) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) continue;
    const candidate = path.join(folder, 'MpCmdRun.exe');
    try {
      if (fs.lstatSync(candidate).isFile()) return candidate;
    } catch {
      // Missing or not readable, so try the next folder
    }
  }
  return null;
}

export function getDefenderActionStatus() {
  return {
    ok: true,
    ...defenderActionState,
    outputLines: [...defenderActionState.outputLines],
  };
}

/**
 * Turns a finished Windows Defender command into a plain-English result.
 *
 * Microsoft documents the MpCmdRun.exe scan codes as:
 *   0 = no malware was found, or it was found and removed, and nothing more is needed
 *   2 = malware was found and not removed, or the user still has to act, or the scan itself failed
 *
 * `detectionsDuringScan` is how many threats Defender recorded while the scan ran, or null when the
 * threat history could not be read. A failed lookup must never be reported as "no threats found".
 */
export function describeDefenderActionResult({
  actionId,
  exitCode,
  detectionsDuringScan = null,
  lastOutputLine = '',
}) {
  const { label } = ALLOWED_DEFENDER_ACTIONS[actionId];
  const isScan = actionId === 'quick-scan';

  if (exitCode === 0 && !isScan) {
    return { outcome: 'clean', summary: 'Virus definitions are up to date.' };
  }
  if (exitCode === 0 && detectionsDuringScan === null) {
    return {
      outcome: 'clean',
      summary:
        "Quick Scan finished. Windows Defender says nothing needs your attention, but RigPulse could not read the threat history, so it can't tell whether something was found and removed.",
    };
  }
  if (exitCode === 0 && detectionsDuringScan > 0) {
    const threats = detectionsDuringScan === 1 ? '1 threat' : `${detectionsDuringScan} threats`;
    return {
      outcome: 'clean',
      summary: `Quick Scan finished. Windows Defender caught ${threats} and says nothing more is needed. Details are listed below.`,
    };
  }
  if (exitCode === 0) {
    return { outcome: 'clean', summary: 'Quick Scan finished. No threats found.' };
  }
  if (exitCode === 2 && isScan) {
    return {
      outcome: 'needs-attention',
      summary:
        'Quick Scan needs your attention. Windows Defender found something it could not fully remove, or the scan ran into a problem. Open Windows Security to see what to do next.',
    };
  }
  return {
    outcome: 'error',
    summary: lastOutputLine
      ? `${label} did not finish cleanly: ${lastOutputLine}`
      : `${label} exited with code ${exitCode ?? 'unknown'}. Open Windows Security to check Defender status.`,
  };
}

/**
 * Counts the threats Windows Defender recorded since a scan started (null = history could not be read).
 */
async function countDetectionsSince(startedAtIso) {
  // 'Stop' also covers a missing Defender module, which would otherwise be counted as zero threats.
  const script = `
    $ErrorActionPreference = 'Stop'
    $since = ([datetime]'${escapePsSingleQuoted(startedAtIso)}').ToUniversalTime()
    $recent = @(Get-MpThreatDetection | Where-Object {
      ($_.InitialDetectionTime -and ([datetime]$_.InitialDetectionTime).ToUniversalTime() -ge $since) -or
      ($_.LastThreatStatusChangeTime -and ([datetime]$_.LastThreatStatusChangeTime).ToUniversalTime() -ge $since)
    })
    [PSCustomObject]@{ count = $recent.Count } | ConvertTo-Json -Compress
  `;
  const res = await runPowerShellJson(script, { timeoutMs: 30000 });
  const count = res.ok ? res.data?.count : null;
  return Number.isInteger(count) ? count : null;
}

export async function startDefenderAction(actionId) {
  const cleanId = typeof actionId === 'string' ? actionId.trim().toLowerCase() : '';
  const def = Object.prototype.hasOwnProperty.call(ALLOWED_DEFENDER_ACTIONS, cleanId)
    ? ALLOWED_DEFENDER_ACTIONS[cleanId]
    : null;

  if (!def) {
    return {
      ok: false,
      status: 400,
      error: 'Invalid Defender action (allowed: quick-scan, update-definitions).',
    };
  }

  if (defenderActionState.running) {
    return {
      ok: false,
      status: 409,
      error: `${defenderActionState.label || 'A Windows Defender task'} is already running.`,
    };
  }

  const exePath = await resolveMpCmdRunPath();

  if (defenderActionState.running) {
    return {
      ok: false,
      status: 409,
      error: `${defenderActionState.label || 'A Windows Defender task'} is already running.`,
    };
  }

  if (!exePath) {
    return {
      ok: false,
      status: 404,
      error:
        'Windows Defender command tool (MpCmdRun.exe) was not found. Your PC may be protected by another antivirus.',
    };
  }

  const job = startJob({ kind: 'defender', title: def.runningTitle, stopNote: def.stopNote });
  if (!job.ok) return job;

  defenderActionState = {
    running: true,
    action: cleanId,
    label: def.label,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    outcome: 'running',
    summary:
      cleanId === 'quick-scan'
        ? 'Running Windows Defender Quick Scan in the background...'
        : 'Checking Microsoft for the latest virus definitions...',
    exitCode: null,
    outputLines: [],
  };

  let settled = false;
  let partialLine = '';
  let child = null;

  const pushSanitizedLine = (rawLine) => {
    const clean = rawLine.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim();
    if (!clean) return;
    defenderActionState.outputLines.push(clean.slice(0, 240));
    if (defenderActionState.outputLines.length > 40) {
      defenderActionState.outputLines.shift();
    }
  };

  const flushPartialLine = () => {
    if (!partialLine) return;
    pushSanitizedLine(partialLine);
    partialLine = '';
  };

  const appendOutput = (chunk) => {
    const text = (partialLine + chunk.toString('utf8')).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const parts = text.split('\n');
    partialLine = parts.pop() || '';
    for (const line of parts) {
      pushSanitizedLine(line);
    }
  };

  let stopKillTimer = null;

  const finalize = ({ outcome, summary, exitCode }) => {
    if (settled) return;
    settled = true;
    if (stopKillTimer) {
      clearTimeout(stopKillTimer);
      stopKillTimer = null;
    }
    flushPartialLine();
    defenderActionState = {
      ...defenderActionState,
      running: false,
      finishedAt: new Date().toISOString(),
      outcome,
      summary,
      exitCode,
    };
    job.finish();
  };

  const stopAction = () => {
    if (child.exitCode !== null) return; // It has finished. Only its result is still being looked up.
    defenderActionState.summary = `Stopping ${def.label}...`;
    const endCommand = () => {
      try {
        child.kill();
      } catch {
        // ignore if already exited
      }
    };
    if (!def.cancelArgs) {
      endCommand();
      return;
    }
    // Windows Defender itself does the scanning, so ask it to cancel. Always arm a bounded fallback
    // kill timer so a hung MpCmdRun -Scan -Cancel cannot leave the scan job stuck indefinitely.
    stopKillTimer = setTimeout(endCommand, 15_000);
    stopKillTimer.unref?.();
    const cancel = spawn(exePath, def.cancelArgs, { shell: false, windowsHide: true, stdio: 'ignore' });
    cancel.once('error', endCommand);
    cancel.once('close', () => {
      if (stopKillTimer) clearTimeout(stopKillTimer);
      stopKillTimer = setTimeout(endCommand, 10_000);
      stopKillTimer.unref?.();
    });
  };
  job.signal.addEventListener('abort', stopAction, { once: true });

  try {
    child = spawn(exePath, def.args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);
    child.once('error', (err) => {
      finalize({
        outcome: 'error',
        summary: explainNoAnswer(exePath, err),
        exitCode: null,
      });
    });
    child.once('close', async (code) => {
      if (settled) return;
      flushPartialLine();
      if (job.signal.aborted) {
        finalize({
          outcome: 'stopped',
          summary: `${def.label} was stopped before it finished.`,
          exitCode: typeof code === 'number' ? code : null,
        });
        return;
      }
      let detectionsDuringScan = null;
      if (cleanId === 'quick-scan' && code === 0) {
        // Code 0 also covers threats that were found and removed, so check before saying "none found".
        defenderActionState.summary = 'Scan finished. Checking what Windows Defender found...';
        detectionsDuringScan = await countDetectionsSince(defenderActionState.startedAt);
      }
      finalize({
        ...describeDefenderActionResult({
          actionId: cleanId,
          exitCode: code,
          detectionsDuringScan,
          lastOutputLine: defenderActionState.outputLines.at(-1),
        }),
        exitCode: typeof code === 'number' ? code : null,
      });
    });
  } catch (err) {
    finalize({
      outcome: 'error',
      summary: explainNoAnswer(exePath, err) || `Could not start ${def.label}.`,
      exitCode: null,
    });
    return { ok: false, status: 500, error: defenderActionState.summary };
  }

  return {
    ok: true,
    ...defenderActionState,
    outputLines: [...defenderActionState.outputLines],
  };
}

// ============================================================================
// Windows Firewall App Rules Audit & Safe Reversible Toggle
// ============================================================================

const PROTECTED_FIREWALL_NAME_PREFIXES = [
  'corenet-',
  'fps-',
  'wmi-',
  'winrm-',
  'remotedesktop-',
  'msiexec-',
  'windowsdefender-',
  'netlogon-',
  'rpcss-',
  'perflogs-',
  'eventlog-',
  'remotetask-',
  'remotesvc-',
  'complus-',
  'wfdprint-',
  'playto-',
  'casttodevice-',
  'mdns-',
  'deliveryoptimization-',
];

/**
 * Determines whether a Windows Firewall inbound rule belongs to core Windows OS services
 * and must be strictly protected from modification.
 */
export function isProtectedFirewallRule({
  program = '',
  resolvedPath = '',
  group = '',
  name = '',
} = {}) {
  const progLower = String(program || '').trim().toLowerCase().replace(/\//g, '\\');
  const pathLower = String(resolvedPath || '').trim().toLowerCase().replace(/\//g, '\\');
  const groupLower = String(group || '').trim().toLowerCase();
  const nameLower = String(name || '').trim().toLowerCase();

  if (!progLower || progLower === 'any' || progLower === 'system') return true;

  if (
    groupLower.startsWith('@firewallapi.dll') ||
    groupLower.startsWith('@%systemroot%\\system32\\') ||
    groupLower.startsWith('@%windir%\\system32\\')
  ) {
    return true;
  }

  for (const prefix of PROTECTED_FIREWALL_NAME_PREFIXES) {
    if (nameLower.startsWith(prefix)) return true;
  }

  const checkPaths = [progLower, pathLower].filter(Boolean);
  for (const p of checkPaths) {
    if (
      p === 'system' ||
      p.startsWith('%systemroot%\\system32\\') ||
      p.startsWith('%systemroot%\\syswow64\\') ||
      p.startsWith('%systemroot%\\systemapps\\') ||
      p.startsWith('%systemroot%\\immersivecontrolpanel\\') ||
      p === '%systemroot%\\explorer.exe' ||
      p.startsWith('%windir%\\system32\\') ||
      p.startsWith('%windir%\\syswow64\\') ||
      /^[a-z]:\\windows\\(?:system32|syswow64|systemapps|immersivecontrolpanel)\\/i.test(p) ||
      /^[a-z]:\\windows\\explorer\.exe$/i.test(p) ||
      p.endsWith('\\svchost.exe') ||
      p.endsWith('\\lsass.exe') ||
      p.endsWith('\\services.exe') ||
      p.endsWith('\\wininit.exe') ||
      p.endsWith('\\spoolsv.exe')
    ) {
      return true;
    }
  }

  return false;
}

function parseFirewallProfiles(rawProfile) {
  const text = String(rawProfile || '').trim();
  if (!text) return ['Any'];
  if (/^any$/i.test(text)) return ['Domain', 'Private', 'Public'];
  const tokens = text
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const valid = [];
  for (const t of tokens) {
    if (/^domain$/i.test(t) && !valid.includes('Domain')) valid.push('Domain');
    else if (/^private$/i.test(t) && !valid.includes('Private')) valid.push('Private');
    else if (/^public$/i.test(t) && !valid.includes('Public')) valid.push('Public');
  }
  return valid.length > 0 ? valid : ['Unknown'];
}

/**
 * Normalizes Windows Firewall inbound allow app rules into plain-English risk items.
 */
export function normalizeFirewallAppRules(rawRules = [], { isAdmin = false } = {}) {
  const rules = [];
  const seenNames = new Set();

  for (const r of toArray(rawRules)) {
    if (!r || typeof r !== 'object') continue;
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    const program = typeof r.program === 'string' ? r.program.trim() : '';
    if (!name || !program || /^any$/i.test(program)) continue;
    if (seenNames.has(name.toLowerCase())) continue;
    seenNames.add(name.toLowerCase());

    const resolvedPath =
      typeof r.resolvedPath === 'string' && r.resolvedPath.trim() ? r.resolvedPath.trim() : null;
    const displayName =
      typeof r.displayName === 'string' && r.displayName.trim() ? r.displayName.trim() : name;
    const group = typeof r.group === 'string' && r.group.trim() ? r.group.trim() : null;
    const enabled = toBooleanOrNull(r.enabled) === true;
    const profiles = parseFirewallProfiles(r.profile);
    const allowsPublic = profiles.includes('Public') || profiles.includes('Any');
    const targetExists = typeof r.targetExists === 'boolean' ? r.targetExists : null;
    const isSystemRule = isProtectedFirewallRule({ program, resolvedPath, group, name });
    const isOrphaned = Boolean(
      !isSystemRule && resolvedPath && /^[a-z]:\\/i.test(resolvedPath) && targetExists === false
    );

    const protocol =
      typeof r.protocol === 'string' && r.protocol.trim() ? r.protocol.trim().toUpperCase() : 'ANY';
    const localPort =
      typeof r.localPort === 'string' && r.localPort.trim() ? r.localPort.trim() : 'Any';
    const publisher =
      typeof r.publisher === 'string' && r.publisher.trim() ? r.publisher.trim() : null;
    const fileDescription =
      typeof r.fileDescription === 'string' && r.fileDescription.trim()
        ? r.fileDescription.trim()
        : null;

    const baseName = resolvedPath ? path.win32.basename(resolvedPath) : path.win32.basename(program);
    const friendly = FRIENDLY_APP_OVERRIDES[baseName.toLowerCase()] || null;
    const appName = friendly || fileDescription || displayName || baseName;

    let risk = 'safe';
    let riskLabel = enabled ? 'Allowed' : 'Blocked';
    let riskReason = enabled
      ? 'Allowed to accept incoming connections on private networks.'
      : 'Rule is turned off — incoming connections are blocked.';

    if (isSystemRule) {
      risk = 'safe';
      riskLabel = 'Windows System';
      riskReason = 'Built-in Windows networking rule — protected from changes.';
    } else if (!enabled) {
      risk = 'safe';
      riskLabel = 'Blocked / Off';
      riskReason = isOrphaned
        ? 'App is no longer installed and this firewall rule is already off.'
        : 'Rule is turned off — this app cannot accept unsolicited incoming traffic.';
    } else if (isOrphaned) {
      risk = 'high';
      riskLabel = 'Missing App';
      riskReason = 'This app was uninstalled or moved, but its open firewall rule is still active.';
    } else if (allowsPublic) {
      risk = 'high';
      riskLabel = 'Open on Public Wi-Fi';
      riskReason =
        'Allows incoming connections even on Public Wi-Fi (coffee shops, hotels, untrusted networks).';
    } else if (profiles.includes('Unknown')) {
      risk = 'review';
      riskLabel = 'Unknown Profile';
      riskReason =
        'Allowed to accept incoming connections, but Windows reported an unrecognized network profile.';
    } else {
      risk = 'review';
      riskLabel = 'Private Network';
      riskReason = 'Allowed to accept incoming connections on your home or private network.';
    }

    rules.push({
      name,
      displayName,
      appName,
      program,
      resolvedPath,
      publisher,
      enabled,
      profiles,
      allowsPublic,
      protocol,
      localPort,
      targetExists,
      isOrphaned,
      isSystemRule,
      canToggle: !isSystemRule,
      risk,
      riskLabel,
      riskReason,
    });
  }

  // Sort user rules before system rules; High Risk & Enabled first
  const riskOrder = { high: 0, review: 1, safe: 2 };
  rules.sort((a, b) => {
    if (a.isSystemRule !== b.isSystemRule) return a.isSystemRule ? 1 : -1;
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    const rDiff = (riskOrder[a.risk] ?? 9) - (riskOrder[b.risk] ?? 9);
    if (rDiff !== 0) return rDiff;
    return a.appName.localeCompare(b.appName) || a.displayName.localeCompare(b.displayName);
  });

  const userRules = rules.filter((r) => !r.isSystemRule);
  const summary = {
    totalRules: rules.length,
    userRules: userRules.length,
    enabledUserRules: userRules.filter((r) => r.enabled).length,
    publicUserRules: userRules.filter((r) => r.enabled && r.allowsPublic).length,
    orphanedUserRules: userRules.filter((r) => r.isOrphaned).length,
    systemRules: rules.length - userRules.length,
  };

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    isAdmin: Boolean(isAdmin),
    truncated: rules.length > 350,
    summary,
    rules: rules.slice(0, 350),
  };
}

let firewallRulesInFlight = null;

/**
 * Live Windows inspection: Inbound Allow Windows Firewall App Rules.
 */
export async function getFirewallAppRules() {
  if (firewallRulesInFlight) return firewallRulesInFlight;
  const run = getFirewallAppRulesImpl();
  firewallRulesInFlight = run;
  try {
    return await run;
  } finally {
    if (firewallRulesInFlight === run) firewallRulesInFlight = null;
  }
}

async function getFirewallAppRulesImpl() {
  const isAdmin = await checkIsAdmin();
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    $rules = @(Get-CimInstance -Namespace root\\StandardCimv2 -ClassName MSFT_NetFirewallRule -Filter 'Direction=1 AND Action=2' -ErrorAction Stop)
    $appMap = @{}
    foreach ($af in @(Get-CimInstance -Namespace root\\StandardCimv2 -ClassName MSFT_NetApplicationFilter -ErrorAction SilentlyContinue)) {
      if (-not $af -or -not $af.InstanceID) { continue }
      $afProg = if ($af.AppPath) { $af.AppPath } elseif ($af.Program) { $af.Program } else { $null }
      if ($afProg -and $afProg -ne 'Any') {
        $appMap[$af.InstanceID] = [string]$afProg
      }
    }
    $portMap = @{}
    foreach ($pf in @(Get-CimInstance -Namespace root\\StandardCimv2 -ClassName MSFT_NetProtocolPortFilter -ErrorAction SilentlyContinue)) {
      if ($pf -and $pf.InstanceID) {
        $portMap[$pf.InstanceID] = @{
          protocol = if ($pf.Protocol) { [string]$pf.Protocol } else { 'Any' }
          localPort = if ($pf.LocalPort) { (@($pf.LocalPort) -join ', ') } else { 'Any' }
        }
      }
    }

    $existsCache = @{}
    $viCache = @{}
    $out = New-Object System.Collections.ArrayList
    foreach ($r in $rules) {
      $ruleName = if ($r.InstanceID) { [string]$r.InstanceID } elseif ($r.Name) { [string]$r.Name } else { '' }
      if (-not $ruleName) { continue }
      $prog = $appMap[$ruleName]
      if (-not $prog) { continue }
      $expanded = [Environment]::ExpandEnvironmentVariables($prog).Trim()
      $resolved = if ($expanded -match '^[A-Za-z]:\\\\') { $expanded } else { $null }
      $isEnabled = ([string]$r.Enabled -eq 'True' -or [int]$r.Enabled -eq 1)
      $ruleGroup = if ($r.RuleGroup) { [string]$r.RuleGroup } else { $null }

      $pMask = [int]$r.Profiles
      if ($pMask -eq 0) {
        $profileStr = 'Any'
      } else {
        $pList = @()
        if ($pMask -band 1) { $pList += 'Domain' }
        if ($pMask -band 2) { $pList += 'Private' }
        if ($pMask -band 4) { $pList += 'Public' }
        $profileStr = if ($pList.Count -gt 0) { $pList -join ', ' } else { [string]$r.Profiles }
      }

      $isSysHint = $false
      $progNorm = $prog.Trim().ToLowerInvariant().Replace('/', '\\')
      if ($progNorm -eq 'any' -or $progNorm -eq 'system') {
        $isSysHint = $true
      } elseif ($ruleGroup -and $ruleGroup -match '^(?:@firewallapi\\.dll|@%systemroot%\\\\system32\\\\|@%windir%\\\\system32\\\\)') {
        $isSysHint = $true
      } elseif ($ruleName -match '^(?:corenet-|fps-|wmi-|winrm-|remotedesktop-|msiexec-|windowsdefender-|netlogon-|rpcss-|perflogs-|eventlog-|remotetask-|remotesvc-|complus-|wfdprint-|playto-|casttodevice-|mdns-|deliveryoptimization-)') {
        $isSysHint = $true
      } else {
        foreach ($cp in @($progNorm, $(if ($resolved) { $resolved.ToLowerInvariant() } else { '' }))) {
          if (-not $cp) { continue }
          if (
            $cp.StartsWith('%systemroot%\\system32\\') -or
            $cp.StartsWith('%systemroot%\\syswow64\\') -or
            $cp.StartsWith('%systemroot%\\systemapps\\') -or
            $cp.StartsWith('%systemroot%\\immersivecontrolpanel\\') -or
            $cp -eq '%systemroot%\\explorer.exe' -or
            $cp.StartsWith('%windir%\\system32\\') -or
            $cp.StartsWith('%windir%\\syswow64\\') -or
            $cp -match '^[a-z]:\\\\windows\\\\(?:system32|syswow64|systemapps|immersivecontrolpanel)\\\\' -or
            $cp -match '^[a-z]:\\\\windows\\\\explorer\\.exe$' -or
            $cp -match '\\\\(?:svchost|lsass|services|wininit|spoolsv)\\.exe$'
          ) {
            $isSysHint = $true
            break
          }
        }
      }

      $exists = $null
      $viMeta = $null
      if ($resolved) {
        $key = $resolved.ToLowerInvariant()
        if ($existsCache.ContainsKey($key)) {
          $exists = $existsCache[$key]
        } else {
          $exists = [System.IO.File]::Exists($resolved)
          $existsCache[$key] = $exists
        }
        if ($exists -and -not $isSysHint) {
          if ($viCache.ContainsKey($key)) {
            $viMeta = $viCache[$key]
          } else {
            $pub = $null
            $desc = $null
            try {
              $vi = (Get-Item -LiteralPath $resolved -Force -ErrorAction Stop).VersionInfo
              if ($vi.CompanyName -and $vi.CompanyName.Trim().Length -ge 2) { $pub = $vi.CompanyName.Trim() }
              if ($vi.ProductName -and $vi.ProductName.Trim().Length -ge 2 -and $vi.ProductName -notmatch '^Microsoft® Windows® Operating System$') {
                $desc = $vi.ProductName.Trim()
              } elseif ($vi.FileDescription -and $vi.FileDescription.Trim().Length -ge 2) {
                $desc = $vi.FileDescription.Trim()
              }
            } catch {}
            $viMeta = @{ publisher = $pub; fileDescription = $desc }
            $viCache[$key] = $viMeta
          }
        }
      }

      $pInfo = $portMap[$ruleName]
      [void]$out.Add([PSCustomObject]@{
        name = $ruleName
        displayName = if ($r.DisplayName) { [string]$r.DisplayName } else { $ruleName }
        group = $ruleGroup
        enabled = $isEnabled
        profile = $profileStr
        program = $prog
        resolvedPath = $resolved
        targetExists = if ($null -ne $exists) { [bool]$exists } else { $null }
        publisher = if ($viMeta) { $viMeta.publisher } else { $null }
        fileDescription = if ($viMeta) { $viMeta.fileDescription } else { $null }
        protocol = if ($pInfo) { $pInfo.protocol } else { 'Any' }
        localPort = if ($pInfo) { $pInfo.localPort } else { 'Any' }
      })
    }

    @($out) | ConvertTo-Json -Depth 4 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 18000 });
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || 'Could not inspect Windows Firewall app rules.',
    };
  }
  return normalizeFirewallAppRules(res.data || [], { isAdmin });
}

const inFlightFirewallToggles = new Set();

async function inspectFirewallRule(name) {
  return runPowerShellJson(
    `
      $ErrorActionPreference = 'Stop'
      $targetName = '${escapePsSingleQuoted(name)}'
      if ($targetName -match '[\\*\\?\\[\\]]') {
        $r = Get-NetFirewallRule -ErrorAction Stop | Where-Object { $_.Name -eq $targetName } | Select-Object -First 1
      } else {
        $r = Get-NetFirewallRule -Name $targetName -ErrorAction Stop | Where-Object { $_.Name -eq $targetName } | Select-Object -First 1
      }
      if (-not $r) { throw 'Firewall rule not found.' }
      $af = Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $r -ErrorAction SilentlyContinue | Select-Object -First 1
      $prog = if ($af -and $af.Program) { [string]$af.Program } else { '' }
      $expanded = if ($prog) { [Environment]::ExpandEnvironmentVariables($prog).Trim() } else { '' }
      [PSCustomObject]@{
        name = [string]$r.Name
        displayName = if ($r.DisplayName) { [string]$r.DisplayName } else { [string]$r.Name }
        group = if ($r.Group) { [string]$r.Group } else { '' }
        direction = [string]$r.Direction
        action = [string]$r.Action
        enabled = ([string]$r.Enabled -eq 'True' -or [int]$r.Enabled -eq 1)
        program = $prog
        resolvedPath = if ($expanded -match '^[A-Za-z]:\\\\') { $expanded } else { '' }
      } | ConvertTo-Json -Compress
    `,
    { timeoutMs: 12000 }
  );
}

/**
 * Safely enables or disables a non-system inbound Windows Firewall app rule (Admin-only, reversible).
 */
export async function setFirewallAppRuleEnabled({ name, enabled } = {}, { skipAudit = false } = {}) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName || cleanName.length > 256 || /[\x00-\x1f]/.test(cleanName)) {
    return { ok: false, status: 400, error: 'Invalid firewall rule name.' };
  }
  if (typeof enabled !== 'boolean') {
    return { ok: false, status: 400, error: 'Invalid firewall rule state (enabled must be true or false).' };
  }

  let isAdmin = false;
  try {
    isAdmin = await checkIsAdminStrict();
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: err instanceof Error ? err.message : 'Unable to verify Administrator privileges.',
    };
  }
  if (!isAdmin) {
    return {
      ok: false,
      status: 403,
      error: 'Administrator privileges are required to change Windows Firewall rules.',
    };
  }

  const lockKey = cleanName.toLowerCase();
  if (inFlightFirewallToggles.has(lockKey)) {
    return {
      ok: false,
      status: 409,
      error: 'This Windows Firewall rule is already being updated.',
    };
  }
  inFlightFirewallToggles.add(lockKey);

  try {
    const inspectRes = await inspectFirewallRule(cleanName);
    if (!inspectRes.ok || !inspectRes.data?.name) {
      return {
        ok: false,
        status: 404,
        error: 'That Windows Firewall rule could not be found.',
      };
    }

    const live = inspectRes.data;
    if (String(live.direction).toLowerCase() !== 'inbound' || String(live.action).toLowerCase() !== 'allow') {
      return {
        ok: false,
        status: 403,
        error: 'Only inbound allow app rules can be toggled from Firewall Apps.',
      };
    }

    if (
      isProtectedFirewallRule({
        program: live.program,
        resolvedPath: live.resolvedPath,
        group: live.group,
        name: live.name,
      })
    ) {
      return {
        ok: false,
        status: 403,
        error: 'Core Windows system firewall rules are protected and cannot be modified by RigPulse.',
      };
    }

    const prevEnabled = Boolean(live.enabled);
    if (prevEnabled === enabled) {
      return {
        ok: true,
        rule: { name: live.name, displayName: live.displayName, enabled },
        unchanged: true,
      };
    }

    const exactEscaped = escapePsSingleQuoted(live.name);
    const cmdlet = enabled ? 'Enable-NetFirewallRule' : 'Disable-NetFirewallRule';
    const toggleScript = `
      $ErrorActionPreference = 'Stop'
      $targetName = '${exactEscaped}'
      if ($targetName -match '[\\*\\?\\[\\]]') {
        $rule = Get-NetFirewallRule -ErrorAction Stop | Where-Object { $_.Name -eq $targetName } | Select-Object -First 1
      } else {
        $rule = Get-NetFirewallRule -Name $targetName -ErrorAction Stop | Where-Object { $_.Name -eq $targetName } | Select-Object -First 1
      }
      if (-not $rule) { throw 'Firewall rule not found.' }
      $rule | ${cmdlet} -ErrorAction Stop
      if ($targetName -match '[\\*\\?\\[\\]]') {
        $after = Get-NetFirewallRule -ErrorAction Stop | Where-Object { $_.Name -eq $targetName } | Select-Object -First 1
      } else {
        $after = Get-NetFirewallRule -Name $targetName -ErrorAction Stop | Where-Object { $_.Name -eq $targetName } | Select-Object -First 1
      }
      if (-not $after) { throw 'Firewall rule could not be verified after update.' }
      [PSCustomObject]@{
        ok = $true
        enabled = ([string]$after.Enabled -eq 'True' -or [int]$after.Enabled -eq 1)
      } | ConvertTo-Json -Compress
    `;

    const change = async () => {
      const toggleRes = await runPowerShellJson(toggleScript, { timeoutMs: 12000 });
      if (!toggleRes.ok) {
        return {
          ok: false,
          status: 500,
          error:
            toggleRes.error ||
            'Windows blocked changing this firewall rule (it may be managed by Group Policy).',
        };
      }

      if (Boolean(toggleRes.data?.enabled) !== enabled) {
        return {
          ok: false,
          status: 500,
          error:
            'Windows kept this firewall rule in its previous state. It may be enforced by organization policy.',
        };
      }
      return {
        ok: true,
        rule: { name: live.name, displayName: live.displayName, enabled },
      };
    };
    if (skipAudit) return await change();

    return await makeRecordedChange(
      {
        category: 'security',
        action: 'toggle-firewall-rule',
        target: live.name,
        summary: `${enabled ? 'Enabled' : 'Disabled'} inbound firewall rule: ${live.displayName}`,
        before: { name: live.name, displayName: live.displayName, enabled: prevEnabled },
        after: { enabled },
        reversible: true,
        details: live.resolvedPath || live.program,
      },
      {
        change,
        isUnchanged: async () => {
          const now = await inspectFirewallRule(live.name);
          return Boolean(now.data?.name) && Boolean(now.data.enabled) === prevEnabled;
        },
      }
    );
  } finally {
    inFlightFirewallToggles.delete(lockKey);
  }
}
