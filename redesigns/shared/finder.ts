/** Finds anything by plain words, in what is already loaded. */
import { useMemo } from 'react';
import { formatBytes } from '../../src/lib/format';
import { type PcFinding, findWhatNeedsALook, usePcChecks } from '../../src/lib/pcChecks';
import { useDisks, useRunningApps } from '../../src/lib/useTelemetry';
import type { CuratedTweak, NavSection, RunningApp, StartupItem } from '../../src/types/rigpulse';
import { SECTIONS, profileStore } from './app-state';
import { anyResource, peek } from './resources';

export interface Found {
  id: string;
  title: string;
  detail: string;
  kind: 'place' | 'setting' | 'app' | 'finding';
  section: NavSection;
  tab?: string;
}

/** What each screen is for, and other words that people use for it. */
const WORDS: Record<string, [detail: string, words: string]> = {
  overview: ['How your PC is doing right now', 'home start status verdict health check live readings cpu memory running apps slow why'],
  hardware: ['What is inside your PC', 'parts specs specifications processor cpu graphics card gpu memory ram motherboard bios drive health ssd temperature battery'],
  cleaner: ['Free up space', 'free up space junk delete clean disk full storage cache temporary files'],
  'cleaner/caches': ['Remove files that nobody needs', 'free up space junk delete clean cache temp temporary recycle bin trash browser cache'],
  'cleaner/storage': ['See what takes up your space', 'disk full big large folders files what takes up space storage usage analyze'],
  optimizer: ['Make Windows faster and calmer', 'speed up faster performance settings boost gaming tweak'],
  'optimizer/tweaks': ['Windows settings, power plans and profiles', 'speed up faster performance gaming game mode power plan battery profile preset registry settings'],
  'optimizer/startup': ['Apps that start with Windows', 'boot slow start autostart login launch open at startup'],
  'optimizer/tasks': ['What runs on a schedule', 'background scheduled task timer automatic updater'],
  'optimizer/services': ['Background services of other makers', 'background service running automatic manual disabled'],
  security: ['Is your PC protected', 'virus antivirus protection safe hacker malware'],
  'security/checkup': ['Virus protection, encryption and more', 'antivirus defender encryption bitlocker secure boot tpm memory integrity windows update protection'],
  'security/threats': ['What Windows Defender has found', 'virus malware trojan scan quick scan quarantine infected defender'],
  'security/firewall': ['Which apps may be reached from outside', 'firewall network block allow incoming public rules ports'],
  'security/exclusions': ['What Windows Defender does not scan', 'exclude exception ignored skip scan defender whitelist'],
  'security/privacy': ['Who used your camera, microphone or location', 'webcam camera microphone mic location spying listening privacy watching'],
  diagnostics: ['Find out what is wrong', 'problem trouble repair fix broken error troubleshoot'],
  'diagnostics/integrity': ['Check and repair Windows itself', 'repair fix windows corrupt damaged sfc dism system files'],
  'diagnostics/network': ['Test your internet connection', 'internet wifi wi-fi ping slow connection dns lag router online offline'],
  'diagnostics/sockets': ['Which apps are connected right now', 'ports open connections listening tcp udp ip address who is connected'],
  'diagnostics/reliability': ['Blue screens, crashes and freezes', 'crash crashed blue screen bsod freeze hang restart shut down unexpectedly event log'],
  drivers: ['Drivers and app updates', 'driver device update software programs'],
  'drivers/inventory': ['Every driver, and devices with a problem', 'driver device no driver graphics driver backup unknown device sound bluetooth'],
  'drivers/wua': ['Newer drivers from Windows Update', 'driver update windows update new driver'],
  'drivers/winget': ['Newer versions of your apps', 'update apps programs software upgrade uninstall install winget'],
  safety: ['Undo changes and update RigPulse', 'undo go back restore point revert history changes log report export update rigpulse version'],
};

const PLACES: Array<Found & { words: string }> = SECTIONS.flatMap(({ id, name, tabs }) => [
  { id: `place:${id}`, title: name, detail: WORDS[id][0], words: WORDS[id][1], kind: 'place' as const, section: id },
  ...tabs.map((tab) => {
    const [detail, words] = WORDS[`${id}/${tab.id}`];
    return { id: `place:${id}/${tab.id}`, title: tab.name, detail, words, kind: 'place' as const, section: id, tab: tab.id };
  }),
]);
const HOME = PLACES.filter(({ tab }) => !tab);

const plain = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();

/** How well something fits, from 0 (not at all). Every word that was typed has to be somewhere in it. */
function score(asked: string, title: string, detail: string, words: string): number {
  const name = plain(title);
  const all = ` ${name} ${plain(detail)} ${plain(words)} `;
  let points = name === asked ? 100 : name.startsWith(asked) ? 60 : ` ${name}`.includes(` ${asked}`) ? 45 : 0;
  if (plain(words).includes(asked)) points += 25;
  for (const word of asked.split(' ')) {
    if (` ${name}`.includes(` ${word}`)) points += 14;
    else if (all.includes(` ${word}`)) points += 8;
    else if (word.length > 2 && all.includes(word)) points += 3;
    else return 0;
  }
  return points;
}

const BONUS = { finding: 6, place: 5, setting: 2, app: 0 };

function gather(findings: PcFinding[], apps: RunningApp[]): Array<Found & { words: string }> {
  const tweaks = peek<{ tweaks: CuratedTweak[] }>('/api/optimizer/tweaks')?.tweaks ?? [];
  const startup = peek<{ items: StartupItem[] }>('/api/optimizer/startup')?.items ?? [];
  return [
    ...findings.map(({ id, title, detail, button, section, tab }) => ({ id: `finding:${id}`, title, detail, words: `${button} problem`, kind: 'finding' as const, section, tab })),
    ...PLACES,
    ...tweaks.filter(({ supported }) => supported).map(({ id, title, description, category, effect, isOptimized }) => ({
      id: `tweak:${id}`, title, detail: `Windows setting, ${isOptimized ? 'on' : 'off'}`, words: `${description} ${category} ${effect}`, kind: 'setting' as const, section: 'optimizer' as const, tab: 'tweaks',
    })),
    ...startup.map(({ id, displayName, publisher, enabled }) => ({
      id: `startup:${id}`, title: displayName, detail: enabled ? 'Starts with Windows' : 'Does not start with Windows', words: `${publisher ?? ''} startup autostart`, kind: 'app' as const, section: 'optimizer' as const, tab: 'startup',
    })),
    ...apps.map(({ id, name, memoryBytes, programs }) => ({
      id: `app:${id}`, title: name, detail: `Running, uses ${formatBytes(memoryBytes)}`, words: `${programs[0]?.name ?? ''} close end task`, kind: 'app' as const, section: 'overview' as const,
    })),
  ];
}

/** Best match first, at most 12. Without a query it gives the eight screens. */
export function useFinder(query: string): Found[] {
  const loaded = anyResource.use();
  const checks = usePcChecks();
  const disks = useDisks();
  const apps = useRunningApps();
  const profile = profileStore.use();
  return useMemo(() => {
    void loaded; // The tweaks and startup apps are read when they have changed
    const asked = plain(query);
    const strip = ({ words: _words, ...found }: Found & { words: string }): Found => found;
    if (!asked) return HOME.map(strip);
    return gather(findWhatNeedsALook(checks, disks, Boolean(profile?.isAdmin)), apps)
      .map((item) => ({ item, points: score(asked, item.title, item.detail, item.words) }))
      .filter(({ points }) => points > 0)
      .sort((a, b) => b.points + BONUS[b.item.kind] - a.points - BONUS[a.item.kind])
      .slice(0, 12)
      .map(({ item }) => strip(item));
  }, [query, loaded, checks, disks, apps, profile]);
}
