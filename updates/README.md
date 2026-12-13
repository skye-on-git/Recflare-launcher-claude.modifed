# Launcher updates

`index.json` lists every modified-launcher version. The launcher reads it from this repository,
downloads the matching `RecFlare-Launcher-Update-<version>.exe`, checks its SHA-256 against the
index and only then runs it. Nothing here is signed: Windows SmartScreen may warn when you run an
update by hand ("More info" > "Run anyway").

To install a version by hand: close the launcher, run the `.exe`. It finds the launcher folder for
the current Windows user, keeps a copy of the original app file as
`resources\app.asar.before-update`, and replaces `resources\app.asar`.
