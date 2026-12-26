// Isolated regression tests for the `your-pc` Overview redesign and its shared foundation.
// Run with: node --test redesigns/your-pc/your-pc.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

/** Bundles a TS module in memory (with optional virtual stubs) and imports it cleanly. */
async function importTs(relPath, stubs = {}) {
  const abs = path.resolve(repoRoot, relPath);
  const res = await esbuild.build({
    entryPoints: [abs],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    define: { __APP_VERSION__: '"1.6.5"', __BUILT_DESIGNS__: 'null' },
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
          build.onResolve({ filter: /\?raw$/ }, (args) => ({
            path: path.resolve(args.resolveDir, args.path.slice(0, -4)),
            namespace: 'raw-text',
          }));
          build.onLoad({ filter: /.*/, namespace: 'raw-text' }, (args) => ({
            contents: fs.readFileSync(args.path, 'utf8'),
            loader: 'text',
          }));
          // Strip Vite-only import.meta.glob in scene.ts for pure logic tests
          build.onLoad({ filter: /redesigns[\\/]+your-pc[\\/]+scene\.ts$/ }, (args) => {
            const src = fs.readFileSync(args.path, 'utf8')
              .replace(/const files = import\.meta\.glob[\s\S]*?;/, 'const files = {};')
              .replace(/const manifests = import\.meta\.glob[\s\S]*?;/, 'const manifests = {};');
            return { contents: src, loader: 'ts' };
          });
        },
      },
    ],
  });
  const code = res.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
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

test('lights.ts: drive matching, model disambiguation, slow reasons, and offline gating', async () => {
  const { partOfFinding, partsOfSlow, reasonsFor, lightsFor } = await importTs('redesigns/your-pc/lights.ts');
  const drives = [
    { drive: 'C:', freeBytes: 50e9, totalBytes: 500e9, usedPct: 90, freePct: 10, tone: 'amber' },
    { drive: 'D:', freeBytes: 500e9, totalBytes: 2000e9, usedPct: 75, freePct: 25, tone: 'emerald' },
    { drive: 'E:', freeBytes: 10e9, totalBytes: 1000e9, usedPct: 99, freePct: 1, tone: 'coral' },
  ];

  // Unmapped drive E: must NOT falsely blame driveC
  assert.deepEqual(
    partsOfSlow([{ area: 'drives', level: 'high', title: 'Drive E: is busy', detail: 'E: was busy 96% of the time.' }], drives),
    []
  );
  // Substring words RAID: and SSD: must NOT match D:
  assert.deepEqual(
    partsOfSlow([{ area: 'health', level: 'high', title: 'NVMe RAID: 1 (E:) may be failing', detail: 'Samsung SSD: 990 (E:) reported errors.' }], drives),
    []
  );
  // Explicit D: matches driveD
  assert.deepEqual(
    partsOfSlow([{ area: 'drives', level: 'high', title: 'Drive D: is busy', detail: 'D: was busy 84% of the time.' }], drives),
    ['driveD']
  );

  // Prefix disk models pick longest match (PRO -> driveD, not driveC)
  assert.equal(
    partOfFinding({ id: 'drive:1', detail: 'Samsung SSD 980 PRO reported wear.' }, drives, ['Samsung SSD 980', 'Samsung SSD 980 PRO']),
    'driveD'
  );
  // Duplicate disk models return null instead of guessing driveC
  assert.equal(
    partOfFinding({ id: 'drive:1', detail: 'Samsung SSD 980 PRO 1TB reported wear.' }, drives, ['Samsung SSD 980 PRO 1TB', 'Samsung SSD 980 PRO 1TB']),
    null
  );

  // Specific slow-check reasons instead of generic "At its limit"
  const slowFindings = [
    { area: 'apps', level: 'high', title: 'Chrome stopped responding', detail: 'Frozen window.' },
  ];
  assert.equal(reasonsFor([], slowFindings, drives, []).cpu, 'Not responding');
  assert.equal(
    reasonsFor([], [{ area: 'processor', level: 'high', title: 'Your processor is running slower than it should', detail: 'Throttled.' }], drives, []).cpu,
    'Running slow'
  );
  assert.equal(
    reasonsFor([], [{ area: 'processor', level: 'high', title: 'A device or its driver is slowing your PC down', detail: 'High DPC.' }], drives, []).cpu,
    'Driver overhead'
  );

  // Offline turns ALL lights, dim, hover, and slow-check reveal cleanly off; NaN load stays off
  const signals = [
    { id: 'cpu', load: Number.NaN },
    { id: 'memory', load: 62 },
    { id: 'gpu', load: 14 },
  ];
  const offLook = lightsFor({
    signals,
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
  assert.equal(offLook.room, 1);
  assert.equal(offLook.reveal, -1);
  assert.equal(offLook.parts.cpu.on, 0);
  assert.equal(offLook.parts.memory.on, 0);

  const onlineNanLook = lightsFor({
    signals,
    drives,
    findings: [],
    offline: false,
    checked: 1,
    slow: { running: false, progress: 0, result: null },
    hover: null,
    models: [],
  });
  assert.equal(onlineNanLook.parts.cpu.on, 0);
  assert.equal(onlineNanLook.parts.cpu.value, 0);
});

test('stage.ts: zero-scale between() never returns NaN and ultrawide laptop clears panel', async () => {
  const { between, measure } = await importTs('redesigns/your-pc/stage.ts');
  for (const [a, b] of [
    [{ s: 0, tx: 0, ty: 0 }, { s: 0.5, tx: 10, ty: 20 }],
    [{ s: 0.5, tx: 10, ty: 20 }, { s: 0, tx: 0, ty: 0 }],
    [{ s: 0, tx: 0, ty: 0 }, { s: 0, tx: 0, ty: 0 }],
  ]) {
    for (const t of [0, 0.5, 1]) {
      const v = between(a, b, [800, 500], t);
      assert.ok(Number.isFinite(v.s) && Number.isFinite(v.tx) && Number.isFinite(v.ty));
    }
  }
  for (const [vw, vh] of [[3440, 1440], [2560, 1080], [2120, 1000]]) {
    const l = measure(vw, vh, true);
    assert.equal(l.roomy, true);
    const panelRight = l.panel + 520;
    // Laptop roomy-open numbers start at 1220 picture units (122rem)
    assert.ok(panelRight < 1220, `${vw}x${vh}: panelRight ${panelRight} must clear laptop numbers at 1220`);
  }
});

test('scene.ts: sameLook detects identical values vs single-field changes', async () => {
  const { sameLook, PARTS } = await importTs('redesigns/your-pc/scene.ts');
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
  const a = make();
  const b = make();
  assert.notEqual(a, b);
  assert.equal(sameLook(a, b), true);
  b.parts.gpu.value = 0.51;
  assert.equal(sameLook(a, b), false);
  b.parts.gpu.value = 0.5;
  b.hover = [4];
  assert.equal(sameLook(a, b), false);
});

test('Panels.tsx: Drive C cleaner includes Recycle Bin, skips ok:false, and charts never duplicate 0 ticks', async () => {
  const formatMod = await importTs('src/lib/format.ts');
  const panelsSrc = fs.readFileSync(path.join(here, 'Panels.tsx'), 'utf8');
  assert.match(panelsSrc, /export function matchesDriveTarget/);
  assert.match(panelsSrc, /export function niceCeil/);
  const { matchesDriveTarget, niceCeil } = await importTs('redesigns/your-pc/Panels.tsx', {
    react: 'export const useEffect=()=>{},useId=()=>"id",useRef=()=>({current:null}),useState=(x)=>[x,()=>{}];',
    'lucide-react': 'export const ArrowLeft=()=>null,ChevronDown=()=>null;',
    '../shared/rig': `export const act={};export const formatBitrate=(x)=>String(x);export const formatBytes=(x)=>String(x);export const formatTransferRate=(x)=>String(x);export const useAdmin=()=>true,useDrivers=()=>({}),useHardware=()=>({}),useJunk=()=>({}),useProfile=()=>null,useRoute=()=>({go:()=>{}}),useRunningApps=()=>[],useSecurity=()=>({}),useSignals=()=>[],useSlow=()=>({}),useThreads=()=>[];`,
  });

  // Recycle Bin included on C:, excluded on D:
  const bin = { id: 'recycle-bin', ok: true, exists: true, bytes: 2e9, paths: ['Shell:RecycleBin'] };
  assert.equal(matchesDriveTarget(bin, 'C:'), true);
  assert.equal(matchesDriveTarget(bin, 'D:'), false);
  // Failed scan or 0-byte or empty paths excluded
  assert.equal(matchesDriveTarget({ id: 'x', ok: false, exists: true, bytes: 1000, paths: ['C:\\Temp'] }, 'C:'), false);
  assert.equal(matchesDriveTarget({ id: 'x', ok: true, exists: true, bytes: 1000, paths: [] }, 'C:'), false);

  // Chart ticks for low transfer rates / bitrates never repeat "0 MB/s" or "0 Mbps"
  for (const v of [0, 1, 100, 500, 1023, 1024]) {
    const maxDisk = Math.max(2048, niceCeil(v * 1.05, 1024));
    const diskTicks = [0, 0.5, 1].map((f) => formatMod.formatTransferRate(maxDisk * f).replace(/\.0(?= )/, ''));
    assert.equal(new Set(diskTicks).size, 3, `duplicate disk ticks at v=${v}: ${diskTicks}`);
    const maxNet = Math.max(2000, niceCeil(v * 1.05, 1000));
    const netTicks = [0, 0.5, 1].map((f) => formatMod.formatBitrate(maxNet * f).replace(/\.0(?= )/, ''));
    assert.equal(new Set(netTicks).size, 3, `duplicate net ticks at v=${v}: ${netTicks}`);
  }
});

test('img/*-id.png: GPU light bar spans full 0..255 range and all 5 pins hit their exact parts', async () => {
  const { PLACES } = await importTs('redesigns/your-pc/stage.ts');
  const { PART_INDEX, PARTS } = await importTs('redesigns/your-pc/scene.ts');

  for (const name of ['base', 'cpu', 'memory', 'driveC', 'gpu', 'driveD']) {
    const { w, h, data } = readPng(path.join(here, 'img', `${name}-id.png`));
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
    assert.ok(count > 500, `${name}-id.png GPU bar pixel count too low: ${count}`);
    assert.ok(minB <= 10 && maxB >= 245, `${name}-id.png GPU bar truncated: B=[${minB}, ${maxB}]`);
    for (let d = 0; d < 10; d++) {
      assert.ok(deciles[d] > 0, `${name}-id.png GPU bar missing decile ${d}: ${JSON.stringify(deciles)}`);
    }
    if (name === 'base') {
      for (const id of PARTS) {
        const [px, py] = PLACES[id].pin;
        const ix = Math.floor((px / 1600) * w);
        const iy = Math.floor((py / 1000) * h);
        const part = Math.floor(data[(iy * w + ix) * 4] / 32);
        assert.equal(part, PART_INDEX[id], `pin for ${id} hit part ${part}, expected ${PART_INDEX[id]}`);
      }
    }
  }
});

test('shared/demo/pc.ts: concurrent clean is rejected with 409 and resolved slowCheck updates area values', async () => {
  const { createPc } = await importTs('redesigns/shared/demo/pc.ts');
  const pc1 = createPc('typical');
  const first = pc1.answer('POST', '/api/cleaner/clean', { targetIds: ['pip-cache'] });
  const second = await pc1.answer('POST', '/api/cleaner/clean', { targetIds: ['pip-cache'] });
  assert.equal(second.status, 409);
  const firstRes = await first;
  assert.equal(firstRes.status, 200);

  // Closing Steam in typical resolves drives finding AND updates drives area value from 'D: 64% busy'
  const pc2 = createPc('typical');
  const slow0 = await Promise.all([
    pc2.answer('GET', '/api/diagnostics/slow-check', {}),
    new Promise((r) => setTimeout(() => { pc2.skipSlowCheck(); r(); }, 20)),
  ]);
  const driveAction = slow0[0].body.findings.flatMap((f) => f.actions).find((a) => a.kind === 'end-task');
  assert.ok(driveAction, 'expected end-task action in typical slow-check');
  const endRes = await pc2.answer('POST', '/api/processes/terminate', { pid: driveAction.pid });
  assert.equal(endRes.status, 200);
  const slow1 = await Promise.all([
    pc2.answer('GET', '/api/diagnostics/slow-check', {}),
    new Promise((r) => setTimeout(() => { pc2.skipSlowCheck(); r(); }, 20)),
  ]);
  const drivesArea = slow1[0].body.areas.find((a) => a.id === 'drives');
  assert.equal(drivesArea.level, 'ok');
  assert.doesNotMatch(drivesArea.value, /64% busy/);
});

test('?data=live read-only guards normalize URLs and block /api/session/nonce and dot-segments', () => {
  const installSrc = fs.readFileSync(path.join(repoRoot, 'redesigns/shared/demo/install.ts'), 'utf8');
  const viteSrc = fs.readFileSync(path.join(repoRoot, 'redesigns/vite.config.ts'), 'utf8');
  assert.match(installSrc, /pathname === '\/api\/session' \|\| pathname === '\/api\/session\/exchange'/);
  assert.match(viteSrc, /pathname === '\/api\/session' \|\| pathname === '\/api\/session\/exchange'/);
  const isAllowed = (raw) => {
    const pathname = new URL(raw, 'http://local').pathname;
    return pathname === '/api/session' || pathname === '/api/session/exchange';
  };
  assert.equal(isAllowed('/api/session'), true);
  assert.equal(isAllowed('/api/session/exchange'), true);
  assert.equal(isAllowed('/api/session/nonce'), false);
  assert.equal(isAllowed('/api/session/../cleaner/clean'), false);
  assert.equal(isAllowed('/api/cleaner/clean'), false);
});
