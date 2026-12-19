import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { appendAuditEntry, getDataDir } from './audit-store.mjs';
import { stopTelemetryWorker } from './telemetry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_REPO = 'dg8-cyber/RigPulse';
const CACHE_TTL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ASSET_BYTES = 150 * 1024 * 1024; // 150 MB safety cap

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

let cachedCheck = null;
let cachedAt = 0;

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
    const match = repoUrl.match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/i);
    if (match) repo = match[1];
    return { version, repo };
  } catch {
    return { version: '1.0.0', repo: DEFAULT_REPO };
  }
}

export function getAppVersion() {
  return readPackageMeta().version;
}

export function getUpdateRepo() {
  const override = process.env.RIGPULSE_UPDATE_REPO?.trim();
  if (override && /^[\w.-]+\/[\w.-]+$/.test(override)) {
    return override;
  }
  return readPackageMeta().repo;
}

export function detectInstallMode(rootDir = PROJECT_ROOT) {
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
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    raw: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ''}`,
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  // Release beats prerelease of the same version
  if (pa.prerelease.length === 0 && pb.prerelease.length > 0) return 1;
  if (pa.prerelease.length > 0 && pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const sa = pa.prerelease[i];
    const sb = pb.prerelease[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    const na = /^\d+$/.test(sa) ? Number(sa) : null;
    const nb = /^\d+$/.test(sb) ? Number(sb) : null;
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
    const filename = path.basename(match[2].trim());
    if (filename) map.set(filename.toLowerCase(), hash);
  }
  return map;
}

export function isTrustedReleaseAssetUrl(urlStr, repo) {
  try {
    const parsed = new URL(String(urlStr || ''));
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'github.com') {
      const expectedPrefix = `/${repo.toLowerCase()}/releases/download/`;
      return parsed.pathname.toLowerCase().startsWith(expectedPrefix);
    }
    return ALLOWED_DOWNLOAD_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function selectReleaseAssets(release, repo) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const findAsset = (matcher) => {
    const item = assets.find((a) => typeof a?.name === 'string' && matcher(a.name));
    if (!item || !isTrustedReleaseAssetUrl(item.browser_download_url, repo)) return null;
    return {
      name: item.name,
      url: item.browser_download_url,
      size: Number(item.size) || 0,
    };
  };

  return {
    setupAsset: findAsset((n) => /^RigPulse-v[\w.-]+-win-x64-Setup\.exe$/i.test(n)),
    portableAsset: findAsset((n) => /^RigPulse-v[\w.-]+-win-x64-portable\.zip$/i.test(n)),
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

export async function updateUpdaterSettings(patch = {}) {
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
  await fs.mkdir(dir, { recursive: true });
  const filePath = getSettingsPath();
  const tempPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  await fs.rename(tempPath, filePath);
  return next;
}

function truncateNotes(body) {
  const cleaned = String(body || '').trim();
  if (!cleaned) return '';
  return cleaned.length > 2200 ? `${cleaned.slice(0, 2200)}\n...` : cleaned;
}

export async function checkForUpdates({ force = false, fetchImpl = fetch } = {}) {
  const currentVersion = getAppVersion();
  const repo = getUpdateRepo();
  const installMode = detectInstallMode();
  const settings = await readUpdaterSettings();

  if (!force && !settings.autoCheckUpdates && !cachedCheck) {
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
      message: 'Automatic update checks are disabled. Click "Check Now" to check manually.',
    };
  }

  if (!force && cachedCheck && Date.now() - cachedAt < CACHE_TTL_MS) {
    return sanitizePublicStatus({
      ...cachedCheck,
      autoCheckUpdates: settings.autoCheckUpdates,
    });
  }

  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetchImpl(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `RigPulse/${currentVersion}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: controller.signal,
    });

    const checkedAt = new Date().toISOString();

    if (res.status === 404) {
      await updateUpdaterSettings({ lastCheckedAt: checkedAt });
      const result = {
        ok: true,
        currentVersion,
        repo,
        installMode,
        autoCheckUpdates: settings.autoCheckUpdates,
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
      const rateLimit = res.status === 403 ? ' (GitHub API rate limit reached; try again shortly)' : '';
      return {
        ok: true,
        currentVersion,
        repo,
        installMode,
        autoCheckUpdates: settings.autoCheckUpdates,
        lastCheckedAt: settings.lastCheckedAt,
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
        message: `Update check returned HTTP ${res.status}${rateLimit}.`,
      };
    }

    const release = await res.json();
    const parsedLatest = parseSemver(release.tag_name);
    if (!parsedLatest) {
      throw new Error(`Unrecognized release version tag: ${String(release.tag_name || '')}`);
    }

    const updateAvailable = compareSemver(parsedLatest.raw, currentVersion) > 0;
    const { setupAsset, portableAsset, checksumsAsset } = selectReleaseAssets(release, repo);
    const chosenAsset =
      installMode === 'portable'
        ? portableAsset
        : installMode === 'installed'
          ? setupAsset
          : setupAsset || portableAsset;

    const canAutoInstall =
      updateAvailable &&
      (installMode === 'installed' || installMode === 'portable') &&
      Boolean(chosenAsset) &&
      Boolean(checksumsAsset);

    await updateUpdaterSettings({ lastCheckedAt: checkedAt });

    const releaseUrl =
      typeof release.html_url === 'string' &&
      release.html_url.startsWith(`https://github.com/${repo}/releases/`)
        ? release.html_url
        : `https://github.com/${repo}/releases`;

    const result = {
      ok: true,
      currentVersion,
      repo,
      installMode,
      autoCheckUpdates: settings.autoCheckUpdates,
      lastCheckedAt: checkedAt,
      state: updateAvailable ? 'update-available' : 'up-to-date',
      updateAvailable,
      latestVersion: parsedLatest.raw,
      releaseName: typeof release.name === 'string' && release.name.trim() ? release.name.trim() : `v${parsedLatest.raw}`,
      releaseUrl,
      publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
      releaseNotes: truncateNotes(release.body),
      canAutoInstall,
      hasChecksums: Boolean(checksumsAsset),
      assetName: chosenAsset?.name || null,
      assetSize: chosenAsset?.size || 0,
      _assets: { chosenAsset, checksumsAsset },
      installState,
      message: updateAvailable
        ? `RigPulse v${parsedLatest.raw} is available.`
        : `RigPulse v${currentVersion} is up to date.`,
    };

    cachedCheck = result;
    cachedAt = Date.now();
    return sanitizePublicStatus(result);
  } catch (err) {
    return {
      ok: true,
      currentVersion,
      repo,
      installMode,
      autoCheckUpdates: settings.autoCheckUpdates,
      lastCheckedAt: settings.lastCheckedAt,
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

function sanitizePublicStatus(result) {
  if (!result) return result;
  const { _assets, ...publicFields } = result;
  return { ...publicFields, installState };
}

export async function getUpdaterStatus() {
  const status = await checkForUpdates({ force: false });
  return sanitizePublicStatus(status);
}

async function fetchWithTrustedRedirects(url, headers, timeoutMs) {
  let currentUrl = url;
  for (let hops = 0; hops < 5; hops++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new Error(`Blocked untrusted download host: ${parsed.hostname}`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(currentUrl, {
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        currentUrl = new URL(res.headers.get('location'), currentUrl).toString();
        continue;
      }
      if (!res.ok) {
        throw new Error(`Download failed with HTTP ${res.status}`);
      }
      return res;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Too many redirects while downloading update.');
}

async function downloadAndHashFile(url, destPath, expectedTotalBytes, userAgent) {
  const res = await fetchWithTrustedRedirects(
    url,
    { 'User-Agent': userAgent, Accept: 'application/octet-stream' },
    DOWNLOAD_TIMEOUT_MS
  );
  const contentLength = Number(res.headers.get('content-length')) || expectedTotalBytes || 0;
  if (contentLength > MAX_ASSET_BYTES) {
    throw new Error('Update package exceeds maximum allowed size (150 MB).');
  }

  installState = {
    ...installState,
    phase: 'downloading',
    totalBytes: contentLength,
    bytesDownloaded: 0,
    progressPct: 0,
    message: 'Downloading release package from GitHub...',
  };

  await fs.mkdir(path.dirname(destPath), { recursive: true });
  const fh = await fs.open(destPath, 'w');
  const hash = crypto.createHash('sha256');
  let downloaded = 0;

  try {
    const reader = res.body?.getReader();
    if (!reader) throw new Error('Response body stream unavailable.');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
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
    await fh.close().catch(() => {});
    await fs.unlink(destPath).catch(() => {});
    throw err;
  }

  await fh.close();
  return hash.digest('hex').toLowerCase();
}

function escapePsSingle(str) {
  return String(str).replace(/'/g, "''");
}

async function spawnWindowsUpdateHelper({ mode, artifactPath, appDir, serverPid }) {
  const scriptPath = path.join(os.tmpdir(), `rigpulse-update-${Date.now()}.ps1`);
  const safeArtifact = escapePsSingle(artifactPath);
  const safeAppDir = escapePsSingle(appDir);

  let scriptBody;
  if (mode === 'installed') {
    scriptBody = `
$ErrorActionPreference = 'Stop'
$targetPid = ${Number(serverPid)}
$installer = '${safeArtifact}'
$appDir = '${safeAppDir}'
$launcher = Join-Path $appDir 'RigPulse.exe'

for ($i = 0; $i -lt 25; $i++) {
  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 400
}

$proc = Start-Process -FilePath $installer -ArgumentList '/SP-', '/SILENT', '/NORESTART', '/CLOSEAPPLICATIONS' -PassThru -Wait
if ($proc.ExitCode -eq 0 -and (Test-Path $launcher)) {
  Start-Process -FilePath $launcher -WorkingDirectory $appDir
}
Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
`;
  } else {
    // Portable mode: replace app payload while strictly preserving portable.txt and .\data
    scriptBody = `
$ErrorActionPreference = 'Stop'
$targetPid = ${Number(serverPid)}
$zipFile = '${safeArtifact}'
$appDir = '${safeAppDir}'
$stageDir = Join-Path $env:TEMP ('rigpulse-stage-' + [Guid]::NewGuid().ToString('N'))
$launcher = Join-Path $appDir 'RigPulse.exe'

for ($i = 0; $i -lt 25; $i++) {
  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 400
}
$lingering = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
if ($lingering) {
  Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 600
}

try {
  Expand-Archive -LiteralPath $zipFile -DestinationPath $stageDir -Force

  foreach ($dirName in @('dist', 'server', 'runtime')) {
    $src = Join-Path $stageDir $dirName
    $dst = Join-Path $appDir $dirName
    if (Test-Path $src) {
      if (Test-Path $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
      Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
    }
  }

  foreach ($fileName in @('RigPulse.exe', 'package.json', 'LICENSE', 'README.md', 'SECURITY.md')) {
    $srcFile = Join-Path $stageDir $fileName
    if (Test-Path $srcFile) {
      Copy-Item -LiteralPath $srcFile -Destination (Join-Path $appDir $fileName) -Force
    }
  }

  if (Test-Path $launcher) {
    Start-Process -FilePath $launcher -WorkingDirectory $appDir
  }
} finally {
  if (Test-Path $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
}
`;
  }

  await fs.writeFile(scriptPath, scriptBody, 'utf8');

  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }
  );
  child.unref();
}

export async function downloadAndInstallUpdate({ onShutdownRequested } = {}) {
  if (installState.phase === 'downloading' || installState.phase === 'verifying' || installState.phase === 'installing') {
    return { ok: false, error: 'An update is already in progress.', installState };
  }

  const installMode = detectInstallMode();
  if (installMode === 'source') {
    return {
      ok: false,
      error: 'In-app auto-install is disabled for Git source checkouts. Run "git pull && npm.cmd run build:exe" instead.',
    };
  }

  // Always refresh metadata from GitHub before downloading
  await checkForUpdates({ force: true });
  const latest = cachedCheck;
  if (!latest || !latest.updateAvailable) {
    return { ok: false, error: 'RigPulse is already up to date.' };
  }

  const chosenAsset = latest._assets?.chosenAsset;
  const checksumsAsset = latest._assets?.checksumsAsset;
  if (!chosenAsset || !checksumsAsset) {
    return {
      ok: false,
      error: 'This release does not include a verifiable Windows package + SHA256SUMS.txt. Download manually from GitHub Releases.',
    };
  }

  const userAgent = `RigPulse/${latest.currentVersion}`;
  installState = {
    phase: 'downloading',
    targetVersion: latest.latestVersion,
    progressPct: 0,
    bytesDownloaded: 0,
    totalBytes: chosenAsset.size || 0,
    message: 'Fetching SHA256SUMS.txt verification manifest...',
    error: null,
  };

  try {
    // 1. Fetch & parse SHA256SUMS.txt (fail closed if missing/unlisted)
    const sumsRes = await fetchWithTrustedRedirects(
      checksumsAsset.url,
      { 'User-Agent': userAgent, Accept: 'text/plain' },
      REQUEST_TIMEOUT_MS
    );
    const sumsText = await sumsRes.text();
    const sumsMap = parseSha256Sums(sumsText);
    const expectedHash = sumsMap.get(chosenAsset.name.toLowerCase());
    if (!expectedHash) {
      throw new Error(`SHA256SUMS.txt does not contain an entry for ${chosenAsset.name}. Refusing unverified install.`);
    }

    // 2. Download target artifact & hash simultaneously
    const updatesDir = path.join(getDataDir(), 'updates');
    const artifactPath = path.join(updatesDir, path.basename(chosenAsset.name));
    const actualHash = await downloadAndHashFile(chosenAsset.url, artifactPath, chosenAsset.size, userAgent);

    // 3. Constant-time SHA-256 verification
    installState = {
      ...installState,
      phase: 'verifying',
      progressPct: 100,
      message: 'Verifying SHA-256 integrity checksum...',
    };

    const match = crypto.timingSafeEqual(
      Buffer.from(actualHash, 'utf8'),
      Buffer.from(expectedHash, 'utf8')
    );
    if (!match) {
      await fs.unlink(artifactPath).catch(() => {});
      throw new Error('SHA-256 checksum mismatch! Downloaded update was deleted for your safety.');
    }

    // 4. Audit log the verified update handoff
    await appendAuditEntry({
      category: 'updater',
      action: 'app_update',
      target: chosenAsset.name,
      summary: `Verified & launched RigPulse v${latest.latestVersion} update (${installMode})`,
      before: { version: latest.currentVersion },
      after: { version: latest.latestVersion, sha256: actualHash },
      reversible: false,
      status: 'applied',
      details: `SHA-256 verified against GitHub Releases SHA256SUMS.txt`,
    });

    // 5. Spawn detached Windows updater script and request graceful server exit
    installState = {
      ...installState,
      phase: 'installing',
      progressPct: 100,
      message:
        installMode === 'installed'
          ? `Verified! Launching RigPulse v${latest.latestVersion} installer...`
          : `Verified! Applying portable update to v${latest.latestVersion} and restarting...`,
    };

    await spawnWindowsUpdateHelper({
      mode: installMode,
      artifactPath,
      appDir: PROJECT_ROOT,
      serverPid: process.pid,
    });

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
    const errMsg = err instanceof Error ? err.message : 'Update installation failed.';
    installState = {
      phase: 'error',
      targetVersion: latest.latestVersion,
      progressPct: 0,
      bytesDownloaded: 0,
      totalBytes: 0,
      message: null,
      error: errMsg,
    };
    return { ok: false, error: errMsg, installState };
  }
}
