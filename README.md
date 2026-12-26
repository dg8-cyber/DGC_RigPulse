# DGC_RigPulse

**A transparent, zero-bloat Windows 10/11 performance optimizer, hardware inspector, dry-run deep cleaner, PC security center, and official driver/runtime health studio.**

Built as a fast local web dashboard + tiny native Windows launcher (`DGC_RigPulse.exe`, ~42 KB) with zero background bloat, zero Ring-0 kernel drivers (anti-cheat safe), zero telemetry, built-in self-updates that check each download against its published SHA-256 checksum, and zero snake oil.

---

## Screenshots

### Overview — Charcoal Dark
![DGC_RigPulse Overview in Charcoal Dark](docs/screenshots/overview-dark.png)

### Overview — Alabaster Light
![DGC_RigPulse Overview in Alabaster Light](docs/screenshots/overview-light.png)

### PC Security Center — Checkup, Scans & Privacy
![DGC_RigPulse PC Security Center](docs/screenshots/security-center.png)

### Safe Windows Optimizer & Profiles
![DGC_RigPulse Safe Windows Optimizer and Profiles](docs/screenshots/optimizer-profiles.png)

### Safety, Updates, Rollback & Health Report Export
![DGC_RigPulse Safety, Updates & Rollback](docs/screenshots/safety-updates.png)

---

## Features

- **Why Is My PC Slow? *(One Button, Plain-English Answer)*** — Watches the PC for 30 seconds while you use it, then names what holds it back, the app behind it, and the next step. Checks processor load and speed, memory and paging, how fast each drive answers, apps that stopped responding, time spent on device drivers, GPU load, free space, drive health, the power plan, and pending restarts. Reads only Windows' own counters, says so when nothing is wrong or when Windows gave no answer, and shows how much of the processor RigPulse itself used.
- **Overview That Says How Your PC Is Doing** — One sentence tells you whether your PC is fine. Below it is what is worth a look, each with a button that leads to the right screen: a drive that may be failing, low space, a Windows that no longer gets security fixes, protections that are off, devices without a driver, and blue screens. The checks only read, and the screen says so when Windows gave no answer. Live readings show the processor (with a bar for each thread), memory, graphics card (64-bit VRAM, locale-invariant CIM GPU counters + `nvidia-smi`), drives (`MB/s`), and network (`Mbps`), with their highest values. The app list shows the 12 apps that use the most memory under the names people know, adds up everything that belongs to them, and can close them or change their priority. Parts of Windows are protected. Powered by a lightweight persistent worker (no repeated PowerShell spawning).
- **Hardware Specifications, SMART Health & Battery Inspector** — Deep WMI/CIM + 64-bit Display registry inventory: CPU socket & L2/L3 caches, full GPU VRAM (bypasses Windows' 32-bit `4095 MB` WMI cap), populated RAM DIMMs & MT/s speeds, Motherboard/BIOS/Secure Boot/TPM 2.0, physical NVMe/SSD/HDD drives with **zero-Ring-0 SMART health, temperature, wear/life remaining, power-on hours, and media error counters** (`Get-StorageReliabilityCounter`), **Laptop Battery Health** (design vs. full-charged capacity, wear %, cycle count, chemistry, and voltage — auto-hidden on desktops), network adapters (with MAC privacy toggle), and one-click **Copy Specs (Markdown)**.
- **Smart Deep Cleaner *(Dry-Run First)* & Disk Space Explorer** — Scans and previews exact sizes across verified Windows, GPU shader (`DirectX`, `NVIDIA`, `AMD`), **Browser caches** (Microsoft Edge, Google Chrome, Brave, Mozilla Firefox — cache folders only, never touching cookies, sessions, bookmarks, or history), Recycle Bin, and developer caches (`npm`, `pnpm`, `pip`, `uv`, `NuGet`) with two-step deletion confirmation. Includes a read-only, reparse-safe **Disk Space Explorer** with drive usage gauges, quick-jump folder shortcuts, instant system/WSL2 `.vhdx` footprint detection, bounded folder drill-down, largest-files indexing, and one-click **Open in Explorer**. Never follows symlinks or deletes personal folders.
- **Safe Windows 10/11 Optimizer, Custom Profiles & Startup Impact Inspector** — Built-in and **Custom User Optimization Profiles** (save your own set of tweaks + power plan locally, and export/import allowlist-validated JSON profiles), `powercfg` Power Plan switching, reversible **Ultimate Performance** scheme unlocker, 12 OS-build-gated reversible Windows 10/11 registry tweaks, **Startup Apps Inspector** (lists startup apps from the registry, both Startup folders, and the Microsoft Store with publisher, size, and signature, flags entries whose file is missing, *estimates* their impact from name and size, and turns them on or off with the same reversible `StartupApproved` flags as Task Manager; Store apps are switched in Windows Settings), and a **Reversible Scheduled Tasks & Third-Party Services Audit** strictly excluding core Microsoft/System32 OS components.
- **PC Security Center *(Plain-English Protection & Privacy)*** — One-glance **Security Checkup** scorecard (the age of the last Windows security fixes and the day Microsoft stops making them, including Extended Security Updates for Windows 10, Windows Defender & third-party AV awareness, Firewall profiles, BitLocker/Device Encryption, Secure Boot/TPM 2.0/Memory Integrity, UAC prompts, and Remote Desktop/SMBv1 exposure with allowlisted one-click Windows Settings links), **Virus Scan & Threats** (one-click native Windows Defender Quick Scan & definition updates plus blocked/quarantined threat history), **Firewall Apps** (plain-English audit of apps allowed inbound through Windows Firewall, flagging Public Wi-Fi and orphaned uninstalled app rules with reversible Admin toggles and strict core Windows protection), a **Hidden Antivirus Exclusions Audit** flagging risky broad Defender exclusions (`C:\`, `Downloads`, `AppData`, `.exe`, `powershell.exe`) with two-step reversible removal, and a **Camera, Microphone & Location Privacy Log** showing which desktop and Store apps accessed your webcam, mic, or location—and whether any sensor is active right now.
- **System Integrity, Network/DNS, Active Ports & Crash Diagnostics** — Allowlisted Windows **DISM & SFC** read-only checks and guided repairs (`CheckHealth`, `ScanHealth`, `sfc /verifyonly`, `RestoreHealth`, `sfc /scannow`) with pending-reboot detection and clean UTF-16/progress-stripped logs, live LAN gateway & public DNS latency/jitter probes, system DNS resolution benchmarks, Windows TCP/IP global stack inspection, DNS Flush and Winsock Reset actions (the Winsock reset cannot be undone), a live **Active Ports & Sockets Inspector** (TCP/UDP endpoints mapped to PID, process, publisher, service hints, and exposure scope with `User Apps Only` filtering), and a read-only **Windows Crash & Reliability Inspector** (BSOD/Kernel-Power `41`/`1001`/`6008`, with everything Windows wrote about one crash counted as one, locale-invariant App Crash/Hang `1000`/`1002`, GPU TDR `4101`, Disk/NVMe & WHEA hardware events, and recent minidump metadata).
- **Official Driver & Runtime Health Center** — Multi-class signed PnP driver audit (recognizes Microsoft `2006-06-21` OS Inbox drivers cleanly without false "20y+ aging" warnings), one-click `pnputil` third-party driver backup, official Microsoft Windows Update (WHQL) scanner, Winget upgrade/install/uninstall manager with live output logs (and graceful App Installer prompt on older Windows 10), and auto-detected official vendor links.
- **Safety, Updates, Rollback & Health Report Center** — Clear Standard vs. Administrator elevation status, one-click Windows System Restore Point creator, persistent HMAC-authenticated local `%LOCALAPPDATA%\DGC_RigPulse\audit-log.json` rollback history (or `.\data\audit-log.json` in portable mode) with **Batch Revert All**, a **Sanitized System Health Report Exporter** (Markdown or JSON with privacy redaction enabled by default), and a built-in **GitHub Releases Auto-Updater** with mandatory `SHA256SUMS.txt` and Windows Authenticode signature checks (supports both Windows Installer and Portable ZIP upgrades while preserving user data, with an opt-out toggle for offline/air-gapped use).
- **Full-Bleed Ultrawide Studio UI** — Adapts edge-to-edge from laptops to `4K` and ultrawide monitors with Light (`Alabaster Light`) and Dark (`Charcoal Dark`) themes plus one-click fullscreen mode.

---

## Security & Transparency

- **100% Local, With One Automatic Update Check:** Binds strictly to `127.0.0.1` (auto-probing ports `4780–4799` if `4780` is busy) with strict `Host` header validation (DNS rebinding protection), a random per-session auth token (`X-RigPulse-Token`), local-origin checks, and strict CSP/framing headers. The one request RigPulse makes on its own is a read-only check against GitHub Releases when you open the app or **Safety & Updates**. It is on by default, sends zero machine IDs or telemetry, and can be turned off there. Installing an update always needs your click and a matching `SHA256SUMS.txt` checksum.
- **Privilege Separation:** `DGC_RigPulse.exe` elevates only the local backend daemon for HKLM/driver/restore-point operations, then launches the Chromium/Edge app window **de-elevated** (standard user integrity) via the Windows Shell token so external vendor links never open in an Administrator browser.
- **Only Your Own Account:** If RigPulse was opened with another account's administrator password, personal settings, startup apps, caches, and history would belong to that other account. RigPulse checks for this, says so, and leaves everything personal alone. Features for the whole PC keep working.
- **Zero Ring-0 Kernel Drivers:** DGC_RigPulse intentionally avoids installing unsigned or vulnerable kernel sensor drivers (`WinRing0` etc.) so it stays lightweight and 100% safe alongside Vanguard, Easy Anti-Cheat, and BattlEye.
- **No Third-Party Driver Scrapers:** All software and driver checks use built-in Windows APIs (`Win32_PnPSignedDriver`, `Microsoft.Update.Session`, `pnputil`, `powercfg`) and Microsoft's official `winget` catalog.
- **Reversible Tweaks:** Every power plan switch, startup toggle, and registry change logs its exact prior value for one-click rollback. A few actions, such as cleaning files or installing apps, can't be undone. [SECURITY.md](./SECURITY.md) lists them.

See [SECURITY.md](./SECURITY.md) for the full security model.

---

## Quick Start (Windows 10 / 11 x64)

### Option A — One-Click Release (Zero Prerequisites)
Download the latest release from **GitHub Releases** (no Node.js or Git required):
- **Windows Installer (recommended):** `DGC_RigPulse-v1.6.8-win-x64-Setup.exe` (installs cleanly to `Program Files\DGC_RigPulse`, stores user data in `%LOCALAPPDATA%\DGC_RigPulse`, includes Add/Remove Programs uninstaller)
- **Portable ZIP:** `DGC_RigPulse-v1.6.8-win-x64-portable.zip` (extract anywhere and double-click `DGC_RigPulse.exe`; keeps all data inside `.\data` via `portable.txt`). RigPulse runs as Administrator, and in most folders other programs can change its files, so only use this if you need a portable copy ([why](./SECURITY.md#security-architecture)).
- Uninstalling leaves your tweaks in place. To put them back first, use **Undo All** in **Safety & Updates**.
- Verify downloads against `SHA256SUMS.txt` and/or GitHub Build Provenance Attestations (`gh attestation verify <file> --repo dg8-cyber/DGC_RigPulse`).

> **Note on Windows SmartScreen & Build Provenance:** Official releases are compiled exclusively on GitHub-hosted runners and published with `SHA256SUMS.txt` plus cryptographically signed **GitHub Build Provenance Attestations (SLSA)** (see [Build Provenance & Code Signing Policy](docs/CODE_SIGNING.md)). Because release binaries do not yet carry a Windows Authenticode certificate, Windows SmartScreen may show an "Unknown publisher" prompt on first run. You can verify the release provenance with `gh attestation verify` or inspect the source and build locally in ~10 seconds using Option C below.

### Option B — Install via Scoop (Official Bucket)

```powershell
scoop bucket add dgc-rigpulse https://github.com/dg8-cyber/DGC_RigPulse
scoop install dgc-rigpulse/dgc-rigpulse
```

This is the portable version, in your own user folder. What Option A says about portable copies applies here too.

Validated Winget v1.9.0 manifests for `DGC.RigPulse` also live in [`packaging/winget/`](./packaging/winget/) — see [docs/DISTRIBUTION.md](./docs/DISTRIBUTION.md) for Scoop persistence and `microsoft/winget-pkgs` submission details.

### Option C — Build From Source

Requirements: **Windows 10/11 (x64)** and **Node.js 22.15+**.

```powershell
git clone https://github.com/dg8-cyber/DGC_RigPulse.git
cd DGC_RigPulse

# Install dependencies (use npm.cmd if PowerShell execution policy blocks npm.ps1)
npm.cmd install

# Build production frontend + compile native launcher (DGC_RigPulse.exe)
npm.cmd run build:exe

# Optional: build self-contained zero-prerequisite portable ZIP (+ Setup.exe if Inno Setup 6 is installed)
npm.cmd run build:release
```

Double-click **`DGC_RigPulse.exe`** inside the `DGC_RigPulse` folder:
- Triggers UAC for the local backend daemon so HKLM tweaks, machine-wide startup items, `pnputil` driver backups, Windows Update cache cleanup, and System Restore Points are unlocked.
- Opens a de-elevated, maximized app window (Chrome, Edge, or Brave `--app` mode) with a lightweight isolated profile and zero flashing console window.
- Automatically shuts down the local backend and telemetry worker 6 seconds after you close the window. A repair, install, or other job that is still running is finished first.

### Run in Browser / Dev Mode

```powershell
# Production server in your browser (http://127.0.0.1:4780)
npm.cmd run build
npm.cmd start

# Hot-reload development mode (API + Vite UI)
npm.cmd run dev

# Run backend parser, telemetry worker & API security tests
npm.cmd test
```

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide Icons, self-hosted `@fontsource` fonts
- **Backend:** Zero-dependency Node.js ESM (`node:http`, SSE, `node:test`) + persistent PowerShell CIM telemetry worker & Windows CLI bridges
- **Launcher:** Native 64-bit C# `.exe` (`csc.exe`, embedded UAC manifest, Win32 de-elevated browser launch, port probing `4780–4799`, bundled `runtime\node.exe` support, multi-res `.ico`)

## License

[MIT](./LICENSE)
