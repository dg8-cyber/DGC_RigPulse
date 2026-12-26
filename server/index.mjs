import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { checkIsAdmin, getKnownAdminStatus } from './lib/ps.mjs';
import { hasUnfinishedWork, isRefusingNewWork, listJobs, onJobsChange, startJob, stopJob } from './lib/jobs.mjs';
import {
  buildLiveTelemetrySnapshot,
  endProcessSafely,
  getAppsRevision,
  getLatestApps,
  getStaticProfile,
  refreshHeavyMetrics,
  setProcessPriority,
  stopTelemetryWorker,
} from './lib/telemetry.mjs';
import { getHardwareInventory } from './lib/hardware.mjs';
import { cleanSelectedTargets, scanCleanerTargets } from './lib/cleaner.mjs';
import {
  analyzeStoragePath,
  getStorageOverview,
  openPathInExplorer,
} from './lib/storage-analyzer.mjs';
import {
  applyOptimizerPreset,
  applyTweak,
  createRestorePoint,
  deleteCustomProfile,
  getOptimizerPresets,
  getPowerPlans,
  getStartupItems,
  getTweaksStatus,
  getUndoAllProgress,
  importCustomProfile,
  revertAllAuditActions,
  revertAuditAction,
  saveCustomProfile,
  setPowerPlan,
  toggleStartupItem,
  unlockUltimatePerformancePlan,
} from './lib/optimizer.mjs';
import {
  getThirdPartyScheduledTasks,
  getThirdPartyServices,
  setServiceStartupMode,
  toggleScheduledTask,
} from './lib/background-audit.mjs';
import {
  getActiveSocketsDiagnostics,
  getIntegrityOverview,
  getNetworkDiagnostics,
  getReliabilityDiagnostics,
  runIntegrityAction,
  runNetworkAction,
  runNetworkProbe,
} from './lib/diagnostics.mjs';
import {
  getDefenderActionStatus,
  getDefenderExclusions,
  getDefenderThreatHistory,
  getFirewallAppRules,
  getPrivacyAccessLog,
  getSecurityCheckup,
  openSecuritySetting,
  removeDefenderExclusion,
  setFirewallAppRuleEnabled,
  startDefenderAction,
} from './lib/security.mjs';
import {
  backupThirdPartyDrivers,
  getActiveWingetJob,
  getDriverInventory,
  runWingetInstall,
  runWingetUninstall,
  runWingetUpgrade,
  scanWindowsUpdateDrivers,
  scanWingetUpgrades,
} from './lib/drivers.mjs';
import { runSlowCheck } from './lib/slow-check.mjs';
import { describeAccountContext, getAccountContext } from './lib/account-context.mjs';
import { getDataDir, isChangeInProgress, readAuditEntries } from './lib/audit-store.mjs';
import { logUnexpectedError } from './lib/error-log.mjs';
import { generateSystemHealthReport } from './lib/report.mjs';
import {
  checkForUpdates,
  downloadAndInstallUpdate,
  getAppVersion,
  getLastUpdateResult,
  getUpdaterStatus,
  updateUpdaterSettings,
} from './lib/updater.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.resolve(__dirname, '../dist');
const HOST = '127.0.0.1';
const rawPort = Number(process.env.RIGPULSE_PORT || 4780);
const PORT = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 4780;
const MAX_SSE_CLIENTS = 32;
const MAX_SSE_BUFFERED_BYTES = 256 * 1024;
const IMMUTABLE_ASSET_EXTS = new Set(['.js', '.css', '.woff2', '.woff', '.webp']);

// POST routes that either control existing jobs or register their own exclusive job directly
// without an outer untitled wrapper (so exclusive update checks don't collide with themselves).
const ROUTES_WITH_OWN_JOB = new Set(['/api/jobs/stop', '/api/updater/install']);
// Repairs, installs, backups, scans and updates register themselves.
const LONG_CHANGES = {
  '/api/cleaner/clean': { kind: 'clean', title: 'Cleaning up files' },
  '/api/optimizer/presets/apply': { kind: 'preset', title: 'Applying a profile' },
  '/api/safety/restore-point': { kind: 'restore-point', title: 'Creating a restore point' },
  '/api/safety/revert-all': { kind: 'undo-all', title: 'Undoing your changes' },
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
};

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isRealPathInside(realRoot, realTarget) {
  if (realTarget === realRoot) return true;
  const realRel = path.relative(realRoot, realTarget);
  return (
    realTarget.startsWith(realRoot + path.sep) &&
    !realRel.split(/[\\/]/).includes('..') &&
    !path.isAbsolute(realRel)
  );
}

function truncateUtf16Safe(value, maxCodeUnits) {
  const str = String(value || '');
  if (str.length <= maxCodeUnits) return str;
  let end = maxCodeUnits;
  const last = str.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return str.slice(0, end);
}

export function resolveSafeDistPath(distDir, reqPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(reqPath || '/'));
  } catch {
    return { ok: false, status: 400, error: 'Malformed URL path.' };
  }
  if (decoded.includes('\0') || decoded.includes(':')) {
    return { ok: false, status: 400, error: 'Invalid path.' };
  }
  const normalizedRoot = path.resolve(distDir);
  const safeRel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const fullPath = path.resolve(normalizedRoot, safeRel);
  const relative = path.relative(normalizedRoot, fullPath);
  const isInside =
    fullPath === normalizedRoot ||
    (fullPath.startsWith(normalizedRoot + path.sep) &&
      !relative.split(/[\\/]/).includes('..') &&
      !path.isAbsolute(relative));
  if (!isInside) {
    return { ok: false, status: 403, error: 'Forbidden path.' };
  }
  return { ok: true, fullPath };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

/**
 * Answers a request that takes a while. If it is cancelled or the window closes, the work stops.
 * Await it, so that the server handles an unexpected error like any other.
 */
async function answerUnlessClosed(res, work) {
  const abortController = new AbortController();
  const onClose = () => abortController.abort();
  res.once('close', onClose);
  try {
    const result = await work(abortController.signal);
    if (abortController.signal.aborted || res.destroyed || res.writableEnded) return;
    sendJson(res, result.ok ? 200 : result.status || 400, result);
  } finally {
    res.removeListener('close', onClose);
  }
}

const MAX_JSON_BODY_BYTES = 256 * 1024;
const MAX_REJECT_DRAIN_BYTES = 8 * 1024 * 1024;
const REJECT_DRAIN_TIMEOUT_MS = 1000;

function sendPayloadTooLarge(req, res, message) {
  req.pause();
  req.on('error', () => {});
  const body = JSON.stringify({ ok: false, error: message });
  let drainedBytes = 0;
  let drainedDone = Boolean(req.readableEnded || req.complete);
  let sent = false;
  let timer = null;

  const sendResponse = () => {
    if (sent) return;
    sent = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    req.removeListener('data', onDrain);
    req.removeListener('end', onEnd);
    req.removeListener('close', onClose);
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    res.writeHead(413, {
      ...BASE_SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
      Connection: 'close',
    });
    res.end(body);
    if (!drainedDone) {
      res.once('finish', () => {
        const socket = req.socket;
        if (!socket || socket.destroyed) return;
        const closeTimer = setTimeout(() => {
          if (!socket.destroyed) socket.destroy();
        }, 50);
        closeTimer.unref?.();
      });
    }
  };

  const onDrain = (chunk) => {
    drainedBytes += chunk.length;
    if (drainedBytes > MAX_REJECT_DRAIN_BYTES) {
      sendResponse();
    }
  };
  const onEnd = () => {
    drainedDone = true;
    sendResponse();
  };
  const onClose = () => {
    sendResponse();
  };

  // Bounded discard-only drain before sending 413 + Connection: close prevents Windows
  // loopback from issuing TCP RST while >= 1 MB / chunked request bytes remain unread.
  if (drainedDone) {
    sendResponse();
    return;
  }
  timer = setTimeout(sendResponse, REJECT_DRAIN_TIMEOUT_MS);
  timer.unref?.();
  req.on('data', onDrain);
  req.once('end', onEnd);
  req.once('close', onClose);
  req.resume();
}

async function readJsonBody(req) {
  const contentLengthHeader = req.headers['content-length'];
  if (contentLengthHeader !== undefined) {
    const values = Array.isArray(contentLengthHeader) ? contentLengthHeader : [contentLengthHeader];
    if (values.some((v) => {
      const n = Number(v);
      return Number.isFinite(n) && n > MAX_JSON_BODY_BYTES;
    })) {
      req.pause();
      throw new HttpError(413, 'Request payload too large.');
    }
  }
  const raw = await new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
    };

    const onData = (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_JSON_BODY_BYTES) {
        settled = true;
        cleanup();
        req.pause();
        reject(new HttpError(413, 'Request payload too large.'));
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks).toString('utf8').trim());
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Invalid JSON request body.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'JSON request body must be an object.');
  }
  return parsed;
}

export function createRigPulseServer(options = {}) {
  const distDir = options.distDir ? path.resolve(options.distDir) : DIST_DIR;
  const envToken = process.env.RIGPULSE_SESSION_TOKEN?.trim();
  const sessionToken =
    options.sessionToken ||
    (envToken && /^[a-f0-9]{32,128}$/i.test(envToken)
      ? envToken
      : crypto.randomBytes(32).toString('hex'));
  const strictAuth =
    options.strictAuth !== undefined
      ? Boolean(options.strictAuth)
      : process.env.RIGPULSE_STRICT_AUTH === '1' || Boolean(envToken);
  const bootstrapNonces = new Map();
  const BOOTSTRAP_NONCE_TTL_MS = 60_000;
  const envNonce = (options.bootstrapNonce || process.env.RIGPULSE_BOOTSTRAP_NONCE || '').trim();
  if (envNonce && /^[a-f0-9]{32,128}$/i.test(envNonce)) {
    bootstrapNonces.set(envNonce.toLowerCase(), Date.now() + BOOTSTRAP_NONCE_TTL_MS);
  }
  const sseClients = new Set();
  let fastTimer = null;
  let heavyTimer = null;
  let lastSentAppsRevision = -1;
  let cleanedUp = false;

  const autoExit = process.env.RIGPULSE_AUTO_EXIT === '1';
  const allowViteDevOrigin =
    process.env.RIGPULSE_PRODUCTION !== '1' &&
    (process.env.RIGPULSE_AUTO_EXIT !== '1' || process.env.RIGPULSE_DEV === '1');
  // Grace period allows F5 refresh without shutting down the server
  const windowClosedGraceMs = options.windowClosedGraceMs ?? 6000;
  let hadClient = false;
  let idleShutdownTimer = null;

  function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    cancelIdleShutdown();
    stopSendingJobs();
    if (fastTimer) {
      clearInterval(fastTimer);
      fastTimer = null;
    }
    if (heavyTimer) {
      clearInterval(heavyTimer);
      heavyTimer = null;
    }
    stopTelemetryWorker();
    for (const c of Array.from(sseClients)) {
      sseClients.delete(c);
      try {
        c.end();
        c.destroy();
      } catch {
        // ignore
      }
    }
  }

  function shutDown() {
    cleanup();
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(0), 500).unref();
  }

  function scheduleIdleShutdown(delayMs) {
    if (!autoExit) return;
    if (idleShutdownTimer) clearTimeout(idleShutdownTimer);
    idleShutdownTimer = setTimeout(() => {
      if (sseClients.size > 0) return;
      if (hasUnfinishedWork()) {
        // A repair, install or change must never be cut off half way, so look again a little later
        scheduleIdleShutdown(windowClosedGraceMs);
        return;
      }
      shutDown();
    }, delayMs);
    idleShutdownTimer.unref();
  }

  function cancelIdleShutdown() {
    if (idleShutdownTimer) {
      clearTimeout(idleShutdownTimer);
      idleShutdownTimer = null;
    }
  }

  function removeSseClient(client) {
    if (!sseClients.has(client)) return;
    sseClients.delete(client);
    if (autoExit && hadClient && sseClients.size === 0) {
      scheduleIdleShutdown(windowClosedGraceMs);
    }
  }

  function disconnectSseClient(client) {
    removeSseClient(client);
    try {
      client.destroy();
    } catch {
      // ignore
    }
  }

  function writeSseFrame(client, frame) {
    if (client.destroyed || client.writableEnded) {
      removeSseClient(client);
      return;
    }
    const bufferedBytes = client.writableLength + (client.socket?.writableLength || 0);
    if (bufferedBytes > MAX_SSE_BUFFERED_BYTES) {
      disconnectSseClient(client);
      return;
    }
    try {
      const flushed = client.write(frame);
      if (!flushed) {
        const postWriteBuffered = client.writableLength + (client.socket?.writableLength || 0);
        if (postWriteBuffered > MAX_SSE_BUFFERED_BYTES) {
          disconnectSseClient(client);
          return;
        }
      }
    } catch {
      disconnectSseClient(client);
    }
  }

  function jobsFrame() {
    return `event: jobs\ndata: ${JSON.stringify(listJobs())}\n\n`;
  }

  function broadcastUpdateStarting(payload) {
    const frame = `event: updating\ndata: ${JSON.stringify(payload || {})}\n\n`;
    for (const client of Array.from(sseClients)) {
      writeSseFrame(client, frame);
    }
  }

  const stopSendingJobs = onJobsChange(() => {
    const frame = jobsFrame();
    for (const client of Array.from(sseClients)) {
      writeSseFrame(client, frame);
    }
  });

  if (autoExit) {
    // On a slow PC the window can take a while to open, so wait as long as its launch token is valid
    scheduleIdleShutdown(BOOTSTRAP_NONCE_TTL_MS);
  }

  function ensureTelemetryLoops() {
    if (fastTimer) return;
    // Prime heavy metrics immediately once a client connects
    void refreshHeavyMetrics();
    fastTimer = setInterval(() => {
      if (sseClients.size === 0) {
        clearInterval(fastTimer);
        clearInterval(heavyTimer);
        fastTimer = null;
        heavyTimer = null;
        stopTelemetryWorker();
        return;
      }
      // Emit slim fast telemetry (~0.9 KB vs ~33 KB); emit `event: apps` only when the 8s process list updates
      const snapshot = buildLiveTelemetrySnapshot({ includeApps: false });
      const appsRev = getAppsRevision();
      const appsFrame =
        appsRev !== lastSentAppsRevision
          ? `event: apps\ndata: ${JSON.stringify(getLatestApps())}\n\n`
          : '';
      if (appsFrame) lastSentAppsRevision = appsRev;
      const frame = `event: telemetry\ndata: ${JSON.stringify(snapshot)}\n\n${appsFrame}`;
      for (const client of Array.from(sseClients)) {
        writeSseFrame(client, frame);
      }
    }, 1500);

    heavyTimer = setInterval(() => {
      if (sseClients.size > 0) {
        void refreshHeavyMetrics();
      }
    }, 3000);
  }

  function getActivePort() {
    const addr = server.address();
    return typeof addr === 'object' && addr && addr.port ? addr.port : PORT;
  }

  function isLocalHostHeader(req) {
    const host = String(req.headers.host || '').trim().toLowerCase();
    if (!host) return false;
    const activePort = getActivePort();
    if (host === `127.0.0.1:${activePort}` || host === `localhost:${activePort}`) {
      return true;
    }
    if (allowViteDevOrigin && (host === '127.0.0.1:5173' || host === 'localhost:5173')) {
      return true;
    }
    return activePort === 80 && (host === '127.0.0.1' || host === 'localhost');
  }

  function isLocalOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    const activePort = getActivePort();
    if (origin === `http://127.0.0.1:${activePort}` || origin === `http://localhost:${activePort}`) {
      return true;
    }
    return (
      allowViteDevOrigin &&
      (origin === 'http://127.0.0.1:5173' || origin === 'http://localhost:5173')
    );
  }

  function isValidSessionToken(provided) {
    if (typeof provided !== 'string') return false;
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(sessionToken, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  function requireAuth(req, res) {
    if (!isLocalOrigin(req)) {
      sendJson(res, 403, { ok: false, error: 'Cross-origin request rejected.' });
      return false;
    }
    const provided = req.headers['x-rigpulse-token'];
    if (!isValidSessionToken(provided)) {
      sendJson(res, 401, { ok: false, error: 'Invalid or missing DGC_RigPulse session token.' });
      return false;
    }
    return true;
  }

  async function serveStatic(reqPath, res) {
    const resolved = resolveSafeDistPath(distDir, reqPath);
    if (!resolved.ok) {
      sendJson(res, resolved.status, { ok: false, error: resolved.error });
      return;
    }
    const { fullPath } = resolved;

    try {
      const [realDistDir, realFullPath] = await Promise.all([
        fs.realpath(distDir),
        fs.realpath(fullPath),
      ]);
      if (!isRealPathInside(realDistDir, realFullPath)) {
        sendJson(res, 403, { ok: false, error: 'Forbidden path.' });
        return;
      }
      const stat = await fs.stat(realFullPath);
      if (!stat.isFile()) {
        throw new Error('Not a file');
      }
      const ext = path.extname(realFullPath).toLowerCase();
      if (ext === '.html') {
        let html = await fs.readFile(realFullPath, 'utf8');
        html = html.replace('__RIGPULSE_TOKEN__', () => (strictAuth ? '' : sessionToken));
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Security-Policy': HTML_CSP,
          'Content-Type': MIME_TYPES['.html'],
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }
      const buf = await fs.readFile(realFullPath);
      const isImmutableAsset =
        IMMUTABLE_ASSET_EXTS.has(ext) || (ext === '.png' && reqPath.startsWith('/assets/'));
      res.writeHead(200, {
        ...BASE_SECURITY_HEADERS,
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      res.end(buf);
      return;
    } catch {
      // Fallback to SPA index.html if dist exists (verify realpath stays inside distDir)
      try {
        const fallbackPath = path.join(distDir, 'index.html');
        const [realDistDir, realFallbackPath] = await Promise.all([
          fs.realpath(distDir),
          fs.realpath(fallbackPath),
        ]);
        if (!isRealPathInside(realDistDir, realFallbackPath)) {
          sendJson(res, 403, { ok: false, error: 'Forbidden path.' });
          return;
        }
        const fallbackStat = await fs.stat(realFallbackPath);
        if (!fallbackStat.isFile()) {
          throw new Error('SPA index.html is not a file');
        }
        let html = await fs.readFile(realFallbackPath, 'utf8');
        html = html.replace('__RIGPULSE_TOKEN__', () => (strictAuth ? '' : sessionToken));
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Security-Policy': HTML_CSP,
          'Content-Type': MIME_TYPES['.html'],
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      } catch {
        sendJson(res, 404, {
          ok: false,
          error: 'Frontend build not found in dist/. Run npm run build or npm run dev.',
        });
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    let work = null;
    try {
      if (!isLocalHostHeader(req)) {
        return sendJson(res, 403, { ok: false, error: 'Invalid Host header rejected.' });
      }

      let url;
      try {
        url = new URL(req.url || '/', `http://${HOST}:${getActivePort()}`);
      } catch {
        return sendJson(res, 400, { ok: false, error: 'Invalid request URL.' });
      }
      const pathname = url.pathname;
      const method = req.method || 'GET';

      // Single-use bootstrap nonce exchange for strict-auth launcher windows (burns nonce on first use)
      if (method === 'POST' && pathname === '/api/session/exchange') {
        const fetchSite = req.headers['sec-fetch-site'];
        if (!isLocalOrigin(req) || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
          return sendJson(res, 403, { ok: false, error: 'Cross-site session exchange blocked.' });
        }
        const body = await readJsonBody(req);
        const nonce = typeof body.nonce === 'string' ? body.nonce.trim().toLowerCase() : '';
        const now = Date.now();
        for (const [k, exp] of bootstrapNonces.entries()) {
          if (exp <= now) bootstrapNonces.delete(k);
        }
        const expiresAt = nonce ? bootstrapNonces.get(nonce) : undefined;
        if (!expiresAt || expiresAt <= now) {
          return sendJson(res, 401, {
            ok: false,
            error: 'Invalid or expired launch token. Relaunch DGC_RigPulse.exe.',
          });
        }
        bootstrapNonces.delete(nonce);
        if (autoExit && sseClients.size === 0) {
          scheduleIdleShutdown(15000);
        }
        return sendJson(res, 200, { ok: true, token: sessionToken });
      }

      // Mint a fresh single-use bootstrap nonce for an authenticated launcher reusing this server
      if (method === 'POST' && pathname === '/api/session/nonce') {
        if (!requireAuth(req, res)) return;
        if (isRefusingNewWork()) {
          return sendJson(res, 503, {
            ok: false,
            error: 'DGC_RigPulse is restarting to finish an update. Try again in a moment.',
          });
        }
        const now = Date.now();
        for (const [k, exp] of bootstrapNonces.entries()) {
          if (exp <= now) bootstrapNonces.delete(k);
        }
        if (bootstrapNonces.size >= 16) {
          const oldestKey = bootstrapNonces.keys().next().value;
          if (oldestKey) bootstrapNonces.delete(oldestKey);
        }
        const freshNonce = crypto.randomBytes(32).toString('hex');
        bootstrapNonces.set(freshNonce, now + BOOTSTRAP_NONCE_TTL_MS);
        if (autoExit && sseClients.size === 0) {
          scheduleIdleShutdown(BOOTSTRAP_NONCE_TTL_MS);
        }
        return sendJson(res, 200, { ok: true, nonce: freshNonce });
      }

      // Session bootstrap token for local Vite dev or direct browser mode (disabled in strict launcher mode)
      if (method === 'GET' && pathname === '/api/session') {
        if (strictAuth) {
          return sendJson(res, 403, {
            ok: false,
            error: 'Session token bootstrap is restricted to the DGC_RigPulse launcher.',
          });
        }
        const fetchSite = req.headers['sec-fetch-site'];
        if (!isLocalOrigin(req) || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
          return sendJson(res, 403, { ok: false, error: 'Cross-site session request blocked.' });
        }
        return sendJson(res, 200, { ok: true, token: sessionToken });
      }

      if (method === 'GET' && pathname === '/api/health') {
        const health = { ok: true, service: 'dgc_rigpulse', version: getAppVersion() };
        // Any program on this PC can ask this. Only the launcher, which has the token, gets the rest.
        if (isValidSessionToken(req.headers['x-rigpulse-token'])) {
          // The launcher waits for this answer, so give it at once. The administrator check starts
          // PowerShell, which can take many seconds on a slow PC. Until it is done, isAdmin is null.
          void checkIsAdmin();
          const restarting = isRefusingNewWork();
          Object.assign(health, {
            rootDir: PROJECT_ROOT,
            pid: process.pid,
            port: getActivePort(),
            isAdmin: getKnownAdminStatus(),
            restarting,
            busy: hasUnfinishedWork() || restarting,
          });
        }
        return sendJson(res, 200, health);
      }

      // SSE Telemetry Stream (token via query param since EventSource cannot set headers)
      if (method === 'GET' && pathname === '/api/telemetry/stream') {
        const fetchSite = req.headers['sec-fetch-site'];
        if (!isLocalOrigin(req) || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
          return sendJson(res, 403, { ok: false, error: 'Cross-origin telemetry stream rejected.' });
        }
        if (!isValidSessionToken(url.searchParams.get('token'))) {
          return sendJson(res, 401, { ok: false, error: 'Unauthorized telemetry stream.' });
        }
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          return sendJson(res, 429, { ok: false, error: 'Too many active telemetry streams.' });
        }
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        sseClients.add(res);
        hadClient = true;
        cancelIdleShutdown();
        ensureTelemetryLoops();

        const onCleanup = () => removeSseClient(res);
        req.on('close', onCleanup);
        res.on('close', onCleanup);
        res.on('error', onCleanup);

        // Send immediate snapshot
        try {
          const initial = buildLiveTelemetrySnapshot();
          writeSseFrame(res, `event: telemetry\ndata: ${JSON.stringify(initial)}\n\n${jobsFrame()}`);
        } catch {
          disconnectSseClient(res);
        }
        return;
      }

      // All other /api/* routes require valid X-RigPulse-Token header
      if (pathname.startsWith('/api/')) {
        if (!requireAuth(req, res)) return;

        // Every POST may change something, so the server stays open until it has been dealt with,
        // even if the window closes in the meantime (except routes that manage or control jobs directly)
        if (method === 'POST' && !ROUTES_WITH_OWN_JOB.has(pathname)) {
          work = startJob(LONG_CHANGES[pathname]);
          if (!work.ok) return sendJson(res, work.status, work);
        }

        if (method === 'POST' && pathname === '/api/jobs/stop') {
          const body = await readJsonBody(req);
          const result = stopJob(body.id);
          return sendJson(res, result.ok ? 200 : result.status, result);
        }

        if (method === 'GET' && pathname === '/api/session/check') {
          return sendJson(res, 200, { ok: true });
        }

        // Profile & Telemetry
        if (method === 'GET' && pathname === '/api/profile') {
          const [profile, account] = await Promise.all([getStaticProfile(), getAccountContext()]);
          return sendJson(res, 200, { ok: true, profile, account: describeAccountContext(account) });
        }

        if (method === 'GET' && pathname === '/api/hardware') {
          const force = url.searchParams.get('refresh') === '1';
          const hardware = await getHardwareInventory(force);
          return sendJson(res, 200, { ok: true, hardware });
        }

        if (method === 'GET' && pathname === '/api/telemetry/snapshot') {
          await refreshHeavyMetrics({ forceFresh: true });
          return sendJson(res, 200, { ok: true, snapshot: buildLiveTelemetrySnapshot() });
        }

        if (method === 'POST' && pathname === '/api/processes/priority') {
          const body = await readJsonBody(req);
          const result = await setProcessPriority(body.pid, body.priority, {
            expectedName: body.expectedName,
            expectedStartTime: body.expectedStartTime,
          });
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/processes/terminate') {
          const body = await readJsonBody(req);
          const result = await endProcessSafely(body.pid, {
            expectedName: body.expectedName,
            expectedStartTime: body.expectedStartTime,
          });
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        // Deep Cleaner
        if (method === 'GET' && pathname === '/api/cleaner/scan') {
          const scan = await scanCleanerTargets();
          return sendJson(res, 200, { ok: true, ...scan });
        }

        if (method === 'POST' && pathname === '/api/cleaner/clean') {
          const body = await readJsonBody(req);
          const result = await cleanSelectedTargets(body.targetIds);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        // Read-Only Storage & Large-Folder Explorer
        if (method === 'GET' && pathname === '/api/storage/overview') {
          const overview = await getStorageOverview();
          return sendJson(res, 200, overview);
        }

        if (method === 'GET' && pathname === '/api/storage/analyze') {
          const targetPath = url.searchParams.get('path') || '';
          return await answerUnlessClosed(res, (signal) => analyzeStoragePath(targetPath, { signal }));
        }

        if (method === 'POST' && pathname === '/api/storage/open-explorer') {
          const body = await readJsonBody(req);
          const result = await openPathInExplorer(body.path, {
            selectFile: Boolean(body.selectFile),
          });
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        // Optimizer: Power Plans, Startup, Tweaks
        if (method === 'GET' && pathname === '/api/optimizer/power-plans') {
          const plans = await getPowerPlans();
          return sendJson(res, plans.ok ? 200 : 500, plans);
        }

        if (method === 'POST' && pathname === '/api/optimizer/power-plans') {
          const body = await readJsonBody(req);
          const result = await setPowerPlan(body.guid);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/optimizer/power-plans/unlock-ultimate') {
          const body = await readJsonBody(req);
          const result = await unlockUltimatePerformancePlan({ activate: Boolean(body.activate) });
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'GET' && pathname === '/api/optimizer/startup') {
          const items = await getStartupItems();
          return sendJson(res, items.ok ? 200 : 500, items);
        }

        if (method === 'POST' && pathname === '/api/optimizer/startup/toggle') {
          const body = await readJsonBody(req);
          const result = await toggleStartupItem(body);
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'GET' && pathname === '/api/optimizer/tweaks') {
          const tweaks = await getTweaksStatus();
          return sendJson(res, tweaks.ok ? 200 : 500, tweaks);
        }

        if (method === 'POST' && pathname === '/api/optimizer/tweaks') {
          const body = await readJsonBody(req);
          const result = await applyTweak(body.id, body.mode === 'default' ? 'default' : 'recommended');
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'GET' && pathname === '/api/optimizer/presets') {
          const hasBattery = url.searchParams.get('hasBattery') === '1';
          const result = await getOptimizerPresets({ hasBattery });
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'POST' && pathname === '/api/optimizer/presets/apply') {
          const body = await readJsonBody(req);
          const result = await applyOptimizerPreset(body.presetId, {
            hasBattery: Boolean(body.hasBattery),
          });
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/optimizer/presets/custom') {
          const body = await readJsonBody(req);
          const result = await saveCustomProfile(body);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/optimizer/presets/custom/import') {
          const body = await readJsonBody(req);
          const result = await importCustomProfile(body);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/optimizer/presets/custom/delete') {
          const body = await readJsonBody(req);
          const result = await deleteCustomProfile(body.id);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'GET' && pathname === '/api/optimizer/tasks') {
          const result = await getThirdPartyScheduledTasks();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'POST' && pathname === '/api/optimizer/tasks/toggle') {
          const body = await readJsonBody(req);
          const result = await toggleScheduledTask(body);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'GET' && pathname === '/api/optimizer/services') {
          const result = await getThirdPartyServices();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'POST' && pathname === '/api/optimizer/services/mode') {
          const body = await readJsonBody(req);
          const result = await setServiceStartupMode(body.name, body.startType);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        // System Integrity (DISM / SFC) & Network/DNS/TCP Diagnostics
        if (method === 'GET' && pathname === '/api/diagnostics/integrity') {
          const overview = await getIntegrityOverview();
          return sendJson(res, 200, overview);
        }

        if (method === 'POST' && pathname === '/api/diagnostics/integrity/run') {
          const body = await readJsonBody(req);
          const result = await runIntegrityAction(body.actionId);
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'GET' && pathname === '/api/diagnostics/network') {
          const diag = await getNetworkDiagnostics();
          return sendJson(res, diag.ok ? 200 : 500, diag);
        }

        if (method === 'POST' && pathname === '/api/diagnostics/network/probe') {
          const probe = await runNetworkProbe();
          return sendJson(res, probe.ok ? 200 : 500, probe);
        }

        if (method === 'POST' && pathname === '/api/diagnostics/network/action') {
          const body = await readJsonBody(req);
          const result = await runNetworkAction(body.actionId);
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'GET' && pathname === '/api/diagnostics/reliability') {
          const days = url.searchParams.get('days') || '7';
          const result = await getReliabilityDiagnostics({ days });
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'GET' && pathname === '/api/diagnostics/sockets') {
          const result = await getActiveSocketsDiagnostics();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'GET' && pathname === '/api/diagnostics/slow-check') {
          return await answerUnlessClosed(res, (signal) => runSlowCheck({ port: getActivePort(), signal }));
        }

        // Security Center: PC Security Checkup, Antivirus Exclusions Audit, Camera/Mic/Location Privacy Log
        if (method === 'GET' && pathname === '/api/security/checkup') {
          const result = await getSecurityCheckup();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'GET' && pathname === '/api/security/exclusions') {
          const result = await getDefenderExclusions();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'POST' && pathname === '/api/security/exclusions/remove') {
          const body = await readJsonBody(req);
          const result = await removeDefenderExclusion({
            type: body.type,
            value: body.value,
          });
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'GET' && pathname === '/api/security/privacy') {
          const result = await getPrivacyAccessLog();
          return sendJson(res, result.ok ? 200 : result.status || 500, result);
        }

        if (method === 'POST' && pathname === '/api/security/open-setting') {
          const body = await readJsonBody(req);
          const result = await openSecuritySetting(body.settingId);
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'GET' && pathname === '/api/security/threats') {
          const result = await getDefenderThreatHistory();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'GET' && pathname === '/api/security/defender/scan-status') {
          const result = getDefenderActionStatus();
          return sendJson(res, 200, result);
        }

        if (method === 'POST' && pathname === '/api/security/defender/action') {
          const body = await readJsonBody(req);
          const result = await startDefenderAction(body.action);
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'GET' && pathname === '/api/security/firewall-rules') {
          const result = await getFirewallAppRules();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'POST' && pathname === '/api/security/firewall-rules/toggle') {
          const body = await readJsonBody(req);
          const result = await setFirewallAppRuleEnabled({
            name: body.name,
            enabled: body.enabled,
          });
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        // Drivers & Winget Health
        if (method === 'GET' && pathname === '/api/drivers/inventory') {
          const inv = await getDriverInventory();
          return sendJson(res, inv.ok ? 200 : 500, inv);
        }

        if (method === 'POST' && pathname === '/api/drivers/backup') {
          const result = await backupThirdPartyDrivers();
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'GET' && pathname === '/api/drivers/windows-updates') {
          const result = await scanWindowsUpdateDrivers();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'GET' && pathname === '/api/drivers/winget/status') {
          return sendJson(res, 200, { ok: true, runningJob: getActiveWingetJob() });
        }

        if (method === 'GET' && pathname === '/api/drivers/winget') {
          const result = await scanWingetUpgrades();
          return sendJson(res, result.ok ? 200 : result.status || 500, result);
        }

        if (method === 'POST' && pathname === '/api/drivers/winget/upgrade') {
          const body = await readJsonBody(req);
          const result = await runWingetUpgrade(body.packageId);
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'POST' && pathname === '/api/drivers/winget/install') {
          const body = await readJsonBody(req);
          const result = await runWingetInstall(body.packageId);
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        if (method === 'POST' && pathname === '/api/drivers/winget/uninstall') {
          const body = await readJsonBody(req);
          const result = await runWingetUninstall(body.packageId);
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        // Safety & Rollback
        if (method === 'GET' && pathname === '/api/safety/audit') {
          // A change that is still being made is listed once its result is known.
          const entries = (await readAuditEntries()).filter((e) => !isChangeInProgress(e?.id));
          return sendJson(res, 200, {
            ok: true,
            entries,
            dataDir: getDataDir(),
            undoAllProgress: getUndoAllProgress(),
          });
        }

        if (method === 'POST' && pathname === '/api/safety/restore-point') {
          const body = await readJsonBody(req);
          if (body.description !== undefined && typeof body.description !== 'string') {
            return sendJson(res, 400, { ok: false, error: 'Restore point description must be a string.' });
          }
          const desc = truncateUtf16Safe((body.description || '').trim(), 128) || 'DGC_RigPulse Safety Checkpoint';
          const result = await createRestorePoint(desc);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/safety/revert') {
          const body = await readJsonBody(req);
          const result = await revertAuditAction(body.id, { force: body.force === true });
          return sendJson(res, result.ok ? 200 : result.needsConfirm ? 409 : result.status || 400, result);
        }

        if (method === 'POST' && pathname === '/api/safety/revert-all') {
          const result = await revertAllAuditActions();
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        // Sanitized System Health Report Export
        if (method === 'POST' && pathname === '/api/report/export') {
          const body = await readJsonBody(req);
          const format = body.format === 'json' ? 'json' : 'markdown';
          const redactPrivacy = body.redactPrivacy !== false;
          const result = await generateSystemHealthReport({ format, redactPrivacy });
          return sendJson(res, 200, result);
        }

        // App Version Control & SHA-256 Verified Self-Updater
        if (method === 'GET' && pathname === '/api/updater/status') {
          const status = await getUpdaterStatus();
          return sendJson(res, 200, status);
        }

        if (method === 'GET' && pathname === '/api/updater/last-result') {
          return sendJson(res, 200, { ok: true, result: await getLastUpdateResult() });
        }

        if (method === 'POST' && pathname === '/api/updater/check') {
          const status = await checkForUpdates({ force: true });
          return sendJson(res, 200, status);
        }

        if (method === 'POST' && pathname === '/api/updater/settings') {
          const body = await readJsonBody(req);
          if (typeof body.autoCheckUpdates !== 'boolean') {
            return sendJson(res, 400, { ok: false, error: 'autoCheckUpdates must be a boolean.' });
          }
          const settings = await updateUpdaterSettings({ autoCheckUpdates: body.autoCheckUpdates });
          return sendJson(res, 200, { ok: true, settings });
        }

        if (method === 'POST' && pathname === '/api/updater/install') {
          const result = await downloadAndInstallUpdate({
            onUpdateStarting: (payload) => {
              broadcastUpdateStarting(payload);
            },
            onShutdownRequested: () => {
              // Let a change that is still being made finish. The update helper waits 20 seconds.
              const giveUpAt = Date.now() + 15_000;
              const waiting = setInterval(() => {
                if (hasUnfinishedWork() && Date.now() < giveUpAt) return;
                clearInterval(waiting);
                shutDown();
              }, 100);
            },
          });
          return sendJson(res, result.ok ? 200 : result.status || 400, result);
        }

        return sendJson(res, 404, { ok: false, error: `Unknown API route: ${pathname}` });
      }

      // Static SPA assets
      if (method === 'GET') {
        return await serveStatic(pathname, res);
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        if (err.status === 413) {
          sendPayloadTooLarge(req, res, err.message);
        } else {
          sendJson(res, err.status, { ok: false, error: err.message });
        }
      } else {
        const logFile = logUnexpectedError(err, `${req.method} ${req.url?.split('?')[0]}`);
        sendJson(res, 500, {
          ok: false,
          error: `Something went wrong inside RigPulse.${logFile ? ` The details are in ${logFile}.` : ''}`,
        });
      }
    } finally {
      if (work?.ok) work.finish();
    }
  });

  // Allow long-running DISM/SFC repairs to complete without hitting Node's 5-min default timeout
  server.requestTimeout = 20 * 60 * 1000;

  // Ensure server.close() always tears down SSE streams, timers, and the PS telemetry worker without deadlocking
  const origClose = server.close.bind(server);
  server.close = (...args) => {
    cleanup();
    return origClose(...args);
  };

  server.on('close', () => {
    cleanup();
  });

  return { server, sessionToken };
}

// Direct CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  // Leaves a trace when RigPulse stops because of an error. It still stops.
  process.on('uncaughtExceptionMonitor', (err) => logUnexpectedError(err, 'RigPulse stopped'));
  const { server } = createRigPulseServer();
  const handleSignal = () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);
  server.listen(PORT, HOST, () => {
    console.log(`[DGC_RigPulse] Local studio listening on http://${HOST}:${PORT}`);
  });
  void getLastUpdateResult(); // Adds an update that has just ended to the history
}
