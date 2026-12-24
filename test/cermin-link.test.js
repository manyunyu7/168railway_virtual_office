// Mesin loopback ('local:', Mac ini sendiri): cermin transkrip = hard link ke file asli, bukan salinan kedua.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.KANTOR_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-link-'));
delete process.env.KANTOR_MIRROR_COPY;
fs.writeFileSync(path.join(process.env.KANTOR_HOME, 'config.json'), JSON.stringify({ roots: [process.env.KANTOR_HOME], token: 'x' }));
const mx = await import('../server/machines.js');
const mirror = await import('../server/mirror.js');
const REMOTE = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-link-asli-'));
const m = mx.addMachine({ name: 'Mac ini', ssh: 'local:', hubUrl: 'http://hub.local:4317' });
const later = () => Date.now() + 3600e3;
const ino = f => fs.statSync(f).ino;
const read = f => fs.readFileSync(f, 'utf8');

test('salinan = file yang sama, append langsung terlihat, asli tidak tertulis ganda', async () => {
  const rf = path.join(REMOTE, 'a.jsonl');
  fs.writeFileSync(rf, 'a\n');
  const local = mirror.mirrorTranscript(m.id, rf);
  assert.equal(ino(local), ino(rf));
  for (let i = 0; i < 5; i++) {
    fs.appendFileSync(rf, `${i}\n`);
    await mirror.tick(later());
    assert.equal(await mirror.syncNow(local), fs.statSync(rf).size);
  }
  assert.equal(read(rf), 'a\n0\n1\n2\n3\n4\n');
  assert.equal(ino(local), ino(rf));
});

test('salinan lama (file terpisah) diganti link; file asli tidak berubah', async () => {
  const rf = path.join(REMOTE, 'b.jsonl');
  fs.writeFileSync(rf, 'satu\ndua\n');
  const local = mx.mirrorPath(m.id, rf);
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, 'satu\n');
  mirror.mirrorLater(m.id, rf);
  await mirror.tick(later());
  assert.equal(ino(local), ino(rf));
  assert.equal(read(rf), 'satu\ndua\n');
});

test('file asli dihapus: riwayat tetap ada; file baru di path itu ditautkan ulang', async () => {
  const rf = path.join(REMOTE, 'c.jsonl');
  fs.writeFileSync(rf, 'riwayat\n');
  const local = mirror.mirrorTranscript(m.id, rf);
  fs.unlinkSync(rf);
  await mirror.tick(later());
  assert.equal(read(local), 'riwayat\n');
  fs.writeFileSync(rf, 'baru\n');
  await mirror.tick(later());
  assert.equal(read(local), 'baru\n');
  assert.equal(ino(local), ino(rf));
});

test('file asli belum ada: salinan kosong, lalu tertaut begitu muncul', async () => {
  const rf = path.join(REMOTE, 'd.jsonl');
  const local = mirror.mirrorTranscript(m.id, rf);
  assert.equal(read(local), '');
  fs.writeFileSync(rf, 'ada\n');
  await mirror.tick(later());
  assert.equal(ino(local), ino(rf));
});

test('salinan yang sudah tertaut tidak pernah ditulis walau jalur salin dipaksa', async () => {
  const rf = path.join(REMOTE, 'e.jsonl');
  fs.writeFileSync(rf, 'x\n');
  const local = mirror.mirrorTranscript(m.id, rf);
  process.env.KANTOR_MIRROR_COPY = '1';
  try { fs.appendFileSync(rf, 'y\n'); await mirror.tick(later()); await mirror.syncNow(local); }
  finally { delete process.env.KANTOR_MIRROR_COPY; }
  assert.equal(read(rf), 'x\ny\n');
});

test('watcher chat menyala saat file asli bertambah', async () => {
  const tw = await import('../server/tailwatch.js');
  const { live, bus } = await import('../server/live.js');
  const rf = path.join(REMOTE, 'tw.jsonl');
  fs.writeFileSync(rf, '{"type":"user"}\n');
  const local = mirror.mirrorTranscript(m.id, rf);
  const s = { sid: 'link-1', office: 'o1', status: 'idle', transcript: local, machine: m.id, tmux: 'kc-o1-be', subs: new Map(), pendingAgents: [] };
  live.set(s.sid, s);
  const seen = [], on = x => { if (x.t === 'transcript' && x.sid === s.sid) seen.push(x.size); };
  bus.on('msg', on);
  try {
    tw.sweep();
    await new Promise(r => setTimeout(r, 300)); // fs.watch baru terpasang di putaran event loop berikutnya
    fs.appendFileSync(rf, '{"type":"assistant"}\n');
    for (let i = 0; i < 60 && !seen.length; i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(seen.at(-1), fs.statSync(rf).size);
  } finally { bus.off('msg', on); live.delete(s.sid); tw.stopTailWatch(); }
});
