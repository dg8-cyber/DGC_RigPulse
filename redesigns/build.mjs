// Writes redesigns/dist: the gallery, and one HTML file for each design. They open with a double-click,
// without a server and without the internet.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const dist = path.join(here, 'dist');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const listed = [...fs.readFileSync(path.join(here, 'designs.ts'), 'utf8').matchAll(/path: '([^']+)'/g)].map(([, name]) => name);
const folders = listed.filter((name) => fs.existsSync(path.join(here, name, 'index.html')));

/** Builds one page and puts its scripts, styles and fonts into the HTML file itself. */
async function buildPage(page, fileName) {
  const { output } = await build({
    configFile: false,
    root,
    publicDir: false,
    logLevel: 'warn',
    plugins: [react(), tailwindcss()],
    define: { __APP_VERSION__: JSON.stringify(version), __BUILT_DESIGNS__: JSON.stringify(folders) },
    build: {
      write: false,
      cssCodeSplit: false,
      modulePreload: false,
      assetsInlineLimit: () => true,
      chunkSizeWarningLimit: Infinity,
      rollupOptions: { input: path.join(here, page), output: { format: 'iife', inlineDynamicImports: true } },
    },
  });
  const pick = (ending) => output.filter((file) => file.fileName.endsWith(ending));
  const js = pick('.js').map(({ code }) => code).join('\n').replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  // Every browser that runs this reads .woff2, so the older copies of the fonts can go
  const css = pick('.css').map(({ source }) => source).join('\n').replace(/,\s*url\(["']?data:font\/woff;[^)]*\)\s*format\(["']?woff["']?\)/g, '');
  const html = String(pick('.html')[0].source)
    .replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/g, '')
    .replace(/<link\b[^>]*\brel="stylesheet"[^>]*>/g, '')
    .replace('</head>', () => `<style>${css}</style></head>`)
    .replace('</body>', () => `<script>${js}</script></body>`);
  const left = output.filter((file) => !/\.(js|css|html)$/.test(file.fileName)).map((file) => file.fileName);
  if (left.length > 0) throw new Error(`${fileName} would need more files: ${left.join(', ')}`);
  fs.writeFileSync(path.join(dist, fileName), html);
  console.log(`${fileName}  ${(Buffer.byteLength(html, 'utf8') / 1024 / 1024).toFixed(1)} MB`);
}

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist);
await buildPage('index.html', 'index.html');
for (const name of folders) await buildPage(`${name}/index.html`, `${name}.html`);
