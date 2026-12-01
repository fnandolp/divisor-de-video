// Testa o motor com um FFmpeg falso: nova tentativa quando passa do limite, montagem das
// partes sobrepostas a partir de pedaços e limpeza da memória.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitVideo } from '../src/engine.js';
import { planParts, parsePackets } from '../src/split-core.js';

// 10 s de vídeo, quadro-chave a cada 1 s, 1000 B por segundo (pacotes a cada 0,1 s).
const CSV = Array.from({ length: 10 }, (_, s) => `0,${s}.000000,${s}.000000,1000,K__\n` +
  Array.from({ length: 9 }, (_, f) => `0,${s}.${f + 1}00000,N/A,0,___\n`).join('')).join('');

/** chunkSizes(attempt, durations) → tamanho de cada pedaço gerado pelo segment. */
function fakeFFmpeg(chunkSizes) {
  const fs = new Map();
  let attempt = 0;
  const ff = {
    execCalls: 0, concatCalls: 0,
    on() {}, off() {},
    async createDir() {}, async deleteDir() {}, async mount() {}, async unmount() {},
    async ffprobe() { fs.set('/probe.csv', new TextEncoder().encode(CSV)); return -1; },
    async writeFile(p, data) { fs.set(p, typeof data === 'string' ? new TextEncoder().encode(data) : data); },
    async readFile(p) { if (!fs.has(p)) throw new Error(`leitura de arquivo inexistente: ${p}`); return fs.get(p); },
    async deleteFile(p) { if (!fs.delete(p)) throw new Error(`apagando inexistente: ${p}`); },
    async listDir(dir) {
      return [{ name: '.', isDir: true }, { name: '..', isDir: true },
        ...[...fs.keys()].filter(k => k.startsWith(dir + '/')).map(k => ({ name: k.slice(dir.length + 1), isDir: false }))];
    },
    files: () => [...fs.keys()],
    async exec(args) {
      ff.execCalls++;
      if (args.includes('segment')) {
        const times = args[args.indexOf('-segment_times') + 1].split(',').map(Number);
        const edges = [0, ...times.map(t => t + 0.001), 10];
        const durations = edges.slice(1).map((e, i) => e - edges[i]);
        const sizes = chunkSizes(++attempt, durations);
        const ext = args.at(-1).split('.').pop();
        sizes.forEach((n, i) => fs.set(`/out/c_${String(i).padStart(3, '0')}.${ext}`, new Uint8Array(n)));
        return 0;
      }
      if (args.includes('concat')) {
        ff.concatCalls++;
        const list = new TextDecoder().decode(fs.get(args[args.indexOf('-i') + 1]));
        let total = 0;
        for (const m of list.matchAll(/file '([^']+)'/g)) {
          if (!fs.has(m[1])) throw new Error(`pedaço apagado antes de usar: ${m[1]}`);
          total += fs.get(m[1]).length;
        }
        fs.set(args.at(-1), new Uint8Array(total));
        return 0;
      }
      return 1;
    },
  };
  return ff;
}

const file = new File([new Uint8Array(10_500)], 'v.mp4', { type: 'video/mp4' });
const proportional = (_, durations) => durations.map(d => Math.round(d * 1000));

test('parte acima do limite nunca é entregue: refaz e devolve só partes válidas', async () => {
  const ff = fakeFFmpeg((attempt) => attempt === 1 ? [4000, 5200, 1300] : [4000, 4000, 2500]);
  const attempts = [];
  const parts = await splitVideo(file, 5000, (p) => p.attempt && attempts.push(p.attempt), { ffmpeg: ff, overlapSec: 0 });
  assert.equal(ff.execCalls, 2);
  assert.deepEqual(attempts, [1, 2]);
  assert.deepEqual(parts.map(p => p.size), [4000, 4000, 2500]);
  assert.deepEqual(parts.map(p => p.name), ['v_parte01.mp4', 'v_parte02.mp4', 'v_parte03.mp4']);
});

test('se nenhuma tentativa cabe, falha com mensagem em português', async () => {
  const ff = fakeFFmpeg((_, durations) => durations.map(() => 6000));
  await assert.rejects(splitVideo(file, 5000, () => {}, { ffmpeg: ff, overlapSec: 0 }), /Não foi possível manter todas as partes abaixo do limite/);
});

test('com recuo, monta cada parte a partir dos pedaços e informa o trecho', async () => {
  const ff = fakeFFmpeg(proportional);
  const parts = await splitVideo(file, 5000, () => {}, { ffmpeg: ff, overlapSec: 1 });
  const plan = planParts(parsePackets(CSV), Math.floor(5000 * 0.97 * (10_000 / 10_500)), 1);
  assert.deepEqual(parts.map(p => p.start), plan.map(p => p.start));
  assert.deepEqual(parts.slice(0, -1).map(p => p.end), plan.slice(0, -1).map(p => p.end));
  assert.ok(Math.abs(parts.at(-1).end - 9.9) < 1e-9);
  assert.ok(plan.length >= 3 && plan[1].start < plan[0].end, 'o plano de teste precisa ter sobreposição');
  parts.forEach((p, i) => assert.equal(p.size, Math.round(((plan[i].end ?? 10) - plan[i].start) * 1000), `parte ${i + 1}`));
  assert.ok(ff.concatCalls >= 1);
  assert.deepEqual(ff.files().filter(f => f.startsWith('/out/')), [], 'sobrou arquivo em /out');
});

test('sem recuo, partes de um pedaço só são entregues sem juntar nada', async () => {
  const ff = fakeFFmpeg(proportional);
  const parts = await splitVideo(file, 5000, () => {}, { ffmpeg: ff, overlapSec: 0 });
  assert.equal(ff.concatCalls, 0);
  parts.slice(1).forEach((p, i) => assert.equal(p.start, parts[i].end));
});
