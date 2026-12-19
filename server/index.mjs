import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { checkIsAdmin } from './lib/ps.mjs';
import {
  buildLiveTelemetrySnapshot,
  endProcessSafely,
  getStaticProfile,
  refreshHeavyMetrics,
  setProcessPriority,
} from './lib/telemetry.mjs';
import { getHardwareInventory } from './lib/hardware.mjs';
import { cleanSelectedTargets, scanCleanerTargets } from './lib/cleaner.mjs';
import {
  applyTweak,
  createRestorePoint,
  getPowerPlans,
  getStartupItems,
  getTweaksStatus,
  revertAuditAction,
  setPowerPlan,
  toggleStartupItem,
} from './lib/optimizer.mjs';
import {
  backupThirdPartyDrivers,
  getDriverInventory,
  runWingetInstall,
  runWingetUninstall,
  runWingetUpgrade,
  scanWindowsUpdateDrivers,
  scanWingetUpgrades,
} from './lib/drivers.mjs';
import { readAuditEntries } from './lib/audit-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../dist');
const HOST = '127.0.0.1';
const PORT = Number(process.env.RIGPULSE_PORT || 4780);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 256 * 1024) {
      throw new Error('Request payload too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function isLocalOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  return (
    origin === `http://127.0.0.1:${PORT}` ||
    origin === `http://localhost:${PORT}` ||
    origin === 'http://127.0.0.1:5173' ||
    origin === 'http://localhost:5173'
  );
}

export function createRigPulseServer(options = {}) {
  const sessionToken = options.sessionToken || crypto.randomBytes(24).toString('hex');
  const sseClients = new Set();
  let fastTimer = null;
  let heavyTimer = null;

  const autoExit = process.env.RIGPULSE_AUTO_EXIT === '1';
  let hadClient = false;
  let idleShutdownTimer = null;

  function scheduleIdleShutdown(delayMs) {
    if (!autoExit) return;
    if (idleShutdownTimer) clearTimeout(idleShutdownTimer);
    idleShutdownTimer = setTimeout(() => {
      if (sseClients.size === 0) {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 500).unref();
      }
    }, delayMs);
    idleShutdownTimer.unref();
  }

  function cancelIdleShutdown() {
    if (idleShutdownTimer) {
      clearTimeout(idleShutdownTimer);
      idleShutdownTimer = null;
    }
  }

  if (autoExit) {
    // Give the desktop app window up to 30s to open and attach SSE on initial launch
    scheduleIdleShutdown(30000);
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
        return;
      }
      const snapshot = buildLiveTelemetrySnapshot();
      const frame = `event: telemetry\ndata: ${JSON.stringify(snapshot)}\n\n`;
      for (const client of sseClients) {
        client.write(frame);
      }
    }, 1500);

    heavyTimer = setInterval(() => {
      if (sseClients.size > 0) {
        void refreshHeavyMetrics();
      }
    }, 5000);
  }

  function requireAuth(req, res) {
    if (!isLocalOrigin(req)) {
      sendJson(res, 403, { ok: false, error: 'Cross-origin request rejected.' });
      return false;
    }
    const provided = req.headers['x-rigpulse-token'];
    if (provided !== sessionToken) {
      sendJson(res, 401, { ok: false, error: 'Invalid or missing RigPulse session token.' });
      return false;
    }
    return true;
  }

  async function serveStatic(reqPath, res) {
    const safeRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    const fullPath = path.resolve(DIST_DIR, safeRel);
    if (!fullPath.startsWith(DIST_DIR)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden path.' });
      return;
    }

    try {
      const stat = await fs.stat(fullPath);
      if (stat.isFile()) {
        const ext = path.extname(fullPath).toLowerCase();
        if (ext === '.html') {
          let html = await fs.readFile(fullPath, 'utf8');
          html = html.replace('__RIGPULSE_TOKEN__', sessionToken);
          res.writeHead(200, {
            'Content-Type': MIME_TYPES['.html'],
            'Cache-Control': 'no-store',
          });
          res.end(html);
          return;
        }
        const buf = await fs.readFile(fullPath);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': ext === '.js' || ext === '.css' ? 'public, max-age=31536000, immutable' : 'no-cache',
        });
        res.end(buf);
        return;
      }
    } catch {
      // Fallback to SPA index.html if dist exists
      try {
        let html = await fs.readFile(path.join(DIST_DIR, 'index.html'), 'utf8');
        html = html.replace('__RIGPULSE_TOKEN__', sessionToken);
        res.writeHead(200, {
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
    try {
      const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
      const pathname = url.pathname;
      const method = req.method || 'GET';

      // Session bootstrap token for local Vite dev or production SPA
      if (method === 'GET' && pathname === '/api/session') {
        const fetchSite = req.headers['sec-fetch-site'];
        if (!isLocalOrigin(req) || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
          return sendJson(res, 403, { ok: false, error: 'Cross-site session request blocked.' });
        }
        return sendJson(res, 200, { ok: true, token: sessionToken });
      }

      if (method === 'GET' && pathname === '/api/health') {
        const isAdmin = await checkIsAdmin();
        return sendJson(res, 200, { ok: true, service: 'rigpulse', pid: process.pid, isAdmin });
      }

      // SSE Telemetry Stream (token via query param since EventSource cannot set headers)
      if (method === 'GET' && pathname === '/api/telemetry/stream') {
        if (!isLocalOrigin(req) || url.searchParams.get('token') !== sessionToken) {
          return sendJson(res, 401, { ok: false, error: 'Unauthorized telemetry stream.' });
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        sseClients.add(res);
        hadClient = true;
        cancelIdleShutdown();
        ensureTelemetryLoops();

        // Send immediate snapshot
        const initial = buildLiveTelemetrySnapshot();
        res.write(`event: telemetry\ndata: ${JSON.stringify(initial)}\n\n`);

        req.on('close', () => {
          sseClients.delete(res);
          if (autoExit && hadClient && sseClients.size === 0) {
            // Grace period allows F5 refresh without shutting down the server
            scheduleIdleShutdown(6000);
          }
        });
        return;
      }

      // All other /api/* routes require valid X-RigPulse-Token header
      if (pathname.startsWith('/api/')) {
        if (!requireAuth(req, res)) return;

        // Profile & Telemetry
        if (method === 'GET' && pathname === '/api/profile') {
          const profile = await getStaticProfile();
          return sendJson(res, 200, { ok: true, profile });
        }

        if (method === 'GET' && pathname === '/api/hardware') {
          const force = url.searchParams.get('refresh') === '1';
          const hardware = await getHardwareInventory(force);
          return sendJson(res, 200, { ok: true, hardware });
        }

        if (method === 'GET' && pathname === '/api/telemetry/snapshot') {
          await refreshHeavyMetrics();
          return sendJson(res, 200, { ok: true, snapshot: buildLiveTelemetrySnapshot() });
        }

        if (method === 'POST' && pathname === '/api/processes/priority') {
          const body = await readJsonBody(req);
          const result = await setProcessPriority(body.pid, body.priority);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/processes/terminate') {
          const body = await readJsonBody(req);
          const result = await endProcessSafely(body.pid);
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

        if (method === 'GET' && pathname === '/api/optimizer/startup') {
          const items = await getStartupItems();
          return sendJson(res, items.ok ? 200 : 500, items);
        }

        if (method === 'POST' && pathname === '/api/optimizer/startup/toggle') {
          const body = await readJsonBody(req);
          const result = await toggleStartupItem(body);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'GET' && pathname === '/api/optimizer/tweaks') {
          const tweaks = await getTweaksStatus();
          return sendJson(res, 200, tweaks);
        }

        if (method === 'POST' && pathname === '/api/optimizer/tweaks') {
          const body = await readJsonBody(req);
          const result = await applyTweak(body.id, body.mode === 'default' ? 'default' : 'recommended');
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        // Drivers & Winget Health
        if (method === 'GET' && pathname === '/api/drivers/inventory') {
          const inv = await getDriverInventory();
          return sendJson(res, inv.ok ? 200 : 500, inv);
        }

        if (method === 'POST' && pathname === '/api/drivers/backup') {
          const result = await backupThirdPartyDrivers();
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'GET' && pathname === '/api/drivers/windows-updates') {
          const result = await scanWindowsUpdateDrivers();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'GET' && pathname === '/api/drivers/winget') {
          const result = await scanWingetUpgrades();
          return sendJson(res, result.ok ? 200 : 500, result);
        }

        if (method === 'POST' && pathname === '/api/drivers/winget/upgrade') {
          const body = await readJsonBody(req);
          const result = await runWingetUpgrade(body.packageId);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/drivers/winget/install') {
          const body = await readJsonBody(req);
          const result = await runWingetInstall(body.packageId);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/drivers/winget/uninstall') {
          const body = await readJsonBody(req);
          const result = await runWingetUninstall(body.packageId);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        // Safety & Rollback
        if (method === 'GET' && pathname === '/api/safety/audit') {
          const entries = await readAuditEntries();
          return sendJson(res, 200, { ok: true, entries });
        }

        if (method === 'POST' && pathname === '/api/safety/restore-point') {
          const body = await readJsonBody(req);
          const result = await createRestorePoint(body.description || 'RigPulse Safety Checkpoint');
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (method === 'POST' && pathname === '/api/safety/revert') {
          const body = await readJsonBody(req);
          const result = await revertAuditAction(body.id);
          return sendJson(res, result.ok ? 200 : 400, result);
        }

        return sendJson(res, 404, { ok: false, error: `Unknown API route: ${pathname}` });
      }

      // Static SPA assets
      if (method === 'GET') {
        return await serveStatic(pathname, res);
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || 'Internal server error.' });
    }
  });

  server.on('close', () => {
    if (fastTimer) clearInterval(fastTimer);
    if (heavyTimer) clearInterval(heavyTimer);
    for (const c of sseClients) c.end();
    sseClients.clear();
  });

  return { server, sessionToken };
}

// Direct CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { server } = createRigPulseServer();
  server.listen(PORT, HOST, () => {
    console.log(`[RigPulse] Local studio listening on http://${HOST}:${PORT}`);
  });
}
