// Funções puras: cálculo dos limites, dos pontos de corte e dos nomes das partes.

export const SAFETY_FACTORS = [0.97, 0.92, 0.86, 0.80, 0.72];
export const MAX_INPUT_BYTES = 2_000_000_000;
const UNITS = { MB: 1_000_000, GB: 1_000_000_000 };

export class LimitTooSmallError extends Error {
  constructor() {
    super('Limite pequeno demais para este vídeo: um único trecho entre quadros-chave já passa do limite.');
    this.name = 'LimitTooSmallError';
  }
}

/** Converte o valor digitado (aceita vírgula decimal) em bytes. */
export function parseLimit(value, unit) {
  // pt-BR: vírgula é decimal e ponto é milhar ("2.000" = 2000; "1.500,5" = 1500,5). "2.5" continua 2,5.
  let text = String(value).trim();
  if (text.includes(',')) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
  const n = Number(text);
  const mult = UNITS[unit];
  if (!mult || String(value).trim() === '' || !Number.isFinite(n) || n <= 0) {
    throw new Error('Informe um tamanho máximo válido.');
  }
  return Math.floor(n * mult);
}

/** Lê a saída CSV do ffprobe: stream_index,pts_time,dts_time,size,flags. */
export function parsePackets(csv) {
  const out = [];
  for (const raw of csv.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const [stream, pts, dts, size, flags = ''] = line.split(',');
    const t = Number.parseFloat(pts !== 'N/A' ? pts : dts);
    if (!Number.isFinite(t)) continue;
    out.push({ stream: Number(stream), time: t, size: Number(size) || 0, key: flags.includes('K') });
  }
  return out;
}

/**
 * Planeja as partes: cada uma com início e fim em quadros-chave (segundos relativos ao primeiro
 * pacote; `end: null` = até o fim) e no máximo `targetBytes`. A partir da segunda, cada parte
 * recomeça no último quadro-chave ≤ (fim da anterior − overlapSec); se o recuo não couber,
 * ele é reduzido até caber. Uma parte nunca começa antes do fim da penúltima.
 */
export function planParts(packets, targetBytes, overlapSec) {
  if (packets.length === 0) return [{ start: 0, end: null }];
  const t0 = packets.reduce((m, p) => Math.min(m, p.time), Infinity);
  const sorted = packets.map(p => ({ ...p, time: p.time - t0 })).sort((a, b) => a.time - b.time);
  const times = sorted.map(p => p.time);
  const prefix = [0];
  for (const p of sorted) prefix.push(prefix.at(-1) + p.size);
  const firstAtOrAfter = (arr, t) => { // primeiro índice com arr[i] >= t
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < t) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const before = (t) => prefix[firstAtOrAfter(times, t)]; // bytes de pacotes com time < t
  const total = prefix.at(-1);

  const videoStream = sorted.find(p => !p.key)?.stream;
  const candidates = [...new Set(sorted
    .filter(p => (videoStream === undefined || p.stream === videoStream) && p.key && p.time > 0)
    .map(p => p.time))];
  const EPS = 1e-6;
  const fitsToEnd = (s) => total - before(s) <= targetBytes;
  // Fim mais distante (> minEnd) para uma parte que começa em s; null se nenhum cabe.
  const furthestEnd = (s, minEnd) => {
    const base = before(s);
    let best = null;
    for (let i = firstAtOrAfter(candidates, Math.max(s, minEnd) + EPS); i < candidates.length; i++) {
      if (before(candidates[i]) - base <= targetBytes) best = candidates[i]; else break;
    }
    return best;
  };

  const parts = [];
  let start = 0;
  let prevEnd = 0;
  for (;;) {
    if (fitsToEnd(start)) { parts.push({ start, end: null }); return parts; }
    const end = furthestEnd(start, prevEnd);
    if (end === null) throw new LimitTooSmallError();
    parts.push({ start, end });
    // A próxima parte não pode começar antes do fim da penúltima: assim cada parte só se sobrepõe
    // às vizinhas (as partes cabem em 2 passadas de corte) e o número de partes no máximo dobra.
    const lo = firstAtOrAfter(candidates, Math.max(start + EPS, prevEnd - EPS));
    let si = firstAtOrAfter(candidates, end - overlapSec + EPS) - 1; // último ≤ end − recuo
    if (si < lo) si = lo;
    while (candidates[si] < end - EPS && !fitsToEnd(candidates[si]) && furthestEnd(candidates[si], end) === null) si++;
    prevEnd = end;
    start = candidates[si];
  }
}

/**
 * Separa as partes em camadas (índices) onde nenhuma se sobrepõe a outra da mesma camada:
 * cada camada sai de uma única passada de corte. Sem recuo, 1 camada; com recuo, 2.
 */
export function layerParts(parts) {
  const layers = [];
  parts.forEach((p, i) => {
    const layer = layers.find(l => { const last = parts[l.at(-1)]; return last.end !== null && last.end <= p.start + 1e-6; });
    if (layer) layer.push(i); else layers.push([i]);
  });
  return layers;
}

/** Conjunto ordenado de pontos onde o vídeo precisa ser cortado em pedaços. */
export function boundariesOf(parts) {
  const set = new Set();
  for (const p of parts) {
    if (p.start > 0) set.add(p.start);
    if (p.end !== null) set.add(p.end);
  }
  return [...set].sort((a, b) => a - b);
}

/** Segundos a repetir do fim da parte anterior (0 a 60, aceita vírgula). */
export function parseOverlap(value) {
  const text = String(value).trim().replace(',', '.');
  const n = Number(text);
  if (text === '' || !Number.isFinite(n) || n < 0 || n > 60) throw new Error('Informe quantos segundos repetir, de 0 a 60.');
  return n;
}

/** 295 → "04:55"; 3725 → "1:02:05" */
export function formatTime(sec) {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** "Minha Festa.mp4", 3, 12 → "Minha Festa_parte03.mp4" */
export function partName(original, index, total) {
  const dot = original.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [original.slice(0, dot), original.slice(dot)] : [original, ''];
  const width = Math.max(2, String(total).length);
  return `${base}_parte${String(index).padStart(width, '0')}${ext}`;
}

const isMp4Like = (ext) => /^(mp4|m4v|mov)$/i.test(ext);

/** Corta o vídeo em pedaços contíguos nas fronteiras dadas, numa passada, sem reprocessar. */
export function buildSegmentArgs(inputPath, ext, boundaries) {
  const mp4Opts = isMp4Like(ext) ? ['-segment_format_options', 'movflags=+faststart'] : [];
  return [
    '-i', inputPath, '-map', '0', '-dn', '-c', 'copy',
    '-f', 'segment', '-segment_times', boundaries.map(t => (t - 0.001).toFixed(3)).join(','),
    '-reset_timestamps', '1', ...mp4Opts, `/out/c_%05d.${ext}`,
  ];
}

/** Junta pedaços (listados em listPath) numa parte, sem reprocessar. */
export function buildConcatArgs(listPath, ext, outPath) {
  return ['-f', 'concat', '-safe', '0', '-i', listPath, '-map', '0', '-c', 'copy',
    ...(isMp4Like(ext) ? ['-movflags', '+faststart'] : []), outPath];
}
