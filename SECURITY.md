# Security Policy

RigPulse is a local-only Windows system utility that interacts with Windows APIs, PowerShell, `powercfg`, `pnputil`, and `winget`. Security and transparency are core design principles.

## Security Architecture

- **Loopback-only binding:** The local HTTP server binds strictly to `127.0.0.1:4780` (never `0.0.0.0`) and never transmits telemetry or hardware data off your machine.
- **Per-session authentication:** Every launch generates a random 24-byte hex session token (`X-RigPulse-Token`), combined with local `Origin` and `Sec-Fetch-Site` verification so external websites cannot call local endpoints.
- **Strict input allowlists:** Cleaner paths, curated registry tweaks, power plan GUIDs, process priorities, and Winget package IDs are validated against strict server-side allowlists and regexes. Critical Windows kernel processes cannot be terminated.
- **Reversible changes:** Power plan switches, startup toggles (`StartupApproved\Run`), and registry tweaks record their exact prior state locally in `data/audit-log.json` for one-click rollback.
- **Official software sources only:** RigPulse never scrapes third-party driver download sites; updates come solely from Microsoft's Windows Update COM API (WHQL), Microsoft's official Winget catalog, and direct vendor support portals.

## Reporting a Vulnerability

If you discover a security issue (such as command injection, CSRF/origin bypass, or unsafe file deletion):

1. **Do not** open a public issue with exploit details.
2. Use GitHub's **Private Vulnerability Reporting** ("Security" tab -> "Report a vulnerability") on this repository.
3. Include reproduction steps, Windows version, and affected file/endpoint.
