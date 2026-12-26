// What the Hardware pictures show: the simulated "typical" PC from ../shared/demo/fixtures.json (pcs.typical.hardware and disks),
// and one moment of its live numbers from kit.js (the same moment the Overview picture shows). Nothing here is made up.
const last = (k) => PC[k][PC[k].length - 1];
const GiB = 1024 ** 3;
const HW = {
  scanned: '2 minutes ago',
  cpu: { name: 'AMD Ryzen 5 5600X', full: 'AMD Ryzen 5 5600X 6-Core Processor', socket: 'AM4', cores: 6, threads: 12, ghz: '3.7 GHz', l2: '3 MB', l3: '32 MB', virt: 'On', load: last('cpu') },
  board: { name: 'TUF GAMING B550-PLUS', maker: 'ASUS', rev: 'X.0x', bios: '3607', biosDate: '22 Mar 2024', biosVendor: 'American Megatrends', secureBoot: 'On', tpm: 'Ready', os: 'Windows 11 Home', build: '26200', arch: '64-bit', installed: '8 Nov 2025' },
  memory: { total: '16 GB', type: 'DDR4', usable: '15.9 GB', used: Math.round(last('memory')), free: `${PC.freeGb} GB`, sticks: [
    { slot: 'DIMM_A2', bank: 'Bank 1', maker: 'Corsair', part: 'CMK16GX4M2B3200C16', size: '8 GB', speed: '3200 MHz' },
    { slot: 'DIMM_B2', bank: 'Bank 3', maker: 'Corsair', part: 'CMK16GX4M2B3200C16', size: '8 GB', speed: '3200 MHz' }] },
  gpu: { name: 'NVIDIA GeForce RTX 3060', short: 'GeForce RTX 3060', vram: '12 GB', driver: '32.0.15.8157', driverDate: '3 Nov 2026', screen: '2560 × 1440', hz: '144 Hz', status: 'Working', load: last('gpu'), temp: PC.temp },
  driveC: { name: 'Samsung SSD 980 PRO 500GB', short: 'Samsung 980 PRO', kind: 'NVMe SSD', free: '88 GB', size: '465 GB', usedPct: 81, health: 94, temp: 43, tempMax: 81, hours: '9,412', errors: 0, firmware: '5B2QGXA7', label: 'Windows' },
  driveD: { name: 'Crucial CT2000MX500SSD1', short: 'Crucial MX500', kind: 'SATA SSD', free: '742 GB', size: '1.8 TB', usedPct: 60, health: 97, temp: 34, tempMax: 70, hours: '6,120', errors: 0, firmware: 'M3CR046', label: 'Games' },
  net: { name: 'Realtek PCIe 2.5GbE Family Controller', short: 'Realtek 2.5GbE', link: '1 Gbps', now: `${last('net')} Mbps`, status: 'Connected', other: 'Bluetooth network: not connected' },
};
/** Where a point of the 3D scene lands on the page. The same camera as camera() in art/pc.glsl and art/parts.glsl. */
function projector({ az, el, look, dist = 26, zoom, shift }, W, H) {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = (a) => a.map((x) => x / Math.hypot(...a));
  const A = az * Math.PI / 180, E = el * Math.PI / 180, dir = [Math.sin(A) * Math.cos(E), Math.sin(E), Math.cos(A) * Math.cos(E)];
  const eye = look.map((x, i) => x + dir[i] * dist), f = dir.map((x) => -x), r = unit(cross(f, [0, 1, 0])), u = cross(r, f);
  return (p) => { const v = p.map((x, i) => x - eye[i]), z = dot(v, f); return [W / 2 + (dot(v, r) / z * zoom + shift[0]) * H, H / 2 - (dot(v, u) / z * zoom + shift[1]) * H]; };
}
const spark = (series, w, h, color = '#38e8d2') => `<svg width="${w}" height="${h + 2}" fill="none" aria-hidden="true"><path d="${curve(smooth(series.slice(-60), 1), w, h, Math.max(...series) * 1.15, Math.min(...series) * .6)}" stroke="${color}" stroke-width="2" stroke-linecap="round" transform="translate(0 1)"/></svg>`;
const header = () => `<header><div class="brand">${icon('activity', 24, 2.4)}RigPulse</div>
<nav><a>Overview</a><a aria-current="page">Hardware</a><a>Cleaner<b></b></a><a>Optimizer</a><a>Security<b></b></a><a>Diagnostics</a><a>Drivers &amp; Apps<b></b></a><a>Safety &amp; Updates</a></nav>
<button class="find">${icon('search', 17)}Find anything<kbd>Ctrl K</kbd></button></header>`;
Object.assign(ICONS, { copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>', 'arrow-left': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>' });
