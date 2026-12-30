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
            resolveDir: repoRoot,
          }));
          build.onLoad({ filter: /your-pc[\\/]+(scene|hardware-scene)\.ts$/ }, (args) => {
            const src = fs
              .readFileSync(args.path, 'utf8')
              .replace(/const files = import\.meta\.glob[\s\S]*?;/, 'const files = globalThis.__hwTestFiles ?? {};')
              .replace(/const manifests = import\.meta\.glob[\s\S]*?;/, 'const manifests = globalThis.__hwTestManifests ?? {};');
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
    './rigBridge': 'export const act={};export const countInWords=(n)=>String(n),joinWords=(a)=>a.join(", ");export const formatBitrate=(x)=>String(x);export const formatBytes=(x)=>String(x);export const formatTransferRate=(x)=>String(x);export const useAdmin=()=>true,useDrivers=()=>({}),useHardware=()=>({}),useJunk=()=>({}),useProfile=()=>null,useRoute=()=>({go:()=>{}}),useRunningApps=()=>[],useSecurity=()=>({}),useSignals=()=>[],useSlow=()=>({}),useThreads=()=>[];',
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

test('server/index.mjs serves .webp static assets and hashed /assets/*.png with immutable cache', () => {
  const serverSrc = fs.readFileSync(path.join(repoRoot, 'server/index.mjs'), 'utf8');
  assert.match(serverSrc, /'\.webp':\s*'image\/webp'/);
  assert.match(serverSrc, /IMMUTABLE_ASSET_EXTS\s*=\s*new Set\([^)]*'\.webp'/);
  assert.match(serverSrc, /ext === '\.png' && reqPath\.startsWith\('\/assets\/'\)/);
});

test('hardware-data.ts matchDisks, drive sorting, sizeOf, and shortDisk handle real & edge PC configs', async () => {
  const { matchDisks, makerOf, rowsOf, shortDisk, sizeOf } = await importTs('src/components/your-pc/hardware-data.ts', {
    './rigBridge': 'export { formatBytes } from "./src/lib/format.ts";',
  });
  // Real PC single-drive size fallback (no driveLetters) + OS-mapped identical 2TB drives
  const realDisk = {
    deviceId: '0',
    model: 'CT2000P3SSD8',
    mediaType: 'SSD',
    busType: 'NVMe',
    sizeBytes: 2000398934016,
    healthStatus: 'Healthy',
    operationalStatus: 'OK',
    firmwareVersion: 'P9CR30D',
  };
  const realVol = {
    drive: 'C:',
    label: '',
    totalBytes: 1999299932160,
    freeBytes: 1092397248512,
    usedPct: 45.36,
    freePct: 54.64,
    tone: 'ok',
  };
  const legacyMatch = matchDisks([realDisk], [realVol]);
  assert.deepEqual(legacyMatch[0].volumes.map((v) => v.drive), ['C:']);

  // Two identical 2TB drives matched via OS driveLetters (impossible by size alone)
  const identDisks = [
    { ...realDisk, deviceId: '0', model: 'Samsung 990 PRO 2TB', driveLetters: ['D:'] },
    { ...realDisk, deviceId: '1', model: 'Samsung 990 PRO 2TB', driveLetters: ['C:'] },
  ];
  const identVols = [
    realVol,
    { ...realVol, drive: 'D:', usedPct: 80, freePct: 20 },
  ];
  const identMatch = matchDisks(identDisks, identVols);
  assert.deepEqual(identMatch[0].volumes.map((v) => v.drive), ['D:']);
  assert.deepEqual(identMatch[1].volumes.map((v) => v.drive), ['C:']);

  // Multi-partition disk + unmounted disk: unmounted disk must NOT steal a volume or sort ahead of C:
  const multiHw = {
    scannedAt: new Date().toISOString(),
    cpu: { name: 'AMD Ryzen 9 9950X3D 16-Core Processor', manufacturer: 'AMD', socket: 'AM5', cores: 16, threads: 32, maxClockMhz: 4300, l2CacheKb: 16384, l3CacheKb: 131072, virtualizationEnabled: true },
    motherboard: { manufacturer: 'Micro-Star International Co., Ltd.', product: 'MAG B650 TOMAHAWK WIFI', secureBoot: true, tpmPresent: true, tpmReady: true },
    os: { caption: 'Microsoft Windows 11 Pro', version: '10.0.26300', build: '26300', architecture: '64-bit', installDate: '2026-09-07' },
    gpus: [{ name: 'AMD Radeon RX 7900 XTX', vendor: 'AMD', driverVersion: '32.0', driverDate: '2026-12-13', vramBytes: 25753026560, resolution: '3440x1440', refreshRateHz: 240, videoProcessor: 'RX 7900 XTX', status: 'OK' }],
    memory: { totalInstalledBytes: 34359738368, usableBytes: 33395503104, modules: [] },
    storage: [
      { ...realDisk, deviceId: '0', model: 'CT2000P3PSSD8', driveLetters: [] },
      { ...realDisk, deviceId: '1', model: 'CT2000P3SSD8', driveLetters: ['C:', 'D:'] },
    ],
    network: [{ name: 'Ethernet', description: 'Realtek Gaming 2.5GbE Family Controller', status: 'Up', linkSpeed: '1 Gbps', mac: '00-11-22-33-44-55' }],
    batteries: [],
  };
  const rows = rowsOf(multiHw, identVols);
  const driveRows = rows.filter((r) => r.kind === 'drive');
  assert.equal(driveRows[0].name, 'Drive C: D:');
  assert.equal(driveRows[0].part, 3);
  assert.equal(driveRows[1].name, 'Second drive');
  assert.equal(driveRows[1].part, 5);
  assert.equal(driveRows[1].disk.volumes.length, 0);

  // sizeOf matches Overview 1024**4 threshold, shortDisk preserves Crucial Plus, and makerOf shortens MSI/ASUS
  assert.equal(sizeOf(1_000_204_886_016), '932 GB');
  assert.equal(shortDisk('CT2000P3SSD8'), 'Crucial P3');
  assert.equal(shortDisk('CT2000P3PSSD8'), 'Crucial P3 Plus');
  assert.equal(makerOf('Micro-Star International Co., Ltd.'), 'MSI');
  assert.equal(makerOf('ASUSTeK COMPUTER INC.'), 'ASUS');
});

test('hardware-img lossless VP8L floors, exact 7-part pin projection, and full light bars', async () => {
  const { PIN_POINTS } = await importTs('src/components/your-pc/hardware-data.ts', {
    './rigBridge': 'export { formatBytes } from "./src/lib/format.ts";',
  });
  const hwImgDir = path.join(ypcDir, 'hardware-img');

  // Requirement #5: room and fans layers MUST remain lossless VP8L (never lossy VP8)
  for (const name of ['hw-room.webp', 'hw-fans.webp', 'hw-wide-room.webp', 'hw-wide-fans.webp']) {
    const buf = fs.readFileSync(path.join(hwImgDir, name));
    assert.equal(buf.toString('ascii', 0, 4), 'RIFF', `${name} must be RIFF WebP`);
    assert.equal(buf.toString('ascii', 8, 12), 'WEBP', `${name} must be WEBP`);
    let pos = 12;
    const chunks = [];
    while (pos + 8 <= buf.length) {
      const tag = buf.toString('ascii', pos, pos + 4);
      const len = buf.readUInt32LE(pos + 4);
      chunks.push(tag);
      pos += 8 + len + (len & 1);
    }
    assert.ok(chunks.includes('VP8L') && !chunks.includes('VP8 '), `${name} must remain lossless VP8L (chunks: ${chunks.join(',')})`);
  }

  const cams = { hw: { zoom: 3.15, shift: [0.02, -0.085], frame: [1600, 1000] }, 'hw-wide': { zoom: 3.6, shift: [0, -0.06], frame: [3440, 1290] } };
  const project = (shot, p) => {
    const { zoom, shift, frame: [W, H] } = cams[shot];
    const A = (11 * Math.PI) / 180, E = (15 * Math.PI) / 180, look = [0.05, 2.5, 0.1];
    const dir = [Math.sin(A) * Math.cos(E), Math.sin(E), Math.cos(A) * Math.cos(E)];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const eye = look.map((x, i) => x + dir[i] * 26), f = dir.map((x) => -x);
    const rr = [f[1] * 0 - f[2] * 1, f[2] * 0 - f[0] * 0, f[0] * 1 - f[1] * 0], n = Math.hypot(...rr), r = rr.map((x) => x / n);
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    const v = p.map((x, i) => x - eye[i]), z = dot(v, f);
    return [W / 2 + ((dot(v, r) / z) * zoom + shift[0]) * H, H / 2 - ((dot(v, u) / z) * zoom + shift[1]) * H];
  };

  for (const shot of ['hw', 'hw-wide']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(hwImgDir, `${shot}.json`), 'utf8'));
    assert.ok(fs.existsSync(path.join(hwImgDir, manifest.id)));
    for (const layer of manifest.layers) {
      if (layer.file) assert.ok(fs.existsSync(path.join(hwImgDir, layer.file)));
    }
    const { w, h, data } = readPng(path.join(hwImgDir, `${shot}-id.png`));
    const [fw, fh] = cams[shot].frame;
    for (const [partStr, info] of Object.entries(PIN_POINTS)) {
      const partNum = Number(partStr);
      const [px, py] = project(shot, info.p);
      const ix = Math.floor((px / fw) * w);
      const iy = Math.floor((py / fh) * h);
      assert.equal(Math.floor(data[(iy * w + ix) * 4] / 32), partNum, `${shot} pin ${partNum} must hit part ${partNum}`);
    }
    // Verify all 5 animated bars span near 0..255
    for (const partNum of [1, 2, 3, 4, 5]) {
      let minB = 255, maxB = 0, count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (Math.floor(data[i] / 32) === partNum && data[i + 1] > 0) {
          count++;
          if (data[i + 2] < minB) minB = data[i + 2];
          if (data[i + 2] > maxB) maxB = data[i + 2];
        }
      }
      assert.ok(count > 100 && minB <= 10 && maxB >= 245, `${shot} part ${partNum} bar must span full range`);
    }
  }
});

test('hardware-scene.ts enforces sameLook dedupe, part 6 uL7 guard, and zero WebGL2 leaks on destroy', async () => {
  const stats = { texCreated: 0, texDeleted: 0, fbCreated: 0, fbDeleted: 0, progCreated: 0, progDeleted: 0, shaderCreated: 0, shaderDeleted: 0, mipmaps: 0, lastUW: null };
  let rafId = 0;
  const rafQueue = new Map();
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevImg = globalThis.Image;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  const prevMM = globalThis.matchMedia;

  globalThis.__hwTestFiles = { './hardware-img/hw-id.png': 'id.png', './hardware-img/hw-room.webp': 'room.webp' };
  globalThis.__hwTestManifests = {
    './hardware-img/hw.json': {
      name: 'hw',
      width: 64,
      height: 64,
      k: 1,
      center: [0, 0],
      scale: 16,
      id: 'hw-id.png',
      layers: [
        { group: 'room', file: 'hw-room.webp', x: 0, y: 0, w: 64, h: 64 },
        ...Array.from({ length: 7 }, (_, i) => ({ group: `g${i + 1}`, empty: true })),
      ],
    },
  };

  try {
    globalThis.window = { devicePixelRatio: 1 };
    globalThis.matchMedia = () => ({ matches: true });
    globalThis.requestAnimationFrame = (cb) => { const id = ++rafId; rafQueue.set(id, cb); return id; };
    globalThis.cancelAnimationFrame = (id) => { rafQueue.delete(id); };
    globalThis.Image = class {
      set src(v) { this._src = v; }
      decode() { return Promise.resolve(); }
    };
    globalThis.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          imageSmoothingEnabled: false,
          drawImage: () => {},
          getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        }),
      }),
    };

    const gl = {
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
      TEXTURE_2D: 5, UNPACK_COLORSPACE_CONVERSION_WEBGL: 6, NONE: 7, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 8,
      RGBA8: 9, RGBA16F: 10, RGBA: 11, UNSIGNED_BYTE: 12, NEAREST: 13, LINEAR: 14,
      LINEAR_MIPMAP_LINEAR: 15, TEXTURE_MIN_FILTER: 16, TEXTURE_MAG_FILTER: 17,
      TEXTURE_WRAP_S: 18, TEXTURE_WRAP_T: 19, CLAMP_TO_EDGE: 20, FRAMEBUFFER: 21,
      COLOR_ATTACHMENT0: 22, TEXTURE0: 100, TEXTURE8: 108, TRIANGLES: 23,
      getExtension: () => ({}),
      isContextLost: () => false,
      createProgram: () => ({ id: ++stats.progCreated }),
      deleteProgram: () => { stats.progDeleted++; },
      createShader: () => ({ id: ++stats.shaderCreated }),
      deleteShader: () => { stats.shaderDeleted++; },
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      attachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      createTexture: () => ({ id: ++stats.texCreated }),
      deleteTexture: () => { stats.texDeleted++; },
      bindTexture: () => {},
      pixelStorei: () => {},
      texImage2D: () => {},
      texStorage2D: () => {},
      texParameteri: () => {},
      createFramebuffer: () => ({ id: ++stats.fbCreated }),
      deleteFramebuffer: () => { stats.fbDeleted++; },
      bindFramebuffer: () => {},
      framebufferTexture2D: () => {},
      viewport: () => {},
      useProgram: () => {},
      activeTexture: () => {},
      getUniformLocation: (_p, name) => name,
      uniform1i: () => {},
      uniform1f: () => {},
      uniform2f: () => {},
      uniform4f: () => {},
      uniform4fv: () => {},
      uniform1fv: (loc, arr) => { if (loc === 'uW') stats.lastUW = Array.from(arr); },
      drawArrays: () => {},
      generateMipmap: () => { stats.mipmaps++; },
    };
    const canvas = {
      width: 64,
      height: 64,
      clientWidth: 64,
      clientHeight: 64,
      getContext: () => gl,
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const { HardwareScene } = await importTs('src/components/your-pc/hardware-scene.ts');
    const { PARTS } = await importTs('src/components/your-pc/scene.ts');
    const makeLook = (hover = [], dim = 0) => ({
      room: 1,
      fans: 1,
      parts: Object.fromEntries(PARTS.map((id) => [id, { on: 1, value: 0.5, tint: [1, 1, 1], recolor: 0 }])),
      hover,
      dim,
      reveal: -1,
      low: 1,
      unlit: 1,
    });

    const flushRaf = () => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(performance.now());
    };

    const sc = new HardwareScene(canvas);
    assert.equal(await sc.use('hw'), true);
    for (let i = 0; i < 10; i++) {
      sc.setLook(makeLook());
      flushRaf();
    }
    // Identical Look objects must compose only once
    assert.equal(stats.mipmaps, 1);

    // Hovering Mainboard (part 6) must NOT boost uW[7] (hw-off.webp)
    sc.setLook(makeLook([6], 1));
    flushRaf();
    assert.ok(stats.lastUW[7] < 0.5, `Expected uW[7] dimmed (<0.5), got ${stats.lastUW[7]}`);

    sc.destroy();
    assert.equal(stats.texDeleted, stats.texCreated);
    assert.equal(stats.fbDeleted, stats.fbCreated);
    assert.equal(stats.progDeleted, stats.progCreated);
    assert.equal(stats.shaderDeleted, stats.shaderCreated);
  } finally {
    delete globalThis.__hwTestFiles;
    delete globalThis.__hwTestManifests;
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.Image = prevImg;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
    globalThis.matchMedia = prevMM;
  }
});

test('Hardware production integration obeys CEO click-only & CSS isolation invariants', () => {
  const hwTsx = fs.readFileSync(path.join(ypcDir, 'Hardware.tsx'), 'utf8');
  const hwCss = fs.readFileSync(path.join(ypcDir, 'hardware.css'), 'utf8');
  const shellTsx = fs.readFileSync(path.join(ypcDir, 'YourPcShell.tsx'), 'utf8');

  // No ArrowLeft / ArrowRight keyboard shortcuts or kbd badges
  assert.doesNotMatch(hwTsx, /['"]Arrow(?:Left|Right)['"]/);
  assert.doesNotMatch(hwCss, /\bkbd\b/);

  // your-pc.css imported before Hardware (hardware.css) in YourPcShell.tsx
  assert.ok(shellTsx.indexOf("import './your-pc.css';") < shellTsx.indexOf("import { Hardware } from './Hardware';"));

  // Every non-comment, non-@ rule in hardware.css is strictly scoped under .ypc-shell.ypc-hardware
  const stripped = hwCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = stripped
    .split('{')
    .slice(0, -1)
    .map((chunk) => chunk.split('}').pop().trim())
    .filter((s) => s && !s.startsWith('@') && s !== 'to' && s !== 'from');
  for (const sel of selectors) {
    for (const part of sel.split(',')) {
      assert.match(part.trim(), /^\.ypc-shell\.ypc-hardware\b/, `Unscoped selector in hardware.css: ${part.trim()}`);
    }
  }
});

test('rigBridge.ts useHardware exits loading with retryable error when boot checkPc fails', async () => {
  const prevWin = globalThis.window;
  globalThis.window = { setTimeout, clearTimeout };
  const effects = [];
  globalThis.__rbApiShouldFail = true;
  try {
    const mod = await importTs('src/components/your-pc/rigBridge.ts', {
      react: `
        export const createContext = (d) => ({ _d: d });
        export const useContext = (c) => c._d;
        export const useCallback = (fn) => fn;
        export const useMemo = (fn) => fn();
        export const useRef = (init) => ({ current: init });
        export const useState = (init) => [typeof init === 'function' ? init() : init, () => {}];
        export const useEffect = (fn) => { globalThis.__rbEffects.push(fn); };
        export const useSyncExternalStore = (_s, get) => get();
      `,
      '../../lib/account': 'export const checkAccountAgain = async () => {}; export const useAccount = () => ({ account: null, checking: false }); export const usePersonalOffReason = () => null;',
      '../../lib/useJobs': 'export const useJobs = () => [];',
      '../../lib/api': `
        export class ApiRequestError extends Error {
          constructor(m, s, o, p) { super(m); this.status = s; this.output = o; this.payload = p; }
        }
        export async function apiGet(p) {
          if (p.startsWith('/api/hardware')) {
            if (globalThis.__rbApiShouldFail) throw new Error('hardware offline');
            return { hardware: { scannedAt: new Date().toISOString(), cpu: { name: 'CPU', manufacturer: '', socket: 'AM5', cores: 8, threads: 16, maxClockMhz: 4000, l2CacheKb: null, l3CacheKb: null, virtualizationEnabled: true }, motherboard: {}, os: { caption: 'Win11', version: '10', build: '26300', architecture: '64-bit', installDate: null }, gpus: [], memory: { totalInstalledBytes: 0, usableBytes: 0, modules: [] }, storage: [], network: [] } };
          }
          return { checks: [], targets: [], totalCount: 0, problems: [], summary: { bsodPowerCount: 0 }, unreadable: [] };
        }
        export async function apiPost() { return {}; }
      `,
      '../../lib/useSlowCheck': 'export const SLOW_CHECK_SECONDS = 30; export const closeSlowCheck = () => {}; export const startSlowCheck = () => {}; export const useSlowCheck = () => ({ startedAt: null, result: null, error: null });',
      '../../lib/useTelemetry': 'export const beginUpdateRestart = () => {}; export const refreshTelemetrySnapshot = async () => {}; export const retryTelemetryStream = async () => {}; export const useDisks = () => []; export const useRunningApps = () => []; export const useTelemetry = () => ({ telemetry: null, cpuHistory: [], ramHistory: [], gpuHistory: [], diskIoHistory: [], netIoHistory: [], sessionPeaks: {} }); export const useTelemetryStatus = () => ({ connected: true, connectionError: null, updatingToVersion: null }); export const useUpdatingToVersion = () => null;',
    });
    const pcChecks = await importTs('src/lib/pcChecks.ts', {
      react: 'export const useSyncExternalStore = (_s, get) => get();',
      './api': `
        export async function apiGet(p) {
          if (p.startsWith('/api/hardware') && globalThis.__rbApiShouldFail) throw new Error('hardware offline');
          return { hardware: { scannedAt: '', cpu: {}, motherboard: {}, os: {}, gpus: [], memory: { modules: [] }, storage: [], network: [] }, checks: [], targets: [], problems: [], summary: { bsodPowerCount: 0 }, unreadable: [] };
        }
      `,
    });
    // Use rigBridge's own verdict.checkAgain() so both modules share the bundled pcChecks store
    globalThis.__rbEffects = effects;
    mod.useVerdict().checkAgain();
    await new Promise((r) => setTimeout(r, 40));
    const failedRes = mod.useHardware();
    assert.equal(failedRes.loading, false, 'Must not spin forever when boot checkPc failed');
    assert.ok(failedRes.error && /try again/i.test(failedRes.error), `Expected retryable error, got: ${failedRes.error}`);

    // Now verify recovery clears error when reload succeeds
    globalThis.__rbApiShouldFail = false;
    failedRes.reload();
    await new Promise((r) => setTimeout(r, 40));
    const recovered = mod.useHardware();
    assert.equal(recovered.loading, false);
    assert.equal(recovered.error, undefined);
    assert.ok(recovered.data);
    void pcChecks;
  } finally {
    delete globalThis.__rbApiShouldFail;
    delete globalThis.__rbEffects;
    globalThis.window = prevWin;
  }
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

test('CleanTune.tsx helpers: drawerOf, onDrive (incl. Shell:RecycleBin), and serviceQuestion', async () => {
  const { drawerOf, onDrive, serviceQuestion } = await importTs('src/components/your-pc/CleanTune.tsx', {
    react:
      'export const useCallback=(f)=>f,useEffect=()=>{},useLayoutEffect=()=>{},useRef=(x)=>({current:x}),useState=(x)=>[typeof x==="function"?x():x,()=>{}];',
    'lucide-react':
      'export const ArrowUp=null,Check=null,File=null,ChevronLeft=null,ChevronRight=null,CircleAlert=null,Download=null,ExternalLink=null,Eye=null,Folder=null,FolderOpen=null,HardDrive=null,Minus=null,Power=null,Settings2=null,Shield=null,Trash2=null,TriangleAlert=null,Undo2=null,Upload=null,X=null;',
    './rigBridge':
      'export const act={},countInWords=(n)=>String(n),joinWords=(a)=>a.join(", "),formatBytes=(b)=>String(b),needsConfirm=()=>null,useAdmin=()=>true,useConnection=()=>({}),useDrives=()=>[],useFolder=()=>({}),useHardware=()=>({}),useJunk=()=>({}),usePowerPlans=()=>({}),usePresets=()=>({}),useProfile=()=>null,useRoute=()=>({}),useServices=()=>({}),useSignals=()=>[],useSlow=()=>({}),useStartup=()=>({}),useStorage=()=>({}),useTasks=()=>({}),useTweaks=()=>({}),useVerdict=()=>({});',
    './lights': 'export const driveOf=()=>undefined,driveParts=()=>({}),lightsFor=()=>({});',
    './scene': 'export const FALLBACK="",Scene=class{};',
    './stage': 'export const PLACES={},between=()=>({}),ease=(x)=>x;',
    './clean-tune.css': '',
  });

  // Route -> drawer mapping for every legacy and Clean & Tune address
  assert.equal(drawerOf('cleaner', undefined), null);
  assert.equal(drawerOf('cleaner', 'caches'), 'junk');
  assert.equal(drawerOf('cleaner', 'storage'), 'folders');
  assert.equal(drawerOf('optimizer', undefined), 'settings');
  assert.equal(drawerOf('optimizer', 'tweaks'), 'settings');
  assert.equal(drawerOf('optimizer', 'startup'), 'runs');
  assert.equal(drawerOf('optimizer', 'tasks'), 'runs');
  assert.equal(drawerOf('optimizer', 'services'), 'runs');

  // Drive matching includes Recycle Bin (Shell:RecycleBin) on C: and excludes it from D:
  assert.equal(onDrive({ id: 'recycle-bin', paths: ['Shell:RecycleBin'] }, 'C:'), true);
  assert.equal(onDrive({ id: 'recycle-bin', paths: ['Shell:RecycleBin'] }, 'D:'), false);
  assert.equal(onDrive({ id: 'user-temp', paths: ['C:\\Users\\x\\Temp'] }, 'C:'), true);
  assert.equal(onDrive({ id: 'user-temp', paths: ['C:\\Users\\x\\Temp'] }, 'D:'), false);
  assert.equal(onDrive({ id: 'empty', paths: [] }, 'C:'), false);

  // Service safety questions
  const secSvc = { name: 'AV', displayName: 'AV Guard', state: 'Running', startType: 'Automatic', kind: 'security' };
  const gameSvc = { name: 'AC', displayName: 'AntiCheat', state: 'Stopped', startType: 'Manual', kind: 'anti-cheat' };
  const appSvc = { name: 'Upd', displayName: 'Updater', state: 'Running', startType: 'Automatic', kind: null };
  assert.equal(serviceQuestion(secSvc, 'Automatic'), null);
  assert.match(serviceQuestion(secSvc, 'Manual').title, /Set AV Guard to Manual/);
  assert.match(serviceQuestion(secSvc, 'Disabled').title, /Disable AV Guard/);
  assert.match(serviceQuestion(gameSvc, 'Disabled').effects[0], /anti-cheat/i);
  assert.equal(serviceQuestion(appSvc, 'Manual'), null);
  assert.match(serviceQuestion(appSvc, 'Disabled').title, /Disable Updater/);
});

test('Clean & Tune integration obeys CSS scoping, single-menu, hash route, and Overview invariants', async () => {
  const ctCss = fs.readFileSync(path.join(ypcDir, 'clean-tune.css'), 'utf8');
  const shellTsx = fs.readFileSync(path.join(ypcDir, 'YourPcShell.tsx'), 'utf8');
  const sidebarTsx = fs.readFileSync(path.join(repoRoot, 'src/components/Sidebar.tsx'), 'utf8');
  const overviewTsx = fs.readFileSync(path.join(ypcDir, 'Overview.tsx'), 'utf8');

  // your-pc.css imported before CleanTune in YourPcShell.tsx
  assert.ok(shellTsx.indexOf("import './your-pc.css';") < shellTsx.indexOf("import { CleanTune } from './CleanTune';"));

  // Single menu entry "Clean & Tune" in both YourPcShell and Sidebar (no separate Optimizer nav item)
  assert.match(shellTsx, /\['cleaner',\s*'Clean & Tune'\]/);
  assert.doesNotMatch(shellTsx, /\['optimizer',\s*'Optimizer'\]/);
  assert.match(sidebarTsx, /id:\s*'cleaner',\s*label:\s*'Clean & Tune'/);
  assert.doesNotMatch(sidebarTsx, /id:\s*'optimizer'/);

  // Overview "Free up space" links to Clean & Tune while Drive C: panel keeps its own cleaner
  assert.match(overviewTsx, /if \(f\.section === 'cleaner'\) \{ go\('cleaner', f\.tab\); return; \}/);

  // Every selector in clean-tune.css is strictly scoped under .ypc-shell.ypc-clean-tune or html.ypc-active:has(.ypc-shell.ypc-clean-tune ...)
  const stripped = ctCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = stripped
    .split('{')
    .slice(0, -1)
    .map((chunk) => chunk.split('}').pop().trim())
    .filter((s) => s && !s.startsWith('@') && s !== 'to' && s !== 'from');
  for (const sel of selectors) {
    for (const part of sel.split(',')) {
      const trimmed = part.trim();
      assert.match(
        trimmed,
        /^(?:\.ypc-shell\.ypc-clean-tune\b|html\.ypc-active:has\(\.ypc-shell\.ypc-clean-tune\b)/,
        `Unscoped selector in clean-tune.css: ${trimmed}`
      );
    }
  }

  // App.tsx parseHashRoute honors all legacy #/cleaner/*, #/optimizer/*, #/security/*, and #/safety/* addresses
  const appMod = await importTs('src/App.tsx', {
    react:
      'export class Component {}; export const Suspense=()=>null,lazy=()=>()=>null,useCallback=(f)=>f,useEffect=()=>{},useLayoutEffect=()=>{},useRef=(x)=>({current:x}),useState=(x)=>[x,()=>{}];',
    'lucide-react': 'export const RefreshCw=null,X=null;',
    './lib/account': 'export const setAccount=()=>{},usePersonalOffReason=()=>null;',
    './lib/api': 'export class ApiRequestError extends Error {}; export const apiGet=async()=>({});',
    './lib/cn': 'export const cn=(...a)=>a.filter(Boolean).join(" ");',
    './lib/pcChecks': 'export const checkPc=async()=>{};',
    './lib/useTelemetry': 'export const startTelemetryStream=()=>()=>{},useUpdatingToVersion=()=>null;',
    './components/RunningJobs': 'export const RunningJobs=()=>null;',
    './components/Sidebar': 'export const Sidebar=()=>null;',
    './components/DiagnosticsView': 'export const DiagnosticsView=()=>null;',
    './components/DriversView': 'export const DriversView=()=>null;',
    './components/your-pc/YourPcShell': 'export const YourPcShell=()=>null;',
    './components/your-pc/rigBridge': 'export const markResourcesStale=()=>{};',
  });
  assert.deepEqual(appMod.parseHashRoute('#/cleaner'), { section: 'cleaner', tab: undefined });
  assert.deepEqual(appMod.parseHashRoute('#/cleaner/caches'), { section: 'cleaner', tab: 'caches' });
  assert.deepEqual(appMod.parseHashRoute('#/cleaner/storage/'), { section: 'cleaner', tab: 'storage' });
  assert.deepEqual(appMod.parseHashRoute('#/optimizer'), { section: 'optimizer', tab: undefined });
  assert.deepEqual(appMod.parseHashRoute('#/optimizer/tweaks'), { section: 'optimizer', tab: 'tweaks' });
  assert.deepEqual(appMod.parseHashRoute('#/optimizer/startup'), { section: 'optimizer', tab: 'startup' });
  assert.deepEqual(appMod.parseHashRoute('#/optimizer/tasks'), { section: 'optimizer', tab: 'tasks' });
  assert.deepEqual(appMod.parseHashRoute('#/optimizer/services'), { section: 'optimizer', tab: 'services' });
  assert.deepEqual(appMod.parseHashRoute('#/security'), { section: 'security', tab: undefined });
  assert.deepEqual(appMod.parseHashRoute('#/security/checkup'), { section: 'security', tab: 'checkup' });
  assert.deepEqual(appMod.parseHashRoute('#/security/threats'), { section: 'security', tab: 'threats' });
  assert.deepEqual(appMod.parseHashRoute('#/security/exclusions'), { section: 'security', tab: 'exclusions' });
  assert.deepEqual(appMod.parseHashRoute('#/security/firewall'), { section: 'security', tab: 'firewall' });
  assert.deepEqual(appMod.parseHashRoute('#/security/privacy'), { section: 'security', tab: 'privacy' });
  assert.deepEqual(appMod.parseHashRoute('#/safety'), { section: 'safety', tab: undefined });
  assert.deepEqual(appMod.parseHashRoute('#/safety/restore'), { section: 'safety', tab: 'restore' });
  assert.deepEqual(appMod.parseHashRoute('#/safety/rigpulse'), { section: 'safety', tab: 'rigpulse' });
  assert.equal(appMod.parseHashRoute('#rigpulse_nonce=deadbeef'), null);
  assert.equal(appMod.parseHashRoute('#/not-a-section'), null);
});

test('rigBridge.ts Clean & Tune bridge: needsConfirm, syncBridgeProfile hasBattery, undoable, and alsoRevertedIds', async () => {
  const prevWin = globalThis.window;
  globalThis.window = { setTimeout, clearTimeout };
  const posts = [];
  let auditEntries = [
    { id: 'old-1', category: 'tweak', target: 'game-mode', reversible: true, status: 'applied' },
  ];
  globalThis.__ctPosts = posts;
  globalThis.__ctGetAudit = () => ({ ok: true, entries: auditEntries, dataDir: '', undoAllProgress: null });
  globalThis.__ctSetAudit = (next) => { auditEntries = next; };

  try {
    const mod = await importTs('src/components/your-pc/rigBridge.ts', {
      react: `
        export const createContext = (d) => ({ _d: d });
        export const useContext = (c) => c._d;
        export const useCallback = (fn) => fn;
        export const useMemo = (fn) => fn();
        export const useRef = (init) => ({ current: init });
        export const useState = (init) => [typeof init === 'function' ? init() : init, () => {}];
        export const useEffect = () => {};
        export const useSyncExternalStore = (_s, get) => get();
      `,
      '../../lib/account': 'export const checkAccountAgain = async () => {}; export const useAccount = () => ({ account: null, checking: false }); export const usePersonalOffReason = () => null;',
      '../../lib/useJobs': 'export const useJobs = () => [];',
      '../../lib/api': `
        export class ApiRequestError extends Error {
          constructor(message, status, output, payload) {
            super(message);
            this.status = status;
            this.output = output;
            this.payload = payload;
          }
        }
        globalThis.__ctApiRequestError = ApiRequestError;
        export async function apiGet(p) {
          if (p === '/api/safety/audit') return globalThis.__ctGetAudit();
          return { ok: true };
        }
        export async function apiPost(p, body) {
          globalThis.__ctPosts.push({ p, body });
          if (p === '/api/optimizer/presets/apply') {
            globalThis.__ctSetAudit([
              { id: 'new-2', category: 'power', action: 'set-power-plan', target: 'Balanced', reversible: true, status: 'applied' },
              { id: 'new-1', category: 'tweak', action: 'apply-tweak', target: 'game-mode', reversible: true, status: 'applied' },
              { id: 'old-1', category: 'tweak', target: 'game-mode', reversible: true, status: 'applied' },
            ]);
            return { ok: true, presetId: body.presetId, presetTitle: 'Test', applied: [], alreadyOptimized: [], skipped: [], failed: [], powerPlanSwitched: 'Balanced', rebootRequired: false };
          }
          if (p === '/api/safety/revert') {
            if (body.id === 'new-2') return { ok: true, revertedId: 'new-2', alsoRevertedIds: ['new-1'] };
            return { ok: true, revertedId: body.id, alsoRevertedIds: [] };
          }
          return { ok: true };
        }
      `,
      '../../lib/useSlowCheck': 'export const SLOW_CHECK_SECONDS = 30; export const closeSlowCheck = () => {}; export const startSlowCheck = () => {}; export const useSlowCheck = () => ({ startedAt: null, result: null, error: null });',
      '../../lib/useTelemetry': 'export const beginUpdateRestart = () => {}; export const refreshTelemetrySnapshot = async () => {}; export const retryTelemetryStream = async () => {}; export const useDisks = () => []; export const useRunningApps = () => []; export const useTelemetry = () => ({ telemetry: null, cpuHistory: [], ramHistory: [], gpuHistory: [], diskIoHistory: [], netIoHistory: [], sessionPeaks: {} }); export const useTelemetryStatus = () => ({ connected: true, connectionError: null, updatingToVersion: null }); export const useUpdatingToVersion = () => null;',
    });

    // needsConfirm identifies 409 needsConfirm ApiRequestError and ignores plain errors
    assert.equal(mod.needsConfirm(new Error('plain')), null);
    const conflictErr = new globalThis.__ctApiRequestError('Changed since', 409, undefined, {
      needsConfirm: true,
      newerCount: 2,
    });
    assert.deepEqual(mod.needsConfirm(conflictErr), { message: 'Changed since', newerCount: 2 });
    mod.syncBridgeProfile({ hasBattery: true });
    const applied = await mod.act.applyPreset('laptop-battery');
    assert.equal(posts.find((x) => x.p === '/api/optimizer/presets/apply')?.body.hasBattery, true);
    // Only the newly created entries (newest-first) are returned as undoIds; old-1 is excluded
    assert.deepEqual(applied.undoIds, ['new-2', 'new-1']);
    assert.equal(applied.undoId, null);

    // act.undo skips 'new-1' because reverting 'new-2' already reported it in alsoRevertedIds
    await mod.act.undo(applied.undoIds, true);
    const revertCalls = posts.filter((x) => x.p === '/api/safety/revert');
    assert.deepEqual(revertCalls.map((x) => x.body), [{ id: 'new-2', force: true }]);
  } finally {
    delete globalThis.__ctApiRequestError;
    delete globalThis.__ctPosts;
    delete globalThis.__ctGetAudit;
    delete globalThis.__ctSetAudit;
    globalThis.window = prevWin;
  }
});

test('rigBridge.ts audit fixes: transient pre-read failure never sweeps old audit IDs, and partial multi-undo reports progress', async () => {
  const prevWin = globalThis.window;
  globalThis.window = { setTimeout, clearTimeout };
  const revertCalls = [];
  let failAuditReads = 1;
  let auditEntries = [
    { id: 'old-power-1', category: 'power', action: 'set-power-plan', target: 'High', reversible: true, status: 'applied' },
    { id: 'old-tweak-1', category: 'tweak', action: 'apply-tweak', target: 'game-mode', reversible: true, status: 'applied' },
  ];
  globalThis.__afCalls = revertCalls;
  globalThis.__afGetAudit = () => {
    if (failAuditReads > 0) {
      failAuditReads -= 1;
      throw new Error('transient 500');
    }
    return { ok: true, entries: auditEntries, dataDir: '', undoAllProgress: null };
  };
  globalThis.__afSetAudit = (next) => { auditEntries = next; };

  try {
    const mod = await importTs('src/components/your-pc/rigBridge.ts', {
      react: `
        export const createContext = (d) => ({ _d: d });
        export const useContext = (c) => c._d;
        export const useCallback = (fn) => fn;
        export const useMemo = (fn) => fn();
        export const useRef = (init) => ({ current: init });
        export const useState = (init) => [typeof init === 'function' ? init() : init, () => {}];
        export const useEffect = () => {};
        export const useSyncExternalStore = (_s, get) => get();
      `,
      '../../lib/account': 'export const checkAccountAgain = async () => {}; export const useAccount = () => ({ account: null, checking: false }); export const usePersonalOffReason = () => null;',
      '../../lib/useJobs': 'export const useJobs = () => [];',
      '../../lib/api': `
        export class ApiRequestError extends Error {
          constructor(message, status, output, payload) {
            super(message);
            this.status = status;
            this.output = output;
            this.payload = payload;
          }
        }
        export async function apiGet(p) {
          if (p === '/api/safety/audit') return globalThis.__afGetAudit();
          return { ok: true };
        }
        export async function apiPost(p, body) {
          if (p === '/api/optimizer/presets/apply') {
            globalThis.__afSetAudit([
              { id: 'new-b', category: 'tweak', target: 'b', reversible: true, status: 'applied' },
              { id: 'new-a', category: 'tweak', target: 'a', reversible: true, status: 'applied' },
              ...globalThis.__afGetAudit().entries,
            ]);
            return { ok: true, presetId: body.presetId, presetTitle: 'Test', applied: [], alreadyOptimized: [], skipped: [], failed: [], powerPlanSwitched: null, rebootRequired: false };
          }
          if (p === '/api/safety/revert') {
            globalThis.__afCalls.push(body);
            if (body.id === 'new-a' && !body.force) {
              throw new ApiRequestError('Changed since', 409, undefined, { needsConfirm: true, newerCount: 1 });
            }
            return { ok: true, revertedId: body.id, alsoRevertedIds: [] };
          }
          return { ok: true };
        }
      `,
      '../../lib/useSlowCheck': 'export const SLOW_CHECK_SECONDS = 30; export const closeSlowCheck = () => {}; export const startSlowCheck = () => {}; export const useSlowCheck = () => ({ startedAt: null, result: null, error: null });',
      '../../lib/useTelemetry': 'export const beginUpdateRestart = () => {}; export const refreshTelemetrySnapshot = async () => {}; export const retryTelemetryStream = async () => {}; export const useDisks = () => []; export const useRunningApps = () => []; export const useTelemetry = () => ({ telemetry: null, cpuHistory: [], ramHistory: [], gpuHistory: [], diskIoHistory: [], netIoHistory: [], sessionPeaks: {} }); export const useTelemetryStatus = () => ({ connected: true, connectionError: null, updatingToVersion: null }); export const useUpdatingToVersion = () => null;',
    });

    // 1. Pre-change /api/safety/audit failure must yield undoIds: [] instead of sweeping old-power-1 & old-tweak-1
    const applied = await mod.act.applyPreset('gaming-low-latency');
    assert.deepEqual(applied.undoIds, []);
    assert.equal(applied.undoId, null);

    // 2. Partial multi-entry undo reports completed IDs before throwing 409 on the second entry
    const completed = [];
    await assert.rejects(
      () => mod.act.undo(['new-b', 'new-a'], false, (ids) => completed.push(...ids)),
      (err) => mod.needsConfirm(err)?.message === 'Changed since'
    );
    assert.deepEqual(completed, ['new-b']);

    // Retrying only the remaining un-reverted ID with force:true succeeds without re-sending 'new-b'
    const remaining = ['new-b', 'new-a'].filter((id) => !completed.includes(id));
    await mod.act.undo(remaining, true);
    assert.deepEqual(revertCalls, [
      { id: 'new-b', force: false },
      { id: 'new-a', force: false },
      { id: 'new-a', force: true },
    ]);
  } finally {
    delete globalThis.__afCalls;
    delete globalThis.__afGetAudit;
    delete globalThis.__afSetAudit;
    globalThis.window = prevWin;
  }
});

test('CleanTune.tsx audit fixes: background rescan preserves unticked confirm snapshot & useChanges clears stale ask/partial undo', () => {
  const ctSrc = fs.readFileSync(path.join(ypcDir, 'CleanTune.tsx'), 'utf8');
  // Background rescan prunes vanished keys rather than wiping all user ticks with setPicked({})
  assert.doesNotMatch(ctSrc, /useEffect\(\(\) => \{\s*setPicked\(\{\}\);\s*\},\s*\[junk\.data\?\.scannedAt\]\)/);
  // Confirmed target IDs are snapshotted into askIds before deleting
  assert.match(ctSrc, /const \[askIds, setAskIds\] = useState<string\[\] \| null>\(null\);/);
  assert.match(ctSrc, /const toDelete = askTargets\.map\(\(t\) => t\.id\);/);
  // useChanges.run clears stale ask for the same key and useChanges.undo prunes revertedSoFar on partial error
  assert.match(ctSrc, /setAsk\(\(a\) => \(a\?\.key === key \? null : a\)\);/);
  assert.match(ctSrc, /revertedSoFar\.size > 0/);
  assert.match(ctSrc, /cur\.ids\.filter\(\(id\) => !revertedSoFar\.has\(id\)\)/);
});

test('Safety integration obeys CSS scoping, single-menu, failed-update routing, and staleness invariants', () => {
  const sfCss = fs.readFileSync(path.join(ypcDir, 'safety.css'), 'utf8');
  const shellTsx = fs.readFileSync(path.join(ypcDir, 'YourPcShell.tsx'), 'utf8');
  const sidebarTsx = fs.readFileSync(path.join(repoRoot, 'src/components/Sidebar.tsx'), 'utf8');
  const appTsx = fs.readFileSync(path.join(repoRoot, 'src/App.tsx'), 'utf8');

  // your-pc.css imported before Safety in YourPcShell.tsx
  assert.ok(shellTsx.indexOf("import './your-pc.css';") < shellTsx.indexOf("import { Safety } from './Safety';"));

  // Single menu entry Safety in place of Security and Safety & Updates in both YourPcShell and Sidebar
  assert.match(shellTsx, /\['security',\s*SAFETY_PAGE\]/);
  assert.doesNotMatch(shellTsx, /\['safety',\s*'Safety & Updates'\]/);
  assert.match(sidebarTsx, /id:\s*'security',\s*label:\s*'Safety'/);
  assert.doesNotMatch(sidebarTsx, /id:\s*'safety'/);

  // "Try again" after a failed update opens #/safety/rigpulse in both shells, and Sidebar Version/Access open #/safety/rigpulse
  assert.match(shellTsx, /onNavigate\('safety',\s*'rigpulse'\)/);
  assert.match(appTsx, /handleNavigate\('safety',\s*'rigpulse'\)/);
  assert.doesNotMatch(sidebarTsx, /onSelect\('safety'\)/);

  // your-pc.css must never use invalid nested :has(... :has(...)) selectors, moves .ypc-banners left when a non-ultrawide Safety panel is open,
  // and safety.css keeps inline SVGs inline under Tailwind Preflight
  const ypcCss = fs.readFileSync(path.join(ypcDir, 'your-pc.css'), 'utf8');
  assert.doesNotMatch(ypcCss, /:has\([^)]*:has\(/);
  assert.match(ypcCss, /\.ypc-shell\.ypc-safety:has\(\.wide-sf:not\(\.ultra\) \.panel\) \.ypc-banners/);
  assert.match(sfCss, /\.ypc-shell\.ypc-safety \.sf svg\s*\{[^}]*display:\s*inline-block;/);

  // SafetyPanels audit fixes: install errors remain visible even when fresh becomes null, and ScanJobs errors remain visible while running
  const spSrc = fs.readFileSync(path.join(ypcDir, 'SafetyPanels.tsx'), 'utf8');
  assert.match(spSrc, /\{\(error \|\| \(!running && over && bad\)\) && \(/);
  assert.match(spSrc, /\{\(error \|\| \(!fresh && step\?\.phase === 'error' && !moving && step\.error\)\) && \(/);

  // Every selector in safety.css is strictly scoped under .ypc-shell.ypc-safety
  const stripped = sfCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = stripped
    .split('{')
    .slice(0, -1)
    .map((chunk) => chunk.split('}').pop().trim())
    .filter((s) => s && !s.startsWith('@') && s !== 'to' && s !== 'from');
  assert.ok(selectors.length > 300, 'Expected safety.css selectors');
  for (const sel of selectors) {
    for (const part of sel.split(',')) {
      const trimmed = part.trim();
      assert.match(trimmed, /^\.ypc-shell\.ypc-safety\b/, `Unscoped selector in safety.css: ${trimmed}`);
    }
  }
});

test('rigBridge.ts Safety & updater bridge: updater actions, install handoff, error patching, and undoable security actions', async () => {
  const prevWin = globalThis.window;
  globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
  const posts = [];
  const restarts = [];
  const gets = [];
  let updaterState = {
    ok: true,
    currentVersion: '1.6.8',
    repo: 'dg8-cyber/DGC_RigPulse',
    installMode: 'installed',
    autoCheckUpdates: true,
    lastCheckedAt: null,
    state: 'update-available',
    updateAvailable: true,
    latestVersion: '1.6.9',
    releaseName: 'v1.6.9',
    releaseUrl: 'https://github.com/dg8-cyber/DGC_RigPulse/releases/tag/v1.6.9',
    publishedAt: null,
    releaseNotes: '',
    canAutoInstall: true,
    hasChecksums: true,
    assetName: 'Setup.exe',
    assetSize: 1000,
    installState: { phase: 'idle', targetVersion: null, progressPct: 0, bytesDownloaded: 0, totalBytes: 0, message: null, error: null },
    message: 'Update available',
  };
  let auditEntries = [];
  let failInstall = false;
  globalThis.__sfGets = gets;
  globalThis.__sfPosts = posts;
  globalThis.__sfRestarts = restarts;
  globalThis.__sfGetUpdater = () => updaterState;
  globalThis.__sfFailInstall = () => failInstall;
  globalThis.__sfSetUpdater = (next) => { updaterState = next; };
  globalThis.__sfGetAudit = () => ({ ok: true, entries: auditEntries, dataDir: '', undoAllProgress: null });
  globalThis.__sfSetAudit = (next) => { auditEntries = next; };

  try {
    const mod = await importTs('src/components/your-pc/rigBridge.ts', {
      react: `
        export const createContext = (d) => ({ _d: d });
        export const useContext = (c) => c._d;
        export const useCallback = (fn) => fn;
        export const useMemo = (fn) => fn();
        export const useRef = (init) => ({ current: init });
        export const useState = (init) => [typeof init === 'function' ? init() : init, () => {}];
        export const useEffect = () => {};
        export const useSyncExternalStore = (_s, get) => get();
      `,
      '../../lib/account': 'export const checkAccountAgain = async () => {}; export const useAccount = () => ({ account: null, checking: false }); export const usePersonalOffReason = () => null;',
      '../../lib/useJobs': 'export const useJobs = () => [];',
      '../../lib/api': `
        export class ApiRequestError extends Error {
          constructor(message, status, output, payload) {
            super(message);
            this.status = status;
            this.output = output;
            this.payload = payload;
          }
        }
        export async function apiGet(p) {
          globalThis.__sfGets.push(p);
          if (p === '/api/safety/audit') return globalThis.__sfGetAudit();
          if (p === '/api/updater/status') return globalThis.__sfGetUpdater();
          return { ok: true };
        }
        export async function apiPost(p, body) {
          globalThis.__sfPosts.push({ p, body });
          if (p === '/api/updater/check') return { ...globalThis.__sfGetUpdater(), state: 'up-to-date', updateAvailable: false };
          if (p === '/api/updater/settings') {
            globalThis.__sfSetUpdater({ ...globalThis.__sfGetUpdater(), autoCheckUpdates: body.autoCheckUpdates });
            return { ok: true, settings: body };
          }
          if (p === '/api/updater/install') {
            if (globalThis.__sfFailInstall()) throw new ApiRequestError('Updating needs administrator rights.', 400);
            return { ok: true, version: '1.6.9', message: 'Installing v1.6.9...' };
          }
          if (p === '/api/security/exclusions/remove') {
            globalThis.__sfSetAudit([
              { id: 'exc-1', category: 'security', action: 'remove-defender-exclusion', target: body.value, reversible: true, status: 'applied' },
              ...globalThis.__sfGetAudit().entries,
            ]);
            return { ok: true };
          }
          if (p === '/api/security/firewall-rules/toggle') {
            globalThis.__sfSetAudit([
              { id: 'fw-1', category: 'security', action: 'toggle-firewall-rule', target: body.name, reversible: true, status: 'applied' },
              ...globalThis.__sfGetAudit().entries,
            ]);
            return { ok: true };
          }
          return { ok: true };
        }
      `,
      '../../lib/useSlowCheck': 'export const SLOW_CHECK_SECONDS = 30; export const closeSlowCheck = () => {}; export const startSlowCheck = () => {}; export const useSlowCheck = () => ({ startedAt: null, result: null, error: null });',
      '../../lib/useTelemetry': 'export const beginUpdateRestart = (v) => globalThis.__sfRestarts.push(v); export const refreshTelemetrySnapshot = async () => {}; export const retryTelemetryStream = async () => {}; export const useDisks = () => []; export const useRunningApps = () => []; export const useTelemetry = () => ({ telemetry: null, cpuHistory: [], ramHistory: [], gpuHistory: [], diskIoHistory: [], netIoHistory: [], sessionPeaks: {} }); export const useTelemetryStatus = () => ({ connected: true, connectionError: null, updatingToVersion: null }); export const useUpdatingToVersion = () => null;',
    });

    let currentUpdater = updaterState;
    const setUpdater = (next) => {
      currentUpdater = typeof next === 'function' ? next(currentUpdater) : next;
    };
    mod.syncBridgeUpdater(currentUpdater, setUpdater);

    // 1. Pre-download install failure patches installState.phase = 'error' even when server installState stayed 'idle'
    failInstall = true;
    await assert.rejects(() => mod.act.installUpdate(), /administrator rights/);
    assert.equal(currentUpdater.installState.phase, 'error');
    assert.equal(currentUpdater.installState.error, 'Updating needs administrator rights.');
    assert.deepEqual(restarts, []);

    // 2. Successful install triggers beginUpdateRestart and sets phase = 'installing'
    failInstall = false;
    await mod.act.installUpdate();
    assert.equal(currentUpdater.installState.phase, 'installing');
    assert.deepEqual(restarts, ['1.6.9']);

    // 3. setAutoUpdate updates local toggle WITHOUT refetching /api/updater/status (preserves pending update & avoids unrequested GitHub call)
    const getsBeforeToggle = gets.filter((p) => p === '/api/updater/status').length;
    await mod.act.setAutoUpdate(false);
    assert.equal(currentUpdater.autoCheckUpdates, false);
    assert.equal(currentUpdater.updateAvailable, true);
    assert.equal(gets.filter((p) => p === '/api/updater/status').length, getsBeforeToggle);

    // 4. checkForUpdate updates App.tsx updater state via setUpdater
    await mod.act.checkForUpdate();
    assert.equal(currentUpdater.state, 'up-to-date');

    // 5. removeExclusion and setFirewallRule return their own isolated undoIds
    const ex = await mod.act.removeExclusion({ type: 'path', value: 'C:\\Temp' });
    assert.deepEqual(ex.undoIds, ['exc-1']);
    const fw = await mod.act.setFirewallRule({ name: 'Rule1' }, false);
    assert.deepEqual(fw.undoIds, ['fw-1']);
  } finally {
    delete globalThis.__sfGets;
    delete globalThis.__sfPosts;
    delete globalThis.__sfRestarts;
    delete globalThis.__sfGetUpdater;
    delete globalThis.__sfSetUpdater;
    delete globalThis.__sfFailInstall;
    delete globalThis.__sfGetAudit;
    delete globalThis.__sfSetAudit;
    globalThis.window = prevWin;
  }
});
