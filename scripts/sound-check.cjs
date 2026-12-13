'use strict';
// Checks WAV files for corruption. Usage: node scripts/sound-check.cjs <folder>
// A file is rejected when its RIFF/WAVE header is wrong, its declared sizes do not match the
// bytes in the file, a chunk is missing or runs past the end, or it is too short to be a sound.
const fs = require('node:fs');
const path = require('node:path');

const MIN_SECONDS = 0.02;

function checkWav(buf) {
  const problems = [];
  if (buf.length < 44) return { ok: false, problems: ['file is too small'], seconds: 0 };
  if (buf.toString('latin1', 0, 4) !== 'RIFF') problems.push('missing RIFF header');
  if (buf.toString('latin1', 8, 12) !== 'WAVE') problems.push('missing WAVE tag');
  const riff = buf.readUInt32LE(4);
  if (riff + 8 !== buf.length && riff + 9 !== buf.length) problems.push(`RIFF size says ${riff + 8} bytes but the file has ${buf.length}`);
  let pos = 12;
  let fmt = null;
  let dataBytes = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ' && pos + 24 <= buf.length) {
      fmt = { channels: buf.readUInt16LE(pos + 10), rate: buf.readUInt32LE(pos + 12), bits: buf.readUInt16LE(pos + 22) };
    }
    if (id === 'data') {
      if (pos + 8 + size > buf.length) problems.push(`data chunk claims ${size} bytes but only ${buf.length - pos - 8} are present`);
      dataBytes = Math.min(size, buf.length - pos - 8);
      break;
    }
    pos += 8 + size + (size & 1);
  }
  if (!fmt) problems.push('no fmt chunk');
  if (dataBytes === null) problems.push('no data chunk');
  let seconds = 0;
  if (fmt && dataBytes !== null && fmt.channels && fmt.rate && fmt.bits) {
    seconds = dataBytes / (fmt.channels * (fmt.bits / 8) * fmt.rate);
    if (seconds < MIN_SECONDS) problems.push(`only ${(seconds * 1000).toFixed(1)} ms long`);
  }
  return { ok: problems.length === 0, problems, seconds };
}

module.exports = { checkWav, MIN_SECONDS };

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: node scripts/sound-check.cjs <folder with .wav files>');
    process.exit(2);
  }
  let bad = 0;
  let total = 0;
  for (const name of fs.readdirSync(dir).filter((f) => /\.wav$/i.test(f)).sort()) {
    total++;
    const r = checkWav(fs.readFileSync(path.join(dir, name)));
    if (!r.ok) {
      bad++;
      console.log(`CORRUPT  ${name}  (${r.problems.join('; ')})`);
    }
  }
  console.log(`${total} files checked, ${bad} corrupt, ${total - bad} good.`);
  process.exit(bad ? 1 : 0);
}
