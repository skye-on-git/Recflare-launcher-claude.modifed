'use strict';
// Full-screen "waiting" window shown while the game starts.
//   - frameless, fullscreen, always on top, no taskbar entry (Esc hides it early)
//   - follows the launch: starting -> game process -> patch loading -> patch loaded
//   - once the patch has loaded it says "Launching Rec Room"
//   - when the game window opens it keeps waiting until that window shows something other than
//     black, or 10 seconds have passed, then closes itself and brings Rec Room to the front
// It never touches the main launcher window, and any failure in here is swallowed so that
// it can never get in the way of starting the game.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const MAX_HOLD_MS = 10000; // longest the screen stays after the game window opens
const COLOR_POLL_MS = 500; // how often the game window is checked for colour
const TIMEOUT_MS = 4 * 60 * 1000; // give up (and close) if nothing happens for this long
const NO_PATCH_GRACE_MS = 15000; // game window open but no "patch loaded" line: close anyway after this
const POLL_MS = 700;
const PROBE_MS = 1500;
const SHOWS_COLOR_FRACTION = 0.04; // share of thumbnail pixels that must be lit up
const LIT_LEVEL = 40; // 0-255: a pixel counts as lit above this

// ---- pure helpers (unit tested) ---------------------------------------------------------------

// Reads 2026patch.log text. 'loaded' = hooks enabled with status 0, 'starting' = the patch has
// begun, 'failed' = the patch reported it could not load, 'none' = nothing yet.
function parsePatchLog(text) {
  const t = String(text ?? '');
  const hooks = /\[Build\] hooks enabled status=(\d+)/.exec(t);
  if (hooks && hooks[1] !== '0') return { state: 'failed', line: hooks[0] };
  const bad = /^.*(?:fingerprint mismatch|initialization failed).*$/im.exec(t) || /^\[Config\].*$/im.exec(t);
  if (bad) return { state: 'failed', line: bad[0].trim() };
  if (hooks) return { state: 'loaded' };
  if (/\[Build\] Native .* patch/.test(t)) return { state: 'starting' };
  return { state: 'none' };
}

// Output of the PowerShell probe: one "MainWindowHandle|MainWindowTitle" per RecRoom process
// (a bare handle is accepted too).
function parseProbe(out) {
  const lines = String(out ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let handle = null;
  for (const line of lines) {
    const m = /^([1-9]\d*)(?:\|.*)?$/.exec(line);
    if (m) { handle = m[1]; break; }
  }
  return { running: lines.length > 0, hasWindow: handle !== null, handle };
}

// True when a BGRA/RGBA thumbnail shows more than a black screen: enough pixels are lit up.
function isShowingColor(bitmap, width, height) {
  const total = width * height;
  if (!bitmap || total <= 0 || bitmap.length < total * 4) return false;
  let lit = 0;
  for (let i = 0; i < total * 4; i += 4) {
    if (Math.max(bitmap[i], bitmap[i + 1], bitmap[i + 2]) > LIT_LEVEL) lit++;
  }
  return lit / total >= SHOWS_COLOR_FRACTION;
}

const STEPS = ['Launcher ready', 'Starting Rec Room', 'Loading the RecFlare patch', 'Launching Rec Room'];

// The whole launch, as a loop. Everything it touches is injected so it can be tested with a
// fake clock. ui = { set(state), close(), closed() }.
async function watch({
  probe, readLog, ui, failed, sleep, now,
  showsColor = async () => false,
  focusGame = async () => {},
  maxHoldMs = MAX_HOLD_MS,
  timeoutMs = TIMEOUT_MS,
}) {
  const t0 = now();
  let pct = 6;
  let gameSeen = false;
  let patchLoaded = false;
  let windowSince = 0;
  const show = (state) => ui.set(state);
  show({ text: 'Starting RecFlare', sub: 'Preparing the launch', pct, step: 0 });
  while (now() - t0 < timeoutMs) {
    if (ui.closed()) return 'dismissed';
    if (failed()) { ui.close(); return 'launch-failed'; }
    let p;
    try { p = await probe(); } catch { p = { running: false, hasWindow: false }; }
    if (p.running) gameSeen = true;
    const log = parsePatchLog(readLog());
    if (log.state === 'failed') {
      show({ text: 'The patch did not load', sub: log.line || 'See 2026patch.log in the game folder.', pct: 100, step: 2, error: true });
      await sleep(8000);
      ui.close();
      return 'patch-failed';
    }
    if (log.state === 'loaded') patchLoaded = true;
    if (p.hasWindow && !windowSince) windowSince = now();

    const open = p.hasWindow && (patchLoaded || now() - windowSince > NO_PATCH_GRACE_MS);
    if (open) {
      show({ text: 'Launching Rec Room', sub: 'Rec Room is open. Switching to it in a moment', pct: null, step: 3, done: true });
      const until = now() + maxHoldMs;
      let handle = p.handle;
      // Wait until the game window is showing something other than black, but never longer
      // than maxHoldMs.
      while (now() < until && !ui.closed()) {
        let colourful = false;
        try { colourful = await showsColor(handle); } catch { colourful = false; }
        if (colourful) break;
        await sleep(COLOR_POLL_MS);
        try { const q = await probe(); if (q.handle) handle = q.handle; } catch { /* keep the last handle */ }
      }
      const dismissedEarly = ui.closed();
      ui.close();
      if (!dismissedEarly) { try { await focusGame(handle); } catch { /* focus is best effort */ } }
      return 'done';
    }
    if (patchLoaded) {
      show({ text: 'Launching Rec Room', sub: 'Patch loaded. Waiting for the game window', pct: null, step: 3 });
    } else if (log.state === 'starting') {
      pct = Math.min(90, Math.max(pct, 50) + 1.2);
      show({ text: 'Loading the RecFlare patch', sub: 'Applying the patch to the game', pct, step: 2 });
    } else if (gameSeen) {
      pct = Math.min(45, Math.max(pct, 25) + 0.8);
      show({ text: 'Starting Rec Room', sub: 'Waiting for the patch to attach', pct, step: 1 });
    } else {
      pct = Math.min(20, pct + 0.6);
      show({ text: 'Starting RecFlare', sub: 'Preparing the launch', pct, step: 0 });
    }
    await sleep(POLL_MS);
  }
  ui.close();
  return 'timeout';
}

// ---- Electron side ----------------------------------------------------------------------------

const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>RecFlare</title><style>
*{box-sizing:border-box}html,body{height:100%;margin:0}
body{background:radial-gradient(120% 90% at 50% 0%,#1b1410 0%,#0c0d10 60%);color:#f2f3f5;
font-family:'Segoe UI',system-ui,sans-serif;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:default;user-select:none}
.wrap{width:min(640px,86vw);text-align:center}
.brand{font-size:15px;letter-spacing:.35em;text-transform:uppercase;color:#fe7101;font-weight:700}
h1{font-size:clamp(34px,5vw,56px);margin:18px 0 8px;font-weight:700}
#s{margin:0 0 34px;color:#9aa1ad;font-size:clamp(15px,1.6vw,19px);min-height:1.4em}
.bar{height:10px;border-radius:99px;background:#20232a;overflow:hidden;position:relative}
.bar i{display:block;height:100%;width:0;border-radius:99px;background:#fe7101;transition:width .7s ease}
.bar.ind i{width:35%;position:absolute;animation:slide 1.3s ease-in-out infinite}
.bar.err i{background:#ff6b5e}
@keyframes slide{0%{left:-35%}100%{left:100%}}
ol{list-style:none;margin:34px 0 0;padding:0;display:flex;flex-direction:column;gap:10px;align-items:center}
li{color:#5d6470;font-size:16px;display:flex;gap:10px;align-items:center}
li:before{content:'';width:10px;height:10px;border-radius:50%;border:2px solid #3a3f49}
li.on{color:#f2f3f5}li.on:before{border-color:#fe7101;background:#fe7101;box-shadow:0 0 0 4px rgba(254,113,1,.18)}
li.ok{color:#9aa1ad}li.ok:before{border-color:#35d07f;background:#35d07f}
.hint{position:fixed;bottom:22px;left:0;right:0;text-align:center;color:#4a505b;font-size:13px}
</style></head><body><div class="wrap"><div class="brand">RecFlare</div><h1 id="t">Starting RecFlare</h1>
<p id="s"></p><div class="bar" id="bar"><i id="b"></i></div><ol id="steps"></ol></div>
<div class="hint">Press Esc to hide this screen</div><script>
var STEPS=${JSON.stringify(STEPS)};var ol=document.getElementById('steps');
STEPS.forEach(function(n){var li=document.createElement('li');li.textContent=n;ol.appendChild(li)});
function setState(o){document.getElementById('t').textContent=o.text||'';document.getElementById('s').textContent=o.sub||'';
var bar=document.getElementById('bar'),b=document.getElementById('b');
bar.className='bar'+(o.pct==null?' ind':'')+(o.error?' err':'');b.style.width=o.pct==null?'':o.pct+'%';
Array.prototype.forEach.call(ol.children,function(li,i){li.className=i<o.step||(o.done&&i===o.step)?'ok':i===o.step?'on':''})}
setState({text:'Starting RecFlare',sub:'Preparing the launch',pct:6,step:0});</script></body></html>`;

// What the launch screen looks like: 'fullscreen' (default), 'notch' (a small always-on-top
// panel at the top of the screen) or 'off'. The old yes/no setting still works.
const MODES = ['fullscreen', 'notch', 'off'];
function normalizeMode(value, legacyEnabled) {
  if (MODES.includes(value)) return value;
  return legacyEnabled === false ? 'off' : 'fullscreen';
}

const NOTCH_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;height:100%;background:transparent;overflow:hidden;font-family:'Segoe UI',system-ui,sans-serif;user-select:none}
.notch{margin:0 auto;width:100%;height:100%;background:#0b0c0f;color:#f2f3f5;border-radius:0 0 22px 22px;padding:11px 20px 13px;
display:grid;grid-template-columns:auto 1fr;column-gap:12px;align-items:center;box-shadow:0 8px 28px rgb(0 0 0/55%);
animation:drop .35s cubic-bezier(.2,.9,.3,1) both}
@keyframes drop{from{transform:translateY(-100%)}to{transform:none}}
.dot{width:12px;height:12px;border-radius:50%;background:#fe7101;box-shadow:0 0 0 4px rgb(254 113 1/20%);animation:pulse 1.2s ease-in-out infinite}
.err .dot{background:#ff6b5e;box-shadow:0 0 0 4px rgb(255 107 94/20%);animation:none}.ok .dot{background:#35d07f;box-shadow:0 0 0 4px rgb(53 208 127/20%);animation:none}
@keyframes pulse{50%{transform:scale(.75);opacity:.6}}
.t{font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.s{font-size:11.5px;color:#9aa1ad;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-height:14px}
.bar{grid-column:1/3;margin-top:8px;height:4px;border-radius:99px;background:#20232a;overflow:hidden;position:relative}
.bar i{display:block;height:100%;width:0;border-radius:99px;background:#fe7101;transition:width .6s ease}
.bar.ind i{width:35%;position:absolute;animation:slide 1.3s ease-in-out infinite}.err .bar i{background:#ff6b5e}
@keyframes slide{0%{left:-35%}100%{left:100%}}
</style></head><body><div class="notch" id="n"><span class="dot"></span><div><div class="t" id="t">Starting RecFlare</div><div class="s" id="s"></div></div>
<div class="bar" id="bar"><i id="b"></i></div></div><script>
function setState(o){document.getElementById('t').textContent=o.text||'';document.getElementById('s').textContent=o.sub||'';
var bar=document.getElementById('bar');bar.className='bar'+(o.pct==null?' ind':'');
document.getElementById('b').style.width=o.pct==null?'':o.pct+'%';
document.getElementById('n').className='notch'+(o.error?' err':o.done?' ok':'')}
setState({text:'Starting RecFlare',sub:'Preparing the launch',pct:6});</script></body></html>`;

function createNotchUi({ BrowserWindow, screen }) {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const width = 420;
  const height = 74;
  const area = display.bounds;
  const win = new BrowserWindow({
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y,
    width,
    height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    show: false,
    focusable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    fullscreenable: false,
    title: 'RecFlare',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setIgnoreMouseEvents(true); // it never gets in the way of clicks
  win.setAlwaysOnTop(true, 'screen-saver');
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.showInactive();
  });
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(NOTCH_HTML)).catch(() => {});
  return {
    set(state) {
      if (!win.isDestroyed()) win.webContents.executeJavaScript(`setState(${JSON.stringify(state)})`).catch(() => {});
    },
    close() { if (!win.isDestroyed()) win.close(); },
    closed() { return win.isDestroyed(); },
  };
}

function createUi({ BrowserWindow, screen }) {
  // Fill the whole display the user is on. Fullscreen on a window that starts hidden or
  // non-resizable is ignored on Windows, so the window is sized to the display first and
  // then put into fullscreen once it is shown.
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const b = display.bounds;
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    frame: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: true,
    backgroundColor: '#0c0d10',
    title: 'RecFlare',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  const cover = () => {
    if (win.isDestroyed()) return;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setFullScreen(true);
    win.moveTop();
    win.focus();
  };
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    win.show();
    cover();
    // If fullscreen did not take, fall back to covering the display with the window itself.
    setTimeout(() => {
      if (win.isDestroyed() || win.isFullScreen()) return;
      win.setBounds(b);
      cover();
    }, 400);
  });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); if (!win.isDestroyed()) win.close(); }
  });
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(HTML)).catch(() => {});
  return {
    set(state) {
      if (!win.isDestroyed()) win.webContents.executeJavaScript(`setState(${JSON.stringify(state)})`).catch(() => {});
    },
    close() { if (!win.isDestroyed()) win.close(); },
    closed() { return win.isDestroyed(); },
  };
}

function powershell() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
function runPowerShell(script) {
  return new Promise((resolve) =>
    // -EncodedCommand (UTF-16LE base64) avoids any quoting problems with multi-line scripts.
    execFile(powershell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 8000 }, (error, stdout) => resolve(error ? null : String(stdout))),
  );
}
async function probeGame() {
  const out = await runPowerShell(
    'Get-Process -Name RecRoom -ErrorAction SilentlyContinue | ForEach-Object { "$($_.MainWindowHandle.ToInt64())|$($_.MainWindowTitle)" }',
  );
  return out === null ? { running: false, hasWindow: false, handle: null } : parseProbe(out);
}

// Brings the Rec Room window to the front. Windows only lets the foreground app do this, so a
// tap of the Alt key is sent first, which is the usual way to lift that restriction.
async function focusWindow(handle) {
  if (!/^[1-9]\d*$/.test(String(handle ?? ''))) return;
  const script = [
    "Add-Type -TypeDefinition @'",
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class RFWin {',
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);',
    '}',
    "'@",
    `$h = [IntPtr]${handle}`,
    'if ([RFWin]::IsIconic($h)) { [RFWin]::ShowWindow($h, 9) | Out-Null }',
    '[RFWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [RFWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)',
    '[RFWin]::SetForegroundWindow($h) | Out-Null',
  ].join('\n');
  await runPowerShell(script);
}

// Looks at a small capture of the game window (found by its window handle) and says whether
// it is showing more than black.
async function windowShowsColor(desktopCapturer, handle) {
  if (!handle) return false;
  const sources = await desktopCapturer.getSources({
    types: ['window'], thumbnailSize: { width: 96, height: 54 }, fetchWindowIcons: false,
  });
  const source = sources.find((x) => String(x.id).split(':')[1] === String(handle));
  if (!source || source.thumbnail.isEmpty()) return false;
  const { width, height } = source.thumbnail.getSize();
  return isShowingColor(source.thumbnail.toBitmap(), width, height);
}

let active = false;

// Fire and forget. folder = game install folder; failed() = true if the launcher batch file failed.
function start({ folder, failed, mode = 'fullscreen' }) {
  if (mode === 'off' || active) return;
  active = true;
  (async () => {
    let ui = null;
    try {
      const before = await probeGame();
      if (before.hasWindow) return; // game already open: nothing to wait for
      const startedAt = Date.now();
      const logFile = path.join(folder, '2026patch.log');
      const readLog = () => {
        try {
          const st = fs.statSync(logFile);
          if (st.mtimeMs < startedAt - 1000) return ''; // left over from an earlier launch
          return fs.readFileSync(logFile, 'utf8');
        } catch { return ''; }
      };
      const { BrowserWindow, screen, desktopCapturer } = require('electron');
      ui = mode === 'notch' ? createNotchUi({ BrowserWindow, screen }) : createUi({ BrowserWindow, screen });
      // Probe on its own timer so a slow PowerShell never stalls the screen.
      let last = { running: false, hasWindow: false, handle: null };
      let probing = false;
      const timer = setInterval(async () => {
        if (probing) return;
        probing = true;
        try { last = await probeGame(); } finally { probing = false; }
      }, PROBE_MS);
      try {
        await watch({
          probe: async () => last,
          readLog,
          ui,
          failed,
          showsColor: (handle) => windowShowsColor(desktopCapturer, handle),
          focusGame: focusWindow,
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          now: Date.now,
        });
      } finally {
        clearInterval(timer);
      }
    } catch {
      // never let the waiting screen break a launch
    } finally {
      try { ui?.close(); } catch {}
      active = false;
    }
  })();
}

module.exports = { start, watch, parsePatchLog, parseProbe, isShowingColor, normalizeMode, STEPS, MAX_HOLD_MS, HTML, NOTCH_HTML };
