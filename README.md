# RecFlare Launcher - AI-modified, UNOFFICIAL

> ## This is NOT the official RecFlare launcher
> This is an **unofficial, community modification** of the [official RecFlare launcher](https://github.com/recflare/launcher).
> **This version was coded entirely by AI** (Anthropic's Claude), following requests from the repository owner.
> It is **not made, reviewed, endorsed or supported by RecFlare or the original author.**
> It is simply a mod of the launcher that aims to **add more features and improve everyday quality of life** for players.
>
> It was written and checked by an AI with automated tests, not by a team of human developers, and most
> of it has not been verified against the live RecFlare servers. **Use it at your own risk**, and please do not report
> problems with it to the official project. Report them [here](https://github.com/sketchYt-lol/Recflare-launcher-claude.modifed/issues) instead.
>
> You can switch back to the official launcher at any time from **Settings > Launcher versions > Install official launcher**.

## What this adds

Added on top of the official launcher 0.2.13:

- **RecFlare / Studio switch** at the top right. RecFlare mode is the default; Studio mode is the original Studio page
  (only shown to accounts with Studio access).
- **RecFlare tabs on the left:** Home (the default), People, Chats, Your profile, Photos, Rooms, Popular rooms and Create.
- **Everything is shown inside the launcher, no embedded browser:** the launcher fetches the details from the game's own
  services and displays them itself.
  - **Rooms:** your rooms at the top, all rooms below (with a filter and Load more).
  - **Room page:** banner, stats, creator, description and tags.
  - **Player / Your profile page:** name, rooms and photos.
  - **Photo viewer** with links to the photographer and the room.
- **Upload photos** button in the Photos tab and on your profile (PNG and JPEG are sent as they are, other formats are
  converted to JPEG first). You can **choose a room** for the photo, or none.
- **Manage your photos:** click one of your photos to **change its name**, **make it public or private**, or **delete** it.
- **Chats** (using the server's real chat routes): conversation list with favorites first, messages, a send box,
  **group chats** (pick friends, name it), **favorite**, **rename** and **leave**; new messages appear on their own.
- **Friends:** friend requests (accept or decline), your friends with a Message button, and requests you sent. On a
  player's page: **Message**, **Add / remove friend** and **Favorite player**.
- **Rooms:** **Like** and **Favorite** a room from its page. A player's page also shows their **Showcase** and
  **Portfolio** (photos).
- **Launch screen:** a waiting screen while Rec Room starts. Choose **Fullscreen**, a small **notch at the top of the
  screen** (always on top, never blocks clicks) or **Disabled** in Settings. It shows the patch loading, says
  "Launching Rec Room" once the patch is loaded, and hands over to the game when its window shows a picture (or after
  10 seconds).
- **UI sounds** (can be switched off in Settings). Corrupt sound files are detected and skipped.
- **Updates from this repository:** the launcher checks here and asks "Update to version `<version>`?" whenever it is not
  the version published here (older, or just different).
- **Older versions:** Settings > Launcher versions lets you install any version listed here, including older ones.
- **Install official launcher:** a button in Settings that downloads the official launcher and installs it into its own
  standard folder (`%LOCALAPPDATA%\Programs\recflare-launcher`), then opens it. The official installer refuses other folders.
- **Service discovery:** service addresses are read from `ns.recflare.net` instead of being fixed in the launcher.
- **Diagnostics:** every game-service call (address and result code, never your token) is written to
  `%APPDATA%\recroom-studio-launcher\recflare-api.log`.
- Sign-in asks for the game-service permissions (api, chat, rooms ...), and falls back to the plain request if the
  sign-in server refuses.

### Honest status

The launcher's calls follow the RecFlare server's published routes, but this version has not been run against the live
servers. If a page says it could not load, `recflare-api.log` shows which call failed.

## Install

1. Close the launcher.
2. Download `updates/RecFlare-Launcher-Update-<version>.exe` from this repository (the newest one in
   [`updates/index.json`](updates/index.json)) and run it. It finds your launcher folder for the current Windows user
   (normally `%LOCALAPPDATA%\Programs\recroom-studio-launcher`) and keeps a copy of the original app file as
   `resources\app.asar.before-update`.
3. Open the launcher, **sign out and sign in once** so it asks for the extra permissions.

You need the official RecFlare launcher installed first; this replaces only its app file. The file is unsigned, so Windows
SmartScreen may warn ("More info" > "Run anyway").

## Versions and updates

- Version ids look like `0.2.13-mod.1`: the official launcher version it is based on, then this mod's own number.
- Newer versions are offered automatically; you confirm before anything is installed.
- Each download is checked against the SHA-256 in `updates/index.json` before it runs. The index lives in this same
  repository, so you are trusting this repository, as you would with any GitHub release.
- To go back to an older version, or to the official launcher, use **Settings > Launcher versions**.

## Build

Needs Windows x64, Node.js 22.12+, Python 3.12+ and the .NET 10 SDK (NSIS 3 and 7-Zip for the installer).

```powershell
npm ci
npm run fetch:runtime
npm run package
npm start
npm test
```

See [docs/BUILDING-UPDATES.md](docs/BUILDING-UPDATES.md) for publishing a new modified version.

## Credits and rights

- Based on the official RecFlare launcher by ScyteScripts, used under its [MIT license](LICENSE). Third-party notices are in
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- The UI sounds come from a Rec Room UI sound-effects pack. Those sounds belong to their owners. This project is not
  affiliated with Rec Room Inc. or RecFlare. If you own any of this material and want it removed, open an issue.
- Modifications: written by AI at the repository owner's request, released under the same MIT license.
