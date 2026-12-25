import type {
  CleanerTarget,
  DiskItem,
  StorageAnalysisResult,
  StorageEntryItem,
  StorageLargeFileItem,
  StorageOverview,
} from '../../../src/types/rigpulse';
import type { Scenario } from '../params';
import { hash, seeded } from './random';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const HOME = 'C:\\Users\\Alex';

interface Node {
  name: string;
  bytes: number;
  isFile: boolean;
  children?: Node[];
  noAccess?: boolean;
}

// One line for each folder or file, indented below its parent. A number is its size in GB. ">" marks a
// file, "!" a folder that Windows keeps to itself, and "*" takes up what is left of the drive.
const DRIVE_C = `
Users
 Alex
  Videos *
  Downloads
   >ubuntu-24.04.3-desktop-amd64.iso 5.9
   >holiday-2025-raw.zip 14.2
   >Win11_25H2_English_x64.iso 7.4
   >blender-5.0.0-windows-x64.msi 0.41
   >screen-recording.mp4 3.1
   Old installers 6.6
   Fonts 0.4
  Pictures
   Camera Roll 31
   Lightroom 28
   Screenshots 1.9
  OneDrive
   Documents 6.2
   Pictures 21
   Work 9.4
  AppData
   Local
    Packages 9.6
    Spotify 7.9
    Microsoft 6.2
    Google 4.8
    Programs 3.4
    NVIDIA 2.1
    Temp $user-temp
    Discord 1.3
    npm-cache $npm-cache
    pip $pip-cache
   Roaming
    Code 2.2
    discord 1.1
    Spotify 0.7
    obs-studio 0.3
    Zoom 0.6
   LocalLow 0.6
  source
   repos 26
  Documents 18
  Desktop 4.8
 Public 0.2
Program Files (x86)
 Steam 71
 Microsoft 3.8
 Epic Games 2.4
 Adobe 2.1
 Common Files 1.9
Program Files
 WindowsApps 22
 Adobe 11
 NVIDIA Corporation 3.6
 Microsoft Office 4.9
 Docker 3.2
 Blender Foundation 1.8
 nodejs 0.1
 obs-studio 0.6
 LGHUB 0.9
Windows
 WinSxS 11.4
 System32 8.6
 Installer 4.2
 SoftwareDistribution $wu-cache
 SysWOW64 1.7
 assembly 1.5
 Temp $win-temp
 Fonts 0.4
ProgramData
 Package Cache 4.4
 Microsoft 3.9
 NVIDIA Corporation 2.6
 Epic 0.8
$Recycle.Bin $recycle-bin
Recovery !
System Volume Information !
>pagefile.sys 9.5
>hiberfil.sys 6.4
>swapfile.sys 0.02`;
const DRIVE_D = {
  typical: `
SteamLibrary
 steamapps
  common
   Baldurs Gate 3 146
   Cyberpunk 2077 92
   Red Dead Redemption 2 119
   Counter-Strike Global Offensive 36
   Hogwarts Legacy 76
   Elden Ring 58
   Hades II 9
  workshop 21
  shadercache 7.8
Epic
 rocketleague 24
 Fortnite 98
Riot Games 34
Recordings *
Old Stuff 18
System Volume Information !`,
  trouble: `
Photos *
Music
 iTunes 64
 MP3 41
Backup 2021
 Documents 22
 Desktop 9
 Phone 58
Films 172
Old PC 96
System Volume Information !`,
};
const SCALE = { typical: 0.8, healthy: 0.52, trouble: 0.27 };

const FOLDERS = ['Cache', 'Data', 'Assets', 'Backup', 'Archive', 'Content', 'Library', 'Projects', 'Resources', 'Shared', '2023', '2024', '2025', 'Media', 'Packages', 'User Data', 'Logs'];
const FILE_NAMES = ['archive', 'data', 'bundle', 'export', 'library', 'content', 'package', 'index', 'main', 'backup'];
const FILE_TYPES = ['.bin', '.dat', '.zip', '.pak', '.db', '.dll', '.cab', '.log'];

/** What Windows shows as a time, long enough ago to look real. */
const changedAt = (path: string) => new Date(Date.now() - (hash(path) % 420) * 86_400_000 - 3_600_000).toISOString();

export function createStorage(kind: 'typical' | 'healthy' | 'trouble', disks: DiskItem[], cleaner: () => CleanerTarget[]) {
  const live = new Map<Node, string>();

  function read(text: string, scale: number, drive: DiskItem): Node {
    const root: Node = { name: drive.drive, bytes: 0, isFile: false, children: [] };
    const above = [root];
    let rest: Node | null = null;
    for (const line of text.trim().split('\n')) {
      const depth = line.length - line.trimStart().length;
      const [, mark, name, size] = /^(>?)(.*?)(?: (\*|!|[\d.]+|\$[a-z-]+))?$/.exec(line.trim())!;
      const isFile = mark === '>';
      const node: Node = { name, isFile, bytes: 0 };
      if (size === '*') rest = node;
      else if (size === '!') node.noAccess = true;
      else if (size?.startsWith('$')) live.set(node, size.slice(1));
      else if (size) node.bytes = Math.round(Number(size) * GB * (isFile && name.endsWith('.sys') ? 1 : scale));
      else node.children = [];
      above.length = depth + 1;
      (above[depth].children ??= []).push(node);
      above[depth + 1] = node;
    }
    if (rest) rest.bytes = Math.max(3 * GB, drive.totalBytes - drive.freeBytes - sizeOf(root));
    return root;
  }

  function sizeOf(node: Node): number {
    const junk = live.get(node);
    if (junk) return cleaner().find(({ id }) => id === junk)?.bytes ?? 0;
    return node.children ? node.children.reduce((sum, child) => sum + sizeOf(child), 0) : node.bytes;
  }

  /** Folders without their own list get one made up, and it stays the same from then on. */
  function childrenOf(node: Node, path: string): Node[] {
    if (node.children && !live.has(node)) return node.children;
    const bytes = sizeOf(node);
    if (node.isFile || node.noAccess || bytes === 0) return [];
    const random = seeded(hash(path));
    const pick = (list: string[]) => list[Math.floor(random() * list.length)];
    const isMedia = /Videos|Recordings|Films|Camera Roll|Photos|Pictures/.test(path);
    const folders = bytes > 300 * MB ? 3 + Math.floor(random() * 4) : 0;
    const files = 4 + Math.floor(random() * 5);
    const names = new Set<string>();
    while (names.size < folders) names.add(isMedia ? `20${19 + Math.floor(random() * 7)}-${String(1 + Math.floor(random() * 12)).padStart(2, '0')}` : pick(FOLDERS));
    const entries: Node[] = [...names].map((name) => ({ name, isFile: false, bytes: 0 }));
    for (let i = 0; i < files; i += 1) {
      const number = 1000 + Math.floor(random() * 9000);
      const name = isMedia ? (/Videos|Recordings|Films/.test(path) ? `Recording ${number}.mkv` : `IMG_${number}.${pick(['jpg', 'cr3', 'mov'])}`) : `${pick(FILE_NAMES)}-${number}${pick(FILE_TYPES)}`;
      entries.push({ name, isFile: true, bytes: 0 });
    }
    const weights = entries.map(({ isFile }) => random() ** 2 * (isFile ? 0.35 : 1) + 0.02);
    const sum = weights.reduce((a, b) => a + b, 0);
    entries.forEach((entry, i) => (entry.bytes = Math.round((bytes * weights[i]) / sum)));
    if (!live.has(node)) node.children = entries;
    return entries;
  }

  const [c, d] = disks;
  const roots: Record<string, Node> = { 'C:': read(DRIVE_C, SCALE[kind], c) };
  if (d && kind !== 'healthy') roots['D:'] = read(DRIVE_D[kind], 1, d);

  function find(path: string): Node | null {
    const [drive, ...parts] = path.replace(/[\\/]+$/, '').split('\\');
    let node: Node | undefined = roots[drive.toUpperCase()];
    let at = drive;
    for (const part of parts) {
      if (!node) return null;
      node = childrenOf(node, at).find(({ name }) => name.toLowerCase() === part.toLowerCase());
      at += `\\${part}`;
    }
    return node ?? null;
  }

  return {
    overview(): StorageOverview & { drivesReadable: boolean } {
      const system = (name: string) => sizeOf(find(`C:\\${name}`)!);
      return {
        ok: true,
        scannedAt: new Date().toISOString(),
        drivesReadable: true,
        drives: disks.map(({ drive, label, totalBytes, freeBytes }) => ({
          drive,
          rootPath: `${drive}\\`,
          label,
          fileSystem: 'NTFS',
          totalBytes,
          freeBytes,
          usedBytes: totalBytes - freeBytes,
          usedPct: Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10,
          freePct: Math.round((freeBytes / totalBytes) * 1000) / 10,
        })),
        shortcuts: [
          { id: 'user-profile', label: 'User Profile', path: HOME, category: 'user' },
          { id: 'downloads', label: 'Downloads', path: `${HOME}\\Downloads`, category: 'user' },
          { id: 'appdata-local', label: 'AppData\\Local', path: `${HOME}\\AppData\\Local`, category: 'user' },
          { id: 'appdata-roaming', label: 'AppData\\Roaming', path: `${HOME}\\AppData\\Roaming`, category: 'user' },
          { id: 'program-files', label: 'Program Files', path: 'C:\\Program Files', category: 'apps' },
          { id: 'program-files-x86', label: 'Program Files (x86)', path: 'C:\\Program Files (x86)', category: 'apps' },
          { id: 'programdata', label: 'ProgramData', path: 'C:\\ProgramData', category: 'system' },
        ],
        systemHogs: [
          { id: 'pagefile', label: 'Virtual Memory (pagefile.sys)', path: 'C:\\pagefile.sys', bytes: system('pagefile.sys'), kind: 'file', note: 'Windows uses it when the memory is full' },
          { id: 'hiberfil', label: 'Hibernation File (hiberfil.sys)', path: 'C:\\hiberfil.sys', bytes: system('hiberfil.sys'), kind: 'file', note: 'Windows uses it for hibernation and Fast Startup' },
          { id: 'swapfile', label: 'Paused Store Apps (swapfile.sys)', path: 'C:\\swapfile.sys', bytes: system('swapfile.sys'), kind: 'file', note: 'Windows uses it for Microsoft Store apps that are paused' },
        ],
      };
    },

    analyze(rawPath: string): StorageAnalysisResult | null {
      const rootPath = /^[a-z]:\\?$/i.test(rawPath) ? `${rawPath.slice(0, 2).toUpperCase()}\\` : rawPath.replace(/\\+$/, '');
      const node = find(rootPath);
      if (!node || node.isFile) return null;
      const base = rootPath.replace(/\\$/, '');
      const totalBytes = sizeOf(node);
      const files: StorageLargeFileItem[] = [];
      const collect = (parent: Node, path: string, depth: number) => {
        for (const child of childrenOf(parent, path)) {
          const childPath = `${path}\\${child.name}`;
          const bytes = sizeOf(child);
          if (child.isFile) {
            files.push({
              name: child.name, path: childPath, relativePath: childPath.slice(base.length + 1), bytes,
              extension: /\.([^.]+)$/.exec(child.name)?.[1].toLowerCase() ?? null, modifiedAt: changedAt(childPath),
            });
          } else if (depth < 5 && bytes > 400 * MB) collect(child, childPath, depth + 1);
        }
      };
      collect(node, base, 0);
      const children = childrenOf(node, base)
        .map((child): StorageEntryItem => {
          const path = `${base}\\${child.name}`;
          const bytes = sizeOf(child);
          return {
            name: child.name, path, kind: child.isFile ? 'file' : 'directory', bytes,
            fileCount: child.isFile || child.noAccess ? 0 : Math.max(1, Math.round(bytes / (1.6 * MB))),
            dirCount: child.isFile || child.noAccess ? 0 : Math.round(bytes / (22 * MB)),
            sharePct: totalBytes > 0 ? Math.round((bytes / totalBytes) * 1000) / 10 : 0,
            modifiedAt: changedAt(path), truncated: false, accessDenied: Boolean(child.noAccess),
          };
        })
        .sort((a, b) => b.bytes - a.bytes);
      return {
        ok: true,
        scannedAt: new Date().toISOString(),
        rootPath,
        parentPath: base.includes('\\') ? base.replace(/\\[^\\]+$/, (_, at) => (at === 2 ? '\\' : '')) : null,
        driveRoot: `${rootPath.slice(0, 2)}\\`,
        durationMs: 900 + (hash(rootPath) % 1800),
        totalBytes,
        directFilesBytes: children.filter(({ kind: what }) => what === 'file').reduce((sum, { bytes }) => sum + bytes, 0),
        scannedFiles: Math.max(1, Math.round(totalBytes / (1.6 * MB))),
        scannedDirs: Math.max(1, Math.round(totalBytes / (22 * MB))),
        skippedDirs: children.filter(({ accessDenied }) => accessDenied).length,
        truncated: false,
        truncatedReason: null,
        children,
        largestFiles: files.sort((a, b) => b.bytes - a.bytes).slice(0, 20),
      };
    },
  };
}

export const storageKind = (scenario: Scenario) => (scenario === 'healthy' || scenario === 'trouble' ? scenario : 'typical');
