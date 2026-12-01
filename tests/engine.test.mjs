// Testa o caminho de "parte acima do limite → refazer com margem maior" com um FFmpeg falso.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitVideo } from '../src/engine.js';

// 10 s de vídeo, quadro-chave a cada 1 s, 1000 B por segundo.
const CSV = Array.from({ length: 10 }, (_, s) => `0,${s}.000000,${s}.000000,1000,K__\n` +
  Array.from({ length: 9 }, (_, f) => `0,${s}.${f + 1}00000,N/A,0,___\n`).join('')).join('');

function fakeFFmpeg(partSizesPerAttempt) {
  const fs = new Map();
  let attempt = 0;
  return {
    execCalls: 0,
    on() {}, off() {},
    async createDir() {}, async deleteDir() {}, async mount() {}, async unmount() {},
    async ffprobe() { fs.set('/probe.csv', new TextEncoder().encode(CSV)); return -1; },
    async readFile(p) { if (!fs.has(p)) throw new Error('ENOENT'); return fs.get(p); },
    async deleteFile(p) { fs.delete(p); },
    async listDir(dir) { return [...fs.keys()].filter(k => k.startsWith(dir + '/')).map(k => ({ name: k.slice(dir.length + 1), isDir: false })); },
    async exec() {
      this.execCalls++;
      const sizes = partSizesPerAttempt[Math.min(attempt++, partSizesPerAttempt.length - 1)];
      sizes.forEach((n, i) => fs.set(`/out/part_${String(i).padStart(3, '0')}.mp4`, new Uint8Array(n)));
      return 0;
    },
  };
}

const file = new File([new Uint8Array(10_500)], 'v.mp4', { type: 'video/mp4' });

test('parte acima do limite nunca é entregue: refaz e devolve só partes válidas', async () => {
  const ff = fakeFFmpeg([[4000, 5200, 1300], [4000, 4000, 2500]]);
  const attempts = [];
  const parts = await splitVideo(file, 5000, (p) => p.attempt && attempts.push(p.attempt), { ffmpeg: ff });
  assert.equal(ff.execCalls, 2);
  assert.deepEqual(attempts, [1, 2]);
  assert.deepEqual(parts.map(p => p.size), [4000, 4000, 2500]);
  assert.deepEqual(parts.map(p => p.name), ['v_parte01.mp4', 'v_parte02.mp4', 'v_parte03.mp4']);
});

test('se nenhuma tentativa cabe, falha com mensagem em português', async () => {
  const ff = fakeFFmpeg([[6000, 6000]]);
  await assert.rejects(splitVideo(file, 5000, () => {}, { ffmpeg: ff }), /Não foi possível manter todas as partes abaixo do limite/);
});
