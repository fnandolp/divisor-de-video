import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLimit, parsePackets, planParts, partName, buildSegmentArgs, buildConcatArgs,
  parseOverlap, formatTime, boundariesOf, layerParts,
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

const P = (start, end) => ({ start, end });
const near = (got, want) => {
  assert.equal(got.length, want.length, JSON.stringify(got));
  got.forEach((g, i) => {
    assert.ok(Math.abs(g.start - want[i].start) < 1e-9, `start ${i}: ${g.start}`);
    assert.ok(want[i].end === null ? g.end === null : Math.abs(g.end - want[i].end) < 1e-9, `end ${i}: ${g.end}`);
  });
};
const bytesIn = (ps, a, b) => { const t0 = Math.min(...ps.map(p => p.time)); return ps.filter(p => p.time - t0 >= a - 1e-9 && (b === null || p.time - t0 < b - 1e-9)).reduce((s, p) => s + p.size, 0); };

test('planParts sem recuo corta no último quadro-chave que cabe', () => {
  near(planParts(synthetic(), 10_000, 0), [P(0, 2), P(2, 4), P(4, 6), P(6, 8), P(8, null)]);
});

test('planParts com recuo de 1 s recomeça 1 s antes', () => {
  near(planParts(synthetic(), 10_000, 1),
    [P(0, 2), P(1, 3), P(2, 4), P(3, 5), P(4, 6), P(5, 7), P(6, 8), P(7, 9), P(8, null)]);
});

test('planParts reduz o recuo quando ele não cabe no limite', () => {
  near(planParts(synthetic(), 4400, 5), Array.from({ length: 10 }, (_, i) => P(i, i === 9 ? null : i + 1)));
});

test('planParts lança LimitTooSmallError se um intervalo entre quadros-chave não cabe', () => {
  assert.throws(() => planParts(synthetic(), 4399, 0), LimitTooSmallError);
});

test('planParts: invariantes de cobertura, tamanho e recuo', () => {
  const ps = synthetic();
  for (const overlap of [0, 0.5, 1, 2, 3, 7]) {
    for (const target of [4400, 9000, 13_200, 20_000]) {
      const parts = planParts(ps, target, overlap);
      const tag = `recuo ${overlap}, alvo ${target}`;
      assert.equal(parts[0].start, 0, tag);
      assert.equal(parts.at(-1).end, null, tag);
      parts.forEach((p, i) => {
        assert.ok(bytesIn(ps, p.start, p.end) <= target, `${tag}: parte ${i} grande demais`);
        if (i === 0) return;
        const prev = parts[i - 1];
        assert.ok(p.start <= prev.end + 1e-9, `${tag}: buraco antes da parte ${i}`);
        if (p.end !== null) assert.ok(p.end > prev.end, `${tag}: fim não avança na parte ${i}`);
        const prevPrevEnd = i >= 2 ? parts[i - 2].end : 0;
        assert.ok(p.start >= prevPrevEnd - 1e-9, `${tag}: parte ${i} sobrepõe a parte ${i - 2}`);
        if (Number.isInteger(overlap) && overlap >= 1 && prev.end - overlap >= prevPrevEnd && prev.end - prev.start > overlap && (overlap + 1) * 4400 <= target) {
          assert.ok(p.start <= prev.end - overlap + 1e-9, `${tag}: recuo não respeitado na parte ${i}`);
        }
      });
    }
  }
});

test('planParts devolve tempos relativos ao primeiro pacote', () => {
  near(planParts(synthetic(1.4), 10_000, 1), planParts(synthetic(), 10_000, 1));
});

test('planParts só com áudio usa qualquer pacote como ponto de corte', () => {
  const ps = [];
  for (let i = 0; i < 100; i++) ps.push({ stream: 0, time: i / 10, size: 50, key: true });
  near(planParts(ps, 1000, 0), [P(0, 2), P(2, 4), P(4, 6), P(6, 8), P(8, null)]);
});

test('planParts sem necessidade de corte devolve uma parte só', () => {
  near(planParts(synthetic(), 44_000, 5), [P(0, null)]);
});

test('parseOverlap aceita 0 a 60 s com vírgula', () => {
  assert.equal(parseOverlap('5'), 5);
  assert.equal(parseOverlap('2,5'), 2.5);
  assert.equal(parseOverlap('0'), 0);
  assert.equal(parseOverlap(60), 60);
  for (const bad of ['61', '-1', 'abc', '']) assert.throws(() => parseOverlap(bad), /de 0 a 60/, bad);
});

test('formatTime mostra mm:ss ou h:mm:ss', () => {
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(295), '04:55');
  assert.equal(formatTime(59.97), '01:00');
  assert.equal(formatTime(3725), '1:02:05');
});

test('boundariesOf junta inícios e fins, sem repetir', () => {
  assert.deepEqual(boundariesOf([P(0, 2), P(1, 3), P(2, null)]), [1, 2, 3]);
});

test('partName numera com zeros à esquerda e mantém a extensão', () => {
  assert.equal(partName('Minha Festa.mp4', 3, 12), 'Minha Festa_parte03.mp4');
  assert.equal(partName('a.b.mkv', 7, 120), 'a.b_parte007.mkv');
  assert.equal(partName('video', 1, 2), 'video_parte01');
});

test('buildSegmentArgs corta em pedaços com faststart só em mp4/mov', () => {
  const mp4 = buildSegmentArgs('/in/x.mp4', 'mp4', [2, 4]);
  assert.ok(mp4.includes('1.999,3.999'));
  assert.ok(mp4.includes('movflags=+faststart'));
  assert.deepEqual(mp4.slice(0, 2), ['-i', '/in/x.mp4']);
  assert.ok(mp4.includes('copy') && mp4.includes('segment'));
  assert.equal(mp4.at(-1), '/out/c_%05d.mp4');
  assert.ok(!buildSegmentArgs('/in/x.mkv', 'mkv', [2]).includes('movflags=+faststart'));
});

test('buildConcatArgs junta pedaços sem reprocessar', () => {
  assert.deepEqual(buildConcatArgs('/l.txt', 'mkv', '/p.mkv'),
    ['-f', 'concat', '-safe', '0', '-i', '/l.txt', '-map', '0', '-c', 'copy', '/p.mkv']);
  const mp4 = buildConcatArgs('/l.txt', 'mp4', '/p.mp4');
  assert.deepEqual(mp4.slice(-3), ['-movflags', '+faststart', '/p.mp4']);
});

test('constantes da spec', () => {
  assert.deepEqual(SAFETY_FACTORS, [0.97, 0.92, 0.86, 0.80, 0.72]);
  assert.equal(MAX_INPUT_BYTES, 2_000_000_000);
});

test('planParts aguenta vídeos longos (500 mil pacotes) com recuo', () => {
  const ps = [];
  for (let i = 0; i < 500_000; i++) ps.push({ stream: 0, time: i / 100, size: 10, key: i % 100 === 0 });
  const parts = planParts(ps, 100_000, 5); // 100 s por parte, recomeça 5 s antes
  assert.equal(parts[0].end, 100);
  assert.equal(parts[1].start, 95);
  assert.equal(parts.at(-1).end, null);
});

test('parseLimit entende ponto como separador de milhar (pt-BR)', () => {
  assert.equal(parseLimit('2.000', 'MB'), 2_000_000_000);
  assert.equal(parseLimit('1.500,5', 'MB'), 1_500_500_000);
  assert.equal(parseLimit('2.5', 'MB'), 2_500_000);
  assert.equal(parseLimit('10.25', 'MB'), 10_250_000);
});

test('planParts: recuo grande não multiplica o número de partes', () => {
  const ps = [];
  for (let s = 0; s < 600; s++) {
    ps.push({ stream: 0, time: s, size: 1000, key: true });
    for (let f = 1; f < 10; f++) ps.push({ stream: 0, time: s + f / 10, size: 100, key: false });
  }
  const target = 4 * 1900; // 4 s por parte
  const contiguous = planParts(ps, target, 0).length;
  for (const overlap of [3, 5, 60]) {
    const n = planParts(ps, target, overlap).length;
    assert.ok(n <= 2 * contiguous + 1, `recuo ${overlap}: ${n} partes contra ${contiguous} sem recuo`);
  }
});

test('layerParts separa as partes em camadas sem sobreposição', () => {
  assert.deepEqual(layerParts([P(0, 2), P(2, 4), P(4, null)]), [[0, 1, 2]]);
  assert.deepEqual(layerParts([P(0, 2), P(1, 3), P(2, 4), P(3, null)]), [[0, 2], [1, 3]]);
  const parts = planParts(synthetic(), 9000, 1);
  const layers = layerParts(parts);
  assert.ok(layers.length <= 2);
  assert.deepEqual(layers.flat().sort((a, b) => a - b), parts.map((_, i) => i));
  for (const layer of layers) layer.slice(1).forEach((pi, j) => assert.ok(parts[pi].start >= parts[layer[j]].end - 1e-9));
});
