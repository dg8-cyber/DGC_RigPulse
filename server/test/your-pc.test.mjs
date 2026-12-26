// Isolated regression tests for the production 3D Overview (`src/components/your-pc/`) and WebP static serving.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const ypcDir = path.join(repoRoot, 'src/components/your-pc');
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function importTs(relPath, stubs = {}) {
  const abs = path.resolve(repoRoot, relPath);
  const res = await esbuild.build({
    entryPoints: [abs],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    define: { __APP_VERSION__: '"1.6.6"' },
    plugins: [
      {
        name: 'virtual-stubs',
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) => {
            if (args.path in stubs) return { path: args.path, namespace: 'stub' };
            return null;
          });
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
            contents: stubs[args.path],
            loader: 'js',
          }));
          build.onLoad({ filter: /your-pc[\\/]+scene\.ts$/ }, (args) => {
            const src = fs
              .readFileSync(args.path, 'utf8')
              .replace(/const files = import\.meta\.glob[\s\S]*?;/, 'const files = {};')
              .replace(/const manifests = import\.meta\.glob[\s\S]*?;/, 'const manifests = {};');
            return { contents: src, loader: 'ts' };
          });
        },
      },
    ],
  });
  return import(`data:text/javascript;base64,${Buffer.from(res.outputFiles[0].text).toString('base64')}`);
}

function readPng(filePath) {
  const buf = fs.readFileSync(filePath);
  let pos = 8;
  let w = 0;
  let h = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    if (type === 'IHDR') {
      w = buf.readUInt32BE(pos + 8);
      h = buf.readUInt32BE(pos + 12);
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(pos + 8, pos + 8 + len));
    }
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      let v = raw[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      if (f === 1) v = (v + a) & 255;
      else if (f === 2) v = (v + b) & 255;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      out[y * stride + x] = v;
    }
  }
  return { w, h, data: out };
}

test('your-pc production lights.ts handles drive boundaries, model disambiguation, slow reasons, and offline state', async () => {
  const { partOfFinding, partsOfSlow, reasonsFor, lightsFor } = await importTs('src/components/your-pc/lights.ts');
  const drives = [
    { drive: 'C:', freeBytes: 50e9, totalBytes: 500e9, usedPct: 90, freePct: 10, tone: 'amber' },
    { drive: 'D:', freeBytes: 500e9, totalBytes: 2000e9, usedPct: 75, freePct: 25, tone: 'emerald' },
    { drive: 'E:', freeBytes: 10e9, totalBytes: 1000e9, usedPct: 99, freePct: 1, tone: 'coral' },
  ];

  assert.deepEqual(
    partsOfSlow([{ area: 'drives', level: 'high', title: 'Drive E: is busy', detail: 'E: was busy 96% of the time.' }], drives),
    []
  );
  assert.deepEqual(
    partsOfSlow([{ area: 'health', level: 'high', title: 'NVMe RAID: 1 (E:) may be failing', detail: 'Samsung SSD: 990 (E:) errors.' }], drives),
    []
  );
  assert.deepEqual(
    partsOfSlow([{ area: 'drives', level: 'high', title: 'Drive D: is busy', detail: 'D: was busy 84% of the time.' }], drives),
    ['driveD']
  );
  assert.equal(
    partOfFinding({ id: 'drive:1', detail: 'Samsung SSD 980 PRO reported wear.' }, drives, ['Samsung SSD 980', 'Samsung SSD 980 PRO']),
    'driveD'
  );
  assert.equal(
    partOfFinding({ id: 'drive:1', detail: 'Samsung SSD 980 PRO 1TB reported wear.' }, drives, ['Samsung SSD 980 PRO 1TB', 'Samsung SSD 980 PRO 1TB']),
    null
  );
  assert.equal(
    reasonsFor([], [{ area: 'apps', level: 'high', title: 'Chrome stopped responding', detail: 'Frozen.' }], drives, []).cpu,
    'Not responding'
  );
  assert.equal(
    reasonsFor([], [{ area: 'processor', level: 'high', title: 'Your processor is running slower than it should', detail: '' }], drives, []).cpu,
    'Running slow'
  );
  assert.equal(
    reasonsFor([], [{ area: 'processor', level: 'high', title: 'A device or its driver is slowing your PC down', detail: '' }], drives, []).cpu,
    'Driver overhead'
  );

  const offLook = lightsFor({
    signals: [{ id: 'cpu', load: Number.NaN }, { id: 'memory', load: 62 }, { id: 'gpu', load: 14 }],
    drives,
    findings: [],
    offline: true,
    checked: 1,
    slow: { running: true, progress: 0.5, result: { state: 'slowed', findings: [{ area: 'memory', level: 'high', title: 'Low RAM', detail: '' }] } },
    hover: 'memory',
    models: [],
  });
  assert.equal(offLook.dim, 0);
  assert.deepEqual(offLook.hover, []);
  assert.equal(offLook.fans, 0);
  assert.equal(offLook.unlit, 0);
  assert.equal(offLook.reveal, -1);
});

test('your-pc stage.ts zero-scale guard, scene.ts sameLook, and Panels.tsx cleaner/chart invariants', async () => {
  const { between, measure } = await importTs('src/components/your-pc/stage.ts');
  const { sameLook, PARTS } = await importTs('src/components/your-pc/scene.ts');
  const formatMod = await importTs('src/lib/format.ts');
  const { matchesDriveTarget, niceCeil } = await importTs('src/components/your-pc/Panels.tsx', {
    react: 'export const useEffect=()=>{},useId=()=>"id",useRef=()=>({current:null}),useState=(x)=>[x,()=>{}];',
    'lucide-react': 'export const ArrowLeft=()=>null,ChevronDown=()=>null;',
    './rigBridge': 'export const act={};export const formatBitrate=(x)=>String(x);export const formatBytes=(x)=>String(x);export const formatTransferRate=(x)=>String(x);export const useAdmin=()=>true,useDrivers=()=>({}),useHardware=()=>({}),useJunk=()=>({}),useProfile=()=>null,useRoute=()=>({go:()=>{}}),useRunningApps=()=>[],useSecurity=()=>({}),useSignals=()=>[],useSlow=()=>({}),useThreads=()=>[];',
  });

  const v = between({ s: 0, tx: 0, ty: 0 }, { s: 0.5, tx: 10, ty: 20 }, [800, 500], 0.5);
  assert.ok(Number.isFinite(v.s) && Number.isFinite(v.tx) && Number.isFinite(v.ty));
  for (const [vw, vh] of [[3440, 1440], [2560, 1080], [2120, 1000]]) {
    const l = measure(vw, vh, true);
    assert.ok(l.panel + 520 < 1220);
  }

  const make = () => ({
    room: 1,
    fans: 1,
    parts: Object.fromEntries(PARTS.map((id) => [id, { on: 1, value: 0.5, tint: [1, 1, 1], recolor: 0 }])),
    hover: [],
    dim: 0,
    reveal: -1,
    low: 1,
    unlit: 1,
  });
  assert.equal(sameLook(make(), make()), true);

  assert.equal(matchesDriveTarget({ id: 'recycle-bin', ok: true, exists: true, bytes: 2e9, paths: ['Shell:RecycleBin'] }, 'C:'), true);
  assert.equal(matchesDriveTarget({ id: 'recycle-bin', ok: true, exists: true, bytes: 2e9, paths: ['Shell:RecycleBin'] }, 'D:'), false);
  assert.equal(matchesDriveTarget({ id: 'x', ok: false, exists: true, bytes: 1000, paths: ['C:\\Temp'] }, 'C:'), false);

  for (const x of [0, 1, 500, 1024]) {
    const maxDisk = Math.max(2048, niceCeil(x * 1.05, 1024));
    const ticks = [0, 0.5, 1].map((f) => formatMod.formatTransferRate(maxDisk * f).replace(/\.0(?= )/, ''));
    assert.equal(new Set(ticks).size, 3);
  }
});

test('your-pc production img/*-id.png GPU light bar spans 0..255 and pins hit exact parts', async () => {
  const { PLACES } = await importTs('src/components/your-pc/stage.ts');
  const { PART_INDEX, PARTS } = await importTs('src/components/your-pc/scene.ts');

  for (const name of ['base', 'cpu', 'memory', 'driveC', 'gpu', 'driveD']) {
    const { w, h, data } = readPng(path.join(ypcDir, 'img', `${name}-id.png`));
    let minB = 255;
    let maxB = 0;
    let count = 0;
    const deciles = new Array(10).fill(0);
    for (let i = 0; i < data.length; i += 4) {
      const part = Math.floor(data[i] / 32);
      const bar = data[i + 1];
      const along = data[i + 2];
      if (part === 4 && bar > 0) {
        count++;
        if (along < minB) minB = along;
        if (along > maxB) maxB = along;
        deciles[Math.min(9, Math.floor((along / 256) * 10))]++;
      }
    }
    assert.ok(count > 500);
    assert.ok(minB <= 10 && maxB >= 245);
    for (let d = 0; d < 10; d++) assert.ok(deciles[d] > 0);
    if (name === 'base') {
      for (const id of PARTS) {
        const [px, py] = PLACES[id].pin;
        const ix = Math.floor((px / 1600) * w);
        const iy = Math.floor((py / 1000) * h);
        assert.equal(Math.floor(data[(iy * w + ix) * 4] / 32), PART_INDEX[id]);
      }
    }
  }
});

test('server/index.mjs serves .webp static assets with image/webp MIME and immutable cache', () => {
  const serverSrc = fs.readFileSync(path.join(repoRoot, 'server/index.mjs'), 'utf8');
  assert.match(serverSrc, /'\.webp':\s*'image\/webp'/);
  assert.match(serverSrc, /IMMUTABLE_ASSET_EXTS\s*=\s*new Set\([^)]*'\.webp'/);
});

test('pcChecks.ts runs queued force:true re-checks even while a non-forced run is active', async () => {
  const calls = [];
  let releaseDrivers;
  const driversPending = new Promise((r) => { releaseDrivers = r; });
  globalThis.window = { setTimeout, clearTimeout };
  const mod = await importTs('src/lib/pcChecks.ts', {
    react: 'export const useSyncExternalStore = (_s, g) => g();',
    './api': `
      export async function apiGet(p) {
        globalThis.__pcCheckCalls.push(p);
        if (p === '/api/drivers/inventory') {
          await globalThis.__driversPending;
          return { totalCount: 1, problems: [] };
        }
        return { checks: [] };
      }
    `,
  });
  globalThis.__pcCheckCalls = calls;
  globalThis.__driversPending = driversPending;
  mod.recordPcCheckResult('security', { security: { checks: [] } });
  const running = mod.checkPc('drivers', { force: false });
  await new Promise((r) => setTimeout(r, 10));
  const forced = mod.checkPc('security', { force: true });
  releaseDrivers();
  await Promise.all([running, forced]);
  delete globalThis.__pcCheckCalls;
  delete globalThis.__driversPending;
  assert.deepEqual(calls, ['/api/drivers/inventory', '/api/security/checkup']);
});
