// Motor: divide um arquivo de vídeo em partes ≤ limite usando FFmpeg (WebAssembly), sem reprocessar.
// As partes ficam em "camadas" sem sobreposição interna (1 camada sem recuo, 2 com recuo); cada
// camada sai de uma única passada de corte (muxer segment) cujos pedaços já são as partes.
import { acquireFFmpeg, discardFFmpeg } from './ffmpeg-loader.js';
import {
  parsePackets, planParts, layerParts, boundariesOf, buildSegmentArgs, partName,
  SAFETY_FACTORS, MAX_INPUT_BYTES, LimitTooSmallError,
} from './split-core.js';

export class AlreadyUnderLimitError extends Error {
  constructor() {
    super('O vídeo já está abaixo do limite; não é preciso dividir.');
    this.name = 'AlreadyUnderLimitError';
  }
}

/** Erro com mensagem pronta para mostrar ao usuário. */
class SplitError extends Error {}

const READ_ERROR = 'Não foi possível ler este vídeo. Formato não suportado ou arquivo corrompido.';
const UNEXPECTED = 'O processamento falhou de forma inesperada. Tente de novo; se repetir, recarregue a página.';

async function clearOut(ffmpeg) {
  try {
    for (const e of await ffmpeg.listDir('/out')) if (!e.isDir) await ffmpeg.deleteFile('/out/' + e.name);
    await ffmpeg.deleteDir('/out');
  } catch { /* não existia */ }
}

const chunkNumber = (name) => Number(name.match(/^c_(\d+)\./)?.[1] ?? NaN);

/**
 * @param {File} file
 * @param {number} limitBytes
 * @param {(p: {stage: string, ratio?: number, attempt?: number, pass?: number, passes?: number}) => void} onProgress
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
  let ffmpeg;
  try {
    ffmpeg = injected ?? await acquireFFmpeg();
  } catch {
    throw new Error('Não foi possível carregar a ferramenta de corte. Verifique a conexão com a internet e recarregue a página.');
  }
  const logs = [];
  const onLog = ({ message }) => { logs.push(message); if (logs.length > 50) logs.shift(); };
  const input = '/in/' + file.name;
  let progressInfo = {};
  const onFF = ({ progress }) => onProgress({ stage: 'cortando', ratio: Math.min(1, Math.max(0, progress)), ...progressInfo });
  const fail = () => { console.warn(logs.join('\n')); return new SplitError(READ_ERROR); };

  ffmpeg.on('log', onLog);
  ffmpeg.on('progress', onFF);
  try {
    await ffmpeg.createDir('/in').catch(() => {});
    await ffmpeg.mount('WORKERFS', { files: [file] }, '/in');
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
      const layers = layerParts(plan);
      const parts = new Array(plan.length);
      let tooBig = false;

      for (let l = 0; l < layers.length && !tooBig; l++) {
        const bounds = boundariesOf(layers[l].map(i => plan[i]));
        progressInfo = { attempt: attempt + 1, pass: l + 1, passes: layers.length };
        onProgress({ stage: 'cortando', ratio: 0, ...progressInfo });
        await clearOut(ffmpeg);
        await ffmpeg.createDir('/out');
        if (await ffmpeg.exec(buildSegmentArgs(input, ext, bounds)) !== 0) throw fail();

        const chunks = (await ffmpeg.listDir('/out')).filter(e => !e.isDir && Number.isInteger(chunkNumber(e.name)))
          .sort((a, b) => chunkNumber(a.name) - chunkNumber(b.name)).map(e => '/out/' + e.name);
        if (chunks.length !== bounds.length + 1) throw fail();
        const edges = [0, ...bounds];
        for (const i of layers[l]) {
          const k = edges.findIndex(e => Math.abs(e - plan[i].start) < 1e-6);
          const data = await ffmpeg.readFile(chunks[k]);
          await ffmpeg.deleteFile(chunks[k]);
          if (data.length > limitBytes) { tooBig = true; break; }
          parts[i] = {
            name: partName(file.name, i + 1, plan.length), size: data.length,
            blob: new Blob([data], { type: file.type || 'application/octet-stream' }),
            start: plan[i].start, end: plan[i].end ?? lastTime,
          };
        }
        await clearOut(ffmpeg);
      }
      onProgress({ stage: 'conferindo' });
      if (!tooBig) return parts;
    }
    throw new SplitError('Não foi possível manter todas as partes abaixo do limite.');
  } catch (e) {
    if (e instanceof LimitTooSmallError) throw new SplitError(e.message);
    if (e instanceof SplitError) throw e;
    console.warn(e, logs.join('\n'));
    if (!injected) discardFFmpeg(); // a instância pode ter quebrado: a próxima divisão usa uma nova
    throw new SplitError(UNEXPECTED);
  } finally {
    ffmpeg.off('log', onLog);
    ffmpeg.off('progress', onFF);
    await clearOut(ffmpeg).catch(() => {});
    await ffmpeg.unmount('/in').catch(() => {});
  }
}
