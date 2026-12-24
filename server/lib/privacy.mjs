import { isIPv6 } from 'node:net';

// Hides personal details in text that people share, such as the PC Health Report.
// A name that someone may have typed (a folder, network share, device, or connection) stays hidden
// unless it is known to come from Windows, a hardware maker, or an installed app.

export const HIDDEN_NAME = '[REDACTED-NAME]';

const PRIVATE_IP_RE =
  /^(?:(?:(?:::ffff:)?(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.))|fe80:|fc[0-9a-f]{2}:|fd[0-9a-f]{2}:|::1$)/i;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g;
// Also matches times such as 12:30:45, so every match is checked with isIPv6.
const IPV6_RE =
  /(?<![\w:])(?:[0-9a-f]{0,4}:){2,8}(?:(?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]{0,4})(?:%[\w-]+)?(?![\w:])/gi;
const MAC_RE = /\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/gi;

// Where a path can start inside a sentence: C:\, \\server, //server, or %TEMP%\
const PATH_START = [
  String.raw`(?<![a-z])[a-z]:[\\/]`,
  String.raw`(?<![^\s"'(\[=,;])[\\/]{2,}(?=[^\s\\/])`,
  String.raw`(?<=:)\\{2,}(?=[^\s\\/])`,
  String.raw`%[^%\s\\/]+%[\\/]`,
].join('|');
// Folder names can contain spaces, so a path runs until the next path or a character that names can't have.
const PATH_RE = new RegExp(`(?:${PATH_START})(?:(?!${PATH_START})[^"<>|\\r\\n])*`, 'gi');
// The start of \\server\share or \\?\UNC\server\share
const SHARE_START_RE = /^[\\/]{2,}(?:\?[\\/]+UNC[\\/]+|(?![\\/?.]))/i;
// Everything in these folders is named by Windows or by an installed app.
const APP_PATH_RE =
  /^(?:(?:[a-z]:|%systemdrive%)[\\/]+(?:windows|program files(?: \(x86\))?)|%(?:windir|systemroot|programfiles(?:\(x86\))?|programw6432)%)(?=[\\/]|$)/i;
const STANDARD_FOLDERS = new Set([
  'windows', 'program files', 'program files (x86)', 'programdata', 'users', 'public',
  'appdata', 'local', 'locallow', 'roaming', 'temp', 'tmp',
  'microsoft', 'start menu', 'programs', 'startup',
  'desktop', 'documents', 'downloads', 'music', 'pictures', 'videos', 'onedrive',
  'rigpulse', 'dgc_rigpulse',
]);
// A drive letter, a wildcard such as * or *.exe, or a variable such as %USERNAME%
const NAMELESS_PART_RE = /^(?:[a-z]:|[*?.]+|\*\.\w+|%[^%]+%)$/i;
const PROGRAM_FILE_RE = /\.(?:exe|dll|sys|com|scr|msi|bat|cmd|ps1|vbs|js|jar)$/i;

function redactPathPart(name, parent, isLast) {
  if (NAMELESS_PART_RE.test(name)) return name;
  if (/^users$/i.test(parent) && !/^public$/i.test(name)) return '<USER>';
  if (STANDARD_FOLDERS.has(name.toLowerCase())) return name;
  const extension = isLast ? PROGRAM_FILE_RE.exec(name)?.[0] : null;
  return extension ? `<FILE>${extension}` : '<FOLDER>';
}

function redactPath(value) {
  if (APP_PATH_RE.test(value)) return value;

  let out = SHARE_START_RE.exec(value)?.[0] ?? '';
  const rest = value.slice(out.length);
  const shareParts = out ? ['<SERVER>', '<SHARE>'] : [];
  let parent = '';
  for (const match of rest.matchAll(/([\\/]*)([^\\/]+)|[\\/]+$/g)) {
    const [text, slashes, name] = match;
    if (name === undefined) {
      out += text;
      continue;
    }
    const isLast = match.index + text.length === rest.length;
    const shown = shareParts.shift() ?? redactPathPart(name, parent, isLast);
    if (shown !== '<FOLDER>' || !out.endsWith('<FOLDER>')) out += slashes + shown;
    parent = name;
  }
  return out;
}

export function redactPaths(text) {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(PATH_RE, redactPath);
}

export function redactText(text, hostname) {
  if (typeof text !== 'string' || !text) return text;
  let out = redactPaths(text)
    .replace(IPV6_RE, (match) => (isIPv6(match) ? '[REDACTED-IP]' : match))
    .replace(IPV4_RE, '[REDACTED-IP]')
    .replace(MAC_RE, '[REDACTED-MAC]');
  if (typeof hostname === 'string' && hostname.trim().length >= 2) {
    const escaped = hostname.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), '[REDACTED-HOST]');
  }
  return out;
}

export function redactIp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  return '[REDACTED-IP]';
}

// These services are used all over the world. An internet provider's own server gives away more.
const PUBLIC_DNS_SERVERS = new Set([
  '1.1.1.1', '1.0.0.1', '1.1.1.2', '1.0.0.2', '1.1.1.3', '1.0.0.3', // Cloudflare
  '8.8.8.8', '8.8.4.4', // Google
  '9.9.9.9', '149.112.112.112', // Quad9
  '208.67.222.222', '208.67.220.220', // OpenDNS
  '94.140.14.14', '94.140.15.15', // AdGuard
]);

export function redactDnsServers(list) {
  if (!Array.isArray(list)) return [];
  return list.map((value) => {
    const ip = String(value || '').trim();
    if (PUBLIC_DNS_SERVERS.has(ip)) return ip;
    return PRIVATE_IP_RE.test(ip) ? '[REDACTED-LAN-DNS]' : '[REDACTED-DNS]';
  });
}

const DEFAULT_ADAPTER_NAME_RE =
  /^(?:(?:Ethernet|Wi-?Fi|WLAN|Cellular|(?:Local Area|Wireless Network|Bluetooth Network) Connection)\*?(?: \d+)?|vEthernet \((?:Default Switch|WSL|WSL \(Hyper-V firewall\))\))$/i;

export function redactAdapterNames({ name, description }) {
  if (!name || DEFAULT_ADAPTER_NAME_RE.test(name)) return { name, description };
  // A VPN connection can have the same name in both places.
  const repeatsName = String(description || '').toLowerCase().includes(String(name).toLowerCase());
  return { name: HIDDEN_NAME, description: repeatsName ? HIDDEN_NAME : description };
}

// The maker or Windows names the devices on these buses. Phones, headphones, and printers often
// have a name that someone typed, such as "Sam's AirPods".
const MAKER_NAMED_BUSES = new Set([
  'ACPI', 'DISPLAY', 'HDAUDIO', 'HID', 'IDE', 'PCI', 'ROOT', 'SCSI', 'STORAGE', 'UEFI', 'USBSTOR',
]);

// 12 hex digits in a row, except the end of a {GUID}
const BLUETOOTH_ADDRESS_RE = /(?<![0-9a-f-])[0-9a-f]{12}(?![0-9a-f])/gi;

function describeUnnamedDevice(bus, model) {
  if (bus === 'USB') return `USB device ${model}`;
  if (bus.startsWith('BTH')) return 'Bluetooth device';
  if (bus === 'USBPRINT' || model === 'PRINTENUM') return 'Printer';
  if (model === 'MMDEVAPI') return 'Audio device';
  return 'Device';
}

export function redactProblemDevice({ deviceName, deviceId, errorCode, status, meaning, nextStep }) {
  const parts = String(deviceId || '').split('\\');
  const [bus, model = ''] = parts.map((part) => part.toUpperCase());
  const hasMakerName =
    MAKER_NAMED_BUSES.has(bus) || (bus === 'USB' && /^(?:VID_0000|ROOT_HUB)/.test(model));
  // The last part can be a serial number, and the middle part can hold a Bluetooth address.
  const safeId =
    parts.length >= 3
      ? `${parts[0]}\\${parts[1].replace(BLUETOOTH_ADDRESS_RE, '[REDACTED-MAC]')}\\[REDACTED-INSTANCE]`
      : deviceId;
  return {
    deviceName: hasMakerName ? deviceName : `${describeUnnamedDevice(bus, model)} ${HIDDEN_NAME}`,
    deviceId: safeId,
    errorCode,
    status,
    meaning,
    nextStep,
  };
}

// Standard Windows binaries that are safe to keep readable as high-risk Defender exclusion signals.
const KNOWN_SYSTEM_PROCESSES = new Set([
  'bitsadmin.exe',
  'certutil.exe',
  'cmd.exe',
  'conhost.exe',
  'cscript.exe',
  'explorer.exe',
  'msiexec.exe',
  'mshta.exe',
  'powershell.exe',
  'pwsh.exe',
  'regsvr32.exe',
  'rundll32.exe',
  'schtasks.exe',
  'svchost.exe',
  'wmic.exe',
  'wscript.exe',
]);

export function redactExclusionValue(type, value, hostname) {
  if (type === 'ip') return '[REDACTED-IP]';
  const isPath = type === 'path' || /[\\/]/.test(value);
  if (isPath) return redactText(redactPath(value), hostname);
  if (type === 'process') {
    const trimmed = String(value || '').trim();
    if (KNOWN_SYSTEM_PROCESSES.has(trimmed.toLowerCase())) return trimmed;
    const ext = /\.[a-z0-9]{1,8}$/i.exec(trimmed)?.[0] ?? '';
    return `<FILE>${ext}`;
  }
  return redactText(value, hostname);
}

// History entries that RigPulse words itself. The others quote names of files, tasks, apps, or rules.
const PLAIN_HISTORY_CATEGORIES = new Set([
  'cleaner', 'diagnostics', 'drivers', 'network', 'tweak', 'updater',
]);

export function redactHistoryEntry({ category, action, summary }, hostname) {
  if (PLAIN_HISTORY_CATEGORIES.has(category)) return redactText(summary, hostname);
  return `${category || 'other'}: ${action || 'change'} [REDACTED-DETAILS]`;
}

// Balanced, High performance, Power saver, and Ultimate Performance. An unlocked copy of the last one
// has a new id, so its name counts too.
const WINDOWS_POWER_PLAN_RE =
  /381b4222-f694-41f0-9685-ff5bb260df2e|8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c|a1841308-3541-4fab-bc81-f71556f20b4a|e9a42b02-d5df-448d-aa00-03f14749eb61|^Ultimate Performance \(/i;

export function redactPowerPlan(plan) {
  return !plan || WINDOWS_POWER_PLAN_RE.test(plan) ? plan : `Custom plan ${HIDDEN_NAME}`;
}
