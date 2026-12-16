'use strict';
// Launcher updates for the modified launcher.
//   - Updates and older versions come from this project's GitHub repository (updates/index.json
//     plus the update installers next to it). Nothing is installed without a checksum match.
//   - "Install official launcher" downloads the official RecFlare launcher installer and runs it
//     over this install, which turns it back into the official launcher.
const { app, BrowserWindow } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { isIntegrated } = require('../platform/installation.cjs');

const MOD_REPO = 'skye-on-git/Recflare-launcher-claude.modifed';
// The branch the index is read from. 'main' is the normal one; the second is where the first
// version was published, used until it is merged into main.
const INDEX_REFS = ['main', 'ai-modified-launcher'];
const OFFICIAL_REPO = 'recflare/launcher';
const OFFICIAL_SETUP = 'RecFlareLauncher-Setup.exe';

function versionInfo() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'recflare-version.json'), 'utf8'));
  } catch {
    return {};
  }
}
const baseVersion = () => String(versionInfo().version ?? '0.0.0');
// 0.2.13-mod.1 for this modified build; the plain version for an unmodified one.
const currentVersion = () => (versionInfo().modVersion ? String(versionInfo().modVersion) : baseVersion());

// "0.2.13" or "0.2.13-mod.4" -> { base: [0, 2, 13], mod: 0 | 4 }, or null when it is not a version.
function parseVersion(value) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-mod\.(\d+))?$/.exec(String(value ?? '').trim());
  return m ? { base: [Number(m[1]), Number(m[2]), Number(m[3])], mod: m[4] === undefined ? 0 : Number(m[4]) } : null;
}
// -1, 0 or 1; null when either side is not a version.
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.base[i] !== y.base[i]) return x.base[i] > y.base[i] ? 1 : -1;
  return x.mod === y.mod ? 0 : x.mod > y.mod ? 1 : -1;
}
const newer = (a, b) => compareVersions(a, b) === 1;
const baseOf = (version) => parseVersion(version)?.base.join('.') ?? null;

// updates/index.json: { versions: [{ version, date?, notes?, base?, file, sha256 }] }. Entries that
// are malformed are dropped, never trusted.
function parseIndex(json, ref) {
  const list = Array.isArray(json?.versions) ? json.versions : [];
  return list
    .filter(
      (v) =>
        v &&
        parseVersion(v.version) &&
        typeof v.file === 'string' &&
        /^updates\/[\w.\-]+\.exe$/.test(v.file) &&
        /^[0-9a-f]{64}$/i.test(String(v.sha256 ?? '')),
    )
    .map((v) => ({
      version: String(v.version).replace(/^v/, ''),
      base: v.base ? String(v.base) : baseOf(v.version),
      date: String(v.date ?? ''),
      notes: String(v.notes ?? ''),
      url: `https://raw.githubusercontent.com/${MOD_REPO}/${ref}/${v.file}`,
      sha256: String(v.sha256).toLowerCase(),
    }))
    .sort((a, b) => compareVersions(b.version, a.version));
}

async function modIndex() {
  let failed = 'no answer';
  for (const ref of INDEX_REFS) {
    try {
      const res = await fetch(`https://raw.githubusercontent.com/${MOD_REPO}/${ref}/updates/index.json`, {
        headers: { 'cache-control': 'no-cache' },
      });
      if (!res.ok) {
        failed = `HTTP ${res.status}`;
        continue;
      }
      return parseIndex(await res.json(), ref);
    } catch (error) {
      failed = String(error?.message ?? error);
    }
  }
  throw new Error(`Could not check for launcher updates (${failed}).`);
}
// Only versions built for the launcher this install is based on can be installed.
const installable = (versions) => versions.filter((v) => !v.base || v.base === baseVersion());

const installDir = () => path.dirname(app.getPath('exe'));
// The official launcher's installer only upgrades folders that look like an old Rec Room Studio
// launcher, or its own standard folder. Anything else makes it stop silently (exit code 87), so the
// official launcher is always installed into its standard folder.
const officialDir = () => path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), 'Programs', 'recflare-launcher');
const sameDir = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
// Where an install goes and which launcher opens afterwards.
function planInstall({ official, current, standard, currentExe }) {
  if (!official) return { dir: current, launch: currentExe };
  return { dir: standard, launch: path.join(standard, 'RecFlare Launcher.exe'), sameFolder: sameDir(current, standard) };
}
const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
// The detached PowerShell helper: waits for this launcher to exit (a running launcher keeps
// app.asar locked), runs the installer silently, then opens a launcher again.
function helperScript({ file, dir, launch, fallbackLaunch, pid, log }) {
  return [
    `$ErrorActionPreference='Continue'`,
    `function L($m){try{Add-Content -LiteralPath ${quote(log)} -Value ("[{0}] {1}" -f (Get-Date -Format o),$m)}catch{}}`,
    `L 'helper start'`,
    `try{Stop-Process -Name 'RecFlare.Updater' -Force -ErrorAction SilentlyContinue}catch{}`,
    `try{Wait-Process -Id ${Number(pid)} -Timeout 30 -ErrorAction Stop}catch{L ('launcher pid still running: '+$_)}`,
    `try{Get-Process -Name 'RecFlare Launcher' -ErrorAction SilentlyContinue|Stop-Process -Force -ErrorAction SilentlyContinue}catch{}`,
    `Start-Sleep -Milliseconds 500`,
    `$p=Start-Process -FilePath ${quote(file)} -ArgumentList '/S',${quote('/D=' + dir)} -Wait -PassThru`,
    `L ('installer exit '+$p.ExitCode)`,
    `if (Test-Path -LiteralPath ${quote(launch)}) { Start-Process -FilePath ${quote(launch)}; L 'opened new launcher' } else { Start-Process -FilePath ${quote(fallbackLaunch)}; L 'opened previous launcher' }`,
  ].join('; ');
}
const canSelfUpdate = () => process.platform === 'win32' && isIntegrated(installDir());

function send(payload) {
  for (const w of BrowserWindow.getAllWindows())
    if (!w.isDestroyed()) w.webContents.send('RecFlareLauncher.event', { channel: 'launcher:update', payload });
}

async function officialRelease() {
  const res = await fetch(`https://api.github.com/repos/${OFFICIAL_REPO}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`Could not reach the official launcher releases (HTTP ${res.status}).`);
  const release = await res.json();
  const asset = (name) => (release.assets ?? []).find((a) => a.name === name)?.browser_download_url;
  return {
    version: String(release.tag_name ?? '').replace(/^v/, ''),
    setup: asset(OFFICIAL_SETUP),
    sha: asset(`${OFFICIAL_SETUP}.sha256`),
  };
}

let busy = false;

// Downloads `url`, checks it against `expected` (sha256 hex), then installs it: an installed copy
// upgrades in place (silently, then reopens); a portable copy just runs the installer.
async function downloadAndInstall({ url, expected, fileName, official = false }) {
  if (busy) throw new Error('An update is already downloading.');
  busy = true;
  try {
    if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('The update has no valid checksum.');
    const file = path.join(app.getPath('temp'), fileName);
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`The update did not download (HTTP ${res.status}).`);
    const total = Number(res.headers.get('content-length')) || 0;
    let done = 0;
    let last = 0;
    const hash = crypto.createHash('sha256');
    const body = Readable.fromWeb(res.body);
    body.on('data', (chunk) => {
      hash.update(chunk);
      done += chunk.length;
      if (Date.now() - last > 250) {
        last = Date.now();
        send({ downloading: true, pct: total ? (done / total) * 100 : undefined });
      }
    });
    await pipeline(body, fs.createWriteStream(file));
    if (hash.digest('hex') !== expected) {
      fs.rmSync(file, { force: true });
      throw new Error('The downloaded update did not match its checksum, so it was not installed.');
    }
    send({ downloading: false, installing: true });

    const exe = app.getPath('exe');
    const system = process.env.SystemRoot || 'C:\\Windows';
    const plan = planInstall({ official, current: installDir(), standard: officialDir(), currentExe: exe });
    if (process.platform === 'win32' && (official || canSelfUpdate())) {
      const ps = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const script = helperScript({
        file,
        dir: plan.dir,
        launch: plan.launch,
        fallbackLaunch: exe,
        pid: process.pid,
        log: path.join(app.getPath('userData'), 'update-helper.log'),
      });
      spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } else {
      const cmd = path.join(system, 'System32', 'cmd.exe');
      spawn(cmd, ['/d', '/s', '/c', `start "" "${file}"`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
      }).unref();
    }
    setTimeout(() => app.quit(), 200);
  } finally {
    busy = false;
  }
}

function register(handle) {
  handle('launcherVersion', () => ({
    version: currentVersion(),
    base: baseVersion(),
    modified: Boolean(versionInfo().modVersion),
    canSelfUpdate: canSelfUpdate(),
  }));

  // The newest version in the repository. An update is offered whenever it is not the version
  // installed here: when this one is behind GitHub, or when it differs from it in any way.
  handle('launcherCheckUpdate', async () => {
    const current = currentVersion();
    const versions = installable(await modIndex());
    const latest = versions[0];
    return {
      current,
      latest: latest?.version ?? current,
      available: Boolean(latest) && latest.version !== current,
      newer: Boolean(latest) && newer(latest.version, current),
      notes: latest?.notes ?? '',
      canSelfUpdate: canSelfUpdate(),
    };
  });

  // Every installable version, newest first, for the "install an older version" list.
  handle('launcherVersions', async () => ({
    current: currentVersion(),
    versions: installable(await modIndex()).map(({ version, date, notes }) => ({ version, date, notes })),
  }));

  // Install a chosen version (newer or older). With no version, the newest one.
  handle('launcherInstallVersion', async (_event, requested) => {
    const versions = installable(await modIndex());
    const wanted = requested ? versions.find((v) => v.version === String(requested)) : versions[0];
    if (!wanted) throw new Error('That launcher version is not available.');
    if (wanted.version === currentVersion()) throw new Error('That version is already installed.');
    await downloadAndInstall({ url: wanted.url, expected: wanted.sha256, fileName: `RecFlare-Launcher-Update-${wanted.version}.exe` });
  });
  // Kept for the existing "Update to ..." pill.
  handle('launcherInstallUpdate', async () => {
    const latest = installable(await modIndex())[0];
    if (!latest || latest.version === currentVersion()) throw new Error('This is already the version on GitHub.');
    await downloadAndInstall({ url: latest.url, expected: latest.sha256, fileName: `RecFlare-Launcher-Update-${latest.version}.exe` });
  });

  // Replace this modified launcher with the official one.
  handle('launcherInstallOfficial', async () => {
    const release = await officialRelease();
    if (!release.setup || !release.sha) throw new Error('The official launcher installer was not found in its latest release.');
    const expected = (await (await fetch(release.sha)).text()).trim().split(/\s+/)[0].toLowerCase();
    await downloadAndInstall({ url: release.setup, expected, fileName: `RecFlareLauncher-Setup-${release.version || 'official'}.exe`, official: true });
  });
}

module.exports = { register, planInstall, helperScript, currentVersion, newer, compareVersions, parseVersion, parseIndex, installable };
