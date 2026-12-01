// Motor: divide um arquivo de vídeo em partes ≤ limite usando FFmpeg (WebAssembly), sem reprocessar.
// O vídeo é cortado uma vez em pedaços (em todos os inícios e fins de parte); cada parte é
// montada juntando os seus pedaços, o que permite partes sobrepostas.
import { loadFFmpeg } from './ffmpeg-loader.js';
import {
  parsePackets, planParts, boundariesOf, buildSegmentArgs, buildConcatArgs, partName,
  SAFETY_FACTORS, MAX_INPUT_BYTES, LimitTooSmallError,
} from './split-core.js';

export class AlreadyUnderLimitError extends Error {
  constructor() {
    super('O vídeo já está abaixo do limite; não é preciso dividir.');
    this.name = 'AlreadyUnderLimitError';
  }
}

const READ_ERROR = 'Não foi possível ler este vídeo. Formato não suportado ou arquivo corrompido.';

async function clearOut(ffmpeg) {
  try {
    for (const e of await ffmpeg.listDir('/out')) if (!e.isDir) await ffmpeg.deleteFile('/out/' + e.name);
    await ffmpeg.deleteDir('/out');
  } catch { /* não existia */ }
}

/**
 * @param {File} file
 * @param {number} limitBytes
 * @param {(p: {stage: string, ratio?: number, attempt?: number, part?: number, total?: number}) => void} onProgress
 * @param {{overlapSec?: number, ffmpeg?: object}} [options] segundos a repetir do fim da parte anterior;
 *   instância do FFmpeg já carregada (usada nos testes)
 * @returns {Promise<Array<{name: string, size: number, blob: Blob, start: number, end: number}>>}
 */
export async function splitVideo(file, limitBytes, onProgress = () => {}, { overlapSec = 0, ffmpeg: injected } = {}) {
  if (file.size > MAX_INPUT_BYTES) throw new Error('Vídeo maior que 2 GB: grande demais para processar no navegador.');
  if (file.size <= limitBytes) throw new AlreadyUnderLimitError();
  const dot = file.name.lastIndexOf('.');
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  if (!ext) throw new Error('O arquivo precisa ter extensão (por exemplo .mp4 ou .mkv).');

  onProgress({ stage: 'carregando' });
  const logs = [];
  const ffmpeg = injected ?? await loadFFmpeg((m) => { logs.push(m); if (logs.length > 50) logs.shift(); });
  const input = '/in/' + file.name;
  const onFF = ({ progress }) => onProgress({ stage: 'cortando', ratio: Math.min(1, Math.max(0, progress)) });
  const fail = () => { console.warn(logs.join('\n')); return new Error(READ_ERROR); };

  await ffmpeg.createDir('/in').catch(() => {});
  await ffmpeg.mount('WORKERFS', { files: [file] }, '/in');
  ffmpeg.on('progress', onFF);
  try {
    onProgress({ stage: 'analisando' });
    // O ffprobe do ffmpeg.wasm devolve -1 mesmo quando dá certo: vale a saída, não o código.
    await ffmpeg.ffprobe(['-v', 'error', '-show_entries', 'packet=stream_index,pts_time,dts_time,size,flags',
      '-of', 'csv=p=0', input, '-o', '/probe.csv']);
    let csv = '';
    try { csv = new TextDecoder().decode(await ffmpeg.readFile('/probe.csv')); await ffmpeg.deleteFile('/probe.csv'); } catch { /* sem saída */ }
    const packets = parsePackets(csv);
    if (packets.length === 0) throw fail();
    // Parte do arquivo é estrutura do container (muito em TS): o orçamento considera só a fração de dados.
    const payload = packets.reduce((sum, p) => sum + p.size, 0);
    const dataShare = Math.min(1, payload / file.size);
    let t0 = Infinity, tMax = -Infinity;
    for (const p of packets) { t0 = Math.min(t0, p.time); tMax = Math.max(tMax, p.time); }
    const lastTime = tMax - t0;

    for (let attempt = 0; attempt < SAFETY_FACTORS.length; attempt++) {
      const plan = planParts(packets, Math.floor(limitBytes * SAFETY_FACTORS[attempt] * dataShare), overlapSec);
      if (plan.length === 1) continue; // cabe "em teoria", mas o arquivo é maior: aperta a margem
      const bounds = boundariesOf(plan);
      onProgress({ stage: 'cortando', ratio: 0, attempt: attempt + 1 });
      await clearOut(ffmpeg);
      await ffmpeg.createDir('/out');
      if (await ffmpeg.exec(buildSegmentArgs(input, ext, bounds)) !== 0) throw fail();

      const chunks = (await ffmpeg.listDir('/out')).filter(e => !e.isDir && e.name.startsWith('c_'))
        .map(e => '/out/' + e.name).sort();
      if (chunks.length !== bounds.length + 1) throw fail();
      const edges = [0, ...bounds];
      const indexOf = (t) => edges.findIndex(e => Math.abs(e - t) < 1e-6);
      const ranges = plan.map(p => [indexOf(p.start), p.end === null ? chunks.length : indexOf(p.end)]);
      const lastUse = chunks.map((_, k) => ranges.reduce((last, [from, to], i) => (k >= from && k < to ? i : last), -1));

      const parts = [];
      let tooBig = false;
      for (let i = 0; i < plan.length; i++) {
        onProgress({ stage: 'montando', part: i + 1, total: plan.length });
        const [from, to] = ranges[i];
        let data;
        if (to - from === 1) {
          data = await ffmpeg.readFile(chunks[from]);
        } else {
          const list = '/out/list.txt';
          const out = '/out/part.' + ext;
          await ffmpeg.writeFile(list, chunks.slice(from, to).map(c => `file '${c}'`).join('\n') + '\n');
          if (await ffmpeg.exec(buildConcatArgs(list, ext, out)) !== 0) throw fail();
          data = await ffmpeg.readFile(out);
          await ffmpeg.deleteFile(out);
          await ffmpeg.deleteFile(list);
        }
        for (let k = from; k < to; k++) if (lastUse[k] === i) await ffmpeg.deleteFile(chunks[k]);
        if (data.length > limitBytes) { tooBig = true; break; }
        parts.push({
          name: partName(file.name, i + 1, plan.length), size: data.length,
          blob: new Blob([data], { type: file.type || 'application/octet-stream' }),
          start: plan[i].start, end: plan[i].end ?? lastTime,
        });
      }
      onProgress({ stage: 'conferindo' });
      if (!tooBig) return parts;
    }
    throw new Error('Não foi possível manter todas as partes abaixo do limite.');
  } catch (e) {
    if (e instanceof LimitTooSmallError) throw new Error(e.message);
    throw e;
  } finally {
    ffmpeg.off('progress', onFF);
    await clearOut(ffmpeg);
    await ffmpeg.unmount('/in').catch(() => {});
  }
}
