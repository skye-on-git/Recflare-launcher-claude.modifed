RUN ONLY ONE OF THESE:

RecFlare-Launcher-Update.exe  (1.9 MB, recommended)
  Updates your existing launcher. It finds the launcher folder by itself for whichever Windows user runs it
  (registered install folder, else %LOCALAPPDATA%\Programs\recroom-studio-launcher, else ...\recflare-launcher).
  Close the launcher first. It keeps a backup of your ORIGINAL app file: resources\app.asar.before-update

RecFlareLauncher-Full-Setup.exe  (143 MB)
  Full installer, same result. Installs to %LOCALAPPDATA%\Programs\recroom-studio-launcher for the current user.

After updating: sign out and sign in once in the launcher, so it asks for chat/API access.
Diagnostics: %APPDATA%\recroom-studio-launcher\recflare-api.log lists every game-service call (path + result, never your token).
Both installers are unsigned: SmartScreen may warn ("More info" > "Run anyway").
