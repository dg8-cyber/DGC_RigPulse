import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  appendAuditEntry,
  assertNotReparsePoint,
  ensureProtectedAdminDir,
  findScoopDataDir,
  getDataDir,
  resolveProtectedAdminRoot,
} from './audit-store.mjs';
import { refuseNewWork, startJob } from './jobs.mjs';
import {
  checkIsAdminStrict,
  escapePsSingleQuoted,
  PS_EXE,
  runPowerShell,
  runPowerShellJson,
} from './ps.mjs';
import { stopTelemetryWorker } from './telemetry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_REPO = 'dg8-cyber/DGC_RigPulse';
const CACHE_TTL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ASSET_BYTES = 150 * 1024 * 1024; // 150 MB safety cap
const MAX_SUMS_BYTES = 1024 * 1024; // 1 MB safety cap for SHA256SUMS.txt
const HELPER_START_TIMEOUT_MS = 60 * 1000;

// These sit next to the downloaded update and carry its outcome over the restart: what was about to be
// installed, what went wrong (only if something did), and a file that the update helper holds open
// for as long as it is working.
const PENDING_UPDATE_FILE = 'pending-update.json';
const UPDATE_PROBLEM_FILE = 'update-problem.json';
const UPDATE_LOCK_FILE = 'update-running.lock';

const ALLOWED_CDN_DOWNLOAD_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

export const DEFAULT_TRUSTED_SIGNERS = Object.freeze(['SignPath Foundation']);

export function getAllowedAuthenticodeSigners() {
  const names = new Set(DEFAULT_TRUSTED_SIGNERS);
  const extra = String(process.env.RIGPULSE_ALLOWED_SIGNERS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const name of extra) names.add(name);
  return names;
}

export function parseX500Subject(subject) {
  if (typeof subject !== 'string' || !subject.trim() || /[\r\n\0]/.test(subject)) {
    return null;
  }
  const segments = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < subject.length; i++) {
    const ch = subject[i];
    if (inQuotes) {
      if (ch === '\\' && i + 1 < subject.length) {
        cur += ch + subject[i + 1];
        i++;
        continue;
      }
      if (ch === '"') {
        if (i + 1 < subject.length && subject[i + 1] === '"') {
          cur += '""';
          i++;
          continue;
        }
        inQuotes = false;
      }
      cur += ch;
    } else {
      if (ch === '\\' && i + 1 < subject.length) {
        cur += ch + subject[i + 1];
        i++;
        continue;
      }
      if (ch === '"') {
        inQuotes = true;
        cur += ch;
        continue;
      }
      if (ch === ',') {
        segments.push(cur);
        cur = '';
        continue;
      }
      cur += ch;
    }
  }
  if (inQuotes) return null;
  segments.push(cur);

  const cnValues = new Set();
  const orgValues = new Set();
  for (const seg of segments) {
    const eqIdx = seg.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = seg.slice(0, eqIdx).trim().toUpperCase();
    const rawVal = seg.slice(eqIdx + 1).trim();
    let val = rawVal;
    if (rawVal.length >= 2 && rawVal.startsWith('"') && rawVal.endsWith('"')) {
      const inner = rawVal.slice(1, -1);
      let unescaped = '';
      for (let j = 0; j < inner.length; j++) {
        const vc = inner[j];
        if (vc === '\\' && j + 1 < inner.length) {
          unescaped += inner[j + 1];
          j++;
        } else if (vc === '"' && j + 1 < inner.length && inner[j + 1] === '"') {
          unescaped += '"';
          j++;
        } else {
          unescaped += vc;
        }
      }
      val = unescaped.trim();
    } else {
      val = rawVal.replace(/\\(.)/g, '$1').trim();
    }
    if (!val) continue;
    if (key === 'CN' || key === 'OID.2.5.4.3') {
      cnValues.add(val);
    } else if (key === 'O' || key === 'OID.2.5.4.10') {
      orgValues.add(val);
    }
  }

  // Reject ambiguous subjects with conflicting CN or Organization RDNs
  if (cnValues.size > 1 || orgValues.size > 1) return null;

  const cn = cnValues.size === 1 ? Array.from(cnValues)[0] : null;
  const org = orgValues.size === 1 ? Array.from(orgValues)[0] : null;
  if (!cn && !org) return null;
  return {
    raw: subject.trim(),
    cn,
    org,
    displayName: cn || org,
  };
}

export function evaluateAuthenticodePolicy(
  artifactSig,
  {
    currentLauncherSig = null,
    requireSigned = false,
    allowedSigners = getAllowedAuthenticodeSigners(),
  } = {}
) {
  const status = String(artifactSig?.status || 'UnknownError').trim();
  const allowedSet =
    allowedSigners instanceof Set ? allowedSigners : new Set(Array.from(allowedSigners || []));
  const currentStatus =
    currentLauncherSig && typeof currentLauncherSig === 'object'
      ? String(currentLauncherSig.status || 'UnknownError').trim()
      : null;
  if (currentStatus !== null && currentStatus !== 'Valid' && currentStatus !== 'NotSigned') {
    const detail = currentLauncherSig?.statusMessage ? ` (${currentLauncherSig.statusMessage})` : '';
    return {
      ok: false,
      signed: false,
      status,
      signer: null,
      thumbprint: null,
      error: `Could not verify Authenticode status of the current DGC_RigPulse.exe (${currentStatus}${detail}). Refusing update to prevent silent signature downgrade.`,
    };
  }
  const currentIsSigned = currentStatus === 'Valid';
  const currentSigner = currentIsSigned ? parseX500Subject(currentLauncherSig.signerSubject) : null;

  if (status !== 'Valid' && status !== 'NotSigned') {
    const detail = artifactSig?.statusMessage ? ` (${artifactSig.statusMessage})` : '';
    return {
      ok: false,
      signed: false,
      status,
      signer: null,
      thumbprint: null,
      error: `Authenticode signature verification failed: ${status}${detail}. Refusing potentially tampered or untrusted update package.`,
    };
  }

  if (status === 'NotSigned') {
    if (currentIsSigned) {
      return {
        ok: false,
        signed: false,
        status,
        signer: null,
        thumbprint: null,
        error: `Signature downgrade blocked: current DGC_RigPulse.exe is Authenticode-signed (${currentSigner?.displayName || 'verified publisher'}), refusing unsigned update package.`,
      };
    }
    if (requireSigned) {
      return {
        ok: false,
        signed: false,
        status,
        signer: null,
        thumbprint: null,
        error:
          'Unsigned update package blocked because Authenticode signature enforcement (RIGPULSE_REQUIRE_AUTHENTICODE) is enabled.',
      };
    }
    return {
      ok: true,
      signed: false,
      status,
      signer: null,
      thumbprint: null,
      mode: 'unsigned-sha256-only',
      note: 'Package is unsigned (pre-signing release); verified via SHA256SUMS.txt.',
    };
  }

  // status === 'Valid'
  const signer = parseX500Subject(artifactSig?.signerSubject);
  if (!signer) {
    return {
      ok: false,
      signed: false,
      status,
      signer: null,
      thumbprint: null,
      error: 'Authenticode signature is missing a valid signer CN/Organization subject.',
    };
  }

  const matchesAllowed =
    (signer.org !== null && allowedSet.has(signer.org)) ||
    (signer.cn !== null && allowedSet.has(signer.cn));
  const matchesCurrent =
    Boolean(currentSigner) &&
    ((currentSigner.org !== null && signer.org === currentSigner.org) ||
      (currentSigner.cn !== null && signer.cn === currentSigner.cn));

  if (!matchesAllowed && !matchesCurrent) {
    return {
      ok: false,
      signed: false,
      status,
      signer: signer.displayName,
      thumbprint: artifactSig?.signerThumbprint || null,
      error: `Untrusted Authenticode publisher "${signer.displayName}". Expected ${Array.from(allowedSet).join(', ') || 'matching publisher'}.`,
    };
  }

  return {
    ok: true,
    signed: true,
    status: 'Valid',
    signer: signer.displayName,
    signerSubject: signer.raw,
    thumbprint: typeof artifactSig?.signerThumbprint === 'string' ? artifactSig.signerThumbprint.trim() : null,
    mode: 'authenticode-verified',
    note: `Authenticode verified (${signer.displayName}).`,
  };
}

export async function inspectAuthenticodeSignature(filePath) {
  if (process.platform !== 'win32') {
    return {
      status: 'NotSupportedFileFormat',
      statusMessage: 'Authenticode inspection requires Windows.',
      signerSubject: null,
      signerThumbprint: null,
      timestampIssuer: null,
    };
  }
  const safePath = escapePsSingleQuoted(String(filePath || ''));
  const script = `
$ErrorActionPreference = 'Stop'
$sig = Get-AuthenticodeSignature -LiteralPath '${safePath}'
[PSCustomObject]@{
  status = [string]$sig.Status
  statusMessage = [string]$sig.StatusMessage
  signerSubject = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { $null }
  signerThumbprint = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Thumbprint } else { $null }
  timestampIssuer = if ($sig.TimeStamperCertificate) { [string]$sig.TimeStamperCertificate.Subject } else { $null }
} | ConvertTo-Json -Compress
`;
  const res = await runPowerShellJson(script, { timeoutMs: 15_000 });
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return {
      status: 'UnknownError',
      statusMessage: res.error || 'Could not inspect Authenticode signature.',
      signerSubject: null,
      signerThumbprint: null,
      timestampIssuer: null,
    };
  }
  const parsed = res.data;
  return {
    status: typeof parsed.status === 'string' ? parsed.status : 'UnknownError',
    statusMessage: typeof parsed.statusMessage === 'string' ? parsed.statusMessage : '',
    signerSubject: typeof parsed.signerSubject === 'string' ? parsed.signerSubject : null,
    signerThumbprint: typeof parsed.signerThumbprint === 'string' ? parsed.signerThumbprint : null,
    timestampIssuer: typeof parsed.timestampIssuer === 'string' ? parsed.timestampIssuer : null,
  };
}

export async function inspectUpdatePrelaunch({ serverPid = 0, paths = [] } = {}) {
  const uniquePaths = Array.from(
    new Set((paths || []).filter((p) => typeof p === 'string' && p.length > 0))
  );
  const signatures = {};
  if (process.platform !== 'win32') {
    for (const p of uniquePaths) {
      signatures[p] = {
        status: 'NotSupportedFileFormat',
        statusMessage: 'Authenticode inspection requires Windows.',
        signerSubject: null,
        signerThumbprint: null,
        timestampIssuer: null,
      };
    }
    return { ticks: '', signatures };
  }

  const pidNum = Number.isInteger(serverPid) && serverPid > 0 ? serverPid : 0;
  const psPaths = uniquePaths.map((p) => `'${escapePsSingleQuoted(p)}'`).join(', ');
  const script = `
$ErrorActionPreference = 'Stop'
$ticks = ''
if (${pidNum} -gt 0) {
  try {
    $proc = Get-Process -Id ${pidNum} -ErrorAction SilentlyContinue
    if ($proc) { $ticks = [string]$proc.StartTime.ToUniversalTime().Ticks }
  } catch {}
}
$paths = @(${psPaths})
$sigs = @()
foreach ($fp in $paths) {
  try {
    $sig = Get-AuthenticodeSignature -LiteralPath $fp
    $sigs += [PSCustomObject]@{
      status = [string]$sig.Status
      statusMessage = [string]$sig.StatusMessage
      signerSubject = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { $null }
      signerThumbprint = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Thumbprint } else { $null }
      timestampIssuer = if ($sig.TimeStamperCertificate) { [string]$sig.TimeStamperCertificate.Subject } else { $null }
    }
  } catch {
    $sigs += [PSCustomObject]@{
      status = 'UnknownError'
      statusMessage = [string]$_.Exception.Message
      signerSubject = $null
      signerThumbprint = $null
      timestampIssuer = $null
    }
  }
}
[PSCustomObject]@{
  ticks = $ticks
  signatures = @($sigs)
} | ConvertTo-Json -Depth 4 -Compress
`;
  const res = await runPowerShellJson(script, { timeoutMs: 15_000 });
  const rawTicks = res.ok && res.data && typeof res.data.ticks === 'string' ? res.data.ticks.trim() : '';
  const ticks = /^\d+$/.test(rawTicks) ? rawTicks : '';
  const rawSigs =
    res.ok && res.data
      ? Array.isArray(res.data.signatures)
        ? res.data.signatures
        : res.data.signatures
          ? [res.data.signatures]
          : []
      : [];
  for (let i = 0; i < uniquePaths.length; i += 1) {
    const parsed = rawSigs[i];
    if (!res.ok || !parsed || typeof parsed !== 'object') {
      signatures[uniquePaths[i]] = {
        status: 'UnknownError',
        statusMessage: res.error || 'Could not inspect Authenticode signature.',
        signerSubject: null,
        signerThumbprint: null,
        timestampIssuer: null,
      };
    } else {
      signatures[uniquePaths[i]] = {
        status: typeof parsed.status === 'string' ? parsed.status : 'UnknownError',
        statusMessage: typeof parsed.statusMessage === 'string' ? parsed.statusMessage : '',
        signerSubject: typeof parsed.signerSubject === 'string' ? parsed.signerSubject : null,
        signerThumbprint: typeof parsed.signerThumbprint === 'string' ? parsed.signerThumbprint : null,
        timestampIssuer: typeof parsed.timestampIssuer === 'string' ? parsed.timestampIssuer : null,
      };
    }
  }
  return { ticks, signatures };
}

let cachedCheck = null;
let cachedAt = 0;
let installInFlight = false;
let settingsWriteQueue = Promise.resolve();

let installState = {
  phase: 'idle', // idle | downloading | verifying | installing | error
  targetVersion: null,
  progressPct: 0,
  bytesDownloaded: 0,
  totalBytes: 0,
  message: null,
  error: null,
};

function readPackageMeta() {
  try {
    const raw = fsSync.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw);
    const version = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '1.0.0';
    let repo = DEFAULT_REPO;
    const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
    const match = repoUrl.match(/(?:https?:\/\/|git@)github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/i);
    if (match && isValidRepoSlug(match[1])) repo = match[1];
    return { version, repo };
  } catch {
    return { version: '1.0.0', repo: DEFAULT_REPO };
  }
}

function isValidRepoSlug(value) {
  if (typeof value !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(value)) return false;
  const [owner, name] = value.split('/');
  if (!owner || !name) return false;
  if (owner === '.' || owner === '..' || name === '.' || name === '..') return false;
  return true;
}

export function getAppVersion() {
  return readPackageMeta().version;
}

export function getUpdateRepo() {
  const override = process.env.RIGPULSE_UPDATE_REPO?.trim();
  if (override && isValidRepoSlug(override)) {
    return override;
  }
  return readPackageMeta().repo;
}

export function detectInstallMode(rootDir = PROJECT_ROOT) {
  if (findScoopDataDir(rootDir)) {
    return 'scoop';
  }
  if (fsSync.existsSync(path.join(rootDir, 'portable.txt'))) {
    return 'portable';
  }
  if (fsSync.existsSync(path.join(rootDir, 'runtime', 'node.exe'))) {
    return 'installed';
  }
  return 'source';
}

export function parseSemver(input) {
  const cleaned = String(input || '').trim().replace(/^v/i, '');
  const match = cleaned.match(
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/
  );
  if (!match) return null;
  const prerelease = match[4] ? match[4].split('.') : [];
  // SemVer 2.0.0: numeric prerelease identifiers MUST NOT include leading zeroes
  for (const id of prerelease) {
    if (/^0\d+$/.test(id)) return null;
  }
  const majorBig = BigInt(match[1]);
  const minorBig = BigInt(match[2]);
  const patchBig = BigInt(match[3]);
  const baseRaw = `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ''}`;
  return {
    major: Number(majorBig),
    minor: Number(minorBig),
    patch: Number(patchBig),
    majorBig,
    minorBig,
    patchBig,
    prerelease,
    build: match[5] || '',
    raw: baseRaw,
    exactRaw: match[5] ? `${baseRaw}+${match[5]}` : baseRaw,
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.majorBig !== pb.majorBig) return pa.majorBig > pb.majorBig ? 1 : -1;
  if (pa.minorBig !== pb.minorBig) return pa.minorBig > pb.minorBig ? 1 : -1;
  if (pa.patchBig !== pb.patchBig) return pa.patchBig > pb.patchBig ? 1 : -1;

  // Release beats prerelease of the same version
  if (pa.prerelease.length === 0 && pb.prerelease.length > 0) return 1;
  if (pa.prerelease.length > 0 && pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const sa = pa.prerelease[i];
    const sb = pb.prerelease[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    const na = /^\d+$/.test(sa) ? BigInt(sa) : null;
    const nb = /^\d+$/.test(sb) ? BigInt(sb) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na > nb ? 1 : -1;
    } else if (na !== null) {
      return -1;
    } else if (nb !== null) {
      return 1;
    } else if (sa !== sb) {
      return sa > sb ? 1 : -1;
    }
  }
  return 0;
}

export function parseSha256Sums(content) {
  const map = new Map();
  const lines = String(content || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const rawName = match[2].trim();
    // Reject path traversal or directory components inside SHA256SUMS.txt
    if (!rawName || rawName.includes('/') || rawName.includes('\\') || rawName.includes('..')) {
      continue;
    }
    const key = rawName.toLowerCase();
    const existing = map.get(key);
    if (existing && existing !== hash) {
      throw new Error(`Conflicting duplicate SHA-256 entry for ${rawName} in SHA256SUMS.txt.`);
    }
    map.set(key, hash);
  }
  return map;
}

function hasUnsafeRawPath(rawPath) {
  if (/[\x00-\x1f\x7f\\]/.test(rawPath)) return true;
  const lower = rawPath.toLowerCase();
  if (lower.includes('%2f') || lower.includes('%5c')) return true;
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return true;
  }
  if (/[\x00-\x1f\x7f\\]/.test(decoded)) return true;
  if (rawPath.split('/').some((seg) => seg === '.' || seg === '..')) return true;
  if (decoded.split('/').some((seg) => seg === '.' || seg === '..')) return true;
  return false;
}

function hasUnsafeRawLocation(rawLocation) {
  if (typeof rawLocation !== 'string' || !rawLocation || rawLocation.trim() !== rawLocation) {
    return true;
  }
  if (/[\x00-\x1f\x7f\\]/.test(rawLocation)) return true;
  const withoutQuery = rawLocation.split(/[?#]/, 1)[0];
  let pathPart = withoutQuery;
  if (withoutQuery.startsWith('//')) {
    const pathStart = withoutQuery.indexOf('/', 2);
    pathPart = pathStart === -1 ? '' : withoutQuery.slice(pathStart);
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(withoutQuery)) {
    if (!/^https:\/\//i.test(withoutQuery)) return true;
    const pathStart = withoutQuery.indexOf('/', 8);
    pathPart = pathStart === -1 ? '' : withoutQuery.slice(pathStart);
  }
  return pathPart ? hasUnsafeRawPath(pathPart) : false;
}

export function isTrustedReleaseAssetUrl(urlStr, repo, { allowCdn = false } = {}) {
  try {
    if (!isValidRepoSlug(repo)) return false;
    const raw = String(urlStr || '');
    if (!raw || raw.trim() !== raw || /[\x00-\x1f\x7f\\]/.test(raw)) return false;
    // Require literal https:// before pre-normalization path extraction so scheme-relative
    // forms like https:github.com/... or https:/github.com/... cannot bypass dot-segment checks
    if (!/^https:\/\//i.test(raw)) return false;
    // Reject literal or percent-encoded traversal/separator/control chars BEFORE WHATWG URL collapses them
    const withoutQuery = raw.split(/[?#]/, 1)[0];
    const pathStart = withoutQuery.indexOf('/', 8);
    if (pathStart !== -1 && hasUnsafeRawPath(withoutQuery.slice(pathStart))) {
      return false;
    }
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const rawPath = parsed.pathname;
    if (!rawPath.startsWith('/') || hasUnsafeRawPath(rawPath)) return false;
    const lowerRawPath = rawPath.toLowerCase();

    const host = parsed.hostname.toLowerCase();
    if (host === 'github.com') {
      const expectedPrefix = `/${repo.toLowerCase()}/releases/download/`;
      if (!lowerRawPath.startsWith(expectedPrefix)) return false;
      const parts = rawPath.slice(expectedPrefix.length).split('/');
      return parts.length === 2 && parts[0].length > 0 && parts[1].length > 0;
    }
    return allowCdn && ALLOWED_CDN_DOWNLOAD_HOSTS.has(host) && rawPath.length > 1;
  } catch {
    return false;
  }
}

export function selectReleaseAssets(release, repo, { requireTag = false } = {}) {
  const empty = { setupAsset: null, portableAsset: null, checksumsAsset: null };
  if (!isValidRepoSlug(repo)) return empty;
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const hasTagProp = Boolean(release && Object.hasOwn(release, 'tag_name'));
  const rawTag = typeof release?.tag_name === 'string' ? release.tag_name.trim() : '';
  const parsedTag = rawTag ? parseSemver(rawTag) : null;
  if ((requireTag || hasTagProp) && (!rawTag || !parsedTag)) {
    return empty;
  }
  const downloadPrefix = `/${repo.toLowerCase()}/releases/download/`;
  let inferredTag = null;

  const findAsset = (matcher, { checkVersion = false } = {}) => {
    const item = assets.find((a) => typeof a?.name === 'string' && matcher(a.name));
    if (!item || !isTrustedReleaseAssetUrl(item.browser_download_url, repo, { allowCdn: false })) {
      return null;
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(item.browser_download_url);
    } catch {
      return null;
    }
    if (parsedUrl.search || parsedUrl.hash) {
      return null;
    }
    if (!parsedUrl.pathname.toLowerCase().startsWith(downloadPrefix)) {
      return null;
    }
    const parts = parsedUrl.pathname.slice(downloadPrefix.length).split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return null;
    }
    let urlTagDecoded;
    let urlFileDecoded;
    try {
      // decodeURIComponent preserves literal '+' and decodes '%2B' -> '+' (unlike query decoding)
      urlTagDecoded = decodeURIComponent(parts[0]);
      urlFileDecoded = decodeURIComponent(parts[1]);
    } catch {
      return null;
    }
    if (
      /[\x00-\x1f\x7f/\\]/.test(urlTagDecoded) ||
      /[\x00-\x1f\x7f/\\]/.test(urlFileDecoded) ||
      urlTagDecoded === '.' ||
      urlTagDecoded === '..'
    ) {
      return null;
    }
    // Exact filename URL segment match
    if (urlFileDecoded !== item.name) {
      return null;
    }
    const urlTagParsed = parseSemver(urlTagDecoded);
    if (!urlTagParsed) {
      return null;
    }
    if (rawTag) {
      if (urlTagDecoded !== rawTag) {
        return null;
      }
    } else if (inferredTag && urlTagDecoded !== inferredTag) {
      return null;
    }
    const effectiveTag = parsedTag || urlTagParsed;
    if (checkVersion) {
      const verMatch = item.name.match(/-v([0-9A-Za-z.+-]+)-win-x64-/i);
      const assetVer = verMatch ? parseSemver(verMatch[1]) : null;
      if (!assetVer || assetVer.exactRaw !== effectiveTag.exactRaw) {
        return null;
      }
    }
    if (!rawTag && !inferredTag) {
      inferredTag = urlTagDecoded;
    }
    return {
      name: item.name,
      url: item.browser_download_url,
      size: Number(item.size) || 0,
    };
  };

  return {
    setupAsset: findAsset((n) => /^(?:DGC_)?RigPulse-v[0-9A-Za-z.+-]+-win-x64-Setup\.exe$/i.test(n), {
      checkVersion: true,
    }),
    portableAsset: findAsset((n) => /^(?:DGC_)?RigPulse-v[0-9A-Za-z.+-]+-win-x64-portable\.zip$/i.test(n), {
      checkVersion: true,
    }),
    checksumsAsset: findAsset((n) => /^SHA256SUMS\.txt$/i.test(n)),
  };
}

function getSettingsPath() {
  return path.join(getDataDir(), 'settings.json');
}

export async function readUpdaterSettings() {
  try {
    const raw = await fs.readFile(getSettingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      autoCheckUpdates: parsed.autoCheckUpdates !== false,
      lastCheckedAt: typeof parsed.lastCheckedAt === 'string' ? parsed.lastCheckedAt : null,
    };
  } catch {
    return {
      autoCheckUpdates: true,
      lastCheckedAt: null,
    };
  }
}

export function updateUpdaterSettings(patch = {}) {
  const nextOp = settingsWriteQueue.then(async () => {
    const current = await readUpdaterSettings();
    const next = {
      autoCheckUpdates:
        typeof patch.autoCheckUpdates === 'boolean'
          ? patch.autoCheckUpdates
          : current.autoCheckUpdates,
      lastCheckedAt:
        typeof patch.lastCheckedAt === 'string' || patch.lastCheckedAt === null
          ? patch.lastCheckedAt
          : current.lastCheckedAt,
    };
    const dir = getDataDir();
    await assertNotReparsePoint(dir);
    await fs.mkdir(dir, { recursive: true });
    const filePath = getSettingsPath();
    await assertNotReparsePoint(filePath);
    const tempPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tempPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
      const delays = [25, 50, 100, 200];
      for (let attempt = 0; ; attempt += 1) {
        try {
          await fs.rename(tempPath, filePath);
          break;
        } catch (err) {
          const code = err?.code;
          if ((code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && attempt < delays.length) {
            await new Promise((r) => setTimeout(r, delays[attempt]));
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      await fs.unlink(tempPath).catch(() => {});
      throw err;
    }
    return next;
  });
  settingsWriteQueue = nextOp.catch(() => {});
  return nextOp;
}

function truncateNotes(body) {
  const cleaned = String(body || '').trim();
  if (!cleaned) return '';
  return cleaned.length > 2200 ? `${cleaned.slice(0, 2200)}\n...` : cleaned;
}

let updateCheckInFlight = null;

async function performUpdateCheck({ force = false, fetchImpl = fetch } = {}) {
  // Coalesce concurrent default-fetch checks so parallel startup callers don't burn GitHub rate limit
  if (!force && fetchImpl === fetch && updateCheckInFlight) {
    return updateCheckInFlight;
  }
  const run = performUpdateCheckImpl({ force, fetchImpl });
  if (!force && fetchImpl === fetch) {
    updateCheckInFlight = run;
    try {
      return await run;
    } finally {
      if (updateCheckInFlight === run) updateCheckInFlight = null;
    }
  }
  return run;
}

async function performUpdateCheckImpl({ force = false, fetchImpl = fetch } = {}) {
  const currentVersion = getAppVersion();
  const repo = getUpdateRepo();
  const installMode = detectInstallMode();
  const settings = await readUpdaterSettings();

  if (!force && cachedCheck && cachedCheck.repo === repo && Date.now() - cachedAt < CACHE_TTL_MS) {
    return {
      ...cachedCheck,
      autoCheckUpdates: settings.autoCheckUpdates,
      installState,
    };
  }

  if (!force && !settings.autoCheckUpdates) {
    return {
      ok: true,
      currentVersion,
      repo,
      installMode,
      autoCheckUpdates: settings.autoCheckUpdates,
      lastCheckedAt: settings.lastCheckedAt,
      state: 'disabled',
      updateAvailable: false,
      latestVersion: null,
      releaseName: null,
      releaseUrl: `https://github.com/${repo}/releases`,
      publishedAt: null,
      releaseNotes: '',
      canAutoInstall: false,
      hasChecksums: false,
      assetName: null,
      assetSize: 0,
      installState,
      message: 'Automatic update checks are disabled. Click "Check for Updates" to check manually.',
    };
  }

  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    let currentApiUrl = apiUrl;
    let res = null;
    for (let hop = 0; hop <= 3; hop++) {
      res = await fetchImpl(currentApiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `DGC_RigPulse/${currentVersion}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
        redirect: 'manual',
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers?.get?.('location');
        if (!location) break;
        await res.body?.cancel?.().catch(() => {});
        if (hop === 3) {
          throw new Error('Too many redirects during update check.');
        }
        if (hasUnsafeRawLocation(location)) {
          throw new Error('Blocked unsafe redirect URL during update check.');
        }
        const nextApiUrl = new URL(location, currentApiUrl);
        const lowerPath = nextApiUrl.pathname.toLowerCase();
        const allowedRepoPrefix = `/repos/${repo.toLowerCase()}/`;
        const isAllowedApiPath =
          lowerPath.startsWith(allowedRepoPrefix) ||
          /^\/repositories\/\d+\/releases\/latest$/i.test(nextApiUrl.pathname);
        if (
          nextApiUrl.origin !== 'https://api.github.com' ||
          nextApiUrl.username ||
          nextApiUrl.password ||
          !isAllowedApiPath
        ) {
          throw new Error(`Unexpected redirect target during update check: ${nextApiUrl.origin}${nextApiUrl.pathname}`);
        }
        currentApiUrl = nextApiUrl.toString();
        continue;
      }
      break;
    }
    if (res.url) {
      const resolvedApi = new URL(res.url);
      const lowerResolvedPath = resolvedApi.pathname.toLowerCase();
      const allowedRepoPrefix = `/repos/${repo.toLowerCase()}/`;
      const isAllowedResolvedPath =
        lowerResolvedPath.startsWith(allowedRepoPrefix) ||
        /^\/repositories\/\d+\/releases\/latest$/i.test(resolvedApi.pathname);
      if (resolvedApi.origin !== 'https://api.github.com' || !isAllowedResolvedPath) {
        throw new Error(`Unexpected redirect target during update check: ${resolvedApi.origin}${resolvedApi.pathname}`);
      }
    }

    const checkedAt = new Date().toISOString();

    if (res.status === 404) {
      await updateUpdaterSettings({ lastCheckedAt: checkedAt }).catch(() => {});
      const freshSettings = await readUpdaterSettings();
      const result = {
        ok: true,
        currentVersion,
        repo,
        installMode,
        autoCheckUpdates: freshSettings.autoCheckUpdates,
        lastCheckedAt: checkedAt,
        state: 'no-release',
        updateAvailable: false,
        latestVersion: null,
        releaseName: null,
        releaseUrl: `https://github.com/${repo}/releases`,
        publishedAt: null,
        releaseNotes: '',
        canAutoInstall: false,
        hasChecksums: false,
        assetName: null,
        assetSize: 0,
        installState,
        message: 'No public GitHub release has been published yet.',
      };
      cachedCheck = result;
      cachedAt = Date.now();
      return result;
    }

    if (!res.ok) {
      const freshSettings = await readUpdaterSettings();
      const isRateLimited = res.status === 403 || res.status === 429;
      return {
        ok: true,
        currentVersion,
        repo,
        installMode,
        autoCheckUpdates: freshSettings.autoCheckUpdates,
        lastCheckedAt: freshSettings.lastCheckedAt,
        state: 'error',
        updateAvailable: false,
        latestVersion: null,
        releaseName: null,
        releaseUrl: `https://github.com/${repo}/releases`,
        publishedAt: null,
        releaseNotes: '',
        canAutoInstall: false,
        hasChecksums: false,
        assetName: null,
        assetSize: 0,
        installState,
        message: isRateLimited
          ? 'GitHub allows only a limited number of checks from one internet connection. Try again in an hour.'
          : `GitHub answered with an error (${res.status}). Try again later.`,
      };
    }

    const release = await res.json();
    if (release.draft || release.prerelease) {
      throw new Error('Latest release response marked as draft or prerelease.');
    }
    const parsedLatest = parseSemver(release.tag_name);
    if (!parsedLatest) {
      throw new Error(`Unrecognized release version tag: ${String(release.tag_name || '')}`);
    }

    const { setupAsset, portableAsset, checksumsAsset } = selectReleaseAssets(release, repo, {
      requireTag: true,
    });
    const chosenAsset =
      installMode === 'portable'
        ? portableAsset
        : installMode === 'installed'
          ? setupAsset
          : setupAsset || portableAsset;

    let state = 'up-to-date';
    let message = `DGC_RigPulse v${currentVersion} is up to date.`;
    if (compareSemver(parsedLatest.raw, currentVersion) > 0) {
      // GitHub builds the files only after a release was published, which takes a few minutes. Without them there is
      // nothing to install, so the new version is not offered yet. Source and Scoop installs update via git/scoop instead.
      const canInstall =
        installMode === 'source' || installMode === 'scoop' || Boolean(chosenAsset && checksumsAsset);
      state = canInstall ? 'update-available' : 'waiting-for-files';
      message = canInstall
        ? `DGC_RigPulse v${parsedLatest.raw} is available.`
        : `DGC_RigPulse v${parsedLatest.raw} is out, but its files are not on GitHub yet. Check again in a few minutes.`;
    }
    const updateAvailable = state === 'update-available';

    await updateUpdaterSettings({ lastCheckedAt: checkedAt }).catch(() => {});
    const freshSettings = await readUpdaterSettings();

    let releaseUrl = `https://github.com/${repo}/releases`;
    if (typeof release.html_url === 'string') {
      try {
        const parsedHtml = new URL(release.html_url);
        const expectedPrefix = `/${repo.toLowerCase()}/releases/`;
        if (
          parsedHtml.protocol === 'https:' &&
          parsedHtml.hostname.toLowerCase() === 'github.com' &&
          !parsedHtml.username &&
          !parsedHtml.password &&
          (!parsedHtml.port || parsedHtml.port === '443') &&
          parsedHtml.pathname.toLowerCase().startsWith(expectedPrefix)
        ) {
          releaseUrl = parsedHtml.toString();
        }
      } catch {
        // fallback to default releases URL
      }
    }

    const result = {
      ok: true,
      currentVersion,
      repo,
      installMode,
      autoCheckUpdates: freshSettings.autoCheckUpdates,
      lastCheckedAt: checkedAt,
      state,
      updateAvailable,
      latestVersion: parsedLatest.raw,
      releaseName: typeof release.name === 'string' && release.name.trim() ? release.name.trim() : `v${parsedLatest.raw}`,
      releaseUrl,
      publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
      releaseNotes: truncateNotes(release.body),
      canAutoInstall: updateAvailable && installMode !== 'source' && installMode !== 'scoop',
      hasChecksums: Boolean(checksumsAsset),
      assetName: chosenAsset?.name || null,
      assetSize: chosenAsset?.size || 0,
      _assets: { chosenAsset, checksumsAsset },
      installState,
      message,
    };

    cachedCheck = result;
    cachedAt = Date.now();
    return result;
  } catch (err) {
    const freshSettings = await readUpdaterSettings();
    return {
      ok: true,
      currentVersion,
      repo,
      installMode,
      autoCheckUpdates: freshSettings.autoCheckUpdates,
      lastCheckedAt: freshSettings.lastCheckedAt,
      state: 'offline',
      updateAvailable: false,
      latestVersion: null,
      releaseName: null,
      releaseUrl: `https://github.com/${repo}/releases`,
      publishedAt: null,
      releaseNotes: '',
      canAutoInstall: false,
      hasChecksums: false,
      assetName: null,
      assetSize: 0,
      installState,
      message:
        err?.name === 'AbortError'
          ? 'Update check timed out. Check your internet connection.'
          : 'Could not reach GitHub Releases (offline or blocked).',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkForUpdates(options = {}) {
  const result = await performUpdateCheck(options);
  return sanitizePublicStatus(result);
}

function sanitizePublicStatus(result) {
  if (!result) return result;
  const { _assets, ...publicFields } = result;
  return { ...publicFields, installState };
}

export async function getUpdaterStatus() {
  const status = await checkForUpdates({ force: false });
  return sanitizePublicStatus(status);
}

function createInactivityAbort(timeoutMs) {
  const controller = new AbortController();
  let timer = null;
  const reset = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(
      () =>
        controller.abort(
          new Error(
            `The download stopped for ${Math.round(timeoutMs / 1000)} seconds. Check your internet connection, then try again.`
          )
        ),
      timeoutMs
    );
  };
  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  reset();
  return { signal: controller.signal, reset, cancel };
}

async function fetchWithTrustedRedirects(url, headers, timeoutMs, repo, abortCtrl = null) {
  let currentUrl = url;
  const localAbort = abortCtrl ? null : createInactivityAbort(timeoutMs);
  const activeAbort = abortCtrl || localAbort;

  try {
    for (let hops = 0; hops < 5; hops++) {
      if (!isTrustedReleaseAssetUrl(currentUrl, repo, { allowCdn: hops > 0 })) {
        let host = currentUrl;
        try {
          host = new URL(currentUrl).hostname;
        } catch {
          // keep raw string
        }
        throw new Error(`Blocked untrusted download URL: ${host}`);
      }
      activeAbort.reset();
      const res = await fetch(currentUrl, {
        headers,
        redirect: 'manual',
        signal: activeAbort.signal,
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get('location');
        if (hasUnsafeRawLocation(location)) {
          throw new Error('Blocked redirect URL containing unsafe characters or path traversal.');
        }
        const nextUrl = new URL(location, currentUrl).toString();
        if (!isTrustedReleaseAssetUrl(nextUrl, repo, { allowCdn: true })) {
          let host = nextUrl;
          try {
            host = new URL(nextUrl).hostname;
          } catch {
            // keep raw string
          }
          throw new Error(`Blocked untrusted redirect URL: ${host}`);
        }
        currentUrl = nextUrl;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`GitHub did not hand over the download (error ${res.status}). Try again later.`);
      }
      return res;
    }
    throw new Error('Too many redirects while downloading update.');
  } finally {
    localAbort?.cancel();
  }
}

async function readBoundedText(res, maxBytes, abortCtrl) {
  const contentLength = Number(res.headers.get('content-length')) || 0;
  if (contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Manifest exceeds maximum allowed size (${Math.round(maxBytes / 1024)} KB).`);
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`Manifest exceeds maximum allowed size (${Math.round(maxBytes / 1024)} KB).`);
    }
    return text;
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      abortCtrl?.reset();
      total += value.byteLength;
      if (total > maxBytes) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`Manifest exceeded ${Math.round(maxBytes / 1024)} KB safety cap.`);
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch (err) {
    await res.body?.cancel().catch(() => {});
    throw err;
  }
}

async function downloadAndHashFile(url, destPath, expectedTotalBytes, userAgent, repo) {
  const abortCtrl = createInactivityAbort(DOWNLOAD_TIMEOUT_MS);
  let res;
  try {
    res = await fetchWithTrustedRedirects(
      url,
      { 'User-Agent': userAgent, Accept: 'application/octet-stream' },
      DOWNLOAD_TIMEOUT_MS,
      repo,
      abortCtrl
    );
    const contentLength = Number(res.headers.get('content-length')) || expectedTotalBytes || 0;
    if (contentLength > MAX_ASSET_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new Error('Update package exceeds maximum allowed size (150 MB).');
    }

    installState = {
      ...installState,
      phase: 'downloading',
      totalBytes: contentLength,
      bytesDownloaded: 0,
      progressPct: 0,
      message: 'Downloading the update from GitHub...',
    };

    await fs.mkdir(path.dirname(destPath), { recursive: true });
    // Refuse symlink/reparse targets and remove any prior regular file before O_EXCL create
    try {
      const existingStat = await fs.lstat(destPath);
      if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
        throw new Error('Refusing to write update package to non-regular or symlink path.');
      }
      await fs.unlink(destPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    const fh = await fs.open(destPath, fsSync.constants.O_WRONLY | fsSync.constants.O_CREAT | fsSync.constants.O_EXCL, 0o600);
    const hash = crypto.createHash('sha256');
    let downloaded = 0;

    try {
      const reader = res.body?.getReader();
      if (!reader) throw new Error('Response body stream unavailable.');
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        abortCtrl.reset();
        downloaded += value.byteLength;
        if (downloaded > MAX_ASSET_BYTES) {
          throw new Error('Update download exceeded 150 MB safety cap.');
        }
        hash.update(value);
        await fh.write(value);
        installState = {
          ...installState,
          bytesDownloaded: downloaded,
          totalBytes: contentLength || downloaded,
          progressPct: contentLength > 0 ? Math.min(99, Math.round((downloaded / contentLength) * 100)) : 50,
        };
      }
    } catch (err) {
      await res.body?.cancel().catch(() => {});
      await fh.close().catch(() => {});
      await fs.unlink(destPath).catch(() => {});
      throw err;
    }

    await fh.close();
    return hash.digest('hex').toLowerCase();
  } finally {
    abortCtrl.cancel();
  }
}

async function getProcessStartTicks(pid) {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await runPowerShell(
        `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { Write-Output $p.StartTime.ToUniversalTime().Ticks }`,
        { timeoutMs: 5_000 }
      );
      const val = res.ok ? res.stdout.trim() : '';
      if (/^\d+$/.test(val)) return val;
    } catch {
      // retry once on transient timeout
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 150));
  }
  return '';
}

function resolveAppProfileDirForUpdater(mode) {
  const envDir =
    typeof process.env.RIGPULSE_APP_PROFILE_DIR === 'string'
      ? process.env.RIGPULSE_APP_PROFILE_DIR.trim()
      : '';
  if (
    envDir &&
    /^[A-Za-z]:\\/.test(envDir) &&
    !/[\x00-\x1f\r\n"]/.test(envDir) &&
    path.win32.basename(envDir).toLowerCase() === 'app-profile'
  ) {
    return envDir;
  }
  if (mode === 'portable') {
    return path.join(getDataDir(), 'app-profile');
  }
  const localApp =
    typeof process.env.LOCALAPPDATA === 'string' ? process.env.LOCALAPPDATA.trim() : '';
  if (localApp && /^[A-Za-z]:\\/.test(localApp) && !/[\x00-\x1f\r\n"]/.test(localApp)) {
    return path.join(localApp, 'DGC_RigPulse', 'app-profile');
  }
  return '';
}

/**
 * The script that installs the update once this server has closed. Whatever happens, it then opens the
 * app again, and it leaves a note for the app if the update was not installed.
 */
export function buildUpdateHelperScript({
  mode,
  artifactPath,
  expectedHash,
  stagingRoot,
  appDir,
  serverPid,
  serverExecPath = process.execPath,
  serverStartTicks = '',
  appProfileDir = '',
  authenticodePolicy = null,
  releasesUrl = `https://github.com/${getUpdateRepo()}/releases`,
}) {
  const safeArtifact = escapePsSingleQuoted(artifactPath);
  const safeAppDir = escapePsSingleQuoted(appDir);
  const safeStagingRoot = escapePsSingleQuoted(stagingRoot);
  const safeExpectedHash = escapePsSingleQuoted(String(expectedHash || '').toLowerCase());
  const safeServerExecPath = escapePsSingleQuoted(String(serverExecPath || ''));
  const safeServerStartTicks = escapePsSingleQuoted(serverStartTicks);
  const safeAppProfileDir = escapePsSingleQuoted(String(appProfileDir || ''));
  const safeReleasesUrl = escapePsSingleQuoted(releasesUrl);
  const requireSigned = Boolean(authenticodePolicy?.requireSigned);
  const expectedThumbprint = escapePsSingleQuoted(String(authenticodePolicy?.expectedThumbprint || ''));
  const allowedSignerList = Array.from(authenticodePolicy?.allowedSigners || getAllowedAuthenticodeSigners())
    .map((s) => `'${escapePsSingleQuoted(String(s))}'`)
    .join(', ');

  const authenticodePsHelper = `
$requireSigned = $${requireSigned ? 'true' : 'false'}
$expectedThumbprint = '${expectedThumbprint}'
$allowedSigners = @(${allowedSignerList})
function Test-TrustedSubjectName([string]$subject, [string[]]$trusted) {
  if ([string]::IsNullOrWhiteSpace($subject) -or $subject -match '[\\r\\n]') { return $false }
  $segments = New-Object System.Collections.Generic.List[string]
  $sb = New-Object System.Text.StringBuilder
  $inQuotes = $false
  for ($i = 0; $i -lt $subject.Length; $i++) {
    $ch = $subject[$i]
    if ($inQuotes) {
      if ($ch -eq '\\' -and ($i + 1) -lt $subject.Length) {
        [void]$sb.Append($ch); [void]$sb.Append($subject[$i + 1]); $i++; continue
      }
      if ($ch -eq '"') {
        if (($i + 1) -lt $subject.Length -and $subject[$i + 1] -eq '"') {
          [void]$sb.Append('""'); $i++; continue
        }
        $inQuotes = $false
      }
      [void]$sb.Append($ch)
    } else {
      if ($ch -eq '\\' -and ($i + 1) -lt $subject.Length) {
        [void]$sb.Append($ch); [void]$sb.Append($subject[$i + 1]); $i++; continue
      }
      if ($ch -eq '"') { $inQuotes = $true; [void]$sb.Append($ch); continue }
      if ($ch -eq ',') { $segments.Add($sb.ToString()); [void]$sb.Clear(); continue }
      [void]$sb.Append($ch)
    }
  }
  if ($inQuotes) { return $false }
  $segments.Add($sb.ToString())
  $cnValues = New-Object System.Collections.Generic.HashSet[string] ([System.StringComparer]::Ordinal)
  $orgValues = New-Object System.Collections.Generic.HashSet[string] ([System.StringComparer]::Ordinal)
  foreach ($seg in $segments) {
    $eqIdx = $seg.IndexOf('=')
    if ($eqIdx -le 0) { continue }
    $key = $seg.Substring(0, $eqIdx).Trim().ToUpperInvariant()
    if ($key -ne 'CN' -and $key -ne 'O' -and $key -ne 'OID.2.5.4.3' -and $key -ne 'OID.2.5.4.10') { continue }
    $rawVal = $seg.Substring($eqIdx + 1).Trim()
    $val = $rawVal
    if ($rawVal.Length -ge 2 -and $rawVal.StartsWith('"') -and $rawVal.EndsWith('"')) {
      $inner = $rawVal.Substring(1, $rawVal.Length - 2)
      $uv = New-Object System.Text.StringBuilder
      for ($j = 0; $j -lt $inner.Length; $j++) {
        $vc = $inner[$j]
        if ($vc -eq '\\' -and ($j + 1) -lt $inner.Length) {
          [void]$uv.Append($inner[$j + 1]); $j++
        } elseif ($vc -eq '"' -and ($j + 1) -lt $inner.Length -and $inner[$j + 1] -eq '"') {
          [void]$uv.Append('"'); $j++
        } else {
          [void]$uv.Append($vc)
        }
      }
      $val = $uv.ToString().Trim()
    } else {
      $val = [System.Text.RegularExpressions.Regex]::Replace($rawVal, '\\\\(.)', '$1').Trim()
    }
    if ([string]::IsNullOrEmpty($val)) { continue }
    if ($key -eq 'CN' -or $key -eq 'OID.2.5.4.3') { [void]$cnValues.Add($val) }
    else { [void]$orgValues.Add($val) }
  }
  if ($cnValues.Count -gt 1 -or $orgValues.Count -gt 1) { return $false }
  foreach ($v in $orgValues) { if ($trusted -ccontains $v) { return $true } }
  foreach ($v in $cnValues) { if ($trusted -ccontains $v) { return $true } }
  return $false
}
function Assert-BinaryAuthenticode([string]$filePath, [bool]$mustBeSigned, [string]$pinnedThumbprint, [string[]]$trustedNames) {
  $sig = Get-AuthenticodeSignature -LiteralPath $filePath
  $st = [string]$sig.Status
  if ($st -ne 'Valid' -and $st -ne 'NotSigned') {
    throw "Authenticode signature verification failed for $(Split-Path -Leaf $filePath): $st"
  }
  if ($st -eq 'NotSigned') {
    if ($mustBeSigned) {
      throw "Signature downgrade blocked: $(Split-Path -Leaf $filePath) is unsigned."
    }
    return
  }
  $thumb = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Thumbprint } else { '' }
  $subj = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { '' }
  if ($pinnedThumbprint -and ($thumb -ine $pinnedThumbprint)) {
    throw "Authenticode certificate thumbprint mismatch for $(Split-Path -Leaf $filePath)."
  }
  if ($trustedNames.Count -gt 0 -and -not (Test-TrustedSubjectName $subj $trustedNames)) {
    throw "Untrusted Authenticode publisher for $(Split-Path -Leaf $filePath): $subj"
  }
}
`;

  const pidWaitSnippet = `
$targetPath = '${safeServerExecPath}'
$targetStartTicks = '${safeServerStartTicks}'
$expectedServerScript = Join-Path $appDir 'server\\index.mjs'
function Test-IsTargetServerProcess($proc, [bool]$forForceStop) {
  if (-not $proc) { return $false }
  if (-not $targetPath) { return $false }
  try {
    if ($proc.ProcessName -ine 'node') { return $false }
    $procPath = $null
    try { $procPath = $proc.Path } catch { $procPath = $null }
    if (-not $procPath -or ($procPath -ine $targetPath)) { return $false }
    if ($targetStartTicks) {
      $procTicks = $proc.StartTime.ToUniversalTime().Ticks.ToString()
      if ($procTicks -ne $targetStartTicks) { return $false }
      return $true
    }
    if (-not $forForceStop) { return $true }
    # Fallback when StartTime ticks could not be captured: confirm the process command line runs this install's server\\index.mjs
    $cim = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $proc.Id) -ErrorAction SilentlyContinue
    if ($cim -and $cim.CommandLine -and ($cim.CommandLine.IndexOf($expectedServerScript, [StringComparison]::OrdinalIgnoreCase) -ge 0)) {
      return $true
    }
    return $false
  } catch {
    return $false
  }
}

for ($i = 0; $i -lt 50; $i++) {
  $p = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
  if (-not (Test-IsTargetServerProcess $p $false)) { break }
  Start-Sleep -Milliseconds 400
}
$lingering = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
if (Test-IsTargetServerProcess $lingering $true) {
  try {
    $children = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $lingering.Id) -ErrorAction SilentlyContinue)
    foreach ($c in $children) {
      Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue
    }
  } catch {}
  Stop-Process -InputObject $lingering -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 600
}
`;

  const closeAppWindowsSnippet = `
$appProfileDir = '${safeAppProfileDir}'
function Close-RigPulseAppWindows {
  try {
    $expectedProfile = $null
    if ($appProfileDir) {
      try { $expectedProfile = [IO.Path]::GetFullPath($appProfileDir).TrimEnd('\\', '/') } catch { $expectedProfile = $appProfileDir.TrimEnd('\\', '/') }
    }
    $browsers = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe'" -ErrorAction SilentlyContinue)
    if ($browsers.Count -eq 0) { return }

    $matched = @()
    foreach ($b in $browsers) {
      $cmd = [string]$b.CommandLine
      if ([string]::IsNullOrWhiteSpace($cmd)) { continue }
      if ($cmd -match '(?i)(?:^|\\s)--type=') { continue }
      $isMatch = $false
      if ($expectedProfile) {
        $m = [regex]::Matches($cmd, '(?i)(?:^|\\s)--user-data-dir=(?:"([^"]+)"|([^\\s"]+))')
        foreach ($hit in $m) {
          $rawDir = if ($hit.Groups[1].Success) { $hit.Groups[1].Value } else { $hit.Groups[2].Value }
          if (-not [string]::IsNullOrWhiteSpace($rawDir)) {
            $normDir = $rawDir.TrimEnd('\\', '/')
            try { $normDir = [IO.Path]::GetFullPath($rawDir).TrimEnd('\\', '/') } catch {}
            if ([StringComparer]::OrdinalIgnoreCase.Equals($normDir, $expectedProfile)) {
              $isMatch = $true
              break
            }
          }
        }
      } elseif ('${escapePsSingleQuoted(mode)}' -eq 'installed') {
        if (($cmd -match '(?i)--app=\\"?http://127\\.0\\.0\\.1:') -and ($cmd -match '(?i)\\\\DGC_RigPulse\\\\app-profile(?:[\\\\/"]|\\s|$)')) {
          $isMatch = $true
        }
      }
      if ($isMatch) {
        $matched += [PSCustomObject]@{
          Pid = [int]$b.ProcessId
          IsAppMode = ($cmd -match '(?i)--app=\\"?http://127\\.0\\.0\\.1:')
        }
      }
    }
    if ($matched.Count -eq 0) { return }

    $win32Loaded = $false
    try {
      Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class RigPulseWinClose {
  private const uint WM_CLOSE = 0x0010;
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  public static int[] CloseMatchingWindows(int[] pids) {
    var target = new HashSet<int>(pids);
    var closed = new HashSet<int>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      uint wp; GetWindowThreadProcessId(hWnd, out wp);
      if (!target.Contains((int)wp)) return true;
      var sb = new StringBuilder(512);
      int n = GetWindowTextW(hWnd, sb, sb.Capacity);
      string title = n > 0 ? sb.ToString() : "";
      if (title.IndexOf("RigPulse", StringComparison.OrdinalIgnoreCase) >= 0 ||
          title.IndexOf("127.0.0.1", StringComparison.OrdinalIgnoreCase) >= 0 ||
          title.IndexOf("localhost", StringComparison.OrdinalIgnoreCase) >= 0) {
        PostMessageW(hWnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        closed.Add((int)wp);
      }
      return true;
    }, IntPtr.Zero);
    var arr = new int[closed.Count];
    closed.CopyTo(arr);
    return arr;
  }
  public static bool HasAnyVisibleWindow(int pid) {
    bool found = false;
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      uint wp; GetWindowThreadProcessId(hWnd, out wp);
      if ((int)wp == pid) { found = true; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@ -ErrorAction Stop
      $win32Loaded = $true
    } catch {}

    $targetPids = [int[]]@($matched | ForEach-Object { $_.Pid })
    $closedPids = @()
    if ($win32Loaded) {
      $closedPids = @([RigPulseWinClose]::CloseMatchingWindows($targetPids))
    } else {
      foreach ($m in $matched) {
        $gp = Get-Process -Id $m.Pid -ErrorAction SilentlyContinue
        if ($gp -and ($gp.MainWindowTitle -match 'RigPulse|127\\.0\\.0\\.1|localhost')) {
          [void]$gp.CloseMainWindow()
          $closedPids += $m.Pid
        }
      }
    }
    if ($closedPids.Count -eq 0) { return }

    # Wait up to 4 seconds for Chromium to close cleanly and release app-profile SingletonLock
    for ($w = 0; $w -lt 26; $w++) {
      $stillOpen = @($closedPids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
      if ($stillOpen.Count -eq 0) { return }
      Start-Sleep -Milliseconds 150
    }

    # Only force-close a dedicated --app RigPulse browser process if it has no remaining visible windows (e.g., hung shutdown)
    foreach ($m in $matched) {
      if ($closedPids -notcontains $m.Pid -or -not $m.IsAppMode) { continue }
      $stillProc = Get-Process -Id $m.Pid -ErrorAction SilentlyContinue
      if (-not $stillProc) { continue }
      if ($win32Loaded -and [RigPulseWinClose]::HasAnyVisibleWindow($m.Pid)) { continue }
      Stop-Process -Id $m.Pid -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 300
  } catch {}
}
`;

  const startSnippet = `
$ErrorActionPreference = 'Stop'
$targetPid = ${Number(serverPid)}
$expectedHash = '${safeExpectedHash}'
$appDir = '${safeAppDir}'
$stagingRoot = '${safeStagingRoot}'
$launcher = Join-Path $appDir 'DGC_RigPulse.exe'
# The app closes once this file exists, and can tell from the open file that this is still running
$lockPath = Join-Path $stagingRoot '${UPDATE_LOCK_FILE}'
$lock = [IO.File]::Open($lockPath, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
$step = 'check'
$exitCode = $null
function Save-UpdateProblem([string]$detail) {
  try {
    $json = [PSCustomObject]@{ step = $step; exitCode = $exitCode; detail = $detail } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText((Join-Path $stagingRoot '${UPDATE_PROBLEM_FILE}'), $json)
  } catch {
    # The app still says that the update was not installed, only without the reason
  }
}
`;

  const reopenSnippet = `
$lock.Dispose()
Remove-Item -LiteralPath $lockPath, $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
$reopened = $false
try {
  $missing = @('DGC_RigPulse.exe', 'dist\\index.html', 'server\\index.mjs', 'runtime\\node.exe') |
    Where-Object { -not (Test-Path -LiteralPath (Join-Path $appDir $_)) }
  if (-not $missing) {
    # Start-Process can't work in a folder that has square brackets in its name
    $start = New-Object Diagnostics.ProcessStartInfo $launcher
    $start.WorkingDirectory = $appDir
    [void][Diagnostics.Process]::Start($start)
    $reopened = $true
  }
} catch {}
if (-not $reopened) {
  $text = "DGC_RigPulse could not be opened again after its update. Try to open it yourself. If that does not work, download it again from:\`n\`n" + '${safeReleasesUrl}'
  [void](New-Object -ComObject WScript.Shell).Popup($text, 0, 'DGC_RigPulse', 4096 + 48)
}
`;

  if (mode === 'installed') {
    return `
${startSnippet}
$installer = '${safeArtifact}'
${pidWaitSnippet}
${closeAppWindowsSnippet}
${authenticodePsHelper}
try {
  Close-RigPulseAppWindows
  # Re-verify SHA-256 and Authenticode right before elevated execution to eliminate download-to-run TOCTOU
  $actualHash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
  if (-not $expectedHash -or $actualHash -ne $expectedHash) {
    Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
    throw "Update installer SHA-256 verification failed right before launch."
  }
  Assert-BinaryAuthenticode $installer $requireSigned $expectedThumbprint $allowedSigners

  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $dirWritable = $false
  try {
    $probe = Join-Path $appDir ('.write-test-' + [Guid]::NewGuid().ToString('N'))
    [IO.File]::WriteAllText($probe, '')
    Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
    $dirWritable = $true
  } catch {
    $dirWritable = $false
  }

  $startParams = @{
    FilePath = $installer
    # Without its Cancel button, because the installer would not put the replaced files back
    ArgumentList = @('/SP-', '/SILENT', '/NOCANCEL', '/NORESTART', '/CLOSEAPPLICATIONS', '/FORCECLOSEAPPLICATIONS')
    PassThru = $true
    Wait = $true
  }
  if (-not $isAdmin -and -not $dirWritable) {
    $startParams['Verb'] = 'RunAs'
  }

  $step = 'start'
  $proc = Start-Process @startParams
  $step = 'install'
  $exitCode = $proc.ExitCode
  if ($exitCode -ne 0) {
    throw "The installer ended with exit code $exitCode."
  }
} catch {
  Save-UpdateProblem $_.Exception.Message
} finally {
  if (Test-Path -LiteralPath $installer) {
    Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
  }
}
${reopenSnippet}
`;
  }

  // Portable mode: replace app payload atomically while strictly preserving portable.txt and .\data
  return `
${startSnippet}
$zipFile = '${safeArtifact}'
$stamp = [DateTime]::UtcNow.ToString('yyyyMMddHHmmss')
$stageDir = Join-Path $stagingRoot ('dgc-rigpulse-stage-' + [Guid]::NewGuid().ToString('N'))
$backupDir = Join-Path $appDir ('.update-backup-' + $stamp + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 6))
${pidWaitSnippet}
${closeAppWindowsSnippet}
${authenticodePsHelper}
function Invoke-WithRetry([scriptblock]$Action, [int]$Attempts = 8, [int]$DelayMs = 400) {
  for ($try = 1; $try -le $Attempts; $try++) {
    try {
      & $Action
      return
    } catch {
      if ($try -ge $Attempts) { throw }
      Start-Sleep -Milliseconds $DelayMs
    }
  }
}
$movedItems = @()
$createdItems = @()
$updateSucceeded = $false
try {
  Close-RigPulseAppWindows
  # Open archive once with FileShare::Read, hash that handle, rewind, and extract from the same stream (zero TOCTOU)
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
  $stageFull = ([IO.Path]::GetFullPath($stageDir)).TrimEnd('\\') + '\\'
  [int64]$maxUncompressedBytes = 419430400
  [int64]$totalUncompressed = 0
  $buffer = New-Object byte[] 65536
  $zipStream = [IO.File]::Open($zipFile, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  $archive = $null
  try {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
      $hashBytes = $sha.ComputeHash($zipStream)
      $actualHash = ([BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
    } finally {
      $sha.Dispose()
    }
    if (-not $expectedHash -or $actualHash -ne $expectedHash) {
      throw "Portable update archive SHA-256 verification failed right before extraction."
    }
    $step = 'unpack'
    $zipStream.Position = 0
    $archive = New-Object System.IO.Compression.ZipArchive($zipStream, [System.IO.Compression.ZipArchiveMode]::Read, $false)
    foreach ($entry in $archive.Entries) {
      $rawName = $entry.FullName
      if ([string]::IsNullOrEmpty($rawName)) {
        throw "Unsafe empty archive entry name."
      }
      $rel = $rawName -replace '/', '\\'
      if ($rel.Contains([char]0) -or $rel.Contains(':') -or [IO.Path]::IsPathRooted($rel) -or $rel.Contains('..')) {
        throw "Unsafe archive entry path: $rawName"
      }
      $unixType = ($entry.ExternalAttributes -shr 16) -band 0xF000
      if ($unixType -eq 0xA000 -or (($entry.ExternalAttributes -band 0x0400) -ne 0)) {
        throw "Refusing symbolic link or reparse entry in archive: $rawName"
      }
      $destEntry = [IO.Path]::GetFullPath((Join-Path $stageDir $rel))
      if (-not $destEntry.StartsWith($stageFull, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Archive entry escapes staging directory: $rawName"
      }
      if ($rawName.EndsWith('/') -or $rawName.EndsWith('\\')) {
        New-Item -ItemType Directory -Path $destEntry -Force | Out-Null
        continue
      }
      $parentDir = [IO.Path]::GetDirectoryName($destEntry)
      if ($parentDir) {
        if (-not ($parentDir.TrimEnd('\\') + '\\').StartsWith($stageFull, [StringComparison]::OrdinalIgnoreCase)) {
          throw "Archive entry parent escapes staging directory: $rawName"
        }
        New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
      }
      $inStream = $null
      $outStream = $null
      try {
        $inStream = $entry.Open()
        $outStream = [IO.File]::Open($destEntry, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        while (($read = $inStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
          $totalUncompressed += [int64]$read
          if ($totalUncompressed -gt $maxUncompressedBytes) {
            throw "Portable update archive exceeds maximum uncompressed size cap (400 MB)."
          }
          $outStream.Write($buffer, 0, $read)
        }
      } finally {
        if ($null -ne $outStream) { $outStream.Dispose() }
        if ($null -ne $inStream) { $inStream.Dispose() }
      }
    }
  } finally {
    if ($null -ne $archive) { $archive.Dispose() }
    if ($null -ne $zipStream) { $zipStream.Dispose() }
  }

  $step = 'check'
  foreach ($reqRel in @('dist\\index.html', 'server\\index.mjs', 'runtime\\node.exe')) {
    if (-not (Test-Path -LiteralPath (Join-Path $stageDir $reqRel))) {
      throw "Invalid portable update archive: missing $reqRel"
    }
  }

  $stagedLauncher = Join-Path $stageDir 'DGC_RigPulse.exe'
  if (Test-Path -LiteralPath $stagedLauncher) {
    Assert-BinaryAuthenticode $stagedLauncher $requireSigned '' $allowedSigners
  } elseif ($requireSigned) {
    throw "Invalid portable update archive: missing DGC_RigPulse.exe required for Authenticode verification."
  }
  $stagedNode = Join-Path $stageDir 'runtime\\node.exe'
  $nodeSig = Get-AuthenticodeSignature -LiteralPath $stagedNode
  if ([string]$nodeSig.Status -notin @('Valid', 'NotSigned')) {
    throw "Bundled runtime\\node.exe Authenticode verification failed: $($nodeSig.Status)"
  }

  $step = 'copy'
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

  foreach ($dirName in @('dist', 'server', 'runtime')) {
    $src = Join-Path $stageDir $dirName
    $dst = Join-Path $appDir $dirName
    $bak = Join-Path $backupDir $dirName
    if (Test-Path -LiteralPath $src) {
      if (Test-Path -LiteralPath $dst) {
        Invoke-WithRetry { Move-Item -LiteralPath $dst -Destination $bak -Force }
        $movedItems += $dirName
      } else {
        $createdItems += $dirName
      }
      Invoke-WithRetry {
        if (Test-Path -LiteralPath $dst) {
          Remove-Item -LiteralPath $dst -Recurse -Force
        }
        Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
      }
    }
  }

  foreach ($fileName in @('DGC_RigPulse.exe', 'package.json', 'LICENSE', 'README.md', 'SECURITY.md')) {
    $srcFile = Join-Path $stageDir $fileName
    $dstFile = Join-Path $appDir $fileName
    $bakFile = Join-Path $backupDir $fileName
    if (Test-Path -LiteralPath $srcFile) {
      if (Test-Path -LiteralPath $dstFile) {
        Invoke-WithRetry { Move-Item -LiteralPath $dstFile -Destination $bakFile -Force }
        $movedItems += $fileName
      } else {
        $createdItems += $fileName
      }
      Invoke-WithRetry { Copy-Item -LiteralPath $srcFile -Destination $dstFile -Force }
    }
  }

  $legacyExe = Join-Path $appDir 'RigPulse.exe'
  if ((Test-Path -LiteralPath $launcher) -and (Test-Path -LiteralPath $legacyExe)) {
    Remove-Item -LiteralPath $legacyExe -Force -ErrorAction SilentlyContinue
  }

  foreach ($reqRel in @('dist\\index.html', 'server\\index.mjs', 'runtime\\node.exe')) {
    $srcReq = Join-Path $stageDir $reqRel
    $dstReq = Join-Path $appDir $reqRel
    if ((Test-Path -LiteralPath $srcReq) -and -not (Test-Path -LiteralPath $dstReq)) {
      throw "Portable update copy verification failed: missing $reqRel after copy."
    }
  }

  $updateSucceeded = $true
} catch {
  $detail = $_.Exception.Message
  foreach ($newItem in $createdItems) {
    $dstNew = Join-Path $appDir $newItem
    if (Test-Path -LiteralPath $dstNew) {
      Remove-Item -LiteralPath $dstNew -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
  $unrestored = @()
  foreach ($itemName in $movedItems) {
    $dstItem = Join-Path $appDir $itemName
    $bakItem = Join-Path $backupDir $itemName
    if (Test-Path -LiteralPath $bakItem) {
      if (Test-Path -LiteralPath $dstItem) {
        for ($r = 0; $r -lt 4; $r++) {
          Remove-Item -LiteralPath $dstItem -Recurse -Force -ErrorAction SilentlyContinue
          if (-not (Test-Path -LiteralPath $dstItem)) { break }
          Start-Sleep -Milliseconds 250
        }
      }
      # Never Move-Item into an existing directory (would nest backup inside $dstItem as dstItem\\itemName)
      if (-not (Test-Path -LiteralPath $dstItem)) {
        Move-Item -LiteralPath $bakItem -Destination $dstItem -Force -ErrorAction SilentlyContinue
      } else {
        $unrestored += $itemName
      }
    }
  }
  if ($unrestored.Count -gt 0) {
    $detail = "$detail (Backup preserved at $backupDir for locked items: $($unrestored -join ', '))"
  }
  Save-UpdateProblem $detail
} finally {
  if (Test-Path -LiteralPath $stageDir) {
    Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $zipFile) {
    Remove-Item -LiteralPath $zipFile -Force -ErrorAction SilentlyContinue
  }
  if ($updateSucceeded) {
    if (Test-Path -LiteralPath $backupDir) {
      Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  } else {
    if ((Test-Path -LiteralPath $backupDir) -and (@(Get-ChildItem -LiteralPath $backupDir -Force -ErrorAction SilentlyContinue).Count -eq 0)) {
      Remove-Item -LiteralPath $backupDir -Force -ErrorAction SilentlyContinue
    }
  }
}
${reopenSnippet}
`;
}

async function spawnWindowsUpdateHelper(options) {
  const { stagingRoot, serverPid, serverStartTicks: providedStartTicks } = options;
  const scriptPath = path.join(
    stagingRoot,
    `dgc-rigpulse-update-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.ps1`
  );
  const serverStartTicks =
    typeof providedStartTicks === 'string' && /^\d+$/.test(providedStartTicks)
      ? providedStartTicks
      : await getProcessStartTicks(Number(serverPid));
  const script = buildUpdateHelperScript({ ...options, serverStartTicks });
  await fs.writeFile(scriptPath, '\uFEFF' + script, { encoding: 'utf8', flag: 'wx' });
  try {
    await startUpdateHelper(scriptPath, stagingRoot);
  } catch (err) {
    if (!fsSync.existsSync(path.join(stagingRoot, UPDATE_LOCK_FILE))) {
      await fs.unlink(scriptPath).catch(() => {});
    }
    throw err;
  }
}

/**
 * Starts the update helper and resolves once it is really at work. Windows can refuse to run it, and
 * then the app must not close, because nothing would open it again.
 *
 * A PowerShell in between starts it, so that it is still there after this server has closed: Node takes
 * its own child processes along. The `detached` option of Node does not help, because PowerShell then
 * ends at once without running anything (https://github.com/nodejs/node/issues/51018).
 */
async function startUpdateHelper(scriptPath, stagingRoot) {
  const lockPath = path.join(stagingRoot, UPDATE_LOCK_FILE);
  await fs.rm(lockPath, { force: true });
  await fs.rm(path.join(stagingRoot, UPDATE_PROBLEM_FILE), { force: true });

  const helperArgs = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${scriptPath}"`;
  const started = await runPowerShell(
    `
    $ErrorActionPreference = 'Stop'
    $helper = New-Object Diagnostics.ProcessStartInfo '${escapePsSingleQuoted(PS_EXE)}', '${escapePsSingleQuoted(helperArgs)}'
    $helper.WorkingDirectory = '${escapePsSingleQuoted(stagingRoot)}'
    $helper.WindowStyle = 'Hidden'
    [Diagnostics.Process]::Start($helper).Id
    `,
    { timeoutMs: HELPER_START_TIMEOUT_MS }
  );
  const helperPid = Number.parseInt(started.stdout, 10);
  const hasValidPid = started.ok && Number.isInteger(helperPid) && helperPid > 0;
  if (hasValidPid) {
    const giveUpAt = Date.now() + HELPER_START_TIMEOUT_MS;
    while (isProcessRunning(helperPid) && Date.now() < giveUpAt) {
      if (fsSync.existsSync(lockPath)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (fsSync.existsSync(lockPath)) return;
    if (isProcessRunning(helperPid)) {
      try {
        process.kill(helperPid);
      } catch {
        // ignore if helper exited just before kill
      }
    }
  } else {
    // PowerShell wrapper may have timed out just after spawning the helper; give the lock a brief window
    const briefWaitUntil = Date.now() + 2000;
    while (Date.now() < briefWaitUntil) {
      if (fsSync.existsSync(lockPath)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(
    'Windows did not start the update, so nothing was changed. A security setting on this PC may block it. You can download the update from GitHub Releases instead.'
  );
}

function isProcessRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function isUpdateHelperLockHeld(updatesDir) {
  const lockPath = path.join(updatesDir, UPDATE_LOCK_FILE);
  if (!fsSync.existsSync(lockPath)) return false;
  try {
    const fh = await fs.open(lockPath, 'r+');
    await fh.close();
    return false;
  } catch (err) {
    return err?.code !== 'ENOENT';
  }
}

async function isAnyUpdateHelperLockHeld() {
  for (const root of [resolveProtectedAdminRoot(), getDataDir()]) {
    if (await isUpdateHelperLockHeld(path.join(root, 'updates'))) {
      return true;
    }
  }
  return false;
}

export async function downloadAndInstallUpdate({ onShutdownRequested, onUpdateStarting } = {}) {
  if (
    installInFlight ||
    installState.phase === 'downloading' ||
    installState.phase === 'verifying' ||
    installState.phase === 'installing'
  ) {
    return { ok: false, error: 'An update is already in progress.', installState };
  }

  const installMode = detectInstallMode();
  if (installMode === 'source') {
    return {
      ok: false,
      error: 'In-app auto-install is disabled for Git source checkouts. Run "git pull; npm.cmd run build:exe" instead.',
    };
  }
  if (installMode === 'scoop') {
    return {
      ok: false,
      error: 'This copy was installed with Scoop. Run "scoop update dgc-rigpulse" in PowerShell to update it cleanly.',
    };
  }

  const job = startJob({ kind: 'update', title: 'Updating DGC_RigPulse', exclusive: true });
  if (!job.ok) return job;

  // Acquire synchronous lock before the first await so concurrent requests cannot race
  installInFlight = true;
  let targetVersion = null;
  let startedDownload = false;
  if (installState.phase === 'error') {
    installState = {
      phase: 'idle',
      targetVersion: null,
      progressPct: 0,
      bytesDownloaded: 0,
      totalBytes: 0,
      message: '',
      error: null,
    };
  }

  try {
    // Reads and clears the files of an earlier update, so they can't be mixed up with this one's
    await getLastUpdateResult();
    if (lastUpdateHelperBusy || (await isAnyUpdateHelperLockHeld())) {
      return {
        ok: false,
        status: 409,
        error: 'A previous DGC_RigPulse update is still finishing. Wait a moment and try again.',
      };
    }
    const isElevated = await checkIsAdminStrict();
    if (installMode === 'installed' && !isElevated) {
      return {
        ok: false,
        error:
          'Updating needs administrator rights. Close RigPulse, open it again and choose Yes when Windows asks, or download the update from GitHub Releases.',
      };
    }

    // Always refresh metadata from GitHub before downloading (never reuse stale cachedCheck)
    const latest = await performUpdateCheck({ force: true });
    if (!latest || latest.state === 'error' || latest.state === 'offline') {
      return {
        ok: false,
        error: latest?.message || 'RigPulse could not find out the newest version on GitHub. Try again later.',
      };
    }
    if (!latest.updateAvailable) {
      return { ok: false, error: latest.message || 'DGC_RigPulse is already up to date.' };
    }

    const { chosenAsset, checksumsAsset } = latest._assets;
    targetVersion = latest.latestVersion;
    startedDownload = true;
    const userAgent = `DGC_RigPulse/${latest.currentVersion}`;
    installState = {
      phase: 'downloading',
      targetVersion: latest.latestVersion,
      progressPct: 0,
      bytesDownloaded: 0,
      totalBytes: chosenAsset.size || 0,
      message: 'Getting the published checksums...',
      error: null,
    };

    // 1. Fetch & parse SHA256SUMS.txt (fail closed if missing/unlisted)
    const sumsAbort = createInactivityAbort(REQUEST_TIMEOUT_MS);
    let sumsText;
    try {
      const sumsRes = await fetchWithTrustedRedirects(
        checksumsAsset.url,
        { 'User-Agent': userAgent, Accept: 'text/plain' },
        REQUEST_TIMEOUT_MS,
        latest.repo,
        sumsAbort
      );
      sumsText = await readBoundedText(sumsRes, MAX_SUMS_BYTES, sumsAbort);
    } finally {
      sumsAbort.cancel();
    }

    const sumsMap = parseSha256Sums(sumsText);
    const expectedHash = sumsMap.get(chosenAsset.name.toLowerCase());
    if (!expectedHash) {
      throw new Error(
        `The published checksums don't include ${chosenAsset.name}, so RigPulse can't check it. Nothing was installed.`
      );
    }

    // 2. Download target artifact & hash simultaneously into an Admin-only ACL directory when elevated
    let updatesDir;
    if (isElevated) {
      updatesDir = await ensureProtectedAdminDir('updates');
    } else {
      const dataDir = getDataDir();
      await assertNotReparsePoint(dataDir);
      updatesDir = path.join(dataDir, 'updates');
      await assertNotReparsePoint(updatesDir);
    }
    const artifactPath = path.join(updatesDir, path.basename(chosenAsset.name));
    const actualHash = await downloadAndHashFile(
      chosenAsset.url,
      artifactPath,
      chosenAsset.size,
      userAgent,
      latest.repo
    );

    // 3. Constant-time SHA-256 verification
    installState = {
      ...installState,
      phase: 'verifying',
      progressPct: 100,
      message: 'Checking the download...',
    };

    const match = crypto.timingSafeEqual(
      Buffer.from(actualHash, 'utf8'),
      Buffer.from(expectedHash, 'utf8')
    );
    if (!match) {
      await fs.unlink(artifactPath).catch(() => {});
      throw new Error(
        'The download does not match its published checksum, so it is damaged or was changed. RigPulse deleted it and installed nothing.'
      );
    }

    // 3b. Authenticode signature verification (prevents tampered certs & signed->unsigned downgrades)
    // Batch current launcher sig, artifact sig (if installed), and server StartTime ticks in one PowerShell spawn
    const envRequireSigned = /^(1|true|yes)$/i.test(
      String(process.env.RIGPULSE_REQUIRE_AUTHENTICODE || '').trim()
    );
    const allowedSigners = getAllowedAuthenticodeSigners();
    const currentLauncherPath = path.join(PROJECT_ROOT, 'DGC_RigPulse.exe');
    const hasCurrentLauncher = fsSync.existsSync(currentLauncherPath);
    const prelaunchPaths = [];
    if (hasCurrentLauncher) prelaunchPaths.push(currentLauncherPath);
    if (installMode === 'installed') prelaunchPaths.push(artifactPath);

    const prelaunch = await inspectUpdatePrelaunch({
      serverPid: process.pid,
      paths: prelaunchPaths,
    });

    let currentLauncherSig = null;
    if (hasCurrentLauncher) {
      currentLauncherSig = prelaunch.signatures[currentLauncherPath];
      const curStatus = String(currentLauncherSig?.status || 'UnknownError').trim();
      if (curStatus !== 'Valid' && curStatus !== 'NotSigned') {
        await fs.unlink(artifactPath).catch(() => {});
        throw new Error(
          `Could not verify Authenticode status of installed DGC_RigPulse.exe (${curStatus}${currentLauncherSig?.statusMessage ? `: ${currentLauncherSig.statusMessage}` : ''}). Refusing update to prevent silent signature downgrade.`
        );
      }
      if (curStatus === 'Valid') {
        const parsedCurrent = parseX500Subject(currentLauncherSig.signerSubject);
        if (parsedCurrent?.org) allowedSigners.add(parsedCurrent.org);
        if (parsedCurrent?.cn) allowedSigners.add(parsedCurrent.cn);
      }
    }

    let authenticodeOutcome = {
      ok: true,
      signed: false,
      status: 'Deferred',
      signer: null,
      thumbprint: null,
      note: 'Portable archive launcher Authenticode verified upon extraction.',
    };
    const mustRequireSigned = envRequireSigned || currentLauncherSig?.status === 'Valid';

    if (installMode === 'installed') {
      const artifactSig = prelaunch.signatures[artifactPath];
      authenticodeOutcome = evaluateAuthenticodePolicy(artifactSig, {
        currentLauncherSig,
        requireSigned: mustRequireSigned,
        allowedSigners,
      });
      if (!authenticodeOutcome.ok) {
        await fs.unlink(artifactPath).catch(() => {});
        throw new Error(authenticodeOutcome.error);
      }
    }

    // 4. Hand over to the detached update helper, which needs this server to close
    installState = {
      ...installState,
      phase: 'installing',
      progressPct: 100,
      message: `Downloaded and checked. Closing DGC_RigPulse to install version ${latest.latestVersion} and opening the updated app...`,
    };

    const pendingPath = path.join(updatesDir, PENDING_UPDATE_FILE);
    let wrotePending = false;
    try {
      if (lastUpdateHelperBusy || (await isUpdateHelperLockHeld(updatesDir))) {
        const busyErr = new Error(
          'A previous DGC_RigPulse update is still finishing. Wait a moment and try again.'
        );
        busyErr.status = 409;
        throw busyErr;
      }
      await assertNotReparsePoint(pendingPath);
      await fs.writeFile(
        pendingPath,
        JSON.stringify({
          appDir: PROJECT_ROOT,
          mode: installMode,
          from: latest.currentVersion,
          to: latest.latestVersion,
          asset: chosenAsset.name,
          sha256: actualHash,
          authenticodeStatus: authenticodeOutcome.status,
          authenticodeSigner: authenticodeOutcome.signer,
          note: authenticodeOutcome.note,
        }),
        { flush: true }
      );
      wrotePending = true;
      await spawnWindowsUpdateHelper({
        mode: installMode,
        artifactPath,
        expectedHash,
        stagingRoot: updatesDir,
        appDir: PROJECT_ROOT,
        serverPid: process.pid,
        serverStartTicks: prelaunch.ticks,
        appProfileDir: resolveAppProfileDirForUpdater(installMode),
        authenticodePolicy: {
          requireSigned: mustRequireSigned || Boolean(authenticodeOutcome.signed),
          expectedThumbprint: authenticodeOutcome.thumbprint || '',
          allowedSigners,
        },
      });
    } catch (spawnErr) {
      await fs.unlink(artifactPath).catch(() => {});
      if (wrotePending && spawnErr?.code !== 'EBUSY' && !(await isUpdateHelperLockHeld(updatesDir))) {
        await fs.unlink(pendingPath).catch(() => {});
      }
      throw spawnErr;
    }

    // 5. Notify connected windows so they can close cleanly, then stop this server for the update helper.
    try {
      onUpdateStarting?.({ version: latest.latestVersion, mode: installMode });
    } catch {
      // ignore SSE notification error
    }
    refuseNewWork();
    stopTelemetryWorker();
    if (typeof onShutdownRequested === 'function') {
      setTimeout(() => onShutdownRequested(), 1200).unref();
    }

    return {
      ok: true,
      version: latest.latestVersion,
      sha256: actualHash,
      installMode,
      installState,
      message: installState.message,
    };
  } catch (err) {
    const errMsg = explainInstallError(err);
    if (startedDownload) {
      installState = {
        phase: 'error',
        targetVersion,
        progressPct: 0,
        bytesDownloaded: 0,
        totalBytes: 0,
        message: null,
        error: errMsg,
      };
    }
    return {
      ok: false,
      ...(Number.isInteger(err?.status) ? { status: err.status } : {}),
      error: errMsg,
      installState,
    };
  } finally {
    installInFlight = false;
    job.finish();
  }
}

/** `fetch` only says "fetch failed" or "terminated" when a connection breaks, and keeps the reason as the cause. */
function explainInstallError(err) {
  if (err?.cause) return 'The download was cut off. Check your internet connection, then try again.';
  return err instanceof Error ? err.message : 'Update installation failed.';
}

let lastUpdateResult = null;
let lastUpdateHelperBusy = false;

/**
 * How the most recent update ended, or null when none was started since the last time this was asked.
 * The first call after a start looks it up and adds it to the history.
 */
export function getLastUpdateResult() {
  if (lastUpdateResult && !lastUpdateHelperBusy) {
    return lastUpdateResult;
  }
  const probe = readLastUpdateResultInternal(PROJECT_ROOT, getAppVersion())
    .then(({ result, helperBusy }) => {
      lastUpdateHelperBusy = helperBusy;
      if (helperBusy && lastUpdateResult === probe) {
        lastUpdateResult = null;
      }
      return result;
    })
    .catch(() => {
      lastUpdateHelperBusy = false;
      return null;
    });
  lastUpdateResult = probe;
  return probe;
}

async function readJsonIfPresent(filePath) {
  await assertNotReparsePoint(filePath);
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** The installer doesn't put replaced files back when it fails or is stopped while it is copying. */
function hasMixedFiles(problem) {
  return problem?.exitCode === 4 || problem?.exitCode === 5;
}

function describeUpdateProblem(problem) {
  const { step, exitCode } = problem ?? {};
  if (step === 'check') return 'The downloaded files could not be verified.';
  if (step === 'unpack') return 'The downloaded files could not be unpacked. The drive may be full.';
  if (step === 'copy') return 'The new files could not be put in place, so the old ones were put back.';
  if (step === 'start') return 'Windows did not start the installer. Security software may have blocked it.';
  // Exit codes of the installer: https://jrsoftware.org/ishelp/topic_setupexitcodes.htm
  if (exitCode === 2) return 'The installer was cancelled.';
  if (hasMixedFiles(problem)) return 'The installer stopped part way, so old and new files may be mixed.';
  if (exitCode === 8) return 'Windows has to restart first. Restart your PC, then update again.';
  if (step === 'install') return `The installer stopped with an error (code ${Number(exitCode)}).`;
  return 'It was cut short, for example because the PC was switched off.';
}

async function readLastUpdateResultInternal(appDir, currentVersion) {
  let helperBusy = false;
  // An elevated update keeps its files in the protected folder, any other one in the data folder
  for (const root of [resolveProtectedAdminRoot(), getDataDir()]) {
    const dir = path.join(root, 'updates');
    const pendingPath = path.join(dir, PENDING_UPDATE_FILE);
    if (!fsSync.existsSync(pendingPath)) continue;
    await assertNotReparsePoint(root);
    await assertNotReparsePoint(dir);

    const pending = await readJsonIfPresent(pendingPath);
    if (!parseSemver(pending?.from) || !parseSemver(pending?.to)) continue;
    // It may belong to another copy of the app on this PC
    if (String(pending.appDir).toLowerCase() !== appDir.toLowerCase()) continue;
    // While the update helper is still at work it holds this file open, so it can't be deleted
    const helperIsDone = await fs.rm(path.join(dir, UPDATE_LOCK_FILE), { force: true }).then(
      () => true,
      () => false
    );
    if (!helperIsDone) {
      helperBusy = true;
      continue;
    }

    const problemPath = path.join(dir, UPDATE_PROBLEM_FILE);
    const problem = await readJsonIfPresent(problemPath);
    const installed = !problem && compareSemver(currentVersion, pending.to) >= 0;
    const message = installed
      ? `DGC_RigPulse was updated from version ${pending.from} to version ${currentVersion}.`
      : `The update to version ${pending.to} did not finish. ${describeUpdateProblem(problem)} ` +
        (hasMixedFiles(problem)
          ? `Download version ${pending.to} from GitHub Releases and install it again.`
          : `You are using version ${currentVersion}.`);
    await appendAuditEntry({
      category: 'updater',
      action: 'app_update',
      target: pending.asset,
      summary: message,
      before: { version: pending.from },
      after: {
        version: currentVersion,
        sha256: pending.sha256,
        authenticodeStatus: pending.authenticodeStatus,
        authenticodeSigner: pending.authenticodeSigner,
      },
      reversible: false,
      status: installed ? 'applied' : 'failed',
      details: installed
        ? `SHA-256 verified against GitHub Releases SHA256SUMS.txt. ${pending.note}`
        : problem?.detail,
    }).catch(() => {});
    await fs.rm(problemPath, { force: true }).catch(() => {});
    await fs.rm(pendingPath, { force: true }).catch(() => {});
    return {
      result: { outcome: installed ? 'installed' : 'failed', version: pending.to, message },
      helperBusy: false,
    };
  }
  return { result: null, helperBusy };
}

export async function readLastUpdateResult(appDir, currentVersion) {
  const { result } = await readLastUpdateResultInternal(appDir, currentVersion);
  return result;
}
