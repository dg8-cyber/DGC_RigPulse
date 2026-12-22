# Changelog

All notable changes to **DGC_RigPulse** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- **Update Check Described Accurately** (`README.md`, `SECURITY.md`, `docs/CODE_SIGNING.md`): The documents called the automatic update check "opt-in", but it is on by default. They now say so, explain when it runs, what it sends, and how to turn it off, and list the actions that go online after a click. The app's behavior is unchanged.

### Fixed
- **Quick Scan Results Match Windows Defender** (`SecurityView`, `server/lib/security.mjs`): Exit code `2` was shown as "found a threat and Windows Defender handled it", although Microsoft documents it as *not* removed, action needed, or a failed scan. It now reads "needs your attention" with an **Open Windows Security** button. After exit code `0`, RigPulse checks the threat history before saying "No threats found", and says so if threats were caught or the history could not be read.
- **No More Unchecked "Up to date" Card** (`DiagnosticsView`, `server/lib/diagnostics.mjs`, `server/lib/report.mjs`): **Windows Update State** only looked for a pending restart, so a PC that was months behind still showed "Up to date". The card is now **Restart Needed for Updates** (Yes / No). When Windows cannot be read, both restart cards and the exported Health Report say "Could not check" instead of "Clear", "Up to date" or "No".
- **BitLocker Status Codes** (`server/lib/security.mjs`): A drive waiting for activation (`8`) was described as "currently encrypting", and a drive Windows can't encrypt (`7`) was told to sign in with a Microsoft account. Both now get the right explanation.
- **Updater Can Close a Stuck Old Version** (`server/lib/updater.mjs`): A missing `runPowerShell` import meant the updater could never confirm the old background service's start time, so a stuck one was never closed before the new version was installed. Added a test that catches undefined names in all server and script files.
- **No Change Without a Working Undo** (`server/lib/audit-store.mjs`, `server/lib/optimizer.mjs`, `server/lib/background-audit.mjs`, `server/lib/security.mjs`): RigPulse changed a setting first and saved how to undo it afterwards, so a full disk or a damaged signing key could leave a change that could not be undone. The undo record is now saved, and signed when running as Administrator, before anything changes. This covers power plans, the Ultimate Performance unlock, startup apps, tweaks, services, scheduled tasks, antivirus exclusions, and firewall rules. If the record can't be saved, nothing is changed and RigPulse says why. A change that Windows did not confirm stays in the history as **Not confirmed** and can still be undone. A damaged signing key is replaced, and profiles now report a power plan that could not be switched.
- **Undo Asks Before It Overwrites a Newer Change** (`SafetyView`, `server/lib/optimizer.mjs`, `POST /api/safety/revert`): Undoing an older change before a newer one to the same setting ended with the wrong value. RigPulse now checks for newer changes, and for power plans, tweaks, and services also whether something else changed the setting since. It explains what will happen and offers **Undo Both** or **Undo Anyway**. **Undo All** leaves settings alone that something else changed, and says how many.
- **History Wording Is Protected** (`server/lib/audit-store.mjs`): The signature on a history entry did not cover its description, so an entry could be made to say something other than what its undo does. New entries are signed together with their description and details. Entries from 1.4.0 and earlier can still be undone.
- **Undo Is Much Faster and Shows Progress** (`server/lib/audit-store.mjs`, `server/lib/optimizer.mjs`, `SafetyView`): As Administrator, every undo checked and locked RigPulse's protected folder again. That started more than a dozen helper programs each time, so **Undo All** could take minutes without showing anything. The folder is now checked and locked once per launch, and again only if it was replaced. **Undo All** shows how far it is, such as "Undoing 3 of 12", also after you leave the screen and come back.
- **Cleaner Keeps Files of a Running Installer** (`server/lib/cleaner.mjs`): The cleaner judged temporary files by their modified date alone. Unpacked files often keep a modified date from years ago, so it could delete files that a running installer had just unpacked. Files and folders now also need to have been on this PC, unchanged, for more than an hour.
- **Windows Update Downloads Stay While Windows Needs Them** (`CleanerView`, `server/lib/cleaner.mjs`): **Windows Update Download Cache** could be cleared in the middle of an update. RigPulse now checks for a running installation and a pending restart, during the scan and again right before cleaning. If Windows still needs the files, or the check fails, they stay and the screen says why. Downloads from the last 7 days are always kept.
- **"Hide personal details" Hides More** (`SafetyView`, `server/lib/privacy.mjs`, `server/lib/report.mjs`): The PC Health Report still showed device names such as "Sam's AirPods", network share names, folder names outside `C:\Users`, and IPv6 addresses. These are now hidden, and so are renamed network connections, custom power plan names, an internet provider's DNS servers, Bluetooth addresses, and names in the recent history. Names that come from Windows, hardware makers, and installed apps stay readable. The bug report template now names the right buttons and asks people to read the report before they post it.
- **"Restore Default" Means the Windows Default** (`OptimizerView`, `server/lib/optimizer.mjs`): **Restore Default** wrote a fixed value. That turned Game Mode off, although Windows has it on, and turned GPU scheduling off under the label "Standard". Where a clean Windows has no value, RigPulse now removes the value, so that Windows decides again. The technical details of each tweak show the Windows default, and Game Mode says **On by Default** instead of offering a change that does nothing.
- **Tweaks That Fit Your Windows Version** (`server/lib/optimizer.mjs`): Updated versions of Windows 10 don't let other programs hide **News and interests**. RigPulse now says so in plain words and explains how to do it yourself, and the built-in profiles no longer include it. **Disable Start Menu App Promotions** is only offered from Windows 11 22H2, because 21H2 doesn't have that setting.
- **Personal Changes Can't Hit the Wrong Windows Account** (`server/lib/account-context.mjs`, `AccountNotice`, `launcher/DGC_RigPulseLauncher.cs`): When someone typed another account's administrator password to open RigPulse, personal settings, startup apps, caches, the Recycle Bin, and camera history were read and changed on that other account, and RigPulse still reported success. It now compares the account it runs as with the one signed in. If they differ, or that can't be confirmed, **Overview** explains it and everything that belongs to one person is hidden and refused, while features for the whole PC keep working. The same applies on Windows 11 PCs with Administrator protection turned on, because Windows then runs RigPulse as a separate hidden account. App updates are limited to apps installed for everyone, and undo refuses a change that was made on another account. With two people signed in, opening RigPulse no longer joins the copy that the other person started.
- **Windows Tools Start From Protected Folders** (`server/lib/ps.mjs`, `server/lib/winget.mjs`): `powercfg`, `pnputil`, `dism`, `sfc`, `netsh`, `ipconfig`, `nvidia-smi`, and File Explorer were started by their short name, and `winget` through a link in a folder that the signed-in person's programs can write to. A planted file with the same name could have run with administrator rights. RigPulse now uses the full path in the Windows folder, and as Administrator it starts `winget` from the protected `WindowsApps` folder. If that isn't possible, it says how to update your apps yourself.

## [1.4.0] - 2026-12-21

### Added
- **PC Security Center — Security Checkup** (`SecurityView`, `server/lib/security.mjs`, `server/index.mjs`): Added a dedicated, plain-English **Security** view featuring a one-glance protection scorecard (`GET /api/security/checkup`) inspecting Windows Defender & Real-Time Protection (with `SecurityCenter2` third-party antivirus awareness so active third-party AV never causes false alarms), Windows Firewall (Domain/Private/Public + third-party firewall detection), BitLocker / Device Encryption (with non-Admin `Shell.Application` fallback), Hardware Security (Secure Boot, TPM 2.0, Core Isolation / Memory Integrity), Admin Permission Prompts (UAC), and Remote Access / legacy SMBv1 exposure — each with clear **Protected / Attention / Off** badges and allowlisted one-click native Windows Settings shortcuts (`POST /api/security/open-setting`).
- **Hidden Antivirus Exclusions Audit** (`SecurityView`, `server/lib/security.mjs`, `server/lib/optimizer.mjs`): Added an **Antivirus Exclusions** sub-tab (`GET /api/security/exclusions`, `POST /api/security/exclusions/remove`) that inspects Windows Defender folder, file-extension, process, and IP exclusions, filters out non-Admin `N/A:` sentinels, flags risky broad exclusions (`C:\`, `Downloads`, `AppData`, `Temp`, `.exe`/`.ps1`, `powershell.exe`, `cmd.exe`, wildcards) in plain English, and supports two-step Admin removal logged as a one-click reversible entry in **Safety & Updates → Rollback Center** (intentionally excluded from bulk Revert All so undo never accidentally re-opens removed malware exclusions).
- **Camera, Microphone & Location Privacy Log** (`SecurityView`, `server/lib/security.mjs`): Added a **Camera & Mic Privacy** sub-tab (`GET /api/security/privacy`) reading native Windows `CapabilityAccessManager\ConsentStore` access history for desktop and Microsoft Store apps using exact `BigInt` FILETIME conversion, detecting apps currently using a sensor (**In Use Now** cross-checked against live running processes and recency), showing per-sensor Windows allow/block status, filtering by recent usage or sensor, offering **Show File** in File Explorer for desktop apps, and linking directly to native Windows Privacy Settings.
- **Security Posture in Health Report Export** (`server/lib/report.mjs`, `SafetyView`): Added **PC Security Summary** (security score, checkup breakdown, and redacted Defender exclusions count/high-risk entries) to exported Markdown and JSON System Health Reports.
- **PC Security Center Phase 2 — Quick Scan & Threat History** (`SecurityView`, `server/lib/security.mjs`, `server/index.mjs`): Added a **Virus Scan & Threats** sub-tab (`GET /api/security/threats`, `GET /api/security/defender/scan-status`, `POST /api/security/defender/action`) surfacing virus definition age/version, last Quick/Full scan dates, recent blocked/quarantined Windows Defender detections (`Get-MpThreatDetection` + `Get-MpThreat`), and non-blocking one-click native **Run Quick Scan** and **Update Virus List** actions via allowlisted `MpCmdRun.exe`.
- **Windows Firewall App Rules Audit** (`SecurityView`, `server/lib/security.mjs`, `server/lib/optimizer.mjs`): Added a **Firewall Apps** sub-tab (`GET /api/security/firewall-rules`, `POST /api/security/firewall-rules/toggle`) inspecting inbound Allow app rules joined with `Get-NetFirewallApplicationFilter` and `Get-NetFirewallPortFilter`, highlighting rules open on **Public Wi-Fi** and **Missing Apps** left behind after uninstalls, defaulting to `User Apps Only`, strictly locking core Windows networking rules, and logging Admin rule toggles as reversible entries in **Safety & Updates → Rollback Center**.
- **Verified vs. Unsigned App Badges** (`OptimizerView`, `OverviewView`, `server/lib/optimizer.mjs`, `server/lib/telemetry-worker.ps1`, `server/lib/telemetry.mjs`): Added native Windows Authenticode signature checks (`Get-AuthenticodeSignature`, cached per path for zero tick lag) surfacing **Verified** publisher shields, **Unsigned** warnings, and **Invalid Signature** alerts across Startup Apps (with an **Unsigned** filter pill) and Process Radar.

### Changed
- **Plain-English UX & Contrast Polish Across All Views** (`Sidebar`, `OverviewView`, `HardwareView`, `CleanerView`, `OptimizerView`, `DiagnosticsView`, `DriversView`, `SafetyView`, `SecurityView`, `src/index.css`): Simplified technical jargon into everyday plain English across navigation, headings, banners, and empty/error states, added a one-click **Security Checkup** shortcut to the Overview hero alongside **Find Junk Files** and **Check Drivers & Apps**, removed keyboard-shortcut hints for pure click-driven UX, and tightened WCAG AA contrast tokens (`--accent-emerald-strong`, `--accent-amber-strong`, `--accent-coral-strong`) across Light and Dark modes.
- **Refreshed Screenshots & Package Metadata**: Updated sanitized Light, Dark, Optimizer, and Safety screenshots in `docs/screenshots/`, added a PC Security Center preview to `README.md`, and refreshed Scoop/Winget package descriptions.

## [1.3.0] - 2026-12-21

### Added
- **Active Ports & Sockets Inspector** (`DiagnosticsView`, `server/lib/diagnostics.mjs`, `server/index.mjs`): Added a read-only **Ports & Sockets** sub-tab (`GET /api/diagnostics/sockets`) powered by native `Get-NetTCPConnection` and `Get-NetUDPEndpoint` joined with process PID, executable path, publisher, and well-known service port hints (`SSH`, `HTTP/HTTPS`, `SMB`, `RDP`, `PostgreSQL`, `Vite`, `RigPulse`, etc.), with scope classification (`All Interfaces`, `External`, `LAN / Local`, `Localhost`), `Listening` / `Established` / `External` / `0.0.0.0` / `UDP` filter pills, a `User Apps Only` toggle, live search, and one-click copy.
- **Read-Only Disk Space Explorer** (`CleanerView`, `server/lib/storage-analyzer.mjs`, `server/index.mjs`): Added a **Disk Space Explorer** sub-tab (`GET /api/storage/overview`, `GET /api/storage/analyze`, `POST /api/storage/open-explorer`) with fixed-drive usage cards, quick-jump folder shortcuts (`User Profile`, `Downloads`, `AppData\Local`, `AppData\Roaming`, `Program Files`, `ProgramData`, `Windows.old`), instant system/virtual-disk space hog detection (`pagefile.sys`, `hiberfil.sys`, `swapfile.sys`, WSL2/Docker `.vhdx`), fair-share round-robin bounded folder drill-down that strictly skips symlinks/junctions, cancellable scans, largest-files indexing, and read-only **Open in Explorer** actions.
- **Windows Crash & Reliability Inspector** (`DiagnosticsView`, `server/lib/diagnostics.mjs`, `server/index.mjs`): Added a read-only **Crash & Reliability** sub-tab inspecting Windows `System` and `Application` Event Logs over configurable `24h` / `7d` / `14d` / `30d` windows (Kernel-Power `41`, BugCheck `1001`, Unexpected Shutdown `6008`, GPU Display Driver TDR `4101`, Storage/NVMe `7`/`51`/`129`/`153`, WHEA `18`/`19`, and locale-invariant Application Crash `1000` / Hang `1002` with faulting module & exception code extraction) plus recent `C:\Windows\Minidump` metadata, category filters, search, expandable raw logs, and one-click copy.

### Fixed
- **Persistent Background Game DVR Tweak** (`OptimizerView`, `server/lib/optimizer.mjs`): Updated `game-dvr` to atomically manage both Windows Captures (`HKCU:\Software\Microsoft\Windows\CurrentVersion\GameDVR\AppCaptureEnabled`) and `HKCU:\System\GameConfigStore\GameDVR_Enabled`—plus the `HKLM:\SOFTWARE\Policies\Microsoft\Windows\GameDVR\AllowGameDVR` machine policy when running as Administrator—with PowerShell `try/catch` partial-write rollback, legacy audit entry rollback compatibility, and strict allowlist verification so Windows 11 no longer resets `GameDVR_Enabled` back to `1`.
- **Forensic Swarm Audit Hardening**:
  - **Reliability Event Log XPath Filtering** (`server/lib/diagnostics.mjs`): Moved `Provider[@Name]` + `EventID` filtering into `-FilterXml` XPath before `-MaxEvents 80` (preventing noisy unrelated providers from dropping real BSOD/Kernel-Power/EventLog 6008 events), computed summary counts/status before the 100-row display cap, and added `Microsoft-Windows-Ntfs` coverage.
  - **Custom Profiles & Services Safety** (`server/lib/optimizer.mjs`, `server/lib/background-audit.mjs`, `server/lib/audit-store.mjs`): Quarantined corrupt `custom-profiles.json` files instead of silently wiping them, added directory reparse checks and Windows `renameWithRetry`, handled unquoted service paths with spaces and `MDCoreSvc` Defender Core protection, detected bare extension-less startup shell hosts, and passed `-Force` when reading hidden startup file metadata.
  - **Updater & Report Privacy Hardening** (`server/lib/updater.mjs`, `server/lib/report.mjs`): Failed closed if Authenticode inspection of the installed launcher errors (preventing silent downgrade bypass), switched Authenticode inspection to noise-stripping `runPowerShellJson`, and extended report privacy redaction to RFC 6598 CGNAT/Tailscale DNS (`100.64.0.0/10`), forward-slash user paths, embedded hostnames/IPs in audit summaries, and trailing device instance serials.
  - **Frontend State & Error UX** (`OptimizerView`, `DiagnosticsView`, `OverviewView`, `useTelemetry`): Fixed infinite re-fetch loop on Tasks/Services error and stuck loading on laptop `hasBattery` updates, surfaced preset load errors & `'Not Applicable'` states, added dedicated Reliability error/retry state without stale window mislabeling, synchronized manual telemetry refresh with history/peaks, and aligned CPU peak visibility after reset.

## [1.2.0] - 2026-12-20

### Added
- **Scoop Bucket & Winget Manifests** (`bucket/dgc-rigpulse.json`, `packaging/winget/`, `scripts/generate-manifests.mjs`, `docs/DISTRIBUTION.md`): Added a live built-in Scoop bucket with `data` persistence and `autoupdate`, validated Winget v1.9.0 manifests for `DGC.RigPulse` (`winget validate` passing), and a manifest generator script (`npm run manifests:generate`).
- **Startup Impact & Orphaned Target Inspector** (`OptimizerView`, `server/lib/optimizer.mjs`): Resolves startup command executable paths locally (expanding Windows environment variables without executing targets), reads publisher, description, and binary size, flags broken/missing startup executables (`Orphaned`), and adds `All` / `Enabled` / `High Impact` / `Orphaned` / `Disabled` filter pills.
- **Process Radar Search, Sort & Rolling Session Peaks** (`OverviewView`, `src/lib/useTelemetry.ts`): Added live process filtering by name/PID, a `User Apps` toggle hiding protected Windows kernel processes, clickable column sorting (`Process`, `PID`, `Working Set`, `CPU Time`), and rolling session peak/average metrics across CPU, Memory, Disk I/O, and Network cards with one-click reset.
- **Custom Optimization Profiles + JSON Export/Import** (`OptimizerView`, `server/lib/optimizer.mjs`, `server/index.mjs`): Save custom profiles locally in `%LOCALAPPDATA%\DGC_RigPulse\custom-profiles.json` (or `.\data\custom-profiles.json` in portable mode), export any built-in or custom profile to JSON, import JSON profiles with strict `CURATED_TWEAKS` allowlist validation, and apply or delete custom profiles with full audit rollback logging.

### Changed
- **Refreshed Screenshots**: Updated sanitized Light and Dark screenshots in `docs/screenshots/` and added the Safe Windows Optimizer & Profiles preview to `README.md`.

### Fixed
- **PowerShell 5.1 Module Isolation (`PSModulePath`)** (`server/lib/ps.mjs`, `server/lib/telemetry.mjs`, `server/lib/updater.mjs`): Sanitized inherited `PSModulePath` when spawning `WindowsPowerShell\v1.0\powershell.exe`, fixing `Get-AuthenticodeSignature` failures when launched from PowerShell 7 (`pwsh`) and preventing user-profile module hijacking when elevated.

## [1.1.0] - 2026-12-20

### Added
- **Browser Cache Cleaner** (`CleanerView`, `server/lib/cleaner.mjs`): Added cache-only cleaning targets under a new **Browsers** filter for Microsoft Edge, Google Chrome, Brave, and Mozilla Firefox. Dynamically discovers profile cache folders (`Cache\Cache_Data`, `Code Cache`, `GPUCache`, `GrShaderCache`, `cache2`, `startupCache`, `shader-cache`) with `LOCALAPPDATA` root and symlink/reparse checks—never touching cookies, sessions, bookmarks, or history.
- **Laptop Battery Health Inspector** (`HardwareView`, `server/lib/hardware.mjs`): Displays real-time charge level, AC/charging status, Design vs. Full-Charged Capacity (`Wh`), health/wear percentages, cycle count, chemistry, and voltage via `Win32_Battery` and `root\WMI` (`BatteryStaticData`, `BatteryFullChargedCapacity`, `BatteryCycleCount`). Automatically hides on desktop systems without a battery.
- **One-Click Optimization Profiles** (`OptimizerView`, `server/lib/optimizer.mjs`): Added **Gaming & Low-Latency**, **Balanced Creator**, and **Quiet / Battery Saver** presets with per-tweak applicability counts, automatic laptop/battery gating, power plan alignment, and full per-item audit rollback logging.
- **Reversible Scheduled Tasks & Third-Party Services Audit** (`OptimizerView`, `server/lib/background-audit.mjs`): Inspect and toggle non-Microsoft scheduled tasks and third-party Windows services (`Automatic` / `Manual` / `Disabled`), strictly excluding `\Microsoft\` tasks, `System32`/`svchost.exe` binaries, and core OS services. Every change is logged and one-click reversible.
- **Batch Revert All** (`SafetyView`, `server/lib/optimizer.mjs`): Reverts all active reversible RigPulse changes in reverse chronological order with two-step confirmation and per-item failure reporting.
- **Sanitized System Health Report Exporter** (`SafetyView`, `server/lib/report.mjs`): Exports hardware, SMART health, battery, live telemetry, optimizer state, diagnostics, driver summary, and audit summary as Markdown (download or copy) or JSON, with privacy redaction enabled by default (hostname, IPs, private LAN DNS, MAC addresses, and Windows user paths).
- **Updater Authenticode Verification** (`server/lib/updater.mjs`): Verifies Windows Authenticode digital signatures (`Get-AuthenticodeSignature`) alongside mandatory `SHA256SUMS.txt` verification for downloaded installers and extracted portable launchers, rejecting tampered/untrusted signatures and blocking signed-to-unsigned downgrade attacks once signed releases are installed.
- **GitHub Build Provenance Attestations (SLSA)** (`.github/workflows/release.yml`): Added SHA-pinned `actions/attest-build-provenance` (`v4.2.2`) to publish verifiable Sigstore/GitHub OIDC build provenance attestations for `DGC_RigPulse.exe`, Portable ZIP, Windows Setup installer, and `SHA256SUMS.txt` on every tagged release (`gh attestation verify`).
- **Release Tooling & Templates**: Added `CHANGELOG.md`, structured GitHub issue and pull request templates, and `scripts/bump-version.mjs` (`npm run version:bump`) to keep version metadata synchronized across the repository.

### Changed
- **Build Provenance & Code Signing Readiness**: Documented SLSA build provenance verification (`docs/CODE_SIGNING.md`) alongside pre-wired gated Authenticode signing hooks in `.github/workflows/release.yml` for future code signing activation.

## [1.0.3] - 2026-12-20

### Added
- **HMAC-Authenticated Audit Log**: Added tamper-evident HMAC integrity chaining and concurrency locks for `%LOCALAPPDATA%\DGC_RigPulse\audit-log.json` and updater settings.
- **CI & Release Verification**: Added SignPath-compatible `-SkipExeBuild` flag to `scripts/build-release.ps1` and upgraded GitHub Actions workflows to Node 24 actions.

### Fixed
- **OEM & Locale Resilience**: Hardened PowerShell/CIM parsing for non-English Windows locales, SMBIOS placeholder filtering (`To Be Filled By O.E.M.`, `Unknown`), and `powercfg` / `winget` output parsing.
- **Security Hardening**: Tightened updater redirect allowlists, symlink/reparse checks, Admin-only update staging ACLs, and strict host/origin validation.
- **UI Polish**: Refreshed sanitized dark/light screenshots and fixed layout alignment across Safety, Hardware, and Overview views.

## [1.0.2] - 2026-12-19

### Added
- **NVMe/SSD SMART Health** (`HardwareView`, `server/lib/hardware.mjs`): Zero-Ring-0 drive health, temperature, wear/life remaining, power-on hours, and uncorrected media error counters via `Get-StorageReliabilityCounter`.
- **Live Disk I/O & Network Sparklines** (`OverviewView`, `server/lib/telemetry.mjs`): Real-time Disk Read/Write (`MB/s`) and Network Download/Upload (`Mbps`) throughput sparklines with virtual Hyper-V/`vEthernet` deduplication.

### Fixed
- **Optimizer Stability**: Fixed edge cases in Windows 10/11 build-gated registry tweaks and added strict input validation across API routes.

## [1.0.1] - 2026-12-19

### Added
- **System Integrity & Network/DNS Diagnostics** (`DiagnosticsView`, `server/lib/diagnostics.mjs`): Allowlisted Windows DISM & SFC read-only checks and guided repairs, pending-reboot detection, LAN/internet ping jitter probes, DNS resolution benchmarks, TCP/IP global stack inspection, and safe DNS Flush / Winsock Reset actions.
- **SHA-256 Verified Auto-Updater** (`SafetyView`, `server/lib/updater.mjs`): Built-in GitHub Releases updater with mandatory `SHA256SUMS.txt` verification for both Windows Installer and Portable ZIP modes.

### Changed
- **DGC_RigPulse Rebrand & Zero-Prerequisite Packaging**: Rebranded launcher to `DGC_RigPulse.exe`, bundled verified x64 `node.exe` runtime for zero-prereq Portable ZIP and Inno Setup Windows Installer builds, and hardened local security headers.

## [1.0.0] - 2026-12-19

### Added
- Initial public release of **RigPulse / DGC_RigPulse**:
  - Live Telemetry & Process Radar powered by a persistent PowerShell CIM worker.
  - Deep Hardware Specifications inspector with 64-bit GPU VRAM reporting.
  - Dry-run-first Smart Deep Cleaner (Windows, GPU shader, Recycle Bin, and developer caches).
  - Safe Windows 10/11 Optimizer, `powercfg` Power Plan switcher, and reversible `StartupApproved\Run` manager.
  - Official Driver & Runtime Health Center (`Win32_PnPSignedDriver`, `pnputil` backup, Windows Update WHQL scanner, and `winget` manager).
  - Safety & Rollback Center with Windows System Restore Point creator and local audit history.
  - Native C# UAC launcher (`DGC_RigPulse.exe`) with de-elevated Chromium/Edge app window launch.

[Unreleased]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.0.3...v1.1.0
[1.0.3]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/dg8-cyber/DGC_RigPulse/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/dg8-cyber/DGC_RigPulse/releases/tag/v1.0.0
