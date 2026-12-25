# RigPulse redesigns

Different designs for RigPulse on one shared foundation. By default they run on a **simulated PC**: every click works, and nothing ever reaches the real one.

```
node redesigns/dev.mjs                                       gallery on http://127.0.0.1:5180/redesigns/
node redesigns/dev.mjs --port 5181 --design chart-paper      one design on its own port
node redesigns/build.mjs                                     redesigns/dist/*.html, open with a double-click
npx tsc -p redesigns/tsconfig.json                           types
node redesigns/look.mjs chart-paper overview click:"Check again"   opens one screen in a hidden browser, clicks, takes pictures
node redesigns/check.mjs chart-paper                         opens every screen and lists what is wrong
```

`.claude/launch.json` has the same servers: `redesigns` (5180), `chart-paper` (5181) to `flight-deck` (5185). They also run in a git worktree without its own `node_modules`.

## A design

Copy `starter/` to the folder that `designs.ts` names, such as `chart-paper/`. It then shows up in the gallery and in the build.

```
chart-paper/
  index.html    has <div id="root"> and loads main.tsx
  main.tsx      import { bootRedesign } from '../shared/boot' first, then the styles, then bootRedesign(App)
  App.tsx       the UI. It imports from '../shared/rig', not from src/lib or src/components
  styles.css    `[data-theme='dark']` or `.dark` on <html> is the dark theme
```

Tailwind works after `@import "tailwindcss"` in the styles. Fonts come from `@fontsource/*` or the system, never from a URL.

## Address

| Part | Values |
| --- | --- |
| `?scenario=` | `typical` (default), `healthy` (laptop, standard user), `trouble`, `checking` (every check takes 5 s, first reading after 3 s), `offline` |
| `?theme=` | `light`, `dark`. Without it: the last choice, then light |
| `?data=` | `demo` (default), `live` (reads the real service on port 4780, and changes nothing) |
| `#/section/tab` | `overview`, `hardware`, `cleaner` (caches, storage), `optimizer` (tweaks, startup, tasks, services), `security` (checkup, threats, firewall, exclusions, privacy), `diagnostics` (integrity, network, sockets, reliability), `drivers` (inventory, wua, winget), `safety` |

In the gallery, keys 1 to 6 switch designs and T switches the theme.

## rig.ts: hooks

| Hook | Gives |
| --- | --- |
| `useVerdict()` | `mood` (checking, clear, look, act, unsure, offline), `title`, `text`, `findings`, `fine`, `unknown`, `progress {done,total}`, `checkedAt`, `checking`, `checkAgain()` |
| `useSectionFindings(section)` | The findings of one screen |
| `useSignals()` | Always processor, memory, graphics, drives, network: `id label value amount unit note load tone history max peak average details`. `value`, `note` and so on are ready to show. `load` is 0 to 100 or null. `history` is oldest first, up to 160 samples 1.5 s apart, in percent, bytes/s or bits/s |
| `useThreads()` `useUptime()` | How busy each thread is; "5h 24m" |
| `useDrives()` | Drives with `usedPct freePct tone` |
| `useRunningApps()` | Apps with their programs. Only offer to close those with `canClose` |
| `useProfile()` `useAdmin()` `useAccount()` | The PC, Administrator or not, whose account it is |
| `useJobs()` | Long jobs that run now. Offer Stop only if there is a `stopNote` |
| `useConnection()` | `connected error retry()` |
| `useTheme()` `useRoute()` | `theme toggle() set(t)`; `section tab go(section, tab?)`. `tab` is undefined for the first one |
| `useSlow()` | The 30 second check: `running elapsed left progress(0 to 1) result error start() close()` |
| `useFinder(query)` | Up to 12 places, settings, apps and findings, best first. Empty: the eight screens. Tweaks and startup apps are found once their screen was open |
| `useUpdater()` `useLastUpdate()` `useUpdatingToVersion()` | Updates of RigPulse itself |

All of these give `{ data?, error?, loading, reload() }`. `data` stays while it loads again:
`useHardware useJunk useStorage useFolder(path or null) usePowerPlans useTweaks usePresets useStartup useTasks useServices useSecurity useThreats useDefenderJob useFirewall useExclusions usePrivacy useIntegrity useNetwork useSockets useCrashes(1, 7, 14 or 30) useDrivers useWindowsUpdates(enabled) useWinget(enabled) useHistory`, and `useResource<T>(path)` for anything else.

## rig.ts: actions

Each one resolves after every open screen is up to date, and rejects with a message that can be shown as it is. Ask first where today's app does: ending an app, cleaning, uninstalling, removing an exclusion, repairs, and Undo All.

| `act.` | |
| --- | --- |
| `closeApp(app)` `setPriority(app, priority)` | |
| `clean(ids)` | Gives `totalBytesFreed` and `outcomes`. A locked target is in there with `ok: false` |
| `setTweak(id, on)` `setPowerPlan(guid)` `applyPreset(id)` `unlockUltimatePlan()` | Can be undone |
| `setStartup(item, on)` `setTask(item, on)` `setService(item, 'Automatic', 'Manual' or 'Disabled')` | Can be undone |
| `setFirewallRule(rule, on)` `removeExclusion(item)` | Can be undone, but not by Undo All |
| `undo(id or ids, force?)` `undoAll()` `restorePoint(name)` | `useHistory().data.undoAllProgress` follows Undo All |
| `saveProfile(profile)` `importProfile(json)` `deleteProfile(id)` | Your own optimizer profiles |
| `runCheck(id)` `testNetwork()` `networkAction(id)` | Give the result |
| `quickScan()` `updateDefinitions()` | Resolve at the end. `useDefenderJob()` follows them |
| `updateApp(id)` `installApp(id)` `uninstallApp(id)` `backupDrivers()` | 8 to 15 seconds in the demo |
| `openSetting(id)` `openFolder(path, selectFile?)` | Do nothing visible in the demo |
| `exportReport('markdown' or 'json', hidePersonal)` | `saveReport(result)` saves it as a file |
| `checkForUpdate()` `setAutoUpdate(on)` `installUpdate()` `stopJob(id)` | |

**Undo in place.** What can be undone resolves with `undoId` and `undoIds`. `undoId` is null if nothing changed, or if there were several changes (a preset). `act.undo(undoIds)` always works.

```ts
const { undoId } = await act.setTweak(id, true);
try {
  await act.undo(undoId);
} catch (err) {
  const question = needsConfirm(err); // The setting was changed again since
  if (question) ask(question.message, () => act.undo(undoId, true));
}
```

Also there: `SECTIONS` (every screen and tab, with plain names), `countInWords`, `resetPeaks()`, everything in `src/lib/format.ts`, and all types.

## The simulated PC

`shared/demo/` replaces `fetch` and `EventSource` before anything else runs. `make-fixtures.mjs` writes `fixtures.json` with the real server's own pure functions, so the wording is the real one. All times move along with today's date.
