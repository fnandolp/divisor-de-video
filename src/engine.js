// Motor: divide um arquivo de vídeo em partes ≤ limite usando FFmpeg (WebAssembly), sem reprocessar.
import { loadFFmpeg } from './ffmpeg-loader.js';
import {
  parsePackets, planCuts, buildSplitArgs, partName,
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
 * @param {(p: {stage: string, ratio?: number, attempt?: number}) => void} onProgress
 * @param {{ffmpeg?: object}} [options] instância do FFmpeg já carregada (usada nos testes)
 * @returns {Promise<Array<{name: string, size: number, blob: Blob}>>}
 */
export async function splitVideo(file, limitBytes, onProgress = () => {}, { ffmpeg: injected } = {}) {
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
    if (packets.length === 0) { console.warn(logs.join('\n')); throw new Error(READ_ERROR); }
    // Parte do arquivo é estrutura do container (muito em TS): o orçamento considera só a fração de dados.
    const payload = packets.reduce((sum, p) => sum + p.size, 0);
    const dataShare = Math.min(1, payload / file.size);

    for (let attempt = 0; attempt < SAFETY_FACTORS.length; attempt++) {
      const cuts = planCuts(packets, Math.floor(limitBytes * SAFETY_FACTORS[attempt] * dataShare));
      if (cuts.length === 0) continue; // cabe "em teoria", mas o arquivo é maior: aperta a margem
      onProgress({ stage: 'cortando', ratio: 0, attempt: attempt + 1 });
      await clearOut(ffmpeg);
      await ffmpeg.createDir('/out');
      const rc = await ffmpeg.exec(buildSplitArgs(input, ext, cuts));
      if (rc !== 0) { console.warn(logs.join('\n')); throw new Error(READ_ERROR); }

      onProgress({ stage: 'conferindo' });
      const names = (await ffmpeg.listDir('/out')).filter(e => !e.isDir).map(e => e.name).sort();
      const parts = [];
      let tooBig = false;
      for (let i = 0; i < names.length; i++) {
        const data = await ffmpeg.readFile('/out/' + names[i]);
        await ffmpeg.deleteFile('/out/' + names[i]);
        if (data.length > limitBytes) { tooBig = true; break; }
        parts.push({ name: partName(file.name, i + 1, names.length), size: data.length, blob: new Blob([data], { type: file.type || 'application/octet-stream' }) });
      }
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
