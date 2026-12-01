import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, startServer, openBrowser } from './helpers.mjs';
import { partName } from '../src/split-core.js';

const FIX = path.join(ROOT, 'tests', 'fixtures', 'out');
const OUT = path.join(ROOT, 'tests', 'out');
let server, url, browser, page;

before(async () => {
  execFileSync(path.join(ROOT, 'tests', 'fixtures', 'make-fixtures.sh'), { stdio: 'ignore' });
  ({ server, url } = await startServer());
  let context;
  ({ browser, context } = await openBrowser());
  page = await context.newPage();
  await page.goto(url + '/tests/harness.html');
  await page.waitForFunction(() => window.harnessReady === true);
});
after(async () => { await browser?.close(); server?.close(); });

async function split(fixture, limit, overlap = 5) {
  await page.setInputFiles('#f', path.join(FIX, fixture));
  return page.evaluate(([l, o]) => window.runSplit(l, o), [limit, overlap]);
}

const probe = (f, entries) => execFileSync('ffprobe', ['-v', 'error', '-show_entries', entries, '-of', 'csv=p=0', f]).toString().trim();
const codecs = (f) => probe(f, 'stream=codec_type,codec_name').split('\n').sort().join('|');
const duration = (f) => Number(probe(f, 'format=duration'));
// Duração real de vídeo+áudio (a do container pode incluir uma legenda que passa do fim da parte).
function packetsOf(f, sel) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', sel, '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', f]).toString();
  return out.split('\n').filter(l => l.trim()).map(l => l.split(',').map(v => (v.trim() === '' ? NaN : Number(v)))).filter(([t]) => Number.isFinite(t)).sort((a, b) => a[0] - b[0]);
}
function avDuration(f) {
  let lo = Infinity, hi = -Infinity;
  for (const sel of ['v:0', 'a:0']) for (const [t, d] of packetsOf(f, sel)) { lo = Math.min(lo, t); hi = Math.max(hi, t + (Number.isFinite(d) ? d : 0)); }
  return hi - lo;
}
const maxVideoGap = (f) => packetsOf(f, 'v:0').reduce((g, [t], i, a) => (i ? Math.max(g, t - a[i - 1][0]) : g), 0);

for (const fixture of ['a.mp4', 'b.mkv', 'c.mov', 'd.webm', 'e.ts', 'f_noaudio.mp4', 'g_lowbr.ts', 'h_subs.mp4', 'i_attach.mkv', 'j_tc.mov']) {
  test(`${fixture}: partes com recuo de 5 s, abaixo do limite, tocáveis e completas`, { timeout: 300_000 }, async () => {
    const src = path.join(FIX, fixture);
    const limit = Math.floor(statSync(src).size * 0.35);
    const res = await split(fixture, limit);
    assert.equal(res.error, undefined, res.error);
    const parts = res.parts;
    assert.ok(parts.length >= 3, `só ${parts.length} partes`);
    const dir = path.join(OUT, fixture); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    let total = 0;
    parts.forEach((p, i) => {
      assert.equal(p.name, partName(fixture, i + 1, parts.length));
      assert.ok(p.size <= limit && p.blobSize <= limit, `${p.name}: ${p.size} > ${limit}`);
      const f = path.join(dir, p.name);
      writeFileSync(f, Buffer.from(p.b64, 'base64'));
      assert.equal(statSync(f).size, p.size);
      assert.equal(codecs(f), codecs(src), `${p.name}: codecs diferentes`);
      const errs = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
      assert.equal(errs.trim(), '', `${p.name}: erros ao decodificar`);
      const d = avDuration(f);
      total += d;
      assert.ok(Math.abs(d - (p.end - p.start)) <= 0.15, `${p.name}: dura ${d}, trecho ${p.start}–${p.end}`);
      assert.ok(maxVideoGap(f) < 0.5, `${p.name}: vídeo congela por ${maxVideoGap(f)} s`);
      if (i > 0) assert.ok(p.start <= parts[i - 1].end - 5 + 1e-6, `${p.name}: recomeça em ${p.start}, anterior termina em ${parts[i - 1].end}`);
    });
    assert.ok(total >= avDuration(src) - 0.1, `soma ${total} < ${avDuration(src)}`);
  });
}

test('limite menor que um intervalo entre quadros-chave é recusado', { timeout: 120_000 }, async () => {
  const res = await split('a.mp4', Math.floor(statSync(path.join(FIX, 'a.mp4')).size / 40));
  assert.match(res.error ?? '', /Limite pequeno demais/);
});

test('vídeo já abaixo do limite não é dividido', { timeout: 120_000 }, async () => {
  const res = await split('a.mp4', statSync(path.join(FIX, 'a.mp4')).size);
  assert.equal(res.under, true);
});

test('nome com acento, espaços, vírgula e % funciona', { timeout: 120_000 }, async () => {
  const src = path.join(FIX, 'a.mp4');
  const name = 'Festa de aniversário, João 100%.mp4';
  await page.setInputFiles('#f', { name, mimeType: 'video/mp4', buffer: readFileSync(src) });
  const limit = Math.floor(statSync(src).size * 0.35);
  const res = await page.evaluate((l) => window.runSplit(l, 5), limit);
  assert.equal(res.error, undefined, res.error);
  assert.ok(res.parts.length >= 3);
  res.parts.forEach((p, i) => assert.equal(p.name, partName(name, i + 1, res.parts.length)));
});

test('TS: a sobrecarga do container entra na conta e basta uma tentativa', { timeout: 300_000 }, async () => {
  const src = path.join(FIX, 'e.ts');
  const limit = Math.floor(statSync(src).size * 0.10);
  const res = await split('e.ts', limit, 0);
  assert.equal(res.error, undefined, res.error);
  res.parts.forEach(p => assert.ok(p.size <= limit));
  assert.equal(res.attempts, 1);
});

test('recuo 0: partes contíguas, como antes', { timeout: 300_000 }, async () => {
  const src = path.join(FIX, 'a.mp4');
  const limit = Math.floor(statSync(src).size * 0.35);
  const res = await split('a.mp4', limit, 0);
  assert.equal(res.error, undefined, res.error);
  res.parts.slice(1).forEach((p, i) => assert.equal(p.start, res.parts[i].end));
  const dir = path.join(OUT, 'contiguo'); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  let total = 0;
  for (const p of res.parts) { const f = path.join(dir, p.name); writeFileSync(f, Buffer.from(p.b64, 'base64')); total += avDuration(f); }
  assert.ok(Math.abs(total - avDuration(src)) <= 0.2, `soma ${total}`);
});

test('vídeo longo com limite pequeno: mais de 150 partes, sem travar', { timeout: 300_000 }, async () => {
  const src = path.join(FIX, 'k_long.mp4');
  const limit = Math.floor(statSync(src).size * 0.008);
  const base = await split('k_long.mp4', limit, 0);
  assert.equal(base.error, undefined, base.error);
  const res = await split('k_long.mp4', limit, 5);
  assert.equal(res.error, undefined, res.error);
  assert.ok(res.parts.length > 150, `só ${res.parts.length} partes`);
  assert.ok(res.parts.length <= 2 * base.parts.length + 1, `${res.parts.length} partes contra ${base.parts.length} sem recuo`);
  res.parts.forEach((p, i) => {
    assert.ok(p.size <= limit, `${p.name} grande demais`);
    if (i > 0) assert.ok(p.start <= res.parts[i - 1].end + 1e-6, `buraco antes de ${p.name}`);
  });
});

test('muitas divisões seguidas na mesma página', { timeout: 600_000 }, async () => {
  const src = path.join(FIX, 'g_lowbr.ts');
  const limit = Math.floor(statSync(src).size * 0.2);
  for (let run = 1; run <= 40; run++) {
    const res = await split('g_lowbr.ts', limit, 5);
    assert.equal(res.error, undefined, `divisão ${run}: ${res.error}`);
    assert.ok(res.parts.length >= 5, `divisão ${run}`);
  }
});
