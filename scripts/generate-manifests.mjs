#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStrictSemver } from './bump-version.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const SHA256_RE = /^[0-9a-f]{64}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseSha256SumsMap(text) {
  const map = new Map();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+?)$/);
    if (!match) continue;
    map.set(match[2].trim(), match[1].toLowerCase());
  }
  return map;
}

export function buildScoopManifest({
  version,
  portableSha256,
  repo = 'dg8-cyber/DGC_RigPulse',
}) {
  if (!parseStrictSemver(version)) {
    throw new Error(`Invalid SemVer version: "${version}"`);
  }
  if (!SHA256_RE.test(portableSha256)) {
    throw new Error(`Invalid portable ZIP SHA-256: "${portableSha256}"`);
  }
  const cleanVer = version.replace(/^v/i, '');
  return (
    JSON.stringify(
      {
        version: cleanVer,
        description:
          'Transparent, zero-bloat Windows 10/11 performance optimizer, hardware inspector, dry-run deep cleaner, PC security center, and official driver/runtime health studio.',
        homepage: `https://github.com/${repo}`,
        license: 'MIT',
        architecture: {
          '64bit': {
            url: `https://github.com/${repo}/releases/download/v${cleanVer}/DGC_RigPulse-v${cleanVer}-win-x64-portable.zip`,
            hash: portableSha256.toLowerCase(),
          },
        },
        shortcuts: [['DGC_RigPulse.exe', 'DGC_RigPulse']],
        persist: 'data',
        checkver: 'github',
        autoupdate: {
          architecture: {
            '64bit': {
              url: `https://github.com/${repo}/releases/download/v$version/DGC_RigPulse-v$version-win-x64-portable.zip`,
              hash: {
                url: `https://github.com/${repo}/releases/download/v$version/SHA256SUMS.txt`,
              },
            },
          },
        },
      },
      null,
      2
    ) + '\n'
  );
}

export function buildWingetManifests({
  version,
  installerSha256,
  releaseDate = new Date().toISOString().slice(0, 10),
  repo = 'dg8-cyber/DGC_RigPulse',
}) {
  if (!parseStrictSemver(version)) {
    throw new Error(`Invalid SemVer version: "${version}"`);
  }
  if (!SHA256_RE.test(installerSha256)) {
    throw new Error(`Invalid installer SHA-256: "${installerSha256}"`);
  }
  if (!DATE_RE.test(releaseDate)) {
    throw new Error(`Invalid release date "${releaseDate}". Expected YYYY-MM-DD.`);
  }
  const cleanVer = version.replace(/^v/i, '');
  const shaUpper = installerSha256.toUpperCase();

  const versionYaml = [
    '# yaml-language-server: $schema=https://aka.ms/winget-manifest.version.1.9.0.schema.json',
    '',
    'PackageIdentifier: DGC.RigPulse',
    `PackageVersion: ${cleanVer}`,
    'DefaultLocale: en-US',
    'ManifestType: version',
    'ManifestVersion: 1.9.0',
    '',
  ].join('\n');

  const installerYaml = [
    '# yaml-language-server: $schema=https://aka.ms/winget-manifest.installer.1.9.0.schema.json',
    '',
    'PackageIdentifier: DGC.RigPulse',
    `PackageVersion: ${cleanVer}`,
    'InstallerLocale: en-US',
    'MinimumOSVersion: 10.0.17763.0',
    'InstallerType: inno',
    'Scope: machine',
    'InstallModes:',
    '  - interactive',
    '  - silent',
    '  - silentWithProgress',
    'UpgradeBehavior: install',
    'AppsAndFeaturesEntries:',
    '  - DisplayName: DGC_RigPulse',
    '    Publisher: DGC_RigPulse Contributors',
    `    DisplayVersion: ${cleanVer}`,
    "    ProductCode: '{8D6B2A1E-9C4F-4E3A-B7D1-4F2C8E91A501}_is1'",
    '    InstallerType: inno',
    'ElevationRequirement: elevationRequired',
    `ReleaseDate: ${releaseDate}`,
    'Installers:',
    '  - Architecture: x64',
    `    InstallerUrl: https://github.com/${repo}/releases/download/v${cleanVer}/DGC_RigPulse-v${cleanVer}-win-x64-Setup.exe`,
    `    InstallerSha256: ${shaUpper}`,
    'ManifestType: installer',
    'ManifestVersion: 1.9.0',
    '',
  ].join('\n');

  const localeYaml = [
    '# yaml-language-server: $schema=https://aka.ms/winget-manifest.defaultLocale.1.9.0.schema.json',
    '',
    'PackageIdentifier: DGC.RigPulse',
    `PackageVersion: ${cleanVer}`,
    'PackageLocale: en-US',
    'Publisher: DGC_RigPulse Contributors',
    `PublisherUrl: https://github.com/${repo}`,
    `PublisherSupportUrl: https://github.com/${repo}/issues`,
    'Author: DGC_RigPulse Contributors',
    'PackageName: DGC_RigPulse',
    `PackageUrl: https://github.com/${repo}`,
    'License: MIT',
    `LicenseUrl: https://github.com/${repo}/blob/main/LICENSE`,
    'ShortDescription: Transparent, zero-bloat Windows 10/11 performance optimizer, hardware inspector, dry-run deep cleaner, PC security center, and driver health studio.',
    'Description: >-',
    '  DGC_RigPulse is a 100% local, zero-telemetry Windows 10/11 system utility featuring live CPU/RAM/GPU/Disk/Network telemetry,',
    '  deep hardware & NVMe SMART/battery health inspection, a dry-run-first deep cleaner & disk space explorer, a plain-English PC',
    '  Security Center (Defender Quick Scan, Firewall app audit, exclusions & camera/mic privacy), reversible Windows 10/11',
    '  optimization profiles, DISM/SFC, ports & crash diagnostics, official WHQL/Winget driver checks, and one-click rollback—with zero Ring-0 drivers.',
    'Moniker: dgc-rigpulse',
    'Tags:',
    '  - windows',
    '  - optimizer',
    '  - hardware',
    '  - security',
    '  - telemetry',
    '  - cleaner',
    '  - drivers',
    '  - diagnostics',
    '  - utilities',
    `ReleaseNotesUrl: https://github.com/${repo}/releases/tag/v${cleanVer}`,
    'ManifestType: defaultLocale',
    'ManifestVersion: 1.9.0',
    '',
  ].join('\n');

  return { versionYaml, installerYaml, localeYaml };
}

function parseArgs(argv) {
  const opts = {
    version: null,
    sumsFile: null,
    installerSha256: null,
    portableSha256: null,
    date: new Date().toISOString().slice(0, 10),
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--dry-run' || a === '-n') opts.dryRun = true;
    else if (a === '--version') opts.version = argv[++i] || '';
    else if (a === '--sums') opts.sumsFile = argv[++i] || '';
    else if (a === '--installer-sha256') opts.installerSha256 = argv[++i] || '';
    else if (a === '--portable-sha256') opts.portableSha256 = argv[++i] || '';
    else if (a === '--date') opts.date = argv[++i] || '';
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

async function runCli(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(
      [
        'Usage: node scripts/generate-manifests.mjs --sums <SHA256SUMS.txt> [options]',
        '',
        'Options:',
        '  --version <X.Y.Z>           Release version (defaults to package.json version)',
        '  --sums <path>               Path to SHA256SUMS.txt from the GitHub Release',
        '  --installer-sha256 <hex>    Override Setup.exe SHA-256',
        '  --portable-sha256 <hex>     Override portable.zip SHA-256',
        '  --date <YYYY-MM-DD>         ReleaseDate for Winget manifest (defaults to today UTC)',
        '  --dry-run, -n               Preview without writing files',
      ].join('\n')
    );
    process.exit(0);
  }

  const pkg = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  const version = (opts.version || pkg.version).replace(/^v/i, '');
  let installerSha256 = opts.installerSha256;
  let portableSha256 = opts.portableSha256;

  if (opts.sumsFile) {
    const sumsRaw = await fs.readFile(path.resolve(opts.sumsFile), 'utf8');
    const map = parseSha256SumsMap(sumsRaw);
    installerSha256 = installerSha256 || map.get(`DGC_RigPulse-v${version}-win-x64-Setup.exe`);
    portableSha256 = portableSha256 || map.get(`DGC_RigPulse-v${version}-win-x64-portable.zip`);
  }

  if (!installerSha256 || !portableSha256) {
    throw new Error(
      'Missing SHA-256 hashes. Pass --sums <SHA256SUMS.txt> or both --installer-sha256 and --portable-sha256.'
    );
  }

  const scoopJson = buildScoopManifest({ version, portableSha256 });
  const winget = buildWingetManifests({ version, installerSha256, releaseDate: opts.date });

  const outputs = [
    { rel: 'bucket/dgc-rigpulse.json', content: scoopJson },
    { rel: 'packaging/winget/DGC.RigPulse.yaml', content: winget.versionYaml },
    { rel: 'packaging/winget/DGC.RigPulse.installer.yaml', content: winget.installerYaml },
    { rel: 'packaging/winget/DGC.RigPulse.locale.en-US.yaml', content: winget.localeYaml },
  ];

  for (const out of outputs) {
    const abs = path.join(PROJECT_ROOT, out.rel);
    if (!opts.dryRun) {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, out.content, 'utf8');
    }
    console.log(`${opts.dryRun ? '[dry-run] ' : ''}wrote ${out.rel}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
