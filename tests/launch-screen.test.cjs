'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { watch, parsePatchLog, parseProbe, isShowingColor, normalizeMode, HTML, NOTCH_HTML } = require('../src/recflare/launch-screen.cjs');

const REAL_LOG = [
  '[Build] Native 20260323.14 patch',
  '[DesktopCapture] requested refresh=0 FPS (0 preserves original presets)',
  '[Build] hooks enabled status=0',
  '[Networking] Tachyon public key configured; matchmaking supplies the endpoint',
].join('\n');

test('parsePatchLog follows the real patch log', () => {
  assert.equal(parsePatchLog('').state, 'none');
  assert.equal(parsePatchLog('[Build] Native 20260323.14 patch\n').state, 'starting');
  assert.equal(parsePatchLog(REAL_LOG).state, 'loaded');
  assert.equal(parsePatchLog('[Build] hooks enabled status=3').state, 'failed');
  assert.equal(parsePatchLog('[Build] fingerprint mismatch; no hooks installed').state, 'failed');
  assert.equal(parsePatchLog('[Config] bad value').state, 'failed');
});

test('parseProbe reads MainWindowHandle|Title output', () => {
  assert.deepEqual(parseProbe(''), { running: false, hasWindow: false, handle: null });
  assert.deepEqual(parseProbe('0|\r\n'), { running: true, hasWindow: false, handle: null });
  assert.deepEqual(parseProbe('0|\n198422|Rec Room\n'), { running: true, hasWindow: true, handle: '198422' });
  assert.deepEqual(parseProbe('198422\n'), { running: true, hasWindow: true, handle: '198422' });
});

test('isShowingColor tells black from a picture', () => {
  const w = 20, h = 10, px = w * h;
  assert.equal(isShowingColor(Buffer.alloc(px * 4), w, h), false);
  assert.equal(isShowingColor(Buffer.alloc(px * 4, 10), w, h), false);
  const picture = Buffer.alloc(px * 4);
  for (let i = 0; i < px / 2; i++) { picture[i * 4] = 200; picture[i * 4 + 1] = 90; picture[i * 4 + 2] = 30; picture[i * 4 + 3] = 255; }
  assert.equal(isShowingColor(picture, w, h), true);
  const speck = Buffer.alloc(px * 4); speck[0] = 255;
  assert.equal(isShowingColor(speck, w, h), false);
  assert.equal(isShowingColor(null, w, h), false);
});

function harness({ script, logAt = {}, failedAt = Infinity, colorAt = Infinity }) {
  let t = 0;
  const states = [];
  let closedAt = null;
  let dismissed = false;
  const ui = {
    set: (s) => states.push({ t, ...s }),
    close: () => { closedAt = t; },
    closed: () => dismissed || closedAt !== null,
  };
  const focused = [];
  const deps = {
    now: () => t,
    sleep: async (ms) => { t += ms; },
    ui,
    showsColor: async () => t >= colorAt,
    focusGame: async (handle) => { focused.push({ t, handle }); },
    failed: () => t >= failedAt,
    readLog: () => Object.entries(logAt).filter(([at]) => t >= Number(at)).map(([, v]) => v).at(-1) ?? '',
    probe: async () => script(t),
  };
  return { deps, states, focused, closedAt: () => closedAt, dismiss: () => { dismissed = true; } };
}

test('says Launching Rec Room after the patch loads, then waits up to 10s for the game window to show colour', async () => {
  const h = harness({
    script: (t) => ({ running: t >= 3000, hasWindow: t >= 12000, handle: t >= 12000 ? '4242' : null }),
    logAt: { 5000: '[Build] Native 20260323.14 patch', 8000: REAL_LOG },
  });
  const result = await watch(h.deps);
  assert.equal(result, 'done');
  const texts = h.states.map((s) => s.text);
  assert.equal(texts[0], 'Starting RecFlare');
  assert.ok(texts.includes('Starting Rec Room'));
  assert.ok(texts.includes('Loading the RecFlare patch'));
  assert.ok(texts.indexOf('Launching Rec Room') > texts.indexOf('Loading the RecFlare patch'));
  const open = h.states.find((s) => s.done);
  assert.ok(open.t >= 12000);
  assert.ok(h.closedAt() - open.t >= 10000 && h.closedAt() - open.t < 11500, 'waits about 10 seconds');
  assert.equal(h.focused.length, 1);
  assert.equal(h.focused[0].handle, '4242');
  assert.ok(h.focused[0].t >= h.closedAt(), 'focus happens after the waiting screen is closed');
  const pcts = h.states.map((s) => s.pct).filter((p) => typeof p === 'number');
  assert.deepEqual(pcts, [...pcts].sort((a, b) => a - b));
});

test('switches to the game as soon as its window shows colour', async () => {
  const h = harness({
    script: (t) => ({ running: true, hasWindow: t >= 4000, handle: '77' }),
    logAt: { 0: REAL_LOG },
    colorAt: 7000,
  });
  assert.equal(await watch(h.deps), 'done');
  assert.ok(h.closedAt() >= 7000 && h.closedAt() < 8200, 'closes right after colour appears, not after 10 s');
  assert.equal(h.focused.length, 1);
});

test('does not close while the patch is still loading even if the window is open', async () => {
  const h = harness({
    script: () => ({ running: true, hasWindow: true }),
    logAt: { 0: '[Build] Native 20260323.14 patch', 6000: REAL_LOG },
  });
  const result = await watch(h.deps);
  assert.equal(result, 'done');
  assert.ok(h.states.find((s) => s.done).t >= 6000);
});

test('closes anyway if the window is open but no patch line ever appears', async () => {
  const h = harness({ script: () => ({ running: true, hasWindow: true }) });
  assert.equal(await watch(h.deps), 'done');
  assert.ok(h.closedAt() >= 15000 + 10000);
});

test('shows an error and closes if the patch fails', async () => {
  const h = harness({
    script: () => ({ running: true, hasWindow: false }),
    logAt: { 2000: '[Build] fingerprint mismatch; no hooks installed' },
  });
  assert.equal(await watch(h.deps), 'patch-failed');
  assert.ok(h.states.some((s) => s.error));
});

test('closes at once when the launcher batch file fails', async () => {
  const h = harness({ script: () => ({ running: false, hasWindow: false }), failedAt: 3000 });
  assert.equal(await watch(h.deps), 'launch-failed');
});

test('stops when the user hides the screen with Esc', async () => {
  const h = harness({ script: () => ({ running: false, hasWindow: false }) });
  h.deps.sleep = async () => { h.dismiss(); };
  assert.equal(await watch(h.deps), 'dismissed');
});

test('gives up after the timeout', async () => {
  const h = harness({ script: () => ({ running: false, hasWindow: false }) });
  assert.equal(await watch({ ...h.deps, timeoutMs: 20000 }), 'timeout');
  assert.notEqual(h.closedAt(), null);
});

test('the waiting-screen page script is valid and updates the DOM', () => {
  const script = /<script>([\s\S]*)<\/script>/.exec(HTML)[1];
  const els = {};
  const make = () => ({ textContent: '', className: '', style: {}, children: [], appendChild(c) { this.children.push(c); } });
  const doc = { getElementById: (id) => (els[id] ??= make()), createElement: make };
  new Function('document', script + '; setState({text:"Launching Rec Room",sub:"x",pct:null,step:3});')(doc);
  assert.equal(els.t.textContent, 'Launching Rec Room');
  assert.match(els.bar.className, /ind/);
  assert.equal(els.steps.children.length, 4);
});

test('launch screen mode: fullscreen, notch or off (the old on/off setting still works)', () => {
  assert.equal(normalizeMode('notch'), 'notch');
  assert.equal(normalizeMode('off'), 'off');
  assert.equal(normalizeMode('fullscreen', false), 'fullscreen');
  assert.equal(normalizeMode(undefined, false), 'off');
  assert.equal(normalizeMode(undefined, undefined), 'fullscreen');
  assert.equal(normalizeMode('weird', true), 'fullscreen');
});

test('the notch page is valid and shows status and progress', () => {
  const script = /<script>([\s\S]*)<\/script>/.exec(NOTCH_HTML)[1];
  const els = {};
  const make = () => ({ textContent: '', className: '', style: {} });
  new Function('document', script + ';setState({text:"Launching Rec Room",sub:"Patch loaded",pct:null,done:true});')(
    { getElementById: (id) => (els[id] ??= make()) },
  );
  assert.equal(els.t.textContent, 'Launching Rec Room');
  assert.match(els.bar.className, /ind/);
  assert.match(els.n.className, /ok/);
  new Function('document', script + ';setState({text:"x",pct:40,error:true});')({ getElementById: (id) => (els[id] ??= make()) });
  assert.equal(els.b.style.width, '40%');
  assert.match(els.n.className, /err/);
});
