## Summary

<!-- Briefly describe what this PR changes and why. -->

## Verification

- [ ] `npm.cmd run typecheck` passes
- [ ] `npm.cmd run build` passes
- [ ] `npm.cmd test` passes (new unit/security tests added where applicable)
- [ ] `scripts/build-exe.ps1` compiles cleanly (if launcher or manifest changed)

## Safety & Transparency Checklist

- [ ] Zero Ring-0 kernel drivers and zero telemetry / unexpected outbound requests
- [ ] All user-facing system changes are logged to `audit-store.mjs` and reversible via `revertAuditAction()`
- [ ] All shell / PowerShell calls use strict allowlists and `runPowerShell` (`EncodedCommand`) with input validation
- [ ] No hardcoded usernames, hostnames, private IPs, or secrets in code or tests
