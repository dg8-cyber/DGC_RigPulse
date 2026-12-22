# Contributing to DGC_RigPulse

Thanks for helping make Windows system tooling cleaner, faster, and transparent!

## Prerequisites

- **Windows 10 (1809 / build 17763+) or Windows 11 (x64)**
- **Node.js 22.15+** (some of the tests need it; CI and release workflows use the latest Node.js 22)
- **Microsoft Winget** *(optional — built into Windows 11 and available on Windows 10 1809+ via Microsoft App Installer; DGC_RigPulse runs without it)*

## Local Development

```powershell
# Install dependencies (use npm.cmd if PowerShell script execution is restricted)
npm.cmd install

# Run the local Node API + Vite dev server with hot reload
npm.cmd run dev

# Type-check, build production UI, and run unit/security tests
npm.cmd run typecheck
npm.cmd run build
npm.cmd test

# Compile the native Windows UAC Administrator launcher (DGC_RigPulse.exe)
npm.cmd run build:exe
```

## Guidelines

1. **Zero snake oil:** Every tweak or cleaner target must deliver a real, verifiable benefit and never risk OS stability.
2. **Reversible by default:** Any new system tweak must capture its exact prior state and integrate with `server/lib/audit-store.mjs` + `revertAuditAction()`. The only exceptions are actions that can't be undone by nature, such as deleting files, ending an app, or installing one. Record these with `reversible: false` and add them to "What can't be undone" in [SECURITY.md](./SECURITY.md). If one deletes, closes, or removes something, ask for a second click first.
3. **Strict allowlists:** Never pass user-supplied paths or raw shell strings into PowerShell or `execFile`. Use `runPowerShell` (`EncodedCommand`) and validate all inputs strictly.
4. **Keep it clean:** Ensure `npm.cmd run typecheck`, `npm.cmd run build`, and `npm.cmd test` all pass before opening a pull request.
