#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function parseStrictSemver(input) {
  const cleaned = String(input || '').trim().replace(/^v/i, '');
  const match = cleaned.match(SEMVER_RE);
  if (!match) return null;
  const prerelease = match[4] ? match[4].split('.') : [];
  for (const id of prerelease) {
    if (/^0\d+$/.test(id)) return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
    build: match[5] || '',
    raw: cleaned,
  };
}

export function resolveTargetVersion(currentVersion, spec) {
  const cur = parseStrictSemver(currentVersion);
  if (!cur) {
    throw new Error(`Current package.json version is not valid SemVer: "${currentVersion}"`);
  }
  const normalizedSpec = String(spec || '').trim();
  if (!normalizedSpec) {
    throw new Error('Missing target version. Pass <X.Y.Z>, major, minor, or patch.');
  }
  if (normalizedSpec === 'major') {
    return `${cur.major + 1}.0.0`;
  }
  if (normalizedSpec === 'minor') {
    return `${cur.major}.${cur.minor + 1}.0`;
  }
  if (normalizedSpec === 'patch') {
    return `${cur.major}.${cur.minor}.${cur.patch + 1}`;
  }
  const parsed = parseStrictSemver(normalizedSpec);
  if (!parsed) {
    throw new Error(`Invalid SemVer target: "${spec}"`);
  }
  if (parsed.raw === cur.raw) {
    throw new Error(`Target version ${parsed.raw} is identical to current version ${cur.raw}.`);
  }
  return parsed.raw;
}

export function toWindowsAssemblyVersion(version) {
  const parsed = parseStrictSemver(version);
  if (!parsed) {
    throw new Error(`Cannot derive Windows 4-part assembly version from "${version}"`);
  }
  return `${parsed.major}.${parsed.minor}.${parsed.patch}.0`;
}

export function bumpPackageJsonText(text, nextVersion) {
  const eol = detectEol(text);
  const parsed = JSON.parse(text);
  parsed.version = nextVersion;
  return JSON.stringify(parsed, null, 2).replace(/\n/g, eol) + eol;
}

export function bumpPackageLockText(text, nextVersion) {
  const eol = detectEol(text);
  const parsed = JSON.parse(text);
  parsed.version = nextVersion;
  if (parsed.packages && parsed.packages['']) {
    parsed.packages[''].version = nextVersion;
  }
  return JSON.stringify(parsed, null, 2).replace(/\n/g, eol) + eol;
}

export function bumpAppManifestText(text, nextVersion) {
  const winVersion = toWindowsAssemblyVersion(nextVersion);
  const re = /(<assemblyIdentity\b[^>]*\bversion=")[^"]*(")/i;
  if (!re.test(text)) {
    throw new Error('Could not locate <assemblyIdentity version="..."> in launcher/app.manifest.');
  }
  return text.replace(re, `$1${winVersion}$2`);
}

export function bumpReadmeText(text, nextVersion) {
  const re = /(DGC_RigPulse-v)(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(-win-x64-(?:Setup\.exe|portable\.zip))/g;
  return text.replace(re, `$1${nextVersion}$2`);
}

export function bumpChangelogText(
  text,
  nextVersion,
  { date = new Date().toISOString().slice(0, 10), repo = 'dg8-cyber/DGC_RigPulse' } = {}
) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`Invalid release date "${date}". Expected YYYY-MM-DD.`);
  }
  const eol = detectEol(text);
  const normalized = text.replace(/\r\n/g, '\n');

  const duplicateHeading = new RegExp(`^## \\[${nextVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'm');
  if (duplicateHeading.test(normalized)) {
    throw new Error(`CHANGELOG.md already contains a section for [${nextVersion}].`);
  }

  const unreleasedHeaderRe = /^## \[Unreleased\][ \t]*\n/m;
  const match = normalized.match(unreleasedHeaderRe);
  if (!match || match.index === undefined) {
    throw new Error('CHANGELOG.md is missing an "## [Unreleased]" heading.');
  }

  const afterHeaderIdx = match.index + match[0].length;
  const rest = normalized.slice(afterHeaderIdx);
  const nextSectionMatch = rest.match(/^## \[([^\]]+)\]/m);
  const prevVersion = nextSectionMatch ? nextSectionMatch[1] : null;
  const unreleasedBody = nextSectionMatch
    ? rest.slice(0, nextSectionMatch.index).trim()
    : rest.trim();

  const promotedBody = unreleasedBody || '### Changed\n- Maintenance release.';
  const beforeHeader = normalized.slice(0, match.index);
  const tailFromPrev = nextSectionMatch ? rest.slice(nextSectionMatch.index) : '';

  let updated = `${beforeHeader}## [Unreleased]\n\n## [${nextVersion}] - ${date}\n\n${promotedBody}\n`;
  if (tailFromPrev) {
    updated += `\n${tailFromPrev}`;
  }

  // Update footer comparison links when present
  const unreleasedLinkRe = /^\[Unreleased\]:\s*https:\/\/github\.com\/[^\s]+$/m;
  if (unreleasedLinkRe.test(updated)) {
    const nextCompareLink = prevVersion
      ? `[${nextVersion}]: https://github.com/${repo}/compare/v${prevVersion}...v${nextVersion}`
      : `[${nextVersion}]: https://github.com/${repo}/releases/tag/v${nextVersion}`;
    updated = updated.replace(
      unreleasedLinkRe,
      `[Unreleased]: https://github.com/${repo}/compare/v${nextVersion}...HEAD\n${nextCompareLink}`
    );
  }

  return updated.replace(/\n/g, eol);
}

function parseCliArgs(argv) {
  const opts = {
    spec: null,
    dryRun: false,
    date: new Date().toISOString().slice(0, 10),
    updateChangelog: true,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run' || arg === '-n') {
      opts.dryRun = true;
    } else if (arg === '--no-changelog') {
      opts.updateChangelog = false;
    } else if (arg === '--date') {
      opts.date = argv[++i] || '';
    } else if (!arg.startsWith('-') && !opts.spec) {
      opts.spec = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

async function runCli(argv) {
  const opts = parseCliArgs(argv);
  if (opts.help || !opts.spec) {
    console.log(
      [
        'Usage: node scripts/bump-version.mjs <X.Y.Z|major|minor|patch> [options]',
        '',
        'Options:',
        '  --dry-run, -n      Preview changes without modifying any files',
        '  --date YYYY-MM-DD  Release date for CHANGELOG.md (defaults to today UTC)',
        '  --no-changelog     Skip rolling [Unreleased] in CHANGELOG.md',
        '  --help, -h         Show this help message',
      ].join('\n')
    );
    process.exit(opts.help ? 0 : 1);
  }

  const pkgPath = path.join(PROJECT_ROOT, 'package.json');
  const pkgRaw = await fs.readFile(pkgPath, 'utf8');
  const pkg = JSON.parse(pkgRaw);
  const currentVersion = pkg.version;
  const nextVersion = resolveTargetVersion(currentVersion, opts.spec);

  const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
  const repoMatch = repoUrl.match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/i);
  const repo = repoMatch ? repoMatch[1] : 'dg8-cyber/DGC_RigPulse';

  const targets = [
    {
      rel: 'package.json',
      transform: (t) => bumpPackageJsonText(t, nextVersion),
      required: true,
    },
    {
      rel: 'package-lock.json',
      transform: (t) => bumpPackageLockText(t, nextVersion),
      required: false,
    },
    {
      rel: 'launcher/app.manifest',
      transform: (t) => bumpAppManifestText(t, nextVersion),
      required: true,
    },
    {
      rel: 'README.md',
      transform: (t) => bumpReadmeText(t, nextVersion),
      required: true,
    },
  ];

  if (opts.updateChangelog) {
    targets.push({
      rel: 'CHANGELOG.md',
      transform: (t) => bumpChangelogText(t, nextVersion, { date: opts.date, repo }),
      required: false,
    });
  }

  const planned = [];
  for (const target of targets) {
    const absPath = path.join(PROJECT_ROOT, target.rel);
    let before;
    try {
      before = await fs.readFile(absPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT' && !target.required) continue;
      throw err;
    }
    const after = target.transform(before);
    planned.push({ rel: target.rel, absPath, changed: after !== before, after });
  }

  const prefix = opts.dryRun ? '[dry-run] ' : '';
  console.log(`${prefix}Bumping DGC_RigPulse ${currentVersion} -> ${nextVersion} (Windows ${toWindowsAssemblyVersion(nextVersion)})`);
  for (const item of planned) {
    if (!opts.dryRun && item.changed) {
      await fs.writeFile(item.absPath, item.after, 'utf8');
    }
    console.log(`  ${item.changed ? 'updated' : 'unchanged'}: ${item.rel}`);
  }

  if (!opts.dryRun) {
    console.log('');
    console.log('Next steps:');
    console.log('  npm.cmd run typecheck');
    console.log('  npm.cmd run build');
    console.log('  npm.cmd test');
    console.log('  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-exe.ps1');
    console.log(`  git add package.json package-lock.json launcher/app.manifest README.md${opts.updateChangelog ? ' CHANGELOG.md' : ''}`);
    console.log(`  git commit -m "release: v${nextVersion}"`);
    console.log(`  git tag -a v${nextVersion} -m "DGC_RigPulse v${nextVersion}"`);
    console.log(`  git push origin main v${nextVersion}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
