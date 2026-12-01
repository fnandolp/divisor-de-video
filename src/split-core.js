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
 * Escolhe tempos de corte (segundos, relativos ao primeiro pacote) em quadros-chave,
 * de modo que cada trecho some no máximo `targetBytes`.
 */
export function planCuts(packets, targetBytes) {
  if (packets.length === 0) return [];
  const t0 = packets.reduce((m, p) => Math.min(m, p.time), Infinity);
  const sorted = packets.map(p => ({ ...p, time: p.time - t0 })).sort((a, b) => a.time - b.time);
  const times = sorted.map(p => p.time);
  const prefix = [0];
  for (const p of sorted) prefix.push(prefix.at(-1) + p.size);
  const before = (t) => { // bytes de pacotes com time < t
    let lo = 0, hi = times.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < t) lo = mid + 1; else hi = mid; }
    return prefix[lo];
  };

  const videoStream = sorted.find(p => !p.key)?.stream;
  const candidates = [...new Set(sorted
    .filter(p => (videoStream === undefined || p.stream === videoStream) && p.key && p.time > 0)
    .map(p => p.time))];

  const total = prefix.at(-1);
  const cuts = [];
  let start = 0;
  let i = 0;
  while (total - before(start) > targetBytes) {
    const base = before(start);
    let best = null;
    while (i < candidates.length && candidates[i] <= start) i++;
    for (let j = i; j < candidates.length; j++) {
      if (before(candidates[j]) - base <= targetBytes) best = j; else break;
    }
    if (best === null) throw new LimitTooSmallError();
    start = candidates[best];
    cuts.push(start);
    i = best + 1;
  }
  return cuts;
}

/** "Minha Festa.mp4", 3, 12 → "Minha Festa_parte03.mp4" */
export function partName(original, index, total) {
  const dot = original.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [original.slice(0, dot), original.slice(dot)] : [original, ''];
  const width = Math.max(2, String(total).length);
  return `${base}_parte${String(index).padStart(width, '0')}${ext}`;
}

/** Argumentos do ffmpeg para cortar tudo numa passada, sem reprocessar. */
export function buildSplitArgs(inputPath, ext, cuts) {
  const mp4Opts = /^(mp4|m4v|mov)$/i.test(ext) ? ['-segment_format_options', 'movflags=+faststart'] : [];
  return [
    '-i', inputPath, '-map', '0', '-dn', '-c', 'copy',
    '-f', 'segment', '-segment_times', cuts.map(t => (t - 0.001).toFixed(3)).join(','),
    '-reset_timestamps', '1', ...mp4Opts, `/out/part_%03d.${ext}`,
  ];
}
