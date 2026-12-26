import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Plugin, defineConfig, normalizePath } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
// In a git worktree, this is the folder of the main checkout
const nodeModules = path.resolve(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };

const portEq = process.argv.find((arg) => /^--port=\d+$/.test(arg));
const portAt = process.argv.indexOf('--port');
const port = Number(portEq ? portEq.slice(7) : process.argv[portAt + 1]) || 5180;
const service = 'http://127.0.0.1:4780';

const pages = fs
  .readdirSync(here, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(here, entry.name, 'index.html')) && entry.name !== 'dist')
  .map(({ name }) => `redesigns/${name}/index.html`);

/** The root of the repo is today's real app, which must not open here. */
const openTheRedesigns: Plugin = {
  name: 'open-the-redesigns',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const { pathname } = new URL(req.url ?? '/', 'http://localhost');
      if (pathname !== '/' && pathname !== '/index.html') return next();
      res.writeHead(302, { Location: `/redesigns/${process.env.REDESIGN ? `${process.env.REDESIGN}/` : ''}` });
      res.end();
    });
  },
};

export default defineConfig({
  root,
  appType: 'mpa',
  // Its own one for each port. Shared with another Vite, they would throw each other's files away
  cacheDir: path.join(root, 'node_modules', `.vite-redesigns-${port}`),
  plugins: [react(), tailwindcss(), openTheRedesigns],
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __BUILT_DESIGNS__: 'null',
  },
  // Without this list, Vite goes through every HTML file in the repo
  optimizeDeps: { entries: ['redesigns/index.html', ...pages] },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    fs: { allow: [root, nodeModules] },
    // Only the folders of this checkout. A worktree is itself in a folder called .claude
    watch: { ignored: ['.claude', 'data', 'release', 'dist', 'redesigns/dist'].map((folder) => `${normalizePath(path.join(root, folder))}/**`) },
    proxy: {
      '/api': {
        target: service,
        changeOrigin: true,
        // Only reading gets through, whatever a page tries
        bypass(req, res) {
          const isRead = req.method === 'GET' || req.method === 'HEAD';
          let pathname = '';
          try { pathname = new URL(req.url ?? '/', 'http://localhost').pathname; } catch { pathname = ''; }
          if (isRead || !res || pathname === '/api/session' || pathname === '/api/session/exchange') return;
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'This preview only reads. Nothing on your PC was changed.' }));
          return req.url;
        },
        configure(proxy) {
          proxy.on('proxyReq', (proxyReq, req) => {
            // The service only answers its own address. Requests from other websites keep their origin,
            // so that it still turns those away.
            if (req.headers.origin === `http://${req.headers.host}`) proxyReq.setHeader('origin', service);
          });
        },
      },
    },
  },
});
