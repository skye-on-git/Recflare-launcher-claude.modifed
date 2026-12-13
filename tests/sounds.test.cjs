'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkWav } = require('../scripts/sound-check.cjs');

function wav({ riff, dataSize, bytes = 4800, rate = 48000 }) {
  const b = Buffer.alloc(44 + bytes);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(riff ?? 36 + bytes, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(dataSize ?? bytes, 40);
  return b;
}

test('a healthy wav passes', () => {
  const r = checkWav(wav({ bytes: 9600 }));
  assert.equal(r.ok, true, r.problems.join(','));
});

test('the broken-header kind in the Rec Room pack is detected', () => {
  const r = checkWav(wav({ riff: 8, dataSize: 0, bytes: 9600 }));
  assert.equal(r.ok, false);
  assert.match(r.problems.join(' '), /RIFF size/);
});

test('truncated, tiny and non-wav files are detected', () => {
  assert.equal(checkWav(wav({ dataSize: 99999, bytes: 9600 })).ok, false);
  assert.equal(checkWav(wav({ bytes: 480 })).ok, false); // 5 ms
  assert.equal(checkWav(Buffer.from('not a wav file at all, just text '.repeat(4))).ok, false);
  assert.equal(checkWav(Buffer.alloc(10)).ok, false);
});

test('every sound shipped with the launcher is listed, present and a real Ogg file', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'sounds');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'sounds.json'), 'utf8'));
  const names = Object.keys(manifest.files);
  assert.ok(names.length >= 20);
  for (const [name, file] of Object.entries(manifest.files)) {
    const bytes = fs.readFileSync(path.join(dir, file));
    assert.equal(bytes.toString('latin1', 0, 4), 'OggS', name);
    assert.ok(bytes.length > 100, name);
  }
});
