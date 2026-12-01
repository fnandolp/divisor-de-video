import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLimit, parsePackets, planCuts, partName, buildSplitArgs,
  LimitTooSmallError, SAFETY_FACTORS, MAX_INPUT_BYTES,
} from '../src/split-core.js';

test('parseLimit converte MB/GB decimais em bytes', () => {
  assert.equal(parseLimit('25', 'MB'), 25_000_000);
  assert.equal(parseLimit('9,5', 'MB'), 9_500_000);
  assert.equal(parseLimit(2, 'GB'), 2_000_000_000);
});

test('parseLimit rejeita zero e texto', () => {
  assert.throws(() => parseLimit('0', 'MB'), /tamanho máximo válido/);
  assert.throws(() => parseLimit('abc', 'MB'), /tamanho máximo válido/);
  assert.throws(() => parseLimit('', 'MB'), /tamanho máximo válido/);
});

test('parsePackets lê o CSV do ffprobe, com dts quando pts é N/A', () => {
  const ps = parsePackets('0,0.000000,0.000000,1000,K__\n1,0.010000,0.010000,200,K__\n0,0.033000,N/A,500,___\n0,N/A,0.066000,300,___\n');
  assert.equal(ps.length, 4);
  assert.deepEqual(ps[3], { stream: 0, time: 0.066, size: 300, key: false });
  assert.deepEqual(ps.map(p => p.key), [true, true, false, false]);
});

test('parsePackets ignora linhas sem tempo e linhas vazias', () => {
  const ps = parsePackets('0,N/A,N/A,100,K__\n\n0,1.0,1.0,50,K_\r\n');
  assert.deepEqual(ps, [{ stream: 0, time: 1, size: 50, key: true }]);
});

// Vídeo sintético: 10 s; stream 0 = quadro-chave a cada 1 s (1000 B) + 29 não-chave (100 B);
// stream 1 = áudio todo-chave, 50 B a cada 0,1 s. Cada segundo = 4400 B.
function synthetic(offset = 0) {
  const ps = [];
  for (let s = 0; s < 10; s++) {
    for (let f = 0; f < 30; f++) ps.push({ stream: 0, time: offset + s + f / 30, size: f === 0 ? 1000 : 100, key: f === 0 });
    for (let a = 0; a < 10; a++) ps.push({ stream: 1, time: offset + s + a / 10, size: 50, key: true });
  }
  return ps;
}

test('planCuts corta no último quadro-chave que cabe', () => {
  assert.deepEqual(planCuts(synthetic(), 10_000), [2, 4, 6, 8]);
});

test('planCuts com alvo exato de 1 s corta a cada segundo', () => {
  assert.deepEqual(planCuts(synthetic(), 4400), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('planCuts lança LimitTooSmallError se um intervalo entre quadros-chave não cabe', () => {
  assert.throws(() => planCuts(synthetic(), 4399), LimitTooSmallError);
});

test('planCuts devolve tempos relativos ao primeiro pacote', () => {
  const cuts = planCuts(synthetic(1.4), 10_000);
  assert.equal(cuts.length, 4);
  cuts.forEach((c, i) => assert.ok(Math.abs(c - [2, 4, 6, 8][i]) < 1e-9, `corte ${c}`));
});

test('planCuts só com áudio usa qualquer pacote como ponto de corte', () => {
  const ps = [];
  for (let i = 0; i < 100; i++) ps.push({ stream: 0, time: i / 10, size: 50, key: true });
  const cuts = planCuts(ps, 1000);
  assert.equal(cuts.length, 4);
  cuts.forEach((c, i) => assert.ok(Math.abs(c - [2, 4, 6, 8][i]) < 1e-9));
});

test('planCuts sem necessidade de corte devolve lista vazia', () => {
  assert.deepEqual(planCuts(synthetic(), 44_000), []);
});

test('partName numera com zeros à esquerda e mantém a extensão', () => {
  assert.equal(partName('Minha Festa.mp4', 3, 12), 'Minha Festa_parte03.mp4');
  assert.equal(partName('a.b.mkv', 7, 120), 'a.b_parte007.mkv');
  assert.equal(partName('video', 1, 2), 'video_parte01');
});

test('buildSplitArgs usa segment + copy e faststart só em mp4/mov', () => {
  const mp4 = buildSplitArgs('/in/x.mp4', 'mp4', [2, 4]);
  assert.ok(mp4.includes('1.999,3.999'));
  assert.ok(mp4.includes('movflags=+faststart'));
  assert.deepEqual(mp4.slice(0, 2), ['-i', '/in/x.mp4']);
  assert.ok(mp4.includes('copy') && mp4.includes('segment'));
  assert.equal(mp4.at(-1), '/out/part_%03d.mp4');
  const mkv = buildSplitArgs('/in/x.mkv', 'mkv', [2]);
  assert.ok(!mkv.includes('movflags=+faststart'));
  assert.equal(mkv.at(-1), '/out/part_%03d.mkv');
});

test('constantes da spec', () => {
  assert.deepEqual(SAFETY_FACTORS, [0.97, 0.92, 0.86, 0.80, 0.72]);
  assert.equal(MAX_INPUT_BYTES, 2_000_000_000);
});

test('planCuts aguenta vídeos longos (500 mil pacotes)', () => {
  const ps = [];
  for (let i = 0; i < 500_000; i++) ps.push({ stream: 0, time: i / 100, size: 10, key: i % 100 === 0 });
  const cuts = planCuts(ps, 100_000); // 10 000 pacotes = 100 s por parte
  assert.equal(cuts.length, 49);
  assert.equal(cuts[0], 100);
});

test('parseLimit entende ponto como separador de milhar (pt-BR)', () => {
  assert.equal(parseLimit('2.000', 'MB'), 2_000_000_000);
  assert.equal(parseLimit('1.500,5', 'MB'), 1_500_500_000);
  assert.equal(parseLimit('2.5', 'MB'), 2_500_000);
  assert.equal(parseLimit('10.25', 'MB'), 10_250_000);
});
