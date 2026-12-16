'use strict';
// Loads src/recflare/main.cjs with a stand-in for Electron and a fake server, then drives the
// IPC handlers the launcher's pages call: sign-in scopes, service discovery, API calls (with
// their log), and photo upload.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-main-'));
const handlers = new Map();
const opened = [];
const electron = {
  app: { getPath: () => userData, on() {}, whenReady: () => new Promise(() => {}) },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
  shell: { openExternal: async (url) => opened.push(url) },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (t) => Buffer.from(t), decryptString: (b) => Buffer.from(b).toString() },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
};
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'electron' ? electron : realLoad.call(this, request, ...rest);
};

// A fake RecFlare server.
const requests = [];
let rejectWideScope = false;
let uploadStatus = 200;
const routeStatus = new Map();
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const TOKEN = jwt({ sub: '42', role: 'betastudio' });
global.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const body = init.body instanceof FormData ? init.body : String(init.body ?? '');
  requests.push({ method: init.method ?? 'GET', url: u.href, headers: init.headers ?? {}, body });
  const json = (status, data) => ({ ok: status < 300, status, text: async () => JSON.stringify(data), json: async () => data });
  const forced = routeStatus.get(`${init.method ?? 'GET'} ${u.pathname}`);
  if (forced) return json(forced, forced < 300 ? { ok: true } : { error: 'x' });
  if (u.pathname === '/connect/deviceauthorization') {
    const wide = String(body).includes('scope=');
    if (wide && rejectWideScope) return json(400, { error: 'invalid_scope' });
    return json(200, { device_code: 'dc', user_code: 'UC', verification_uri_complete: 'https://www.recflare.net/device?c=UC', expires_in: 60, interval: 60 });
  }
  if (u.hostname === 'ns.recflare.net') return json(200, { API: 'https://api.recflare.net', Chat: 'https://chat.example.recflare.net', Evil: 'https://evil.example.com', Rooms: 'http://insecure.recflare.net' });
  if (u.pathname.startsWith('/api/images/v4/player/42')) return json(200, [{ ImageName: 'old.jpg', RoomId: 77, SavedImageType: 3, CreatedAt: '2026-01-01' }, { ImageName: 'older.jpg', RoomId: 66, SavedImageType: 1, CreatedAt: '2025-01-01' }]);
  if (u.pathname === '/connect/token') return json(200, { access_token: TOKEN, refresh_token: 'rt2' });
  if (u.pathname === '/account/me') return json(200, { accountId: 42, username: 'zed', displayName: 'Zed' });
  if (u.pathname === '/api/images/v4/uploadsaved') return uploadStatus === 200 ? json(200, { ImageName: 'img/new.jpg' }) : json(uploadStatus, { error: 'nope' });
  return json(200, { ok: true });
};
require('../src/recflare/main.cjs');
const call = async (name, args) => (await handlers.get(`RecFlareLauncher.${name}`)({}, args)).execResult;
const logText = () => fs.readFileSync(path.join(userData, 'recflare-api.log'), 'utf8');

test('sign-in asks for the game scopes, and falls back when the server refuses them', async () => {
  requests.length = 0;
  await call('authStart');
  const first = requests.find((r) => r.url.endsWith('/connect/deviceauthorization'));
  assert.match(decodeURIComponent(String(first.body).replace(/\+/g, ' ')), /scope=offline_access rn\.accounts rn\.api rn\.chat/);
  rejectWideScope = true;
  requests.length = 0;
  const res = await call('authStart');
  const bodies = requests.filter((r) => r.url.endsWith('/connect/deviceauthorization')).map((r) => String(r.body));
  assert.equal(bodies.length, 2);
  assert.ok(!bodies[1].includes('scope='));
  assert.equal(res.userCode, 'UC');
  rejectWideScope = false;
});

test('service discovery keeps only https hosts under recflare.net', async () => {
  const map = await call('services');
  assert.deepEqual(map, { api: 'https://api.recflare.net', chat: 'https://chat.example.recflare.net' });
});

test('API calls are limited to the game\'s own https hosts and are logged without secrets', async () => {
  assert.equal((await call('apiGet', 'https://evil.example.com/x')).ok, false);
  assert.equal((await call('apiGet', 'http://rooms.recflare.net/x')).ok, false);
  assert.equal((await call('apiGet', 'https://notrecflare.net/x')).ok, false);
  assert.equal((await call('apiSend', { method: 'PATCH', url: 'https://chat.recflare.net/x' })).ok, false);
  requests.length = 0;
  const res = await call('apiGet', 'https://rooms.recflare.net/rooms/hot?skip=0&take=3');
  assert.equal(res.ok, true);
  assert.match(requests[0].headers['user-agent'], /UnityPlayer/);
  const log = logText();
  assert.match(log, /GET rooms\.recflare\.net\/rooms\/hot\?skip=0&take=3 -> 200/);
  assert.ok(!log.includes('Bearer'));
});

test('photo upload: rejects bad input, copies room and type from the newest photo, sends multipart', async () => {
  assert.equal((await call('photoUpload', { mime: 'image/png', data: 'AAAA' })).ok, false); // not signed in yet
  fs.writeFileSync(path.join(userData, 'session.bin'), 'rt');
  assert.equal((await call('authRestore')).accountId, 42);

  assert.match((await call('photoUpload', { mime: 'image/gif', data: 'AAAA' })).error, /PNG and JPEG/);
  assert.match((await call('photoUpload', { mime: 'image/png', data: '' })).error, /empty|larger/);

  requests.length = 0;
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 9, 9, 9]).toString('base64');
  const res = await call('photoUpload', { name: 'my shot?.png', mime: 'image/png', data: png, description: 'hello', isPublic: false });
  assert.deepEqual(res, { ok: true, imageName: 'img/new.jpg' });
  const list = requests.find((r) => r.url.includes('/api/images/v4/player/42'));
  assert.match(list.headers.authorization, /^Bearer /);
  const upload = requests.find((r) => r.url.endsWith('/api/images/v4/uploadsaved'));
  assert.equal(upload.method, 'POST');
  assert.match(upload.headers['user-agent'], /UnityPlayer/);
  const meta = JSON.parse(upload.body.get('imgMeta'));
  assert.deepEqual(meta, { playerIds: [42], savedImageType: 3, roomId: 77, playerEventId: null, accessibility: 0, description: 'hello' });
  const file = upload.body.get('image');
  assert.equal(file.type, 'image/png');
  assert.equal(file.name, 'my shot_.png');
  assert.equal(file.size, 11);
  // the room/type were learned once and reused
  requests.length = 0;
  await call('photoUpload', { mime: 'image/jpeg', data: png });
  assert.equal(requests.filter((r) => r.url.includes('/api/images/v4/player/42')).length, 0);
  assert.equal(JSON.parse(requests.find((r) => r.url.endsWith('uploadsaved')).body.get('imgMeta')).accessibility, 1);
});

test('upload failures come back as plain messages, and the log never holds the token or the photo', async () => {
  uploadStatus = 401;
  const res = await call('photoUpload', { mime: 'image/png', data: Buffer.from('abcdefgh').toString('base64') });
  assert.equal(res.ok, false);
  assert.match(res.error, /HTTP 401.*sign in again/i);
  uploadStatus = 200;
  const log = logText();
  assert.match(log, /POST api\.recflare\.net\/api\/images\/v4\/uploadsaved -> 401/);
  assert.ok(!log.includes(TOKEN) && !log.includes('Bearer') && !log.includes('hello'));
});

test('a room picked for an upload is used; "no room" sends null', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64');
  const metaOf = (list) => JSON.parse(list.find((r) => r.url.endsWith('uploadsaved')).body.get('imgMeta'));
  requests.length = 0;
  await call('photoUpload', { mime: 'image/png', data: png, roomId: 555 });
  assert.equal(metaOf(requests).roomId, 555);
  requests.length = 0;
  await call('photoUpload', { mime: 'image/png', data: png, roomId: null });
  assert.equal(metaOf(requests).roomId, null);
  requests.length = 0;
  await call('photoUpload', { mime: 'image/png', data: png, roomId: 'abc' });
  assert.equal(metaOf(requests).roomId, 77); // not a number: falls back to the last photo's room
});

test('photo delete, rename and visibility use the game API\'s real routes (by image name)', async () => {
  routeStatus.clear();
  requests.length = 0;
  assert.equal((await call('photoDelete', { imageName: 'img/ab12.jpg' })).ok, true);
  const del = requests.find((r) => r.url.endsWith('/api/images/v1/deletesaved'));
  assert.equal(del.method, 'POST');
  assert.deepEqual(JSON.parse(del.body), { ImageName: 'img/ab12.jpg' });
  requests.length = 0;
  assert.equal((await call('photoRename', { imageName: 'img/ab12.jpg', description: '  Sunset  ' })).ok, true);
  assert.deepEqual(JSON.parse(requests.find((r) => r.url.endsWith('/modifydescription')).body), { ImageName: 'img/ab12.jpg', Description: 'Sunset' });
  requests.length = 0;
  await call('photoRename', { imageName: 'img/ab12.jpg', description: '   ' });
  assert.equal(JSON.parse(requests.find((r) => r.url.endsWith('/modifydescription')).body).Description, null); // cleared
  requests.length = 0;
  await call('photoAccess', { imageName: 'img/ab12.jpg', isPublic: false });
  assert.deepEqual(JSON.parse(requests.find((r) => r.url.endsWith('/modifyaccessibility')).body), { ImageName: 'img/ab12.jpg', Accessibility: 0 });
  routeStatus.set('POST /api/images/v1/deletesaved', 403);
  const denied = await call('photoDelete', { imageName: 'img/ab12.jpg' });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /HTTP 403/);
  routeStatus.clear();
  for (const bad of [undefined, {}, { imageName: '../x' }, { imageName: 'a b' }, { imageName: 42 }]) assert.equal((await call('photoDelete', bad)).ok, false);
});

test('writes support form fields (repeated keys), PUT and DELETE, and only to the game hosts', async () => {
  requests.length = 0;
  const res = await call('apiSend', { method: 'POST', url: 'https://chat.recflare.net/thread', form: { ids: ['5', '9'], messageContents: '{"Type":0,"Version":1,"Data":"hi"}' } });
  assert.equal(res.ok, true);
  const sent = requests.find((r) => r.url === 'https://chat.recflare.net/thread');
  assert.equal(sent.headers['content-type'], 'application/x-www-form-urlencoded');
  const fields = new URLSearchParams(String(sent.body));
  assert.deepEqual(fields.getAll('ids'), ['5', '9']);
  assert.equal(fields.get('messageContents'), '{"Type":0,"Version":1,"Data":"hi"}');
  assert.match(sent.headers.authorization, /^Bearer /);
  requests.length = 0;
  await call('apiSend', { method: 'DELETE', url: 'https://rooms.recflare.net/rooms/5/interactionby/me/cheer' });
  assert.equal(requests[0].method, 'DELETE');
  await call('apiSend', { method: 'PUT', url: 'https://rooms.recflare.net/rooms/5/interactionby/me/favorite' });
  assert.equal(requests[1].method, 'PUT');
  assert.equal((await call('apiSend', { method: 'GET', url: 'https://chat.recflare.net/thread' })).ok, false);
  assert.equal((await call('apiSend', { method: 'POST', url: 'https://evil.example.com/thread', form: {} })).ok, false);
});
