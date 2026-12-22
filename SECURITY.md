# Security Policy

DGC_RigPulse is a local-only Windows system utility that interacts with Windows APIs, PowerShell CIM, `powercfg`, `pnputil`, and `winget`. Security and transparency are core design principles.

## Security Architecture

- **Loopback-only binding & DNS rebinding defense:** The local HTTP server binds strictly to `127.0.0.1` (default port `4780`, auto-probing `4780–4799` when busy — never `0.0.0.0`), rejects requests with non-local `Host` headers, and never transmits telemetry or hardware data off your machine.
- **Per-session authentication & hardening headers:** Every launch generates a random 32-byte hex session token (`X-RigPulse-Token`) verified via constant-time comparison, combined with local `Origin` and `Sec-Fetch-Site` verification, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a strict Content Security Policy so external websites cannot call or embed local endpoints.
- **Privilege-separated app window:** `DGC_RigPulse.exe` requests UAC elevation (`requireAdministrator`) for the local Node backend daemon, then launches the Chromium/Edge `--app` window **de-elevated** at standard user integrity (duplicating the Windows Shell medium-IL primary token via `CreateProcessWithTokenW`) with a lean isolated profile (`%LOCALAPPDATA%\DGC_RigPulse\app-profile`, or `data\app-profile` in portable mode). External vendor portal links therefore never open in an Administrator browser.
- **Zero Ring-0 kernel drivers:** DGC_RigPulse deliberately does not install kernel-mode hardware sensor drivers (`WinRing0`, etc.), avoiding kernel attack surface and anti-cheat conflicts.
- **Strict input allowlists:** Cleaner paths (with symlink/junction guards), curated registry tweaks, power plan GUIDs, process priorities, and Winget package IDs (blocking leading-hyphen flags) are validated against strict server-side allowlists and regexes. Critical Windows kernel processes cannot be terminated.
- **Reversible changes:** Before RigPulse changes a power plan, startup app (`StartupApproved\Run`), registry tweak, service, scheduled task, Defender exclusion, or firewall rule, it saves the exact prior state in `%LOCALAPPDATA%\DGC_RigPulse\audit-log.json` (or `data\audit-log.json` in portable mode) for one-click rollback. If that can't be saved, the change is not made. When elevated, each entry is signed together with its description (HMAC-SHA256, using a key only Administrators can read), and an entry that was edited afterwards is refused.
- **Official software sources only:** DGC_RigPulse never scrapes third-party driver download sites; updates come solely from Microsoft's Windows Update COM API (WHQL), Microsoft's official Winget catalog, and direct vendor support portals.
- **Cryptographically verified app updates:** The built-in updater checks only `https://api.github.com/repos/<owner>/<repo>/releases/latest` (read-only, zero telemetry/machine identifiers, on by default, and can be disabled in **Safety & Updates** for fully offline use). Before applying an update, DGC_RigPulse validates trusted HTTPS GitHub asset hosts, downloads `SHA256SUMS.txt`, streams the package while computing its SHA-256 digest, verifies it in constant time (`timingSafeEqual`), verifies Windows Authenticode signatures (`Get-AuthenticodeSignature`, always rejecting tampered/untrusted certificates and blocking signed-to-unsigned downgrade attacks once signed builds are installed), deletes any failed download immediately, and never auto-installs without user confirmation or a valid checksum manifest.
- **Release provenance & code signing policy:** Official releases are built exclusively from tagged commits via SHA-pinned GitHub Actions workflows and published with `SHA256SUMS.txt` plus cryptographically signed **GitHub Artifact Attestations (SLSA Build Provenance)** (`gh attestation verify <file> --repo dg8-cyber/DGC_RigPulse`). See [docs/CODE_SIGNING.md](./docs/CODE_SIGNING.md) for the build provenance and code signing policy.

## Reporting a Vulnerability

If you discover a security issue (such as command injection, CSRF/origin bypass, or unsafe file deletion):

1. **Do not** open a public issue with exploit details.
2. Use GitHub's **Private Vulnerability Reporting** ("Security" tab -> "Report a vulnerability") on this repository.
3. Include reproduction steps, Windows version, and affected file/endpoint.
