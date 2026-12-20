# Code Signing Policy

This document defines the official code signing policy, privacy guarantee, build provenance, team roles, and CI/CD signing workflow for **DGC_RigPulse** (`https://github.com/dg8-cyber/DGC_RigPulse`), aligned with [SignPath Foundation](https://signpath.org/) open-source code signing requirements.

> Free code signing is intended to be provided by [SignPath.io](https://signpath.io/), using a certificate issued by the [SignPath Foundation](https://signpath.org/) (enrollment in progress; once active, Windows will display **SignPath Foundation** as the verified publisher).

---

## 1. Privacy Policy

**This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.**

Specifically:
- DGC_RigPulse binds strictly to loopback (`127.0.0.1`), collects zero telemetry, assigns no machine or user identifiers, and transmits no hardware inventory, diagnostics, or audit history off the local machine.
- Outbound network requests occur **only** when explicitly initiated or opted in by the user:
  - Clicking **Check for Updates** or keeping the opt-in *"Check GitHub Releases automatically on launch"* toggle enabled (read-only HTTPS request to `api.github.com` for release metadata; can be disabled in **Safety & Updates** for fully offline/air-gapped operation).
  - Running official Microsoft **Windows Update (WHQL)** scans via Windows' built-in `Microsoft.Update.Session` COM API.
  - Running official Microsoft **Winget** upgrade/install/uninstall actions.
  - Clicking **Run Live Probe** in Network Diagnostics (user-initiated LAN gateway / public DNS latency checks).
  - Opening official hardware vendor support URLs in the user's browser.

---

## 2. Open-Source Eligibility & Software Integrity

- **OSI-Approved License:** DGC_RigPulse is licensed exclusively under the **MIT License** ([`LICENSE`](../LICENSE)) with no commercial dual-licensing and no proprietary or closed-source components.
- **No Malware / No Ring-0 Drivers:** DGC_RigPulse contains zero malware, adware, spyware, or potentially unwanted programs (PUPs), and intentionally installs zero kernel-mode (`Ring-0`) drivers.
- **Third-Party Runtime:** Self-contained releases bundle the unmodified, official MIT-licensed Node.js x64 runtime (`runtime\node.exe`), whose Authenticode signature (`OpenJS Foundation` / `Node.js Foundation`) and SHA-256 digest are verified during build, alongside `runtime\NODEJS-LICENSE.txt`.

---

## 3. Build Provenance & Signed Artifacts

- **Automated GitHub-Hosted Builds Only:** All signed release binaries are compiled and packaged exclusively on **GitHub-hosted `windows-latest` runners** from annotated Git tags (`v*`) on `main` via [`.github/workflows/release.yml`](../.github/workflows/release.yml) using commit-SHA-pinned GitHub Actions. No binaries built on developer workstations are ever submitted for signing or published as official releases.
- **Signed Artifacts:**
  1. `DGC_RigPulse.exe` — Native 64-bit Windows launcher compiled from `launcher/DGC_RigPulseLauncher.cs` via `csc.exe`, signed **before** packaging so both the portable ZIP and Windows Installer contain the signed executable.
  2. `DGC_RigPulse-v<version>-win-x64-Setup.exe` — Windows installer compiled from `scripts/DGC_RigPulse.iss` via SHA-256 and Authenticode-verified Inno Setup 6 (`ISCC.exe`), signed **before** generating `SHA256SUMS.txt`.
- **Verification Gate:** CI verifies `Get-AuthenticodeSignature` (`Status == Valid`) on every signed binary returned by SignPath, then generates and verifies `SHA256SUMS.txt` (`sha256sum -c`) prior to publishing the GitHub Release.

---

## 4. Team Roles & Multi-Factor Authentication (MFA)

| Role | Maintainer(s) | Responsibility |
| :--- | :--- | :--- |
| **Author / Committer** | `dg8-cyber` | Writes code, runs verification (`npm run typecheck`, `npm test`), and creates release tags on `main`. |
| **Reviewer** | `dg8-cyber` | Reviews all code changes and external pull requests before merging to `main` and tagging releases. |
| **Approver** | `dg8-cyber` | Reviews build provenance and authorizes release signing requests in SignPath. |

- **Mandatory MFA:** Multi-Factor Authentication (MFA) is enforced on all GitHub and SignPath accounts holding Committer, Reviewer, or Approver access.

---

## 5. Compliance, Revocation & Vulnerability Reporting

- Maintainers adhere to the SignPath Foundation Terms of Use and Code of Conduct.
- If a security issue or compromise affecting a signed release is discovered, maintainers will immediately cooperate with SignPath Foundation to suspend signing and revoke affected certificates if required.
- Security vulnerabilities are reported privately via GitHub Private Vulnerability Reporting as documented in [`SECURITY.md`](../SECURITY.md).

---

## 6. Activating SignPath in GitHub Actions

[`.github/workflows/release.yml`](../.github/workflows/release.yml) already includes SHA-pinned `SignPath/github-action-submit-signing-request` steps gated on the repository variable `CODE_SIGNING_PROVIDER`.

Once your SignPath Foundation application is approved, configure the following in **Repository Settings → Secrets and variables → Actions**:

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

### Alternative: Microsoft Azure Trusted Signing

If you prefer a Microsoft-backed commercial certificate (~$9.99/mo, immediate SmartScreen reputation), `scripts/build-release.ps1` supports `-SkipNpmBuild -SkipExeBuild -RequireInstaller` so `DGC_RigPulse.exe` can be signed via `azure/trusted-signing-action` prior to packaging and `Setup.exe` signed prior to generating `SHA256SUMS.txt`.
