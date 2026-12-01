// Interface: liga os controles da página ao motor de divisão.
import { splitVideo, AlreadyUnderLimitError } from './engine.js';
import { loadFFmpeg } from './ffmpeg-loader.js';
import { parseLimit, parseOverlap, formatTime } from './split-core.js';

const $ = (id) => document.getElementById(id);
const els = {
  file: $('file'), drop: $('drop'), fileinfo: $('fileinfo'), limit: $('limit'), unit: $('unit'), overlap: $('overlap'),
  start: $('start'), status: $('status'), progress: $('progress'), error: $('error'),
  panel: $('results-panel'), title: $('results-title'), results: $('results'), strip: $('strip'), all: $('download-all'),
};
const STORE_KEY = 'divisor-video.limite';
let file = null;
let busy = false;
let urls = [];

const mb = (bytes) => (bytes / 1e6).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' MB';

function setStatus(text, ratio) {
  els.status.textContent = text;
  els.progress.hidden = ratio === undefined;
  if (ratio === null) els.progress.removeAttribute('value');
  else if (ratio !== undefined) els.progress.value = ratio;
}
function showError(msg) { els.error.textContent = msg; els.error.hidden = !msg; }

function currentLimit() {
  try { return parseLimit(els.limit.value, els.unit.value); } catch { return null; }
}
function currentOverlap() {
  try { return parseOverlap(els.overlap.value); } catch { return null; }
}
function refresh() { els.start.disabled = busy || !file || currentLimit() === null || currentOverlap() === null; }

function saveLimit() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ value: els.limit.value, unit: els.unit.value, overlap: els.overlap.value })); } catch { /* sem armazenamento */ }
}
function restoreLimit() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved) { els.limit.value = saved.value ?? ''; if (saved.unit === 'MB' || saved.unit === 'GB') els.unit.value = saved.unit; if (typeof saved.overlap === 'string') els.overlap.value = saved.overlap; }
  } catch { /* sem armazenamento */ }
}

function chooseFile(f) {
  if (!f) return;
  file = f;
  els.fileinfo.textContent = `${f.name} · ${mb(f.size)}`;
  els.fileinfo.hidden = false;
  showError('');
  refresh();
}

function clearResults() {
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
  els.results.replaceChildren();
  els.strip.replaceChildren();
  els.panel.hidden = true;
}

function renderResults(parts, limit) {
  const total = parts.reduce((s, p) => s + p.size, 0);
  els.title.textContent = `${parts.length} partes`;
  for (const p of parts) {
    const url = URL.createObjectURL(p.blob);
    urls.push(url);
    const seg = document.createElement('i');
    seg.style.flex = String(p.size / total);
    seg.title = p.name;
    els.strip.append(seg);

    const li = document.createElement('li');
    const name = document.createElement('span'); name.className = 'name'; name.textContent = p.name;
    const range = document.createElement('span'); range.className = 'range'; range.textContent = `${formatTime(p.start)} – ${formatTime(p.end)}`;
    const size = document.createElement('span'); size.className = 'size'; size.textContent = mb(p.size);
    const a = document.createElement('a'); a.href = url; a.download = p.name; a.textContent = 'Baixar';
    li.append(name, range, size, a);
    els.results.append(li);
  }
  els.panel.hidden = false;
  setStatus(`Pronto: ${parts.length} partes, todas abaixo de ${mb(limit)}.`);
}

const STAGES = {
  carregando: () => 'Preparando a ferramenta…',
  analisando: () => 'Analisando o vídeo…',
  cortando: (p) => `Cortando o vídeo${p.attempt > 1 ? ` (tentativa ${p.attempt}, com margem maior)` : ''}…`,
  conferindo: () => 'Conferindo o tamanho das partes…',
  montando: (p) => `Montando a parte ${p.part} de ${p.total}…`,
};
let lastAttempt = 1;

async function start() {
  const limit = currentLimit();
  const overlapSec = currentOverlap();
  if (!file || limit === null || overlapSec === null || busy) return;
  busy = true; refresh();
  saveLimit();
  clearResults();
  showError('');
  lastAttempt = 1;
  try {
    const parts = await splitVideo(file, limit, (p) => {
      if (p.attempt) lastAttempt = p.attempt;
      const text = STAGES[p.stage]({ ...p, attempt: p.attempt ?? lastAttempt });
      setStatus(text, p.stage === 'cortando' ? (p.ratio ?? null) : null);
    }, { overlapSec });
    renderResults(parts, limit);
  } catch (e) {
    if (e instanceof AlreadyUnderLimitError) setStatus(e.message);
    else { setStatus(''); showError(e.message || 'Algo deu errado. Recarregue a página e tente de novo.'); }
  } finally {
    busy = false; refresh();
  }
}

async function downloadAll() {
  for (const a of els.results.querySelectorAll('a[download]')) {
    a.click();
    await new Promise((r) => setTimeout(r, 400));
  }
}

els.file.addEventListener('change', () => chooseFile(els.file.files[0]));
els.limit.addEventListener('input', () => { refresh(); saveLimit(); });
els.unit.addEventListener('change', () => { refresh(); saveLimit(); });
els.overlap.addEventListener('input', () => { refresh(); saveLimit(); });
els.overlap.addEventListener('keydown', (e) => { if (e.key === 'Enter') start(); });
els.start.addEventListener('click', start);
els.all.addEventListener('click', downloadAll);
els.limit.addEventListener('keydown', (e) => { if (e.key === 'Enter') start(); });
for (const ev of ['dragenter', 'dragover']) els.drop.addEventListener(ev, (e) => { e.preventDefault(); els.drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) els.drop.addEventListener(ev, () => els.drop.classList.remove('over'));
els.drop.addEventListener('drop', (e) => { e.preventDefault(); chooseFile(e.dataTransfer.files[0]); });

restoreLimit();
refresh();
setStatus('Preparando a ferramenta (≈30 MB, só na primeira vez)…', null);
loadFFmpeg().then(
  () => { if (!busy) setStatus('Pronto para dividir.'); },
  () => { if (!busy) { setStatus(''); showError('Não foi possível carregar a ferramenta de corte. Verifique a conexão com a internet e recarregue a página.'); } },
);
