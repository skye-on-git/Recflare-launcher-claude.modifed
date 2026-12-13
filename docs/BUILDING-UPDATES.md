# Publishing a new modified version

1. Raise `mod` in `mod-version.json` (the version id is `<base>-mod.<mod>`, for example `0.2.13-mod.2`).
2. Build the launcher's app bundle (`resources/app.asar`) from this source:
   `npm ci --ignore-scripts && node scripts/assets.js`, then build it the way `npm run package` does.
3. Take `build-manifest.json` and `launcher.ico` from an official installer of the same base version, put
   the new `app.asar`'s size and SHA-256 into the manifest entry for `resources/app.asar`.
4. Build the update installer from `installer/mod-update.nsi` with NSIS 3:
   `makensis -DOUTFILE=RecFlare-Launcher-Update-<version>.exe mod-update.nsi`
   (the folder needs `app.asar`, `build-manifest.json` and `launcher.ico`).
5. Put the `.exe` in `updates/`, add an entry to `updates/index.json` (`version`, `base`, `date`, `notes`,
   `file`, `sha256`) and commit it to `main`.

The launcher only offers versions whose `base` matches the official launcher version it was built on.
