# RigPulse

**A transparent, zero-bloat Windows 10/11 performance optimizer, hardware inspector, dry-run deep cleaner, and official driver/runtime health studio.**

Built as a fast local web dashboard + tiny native Windows Administrator launcher (`RigPulse.exe`, ~16 KB) with zero background bloat, zero telemetry, and zero snake oil.

---

## Features

- **Live Telemetry & Process Radar** — Real-time CPU (overall + per-thread bars), Memory pressure (Active / Free / Standby), GPU utilization & 64-bit VRAM tracking, Storage volumes, and Top Memory Processes with priority controls and kernel-process protection.
- **Hardware Specifications** — Deep WMI/CIM + 64-bit Display registry inventory: CPU socket & L2/L3 caches, full GPU VRAM (bypasses Windows' 32-bit `4095 MB` WMI cap), populated RAM DIMMs & MT/s speeds, Motherboard/BIOS/Secure Boot/TPM 2.0, physical NVMe/SSD/HDD drives, network adapters (with MAC privacy toggle), and one-click **Copy Specs (Markdown)**.
- **Smart Deep Cleaner *(Dry-Run First)*** — Scans and previews exact sizes across verified Windows, GPU shader (`DirectX`, `NVIDIA`, `AMD`), Recycle Bin, and developer caches (`npm`, `pnpm`, `pip`, `uv`, `NuGet`) with two-step deletion confirmation. Never follows symlinks or touches personal folders.
- **Safe Windows Optimizer & Startup Manager** — One-click `powercfg` Power Plan switching, 8 curated reversible Windows registry tweaks (showing exact keys, current/target values, and risk/reboot badges), and non-destructive `StartupApproved\Run` toggles.
- **Official Driver & Runtime Health Center** — Multi-class signed PnP driver audit (recognizes Microsoft `2006-06-21` OS Inbox drivers cleanly without false "20y+ aging" scare warnings), one-click `pnputil` third-party driver backup, official Microsoft Windows Update (WHQL) scanner, Winget upgrade/install/uninstall manager with live output logs, and auto-detected official vendor links.
- **Safety & Rollback Center** — Clear Standard vs. Administrator elevation status, one-click Windows System Restore Point creator, and persistent local `data/audit-log.json` rollback history.
- **Full-Bleed Ultrawide Studio UI** — Adapts edge-to-edge from laptops to `4K` and ultrawide monitors with Light (`Alabaster Light`) and Dark (`Charcoal Dark`) themes plus `F11` fullscreen mode.

---

## Security & Transparency

- **100% Local:** Binds strictly to `127.0.0.1:4780` with a random per-session auth token (`X-RigPulse-Token`) and local-origin checks.
- **No Third-Party Driver Scrapers:** All software and driver checks use built-in Windows APIs (`Win32_PnPSignedDriver`, `Microsoft.Update.Session`, `pnputil`, `powercfg`) and Microsoft's official `winget` catalog.
- **Reversible Tweaks:** Every power plan switch, startup toggle, and registry change logs its exact prior value for one-click rollback.

See [SECURITY.md](./SECURITY.md) for the full security model.

---

## Quick Start (Windows 10 / 11)

### Requirements
- **Windows 10 or 11 (x64)**
- **Node.js 20+** (Node 24 recommended)
- **Winget** (built into Windows 11 App Installer)

### Install & Build

```powershell
git clone https://github.com/dg8-cyber/RigPulse.git
cd RigPulse

# Install dependencies (use npm.cmd if PowerShell execution policy blocks npm.ps1)
npm.cmd install

# Build the production frontend + compile the native Administrator launcher (RigPulse.exe)
npm.cmd run build:exe
```

### Run as a Standalone Administrator App
Double-click **`RigPulse.exe`** inside the `RigPulse` folder:
- Automatically triggers Windows UAC so HKLM tweaks, machine-wide startup items, `pnputil` driver backups, Windows Update cache cleanup, and System Restore Points are unlocked.
- Launches maximized in a dedicated app window (Chrome or Edge `--app` mode) with zero flashing console window.
- Automatically shuts down the local Node server 6 seconds after you close the window.
- Right-click `RigPulse.exe` → **Pin to Start** or **Pin to taskbar** for instant access.

### Run in Browser / Dev Mode

```powershell
# Production server in your browser (http://127.0.0.1:4780)
npm.cmd run build
npm.cmd start

# Hot-reload development mode (API + Vite UI)
npm.cmd run dev

# Run backend parser & API security tests
npm.cmd test
```

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide Icons, self-hosted `@fontsource` fonts
- **Backend:** Zero-dependency Node.js ESM (`node:http`, SSE, `node:test`) + encoded PowerShell / Windows CLI bridges
- **Launcher:** Native 64-bit C# `.exe` (`csc.exe`, embedded UAC `requireAdministrator` manifest + multi-res `.ico`)

## License

[MIT](./LICENSE)
