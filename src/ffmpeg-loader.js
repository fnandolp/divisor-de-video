import { FFmpeg } from '../vendor/ffmpeg/index.js';
import { toBlobURL } from '../vendor/util/index.js';

const CORE_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';
// O ffmpeg.wasm degrada depois de ~100 execuções numa mesma instância: recriamos a cada poucas divisões.
const MAX_SPLITS_PER_INSTANCE = 4;

let urls = null;
let current = null;
let splits = 0;

function coreURLs() {
  if (!urls) {
    urls = Promise.all([
      toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
      toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
    ]);
    urls.catch(() => { urls = null; });
  }
  return urls;
}

/** Carrega o FFmpeg (WebAssembly), baixando o núcleo só uma vez, e devolve a instância atual. */
export function loadFFmpeg() {
  if (!current) {
    current = (async () => {
      const ffmpeg = new FFmpeg();
      const [coreURL, wasmURL] = await coreURLs();
      await ffmpeg.load({ coreURL, wasmURL });
      return ffmpeg;
    })();
    current.catch(() => { current = null; });
  }
  return current;
}

/** Instância para uma nova divisão; troca por uma nova a cada MAX_SPLITS_PER_INSTANCE divisões. */
export function acquireFFmpeg() {
  if (splits >= MAX_SPLITS_PER_INSTANCE) discardFFmpeg();
  splits++;
  return loadFFmpeg();
}

/** Descarta a instância atual (por exemplo depois de uma falha inesperada). */
export function discardFFmpeg() {
  const old = current;
  current = null;
  splits = 0;
  old?.then((ff) => ff.terminate()).catch(() => {});
}
