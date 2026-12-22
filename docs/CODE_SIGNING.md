# Build Provenance & Code Signing Policy

This document defines the official build provenance, privacy guarantee, verification workflow, team roles, and Authenticode code signing readiness policy for **DGC_RigPulse** (`https://github.com/dg8-cyber/DGC_RigPulse`).

> **Current Status:** Release binaries are currently **unsigned** (Windows SmartScreen may display an "Unknown publisher" prompt on first run). Every official release is built exclusively on GitHub-hosted `windows-latest` runners from annotated Git tags and published with `SHA256SUMS.txt` plus cryptographically signed **GitHub Artifact Attestations (SLSA Build Provenance)**. Authenticode signing hooks are pre-wired in CI for future activation once the project establishes sufficient community maturity for open-source signing or adopts Microsoft Azure Trusted Signing.

---

## 1. Privacy Policy

**This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it, apart from one automatic update check that is on by default and can be turned off.**

Specifically:
- DGC_RigPulse binds strictly to loopback (`127.0.0.1`), collects zero telemetry, assigns no machine or user identifiers, and transmits no hardware inventory, diagnostics, or audit history off the local machine.
- **One request happens automatically.** When you open the app, or open **Safety & Updates** more than 15 minutes after the last check, it asks `api.github.com` for the latest release details (read-only HTTPS). The request contains the app version and no user or machine identifiers. As with any web request, GitHub can see the PC's public IP address. This check is on by default. To turn it off for fully offline/air-gapped operation, untick *"Check for app updates automatically when RigPulse opens"* in **Safety & Updates**.
- Every other outbound request starts with a click by the user:
  - **Check for Updates** and **Download & Install** in Safety & Updates (GitHub Releases).
  - Running official Microsoft **Windows Update (WHQL)** scans via Windows' built-in `Microsoft.Update.Session` COM API.
  - Running official Microsoft **Winget** scan/upgrade/install/uninstall actions.
  - **Run Quick Scan** and **Update Virus List** in Security (Windows Defender talks to Microsoft according to the PC's Windows Security settings).
  - **Repair Windows Image** in Diagnostics (Windows downloads healthy replacement files via Windows Update).
  - **Test Connection Quality** in Diagnostics (LAN gateway / public DNS latency checks).
  - Opening a link in the user's browser, such as an official hardware vendor support page.

---

## 2. Open-Source Eligibility & Software Integrity

- **OSI-Approved License:** DGC_RigPulse is licensed exclusively under the **MIT License** ([`LICENSE`](../LICENSE)) with no commercial dual-licensing and no proprietary or closed-source components.
- **No Malware / No Ring-0 Drivers:** DGC_RigPulse contains zero malware, adware, spyware, or potentially unwanted programs (PUPs), and intentionally installs zero kernel-mode (`Ring-0`) drivers.
- **Third-Party Runtime:** Self-contained releases bundle the unmodified, official MIT-licensed Node.js x64 runtime (`runtime\node.exe`), whose Authenticode signature (`OpenJS Foundation` / `Node.js Foundation`) and SHA-256 digest are verified during build, alongside `runtime\NODEJS-LICENSE.txt`.

---

## 3. Build Provenance, Attestations & Artifacts

- **Automated GitHub-Hosted Builds Only:** All official release binaries are compiled and packaged exclusively on **GitHub-hosted `windows-latest` runners** from annotated Git tags (`v*`) on `main` via [`.github/workflows/release.yml`](../.github/workflows/release.yml) using commit-SHA-pinned GitHub Actions. No binaries built on developer workstations are ever published as official releases.
- **Release Artifacts:**
  1. `DGC_RigPulse.exe` — Native 64-bit Windows launcher compiled from `launcher/DGC_RigPulseLauncher.cs` via `csc.exe` (packaged inside both the portable ZIP and Windows Installer).
  2. `DGC_RigPulse-v<version>-win-x64-portable.zip` — Self-contained zero-prerequisite portable archive.
  3. `DGC_RigPulse-v<version>-win-x64-Setup.exe` — Windows installer compiled from `scripts/DGC_RigPulse.iss` via SHA-256 and Authenticode-verified Inno Setup 6 (`ISCC.exe`).
  4. `SHA256SUMS.txt` — Verified SHA-256 digest manifest covering the published release archives and installer.
- **SLSA Build Provenance Attestation:** On every tagged release, CI runs `actions/attest-build-provenance` to publish Sigstore/GitHub OIDC SLSA provenance attestations for `DGC_RigPulse.exe`, the portable ZIP, the Windows Installer, and `SHA256SUMS.txt`. Anyone can independently verify a downloaded artifact with the GitHub CLI:
  ```powershell
  gh attestation verify DGC_RigPulse-v<version>-win-x64-Setup.exe --repo dg8-cyber/DGC_RigPulse
  ```
- **Verification Gate:** CI verifies `SHA256SUMS.txt` (`sha256sum -c`) prior to publishing the GitHub Release, and when Authenticode code signing is enabled, verifies `Get-AuthenticodeSignature` (`Status == Valid`) on every signed binary before regenerating `SHA256SUMS.txt` and attesting provenance.

---

## 4. Team Roles & Multi-Factor Authentication (MFA)

| Role | Maintainer(s) | Responsibility |
| :--- | :--- | :--- |
| **Author / Committer** | `dg8-cyber` | Writes code, runs verification (`npm run typecheck`, `npm test`), and creates release tags on `main`. |
| **Reviewer** | `dg8-cyber` | Reviews all code changes and external pull requests before merging to `main` and tagging releases. |
| **Approver** | `dg8-cyber` | Reviews build provenance and authorizes release tags (and signing requests once Authenticode signing is active). |

- **Mandatory MFA:** Multi-Factor Authentication (MFA) is enforced on all GitHub accounts (and any future code signing provider accounts) holding Committer, Reviewer, or Approver access.

---

## 5. Compliance, Revocation & Vulnerability Reporting

- If a security issue or compromise affecting a published release is discovered, maintainers will immediately publish a security advisory, pull compromised release assets, and cooperate with any active signing provider to suspend signing and revoke affected certificates if required.
- Security vulnerabilities are reported privately via GitHub Private Vulnerability Reporting as documented in [`SECURITY.md`](../SECURITY.md).

---

## 6. Future Authenticode Code Signing Options

[`.github/workflows/release.yml`](../.github/workflows/release.yml) already includes SHA-pinned `SignPath/github-action-submit-signing-request` steps gated on the repository variable `CODE_SIGNING_PROVIDER`, and `server/lib/updater.mjs` already validates Windows Authenticode signatures (`Get-AuthenticodeSignature`) and blocks signed-to-unsigned downgrade attacks once signed releases are installed.

### Option A: SignPath Foundation (Future Re-Application)

If DGC_RigPulse is later approved by SignPath Foundation, configure the following in **Repository Settings → Secrets and variables → Actions**:

### Secret
| Name | Value |
| :--- | :--- |
| `SIGNPATH_API_TOKEN` | CI user API token generated in SignPath.io |

### Repository Variables
| Name | Required | Example / Description |
| :--- | :--- | :--- |
| `CODE_SIGNING_PROVIDER` | Yes | Set to `signpath` to enable automated Authenticode signing on `v*` tag releases (or `workflow_dispatch` with `sign=true`). |
| `SIGNPATH_ORGANIZATION_ID` | Yes | Your SignPath Organization ID (UUID). |
| `SIGNPATH_PROJECT_SLUG` | Yes | Your SignPath Project slug (e.g. `dgc-rigpulse`). |
| `SIGNPATH_SIGNING_POLICY_SLUG` | Yes | Your SignPath Signing Policy slug (e.g. `release-signing`). |
| `SIGNPATH_ARTIFACT_CONFIG_SLUG` | Optional | Artifact Configuration slug (omit to use the project's default artifact configuration). |

### Option B: Microsoft Azure Trusted Signing

If you prefer a Microsoft-backed commercial certificate (~$9.99/mo, immediate SmartScreen reputation), `scripts/build-release.ps1` supports `-SkipNpmBuild -SkipExeBuild -RequireInstaller` so `DGC_RigPulse.exe` can be signed via `azure/trusted-signing-action` prior to packaging and `Setup.exe` signed prior to generating `SHA256SUMS.txt`.
