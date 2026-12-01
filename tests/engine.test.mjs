// Testa o motor com um FFmpeg falso: nova tentativa quando passa do limite, partes sobrepostas
// geradas por passadas de corte (sem juntar pedaços), ordem numérica dos pedaços e limpeza.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitVideo } from '../src/engine.js';
import { planParts, parsePackets } from '../src/split-core.js';

// N s de vídeo, quadro-chave a cada 1 s, 1000 B por segundo (pacotes a cada 0,1 s).
const csvFor = (seconds) => Array.from({ length: seconds }, (_, s) => `0,${s}.000000,${s}.000000,1000,K__\n` +
  Array.from({ length: 9 }, (_, f) => `0,${s}.${f + 1}00000,N/A,0,___\n`).join('')).join('');

/**
 * Cada passada de "segment" gera um pedaço por intervalo. Os 4 primeiros bytes de cada pedaço
 * guardam o seu início (ms), para o teste conferir que cada parte veio do pedaço certo.
 * sizeFor(call, durationSec) → tamanho do pedaço.
 */
function fakeFFmpeg(seconds, sizeFor = (_, d) => Math.round(d * 1000)) {
  const fs = new Map();
  let calls = 0;
  const ff = {
    segmentCalls: 0, otherCalls: 0,
    on() {}, off() {},
    async createDir() {}, async deleteDir() {}, async mount() {}, async unmount() {},
    async ffprobe() { fs.set('/probe.csv', new TextEncoder().encode(csvFor(seconds))); return -1; },
    async writeFile(p, data) { fs.set(p, data); },
    async readFile(p) { if (!fs.has(p)) throw new Error(`leitura de arquivo inexistente: ${p}`); return fs.get(p); },
    async deleteFile(p) { if (!fs.delete(p)) throw new Error(`apagando inexistente: ${p}`); },
    async listDir(dir) {
      return [{ name: '.', isDir: true }, { name: '..', isDir: true },
        ...[...fs.keys()].filter(k => k.startsWith(dir + '/')).map(k => ({ name: k.slice(dir.length + 1), isDir: false }))];
    },
    files: () => [...fs.keys()],
    async exec(args) {
      if (!args.includes('segment')) { ff.otherCalls++; return 1; }
      ff.segmentCalls++; calls++;
      const times = args[args.indexOf('-segment_times') + 1].split(',').map(t => Number(t) + 0.001);
      const edges = [0, ...times, seconds];
      const pattern = args.at(-1);
      edges.slice(0, -1).forEach((start, i) => {
        const bytes = new Uint8Array(Math.max(4, sizeFor(calls, edges[i + 1] - start)));
        new DataView(bytes.buffer).setUint32(0, Math.round(start * 1000));
        fs.set(pattern.replace(/%0(\d)d/, (_, w) => String(i).padStart(Number(w), '0')), bytes);
      });
      return 0;
    },
  };
  return ff;
}

const fileOf = (size) => new File([new Uint8Array(size)], 'v.mp4', { type: 'video/mp4' });
const startOf = async (blob) => new DataView(await blob.arrayBuffer()).getUint32(0) / 1000;

test('parte acima do limite nunca é entregue: refaz e devolve só partes válidas', async () => {
  const ff = fakeFFmpeg(10, (call, d) => (call === 1 && d > 3.5 ? 5200 : Math.round(d * 1000)));
  const attempts = [];
  const parts = await splitVideo(fileOf(10_500), 5000, (p) => p.attempt && attempts.push(p.attempt), { ffmpeg: ff, overlapSec: 0 });
  assert.equal(ff.segmentCalls, 2);
  assert.deepEqual([...new Set(attempts)], [1, 2]);
  parts.forEach(p => assert.ok(p.size <= 5000));
  assert.deepEqual(parts.map(p => p.name), parts.map((_, i) => `v_parte0${i + 1}.mp4`));
});

test('se nenhuma tentativa cabe, falha com mensagem em português', async () => {
  const ff = fakeFFmpeg(10, () => 6000);
  await assert.rejects(splitVideo(fileOf(10_500), 5000, () => {}, { ffmpeg: ff, overlapSec: 0 }), /Não foi possível manter todas as partes abaixo do limite/);
});

test('com recuo, cada parte sai inteira de uma passada de corte, sem juntar pedaços', async () => {
  const ff = fakeFFmpeg(10);
  const parts = await splitVideo(fileOf(10_500), 5000, () => {}, { ffmpeg: ff, overlapSec: 1 });
  const plan = planParts(parsePackets(csvFor(10)), Math.floor(5000 * 0.97 * (10_000 / 10_500)), 1);
  assert.ok(plan.length >= 3 && plan[1].start < plan[0].end, 'o plano de teste precisa ter sobreposição');
  assert.equal(ff.segmentCalls, 2, 'uma passada por camada');
  assert.equal(ff.otherCalls, 0, 'nenhuma execução além do corte');
  assert.deepEqual(parts.map(p => p.start), plan.map(p => p.start));
  for (const [i, p] of parts.entries()) {
    assert.equal(await startOf(p.blob), plan[i].start, `parte ${i + 1} veio do pedaço errado`);
    assert.equal(p.size, Math.round(((plan[i].end ?? 10) - plan[i].start) * 1000), `parte ${i + 1}`);
  }
  assert.ok(Math.abs(parts.at(-1).end - 9.9) < 1e-9);
  assert.deepEqual(ff.files().filter(f => f.startsWith('/out/')), [], 'sobrou arquivo em /out');
});

test('sem recuo, uma passada só e partes contíguas', async () => {
  const ff = fakeFFmpeg(10);
  const parts = await splitVideo(fileOf(10_500), 5000, () => {}, { ffmpeg: ff, overlapSec: 0 });
  assert.equal(ff.segmentCalls, 1);
  parts.slice(1).forEach((p, i) => assert.equal(p.start, parts[i].end));
});

test('mais de 1000 pedaços: cada parte vem do pedaço certo (ordem numérica)', async () => {
  const ff = fakeFFmpeg(1300);
  const parts = await splitVideo(fileOf(1_310_000), 1100, () => {}, { ffmpeg: ff, overlapSec: 0 });
  assert.ok(parts.length > 1000, `só ${parts.length} partes`);
  for (const i of [0, 99, 100, 101, 999, 1000, 1001, parts.length - 1]) {
    assert.equal(await startOf(parts[i].blob), parts[i].start, `parte ${i + 1}`);
  }
});
