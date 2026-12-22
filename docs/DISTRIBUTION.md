# Package Distribution (Scoop & Winget)

Official **DGC_RigPulse** releases can be installed and updated via Windows package managers in addition to direct GitHub Release downloads.

---

## Scoop (Live Bucket in This Repository)

This repository doubles as an official Scoop bucket via [`bucket/dgc-rigpulse.json`](../bucket/dgc-rigpulse.json). User data (`audit-log.json`, settings, custom profiles, and the isolated app profile) is persisted automatically inside Scoop's `persist/dgc-rigpulse/data` folder across upgrades.

```powershell
scoop bucket add dgc-rigpulse https://github.com/dg8-cyber/DGC_RigPulse
scoop install dgc-rigpulse/dgc-rigpulse
```

To update later, close RigPulse and run:

```powershell
scoop update dgc-rigpulse
```

**Download & Install** inside the app works too, but Scoop doesn't notice it. It shows the old version number until you run the command above.

---

## Winget Community Repository (`microsoft/winget-pkgs`)

Validated Winget v1.9.0 manifests for `DGC.RigPulse` live in [`packaging/winget/`](../packaging/winget/):

- `packaging/winget/DGC.RigPulse.yaml`
- `packaging/winget/DGC.RigPulse.installer.yaml`
- `packaging/winget/DGC.RigPulse.locale.en-US.yaml`

### Validate Locally

```powershell
winget validate --manifest packaging\winget
```

### Regenerating Manifests After a GitHub Release

After tagging and publishing a new GitHub Release (e.g., `v1.2.0`), download `SHA256SUMS.txt` and run:

```powershell
gh release download v1.2.0 -p SHA256SUMS.txt -O SHA256SUMS.txt
npm.cmd run manifests:generate -- --version 1.2.0 --sums SHA256SUMS.txt
Remove-Item SHA256SUMS.txt
winget validate --manifest packaging\winget
```

### Submitting to `microsoft/winget-pkgs`

1. Fork [`microsoft/winget-pkgs`](https://github.com/microsoft/winget-pkgs).
2. Copy the three YAML files into `manifests/d/DGC/RigPulse/<version>/`.
3. Open a pull request against `microsoft/winget-pkgs` `master` (the Windows Package Manager validation bot will verify the installer URL, SHA-256, silent install, and uninstall entry automatically).
