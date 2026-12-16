'use strict';
// The launcher updater: version ordering, the GitHub index, installing / downgrading a version,
// and switching to the official launcher. Electron, the network and the installer launch are faked.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-update-'));
const spawned = [];
const events = [];
const electron = {
  app: { getPath: (n) => (n === 'exe' ? path.join(tmp, 'RecFlare Launcher.exe') : tmp), quit: () => events.push('quit') },
  BrowserWindow: { getAllWindows: () => [] },
};
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return electron;
  if (request === 'node:child_process') return { spawn: (...args) => (spawned.push(args), { unref() {} }) };
  return realLoad.call(this, request, ...rest);
};
const versionFile = path.join(__dirname, '..', 'src', 'recflare', 'recflare-version.json');
fs.writeFileSync(versionFile, JSON.stringify({ version: '0.2.13', mod: 2, modVersion: '0.2.13-mod.2' }));
test.after(() => fs.rmSync(versionFile, { force: true }));

const U = require('../src/recflare/update.cjs');
const handlers = new Map();
U.register((name, fn) => handlers.set(name, fn));
const call = (name, arg) => handlers.get(name)({}, arg);

const payload = Buffer.from('pretend this is an installer');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const index = {
  versions: [
    { version: '0.2.13-mod.3', base: '0.2.13', date: '2026-12-20', notes: 'newer', file: 'updates/RecFlare-Launcher-Update-0.2.13-mod.3.exe', sha256: sha(payload) },
    { version: '0.2.13-mod.2', date: '2026-12-12', notes: 'installed', file: 'updates/RecFlare-Launcher-Update-0.2.13-mod.2.exe', sha256: sha(payload) },
    { version: '0.2.13-mod.1', notes: 'older', file: 'updates/RecFlare-Launcher-Update-0.2.13-mod.1.exe', sha256: sha(payload) },
    { version: '0.2.14-mod.1', base: '0.2.14', file: 'updates/other-base.exe', sha256: sha(payload) },
    { version: 'bad', file: 'updates/x.exe', sha256: sha(payload) },
    { version: '0.2.13-mod.9', file: '../evil.exe', sha256: sha(payload) },
    { version: '0.2.13-mod.8', file: 'updates/x.exe', sha256: 'short' },
  ],
};
const requested = [];
let mainBranchExists = false;
let installerBytes = payload;
global.fetch = async (url) => {
  requested.push(String(url));
  const text = (status, body) => ({ ok: status < 300, status, text: async () => body, json: async () => JSON.parse(body) });
  if (String(url).includes('/main/updates/index.json')) return mainBranchExists ? text(200, JSON.stringify(index)) : text(404, '');
  if (String(url).includes('/ai-modified-launcher/updates/index.json')) return text(200, JSON.stringify(index));
  if (String(url).startsWith('https://raw.githubusercontent.com/') && String(url).endsWith('.exe'))
    return { ok: true, status: 200, headers: new Map([['content-length', String(installerBytes.length)]]), body: new Response(installerBytes).body };
  if (String(url).includes('api.github.com/repos/recflare/launcher/releases/latest'))
    return text(200, JSON.stringify({ tag_name: 'v0.2.14', assets: [
      { name: 'RecFlareLauncher-Setup.exe', browser_download_url: 'https://github.com/recflare/launcher/releases/download/v0.2.14/RecFlareLauncher-Setup.exe' },
      { name: 'RecFlareLauncher-Setup.exe.sha256', browser_download_url: 'https://github.com/recflare/launcher/releases/download/v0.2.14/RecFlareLauncher-Setup.exe.sha256' } ] }));
  if (String(url).endsWith('RecFlareLauncher-Setup.exe.sha256')) return text(200, `${sha(payload)}  RecFlareLauncher-Setup.exe\n`);
  if (String(url).endsWith('RecFlareLauncher-Setup.exe'))
    return { ok: true, status: 200, headers: new Map([['content-length', String(payload.length)]]), body: new Response(payload).body };
  return text(404, '');
};

test('version ids order correctly', () => {
  const c = U.compareVersions;
  assert.equal(c('0.2.13-mod.2', '0.2.13-mod.10'), -1);
  assert.equal(c('0.2.13', '0.2.13-mod.1'), -1);
  assert.equal(c('0.2.14', '0.2.13-mod.9'), 1);
  assert.equal(c('v0.2.13-mod.2', '0.2.13-mod.2'), 0);
  assert.equal(c('abc', '0.2.13'), null);
  assert.equal(U.newer('0.2.13-mod.3', '0.2.13-mod.2'), true);
});

test('the index keeps only well-formed entries and builds GitHub raw links', () => {
  const list = U.parseIndex(index, 'main');
  assert.deepEqual(list.map((v) => v.version), ['0.2.14-mod.1', '0.2.13-mod.3', '0.2.13-mod.2', '0.2.13-mod.1']);
  assert.equal(list[1].url, 'https://raw.githubusercontent.com/skye-on-git/Recflare-launcher-claude.modifed/main/updates/RecFlare-Launcher-Update-0.2.13-mod.3.exe');
  assert.deepEqual(U.parseIndex(null, 'main'), []);
});

test('this build reports its modified version id', () => {
  const v = call('launcherVersion');
  assert.equal(v.version, '0.2.13-mod.2');
  assert.equal(v.base, '0.2.13');
  assert.equal(v.modified, true);
});

test('update check reads the index (falling back to the first branch) and offers a newer version of the same base', async () => {
  const res = await call('launcherCheckUpdate');
  assert.equal(res.available, true);
  assert.equal(res.latest, '0.2.13-mod.3');
  assert.equal(res.current, '0.2.13-mod.2');
  assert.ok(requested.some((u) => u.includes('/main/updates/index.json')));
  assert.ok(requested.some((u) => u.includes('/ai-modified-launcher/updates/index.json')));
});

test('an update is also offered when this build is not the one on GitHub even if it is newer', async () => {
  const mine = JSON.parse(fs.readFileSync(versionFile, 'utf8'));
  fs.writeFileSync(versionFile, JSON.stringify({ ...mine, mod: 9, modVersion: '0.2.13-mod.9' }));
  const res = await call('launcherCheckUpdate');
  assert.equal(res.available, true);
  assert.equal(res.newer, false);
  assert.equal(res.latest, '0.2.13-mod.3');
  fs.writeFileSync(versionFile, JSON.stringify(mine));
  fs.writeFileSync(versionFile, JSON.stringify({ ...mine, mod: 3, modVersion: '0.2.13-mod.3' }));
  assert.equal((await call('launcherCheckUpdate')).available, false);
  fs.writeFileSync(versionFile, JSON.stringify(mine));
});

test('the versions list excludes other launcher bases and marks nothing it cannot install', async () => {
  const res = await call('launcherVersions');
  assert.equal(res.current, '0.2.13-mod.2');
  assert.deepEqual(res.versions.map((v) => v.version), ['0.2.13-mod.3', '0.2.13-mod.2', '0.2.13-mod.1']);
});

test('installing an older version downloads, checks the checksum and hands over to the installer', async () => {
  spawned.length = 0;
  events.length = 0;
  await call('launcherInstallVersion', '0.2.13-mod.1');
  assert.equal(spawned.length, 1);
  assert.match(spawned[0][1].join(' '), /RecFlare-Launcher-Update-0\.2\.13-mod\.1\.exe/);
  assert.ok(fs.existsSync(path.join(tmp, 'RecFlare-Launcher-Update-0.2.13-mod.1.exe')));
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(events.includes('quit'));
});

test('a download that does not match its checksum is deleted and never run', async () => {
  spawned.length = 0;
  installerBytes = Buffer.from('tampered');
  await assert.rejects(() => call('launcherInstallVersion', '0.2.13-mod.3'), /checksum/);
  installerBytes = payload;
  assert.equal(spawned.length, 0);
  assert.ok(!fs.existsSync(path.join(tmp, 'RecFlare-Launcher-Update-0.2.13-mod.3.exe')));
});

test('unknown versions, the installed version and other bases are refused', async () => {
  await assert.rejects(() => call('launcherInstallVersion', '9.9.9-mod.1'), /not available/);
  await assert.rejects(() => call('launcherInstallVersion', '0.2.13-mod.2'), /already installed/);
  await assert.rejects(() => call('launcherInstallVersion', '0.2.14-mod.1'), /not available/);
});

test('"Install official launcher" downloads the official installer, verifies it and runs it', async () => {
  spawned.length = 0;
  requested.length = 0;
  await call('launcherInstallOfficial');
  assert.ok(requested.some((u) => u.includes('api.github.com/repos/recflare/launcher/releases/latest')));
  assert.ok(requested.some((u) => u.endsWith('/RecFlareLauncher-Setup.exe')));
  assert.equal(spawned.length, 1);
  assert.match(spawned[0][1].join(' '), /RecFlareLauncher-Setup-0\.2\.14\.exe/);
});

test('a missing index reports a clear error', async () => {
  const original = global.fetch;
  global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(() => call('launcherCheckUpdate'), /Could not check for launcher updates \(HTTP 503\)/);
  global.fetch = original;
});

test('the official launcher always goes into its own standard folder (its installer refuses other folders silently)', () => {
  const standard = path.join('C:\\Users\\kim\\AppData\\Local', 'Programs', 'recflare-launcher');
  const mine = U.planInstall({ official: true, current: 'C:\\Users\\kim\\AppData\\Local\\Programs\\recroom-studio-launcher', standard, currentExe: 'x.exe' });
  assert.equal(mine.dir, standard);
  assert.equal(mine.launch, path.join(standard, 'RecFlare Launcher.exe'));
  assert.equal(mine.sameFolder, false);
  const inPlace = U.planInstall({ official: true, current: standard.toUpperCase(), standard, currentExe: 'x.exe' });
  assert.equal(inPlace.sameFolder, true);
  const mod = U.planInstall({ official: false, current: 'D:\\Games\\Launcher', standard, currentExe: 'D:\\Games\\Launcher\\RecFlare Launcher.exe' });
  assert.equal(mod.dir, 'D:\\Games\\Launcher');
});

test('the helper waits for the launcher, installs silently into the chosen folder and opens the right launcher', () => {
  const script = U.helperScript({ file: "C:\\t\\Setup's.exe", dir: 'C:\\L\\recflare-launcher', launch: 'C:\\L\\recflare-launcher\\RecFlare Launcher.exe', fallbackLaunch: 'C:\\old\\Launcher.exe', pid: 1234, log: 'C:\\log.txt' });
  assert.match(script, /Wait-Process -Id 1234/);
  assert.match(script, /'\/S','\/D=C:\\L\\recflare-launcher'/);
  assert.match(script, /Setup''s\.exe/); // quotes are escaped
  assert.match(script, /Test-Path -LiteralPath 'C:\\L\\recflare-launcher\\RecFlare Launcher\.exe'/);
  assert.match(script, /opened previous launcher/);
  assert.match(script, /installer exit/);
});
