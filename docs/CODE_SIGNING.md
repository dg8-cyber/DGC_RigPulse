# Code Signing Policy & SmartScreen Readiness

This document describes the code signing policy, build provenance, and Windows SmartScreen signing workflow for **DGC_RigPulse**.

## 1. Code Signing Policy

- **Public Build Provenance:** Official release binaries are built exclusively from tagged commits on `main` via GitHub Actions ([`.github/workflows/release.yml`](../.github/workflows/release.yml)) using SHA-pinned actions and published to GitHub Releases with a `SHA256SUMS.txt` manifest.
- **Signed Artifacts:**
  - `DGC_RigPulse.exe` — Native Windows launcher (compiled from `launcher/DGC_RigPulseLauncher.cs` with `csc.exe`).
  - `DGC_RigPulse-v<version>-win-x64-Setup.exe` — Windows installer (compiled from `scripts/DGC_RigPulse.iss` via SHA-256 and Authenticode-verified Inno Setup 6).
  - `runtime\node.exe` — Already Authenticode-signed by the **OpenJS Foundation**; `scripts/build-release.ps1` verifies both its Authenticode signature status (`Valid`) and subject (`O`/`CN` = `OpenJS Foundation` / `Node.js Foundation`) plus SHA-256 equality after copy.
- **Privacy & Zero-Telemetry Guarantee:** DGC_RigPulse runs 100% locally (`127.0.0.1`), collects zero telemetry, sends no hardware or user identifiers off the machine, and makes outbound network requests only when the user invokes official Windows Update, Winget, vendor links, or the opt-in read-only GitHub Releases update check.
- **Team Roles:**
  - **Committers & Reviewers:** Project maintainers (`dg8-cyber`) review and test changes before tagging a release (`npm run typecheck`, `npm test`, secret scan).
  - **Approvers:** Release signing approvals are restricted to repository owners via protected GitHub Actions environments.
- **Vulnerability Handling:** Reported through GitHub Private Vulnerability Reporting as documented in [`SECURITY.md`](../SECURITY.md).

---

## 2. Eliminating Windows SmartScreen Warnings

Until an Authenticode certificate is connected to `.github/workflows/release.yml`, Windows SmartScreen may display an *"Unknown publisher"* warning on downloaded binaries. Two practical signing paths fit this repository:

### Option A — SignPath Foundation (Free for Public Open Source)

Because `DGC_RigPulse` is a public, MIT-licensed open-source project:

1. Apply at [signpath.org](https://signpath.org/) referencing this repository, [`SECURITY.md`](../SECURITY.md), and this policy (`docs/CODE_SIGNING.md`).
2. Configure a protected GitHub Environment (e.g. `release-signing`) with the SignPath organization ID, project slug, and signing policy secrets.
3. Add a SignPath signing step in `.github/workflows/release.yml` to sign `DGC_RigPulse.exe` before packaging and `DGC_RigPulse-v*-win-x64-Setup.exe` before generating `SHA256SUMS.txt`.

### Option B — Microsoft Azure Trusted Signing (Immediate SmartScreen Reputation)

Azure Trusted Signing signs with a Microsoft-backed certificate that receives immediate SmartScreen trust:

1. Create an Azure Trusted Signing account and Certificate Profile, and grant your GitHub repository OIDC federated access (`id-token: write`).
2. In `.github/workflows/release.yml`, split packaging into two steps using `scripts/build-release.ps1`'s `-SkipExeBuild` switch:
   1. Run `npm run build:exe` to produce `dist/` and `DGC_RigPulse.exe`.
   2. Sign `DGC_RigPulse.exe` with `azure/trusted-signing-action` (SHA-256 digest + RFC 3161 timestamp `http://timestamp.acs.microsoft.com`).
   3. Run `./scripts/build-release.ps1 -SkipNpmBuild -SkipExeBuild -RequireInstaller` so the **signed** `DGC_RigPulse.exe` is embedded inside both the portable ZIP and `Setup.exe`.
   4. Sign `release/DGC_RigPulse-v*-win-x64-Setup.exe` with `azure/trusted-signing-action`.
   5. Regenerate `release/SHA256SUMS.txt` over the final signed `.zip` and `.exe` artifacts before publishing.
