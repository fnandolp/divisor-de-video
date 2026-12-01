# Divisor de Vídeo — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Uma página web, em português, que divide um vídeo em partes abaixo de um tamanho máximo, sem reprocessar o vídeo e sem enviá-lo para nenhum servidor.

**Architecture:** FFmpeg compilado para WebAssembly roda num Web Worker no navegador. O `ffprobe` lê a tabela de pacotes (tempo, tamanho, quadro-chave). Uma função pura escolhe os pontos de corte nos quadros-chave. O muxer `segment` do FFmpeg corta tudo numa passada, com `-c copy`. Depois, a página confere o tamanho real de cada parte e refaz com uma margem maior se alguma passar do limite. A página é publicada como Artifact com os arquivos JS ao lado; o núcleo `.wasm` (32 MB) vem do CDN jsdelivr.

**Tech Stack:** HTML/CSS/JS puro (ES modules, sem build); `@ffmpeg/ffmpeg@0.12.15` + `@ffmpeg/util@0.12.2` (vendorizados); `@ffmpeg/core@0.12.10` (do CDN); testes com `node:test` e Playwright (já instalado) + ffmpeg/ffprobe nativos para gerar e verificar vídeos.

**Spec:** `docs/2026-12-01-divisor-de-video-design.md`

## Global Constraints
- Toda a interface e as mensagens em português do Brasil.
- Nada de upload: o vídeo nunca sai do navegador.
- Sem reprocessamento: só `-c copy`. Mesmo container (extensão de saída = extensão de entrada) e mesmos codecs.
- **Toda parte ≤ limite**, conferido pelo tamanho real em bytes. Nunca entregar uma parte acima do limite.
- 1 MB = 1.000.000 bytes, 1 GB = 1.000.000.000 bytes. É a leitura mais conservadora; serve para serviços que usam MiB também.
- Arquivo de entrada maior que 2 GB (2.000.000.000 bytes) é recusado com aviso.
- Nomes de saída: `<nome>_parte01.<ext>` (com dois dígitos, ou mais se houver ≥100 partes).
- Último limite usado fica lembrado em `localStorage` (leitura e escrita em try/catch).
- Versões fixas: `@ffmpeg/ffmpeg@0.12.15`, `@ffmpeg/util@0.12.2`, `@ffmpeg/core@0.12.10`.
- Artifact: arquivo binário ≤ 15 MB e scripts externos só de cdn.jsdelivr.net/npm/ com versão exata. Carregar o artifact-design skill (via `Artifact action:"quickstart"`) antes de escrever a página.

## Review Focus
1. **Vídeo com início diferente de zero** (MPEG-TS começa em ~1,4 s): os tempos de corte precisam ser relativos ao primeiro pacote, senão as partes saem erradas. Teste: `.ts` no e2e da Task 3.
2. **Limite menor que um intervalo entre quadros-chave:** a página não pode travar em laço nem gerar parte acima do limite; tem que mostrar "Limite pequeno demais para este vídeo…". Testes: unitário em `planCuts` e e2e.
3. **Vídeo já abaixo do limite:** a página avisa "O vídeo já está abaixo do limite; não é preciso dividir" e não gera arquivos. Teste: e2e da Task 4.
4. **Formatos além de MP4** (MKV, MOV, WebM): cada parte precisa tocar, com áudio e vídeo. Testes: e2e da Task 3 para `.mkv`, `.mov`, `.webm`.
5. **Vídeo sem áudio** ou com faixas extras (legenda/dados): não pode falhar. Teste: mp4 só com vídeo no e2e da Task 3. Faixas de dados são descartadas com `-dn`.

---

### Task 1: Prova de hospedagem (FFmpeg carrega dentro do Artifact)

Risco declarado no design: verificar primeiro.

**Files:**
- Create: `vendor/ffmpeg/*` (copiar `package/dist/esm/*.js` de `@ffmpeg/ffmpeg@0.12.15`), `vendor/util/*` (copiar `package/dist/esm/*.js` de `@ffmpeg/util@0.12.2`)
- Create: `src/ffmpeg-loader.js`
- Create: `spike.html` (descartável)

**Interfaces:**
- Produces: `loadFFmpeg(onLog?: (msg: string) => void): Promise<FFmpeg>` — instancia `FFmpeg` de `../vendor/ffmpeg/index.js` e chama `load({coreURL, wasmURL})`, os dois convertidos com `toBlobURL` a partir de `https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.{js,wasm}`. Memoiza a promessa (carrega uma vez só).

- [ ] **Step 1:** `git init` em `/home/user/divisor-video`; vendorizar os pacotes (`npm pack` + copiar `dist/esm`).
- [ ] **Step 2:** Escrever `src/ffmpeg-loader.js` e `spike.html`. O spike carrega o FFmpeg, executa `-version`, e escreve "OK FFMPEG" ou o erro na página.
- [ ] **Step 3:** Testar localmente: servir a pasta com `npx http-server -p 8080` (ou `python3 -m http.server`); rodar o Playwright, abrir `spike.html` e esperar o texto `OK FFMPEG` (até 60 s).
- [ ] **Step 4:** Publicar o spike como Artifact (`Artifact quickstart intent:"other"`, depois publicar com `files` = `vendor/**`, `src/ffmpeg-loader.js`). Verificar no viewer real (skill `anthropic-skills:artifact-emulator`) que aparece `OK FFMPEG`. Esperado: `OK FFMPEG`, sem erro de CSP no console.
- [ ] **Step 5:** Se a hospedagem bloquear, **parar e avisar o usuário**: o caminho vira entregar a pasta para ele hospedar. Se funcionar, apagar `spike.html` do artifact final mais tarde (a Task 5 publica no lugar) e fazer o commit.

### Task 2: Núcleo puro (`src/split-core.js`)

**Files:**
- Create: `src/split-core.js`
- Test: `tests/split-core.test.mjs` (rodar com `node --test tests/`)

**Interfaces:**
- Produces:
  - `parseLimit(value: string|number, unit: 'MB'|'GB'): number` → bytes (inteiro). Aceita vírgula decimal (`"9,5"`). Lança `Error('Informe um tamanho máximo válido.')` se ≤ 0 ou não numérico.
  - `parsePackets(csv: string): Packet[]`, com `Packet = {stream:number, time:number, size:number, key:boolean}`. Entrada: saída de `ffprobe -v error -show_entries packet=stream_index,pts_time,dts_time,size,flags -of csv=p=0`. As colunas vêm nessa ordem: `stream_index,pts_time,dts_time,size,flags`. `time` = pts_time, ou dts_time se pts for `N/A`. Linhas sem nenhum tempo são ignoradas. `key` = flags contém `K`.
  - `planCuts(packets: Packet[], targetBytes: number): number[]` → tempos de corte em segundos, **relativos ao menor `time`**, em ordem crescente, sem o 0. Os candidatos são os quadros-chave do primeiro stream que tem algum pacote não-chave (o vídeo); se todos são chave (só áudio), qualquer pacote serve. Algoritmo guloso: a partir do início do segmento, avança até o último candidato K tal que a soma de `size` de **todos** os pacotes com `time ∈ [início, K)` seja ≤ `targetBytes`; corta em K. Se nem o primeiro candidato após o início cabe, lança `LimitTooSmallError` (exportada). O último segmento vai até o fim.
  - `partName(original: string, index: number /*1-based*/, total: number): string`.
  - `buildSplitArgs(inputPath: string, ext: string, cuts: number[]): string[]` → `['-i', inputPath, '-map','0','-dn','-c','copy','-f','segment','-segment_times', cuts.map(t => (t - 0.001).toFixed(3)).join(','), '-reset_timestamps','1', ...mp4Opts, '/out/part_%03d.' + ext]`. Aqui `mp4Opts = ['-segment_format_options','movflags=+faststart']` para `mp4|m4v|mov`, e vazio para os outros. O `-0.001` evita que um arredondamento empurre o corte para o próximo quadro-chave.
  - `SAFETY_FACTORS = [0.97, 0.92, 0.86, 0.80, 0.72]`: alvo = `floor(limite * fator)`, uma tentativa por fator.
  - `MAX_INPUT_BYTES = 2_000_000_000`.

- [ ] **Step 1: Escrever os testes que falham.** Casos com valores exatos:
  - `parseLimit('25','MB') === 25_000_000`; `parseLimit('9,5','MB') === 9_500_000`; `parseLimit(2,'GB') === 2_000_000_000`; `parseLimit('0','MB')` e `parseLimit('abc','MB')` lançam.
  - `parsePackets('0,0.000000,0.000000,1000,K__\n1,0.010000,0.010000,200,K__\n0,0.033000,N/A,500,___\n0,N/A,0.066000,300,___\n')` → 4 pacotes; o 4º com `time 0.066`; `key` true/true/false/false.
  - `planCuts`: vídeo sintético com stream 0 = quadro-chave a cada 1 s (1000 bytes) + 29 não-chave (100 bytes) por segundo, 10 s, e stream 1 = áudio todo-chave (50 bytes a cada 0,1 s). Cada segundo = 1000 + 2900 + 500 = 4400 bytes. Com `target = 10_000` → `[2, 4, 6, 8]`. Com `target = 4400` → `[1,2,…,9]`. Com `target = 4399` → lança `LimitTooSmallError`.
  - `planCuts` com o mesmo vídeo deslocado +1,4 s → os mesmos cortes `[2,4,6,8]`.
  - `planCuts` só com áudio (todo-chave) e alvo de 2 s de bytes → cortes a cada 2 s.
  - `planCuts` com `target ≥ total` → `[]`.
  - `partName('Minha Festa.mp4', 3, 12) === 'Minha Festa_parte03.mp4'`; `partName('a.b.mkv', 7, 120) === 'a.b_parte007.mkv'`; sem extensão: `partName('video', 1, 2) === 'video_parte01'`.
  - `buildSplitArgs('/in/x.mp4','mp4',[2,4])` contém `'1.999,3.999'` e `'movflags=+faststart'`; com `'mkv'` não contém `movflags`.
- [ ] **Step 2:** `node --test tests/` → FAIL (módulo inexistente).
- [ ] **Step 3:** Implementar `src/split-core.js` (ES module, sem dependências).
- [ ] **Step 4:** `node --test tests/` → todos PASS.
- [ ] **Step 5:** Commit `feat: núcleo de cálculo dos cortes`.

### Task 3: Motor de divisão (`src/engine.js`) com e2e em vídeos reais

**Files:**
- Create: `src/engine.js`
- Create: `tests/fixtures/make-fixtures.sh` (gera os vídeos com ffmpeg nativo em `tests/fixtures/out/`, que fica fora do git)
- Create: `tests/harness.html` (importa `engine.js`, expõe `window.runSplit(file, limitBytes)`)
- Test: `tests/engine.e2e.mjs` (Playwright + servidor estático local)

**Interfaces:**
- Consumes: `loadFFmpeg` (Task 1), tudo de `split-core.js` (Task 2).
- Produces: `splitVideo(file: File, limitBytes: number, onProgress: (p: {stage: 'carregando'|'analisando'|'cortando'|'conferindo', ratio?: number, attempt?: number}) => void): Promise<Array<{name: string, size: number, blob: Blob}>>`. Lança `Error` com mensagem em português para cada caso:
  - arquivo > `MAX_INPUT_BYTES`: "Vídeo maior que 2 GB: grande demais para processar no navegador."
  - `file.size <= limitBytes`: lança `AlreadyUnderLimitError` (exportada).
  - `LimitTooSmallError`: "Limite pequeno demais para este vídeo: um único trecho entre quadros-chave já passa do limite."
  - mesmo após o último fator, ainda há parte > limite: "Não foi possível manter todas as partes abaixo do limite."
  - falha do ffmpeg: "Não foi possível ler este vídeo. Formato não suportado ou arquivo corrompido."

  Fluxo:
  1. Montar o `File` com `ffmpeg.mount('WORKERFS', {files:[file]}, '/in')`, sem copiar para a memória.
  2. Rodar `ffprobe` gravando em `/probe.csv`; ler e `parsePackets`.
  3. Para cada fator: `planCuts` → `createDir('/out')` → `exec(buildSplitArgs(...))` (exit code ≠ 0 = falha) → `listDir('/out')` → ler cada arquivo em ordem, conferir o tamanho e apagar do FS logo após ler. Se alguma parte passar do limite, descartar tudo e tentar o próximo fator.
  4. Sempre `unmount('/in')` e limpar `/out` no `finally`.

  Progresso do corte: evento `progress` do ffmpeg.

- [ ] **Step 1: Fixtures** (`make-fixtures.sh`). Todos têm 60 s, `testsrc2` 1280x720 a 30 fps + `sine`, com `-g 60` (quadro-chave a cada 2 s):
  - `a.mp4` (h264 2 Mbps + aac)
  - `b.mkv` (h264 + aac)
  - `c.mov` (h264 + aac)
  - `d.webm` (vp8 1 Mbps + vorbis; `-deadline realtime -cpu-used 8` para ser rápido)
  - `e.ts` (h264 + aac, mpegts)
  - `f_noaudio.mp4` (h264 sem áudio)
- [ ] **Step 2: Escrever o e2e que falha.** Para cada fixture, com limite = 35% do tamanho do arquivo:
  - (a) resultado tem ≥ 3 partes;
  - (b) **toda** parte tem `size ≤ limite`;
  - (c) os nomes seguem `partName` e a extensão é a original.

  Gravar cada parte em disco (passar os bytes como base64 do `page.evaluate`) e conferir com ffprobe/ffmpeg nativos:
  - (d) codecs e número de streams iguais ao original;
  - (e) `ffmpeg -v error -i parte -f null -` sem nenhuma saída de erro;
  - (f) soma das durações ≥ duração original − 0,1 s.

  Mais dois casos com `a.mp4`:
  - limite = 1/40 do arquivo, menor que um intervalo de 2 s → rejeita com a mensagem de "Limite pequeno demais";
  - limite ≥ tamanho do arquivo → `AlreadyUnderLimitError`.
- [ ] **Step 3:** Rodar `node --test tests/engine.e2e.mjs` → FAIL.
- [ ] **Step 4:** Implementar `src/engine.js` e `tests/harness.html`.
- [ ] **Step 5:** Rodar o e2e → todos PASS. Rodar também `node --test tests/split-core.test.mjs` → PASS.
- [ ] **Step 6:** Commit `feat: motor de divisão com verificação de tamanho`.

### Task 4: Interface (`index.html`, `src/app.js`)

**Files:**
- Create: `index.html` (marcação + CSS com tokens em `:root` e modo escuro, conforme artifact-design), `src/app.js`
- Test: `tests/ui.e2e.mjs`

**Interfaces:**
- Consumes: `splitVideo`, `AlreadyUnderLimitError` (Task 3); `parseLimit`, `MAX_INPUT_BYTES` (Task 2).

Elementos (ids usados pelos testes):
- `#file` (input file, `accept="video/*,.mkv,.ts"`) + área de arrastar e soltar `#drop`;
- `#limit` (número) + `#unit` (select MB/GB, padrão MB);
- `#start` (botão "Dividir vídeo");
- `#status` (texto da etapa) + `#progress` (`<progress>`);
- `#error` (mensagens de erro);
- `#results` (lista com uma linha por parte: nome, tamanho em MB com 1 casa, link `<a download>` "Baixar").

Também:
- Texto fixo: "O vídeo é processado no seu computador; nada é enviado para a internet."
- Nome e tamanho do arquivo escolhido aparecem antes de dividir. `#start` fica desabilitado até haver arquivo e limite válido, e durante o processamento.
- Carregar o FFmpeg em segundo plano ao abrir a página, com status "Preparando a ferramenta (≈30 MB, só na primeira vez)…".
- Revogar os blob URLs anteriores ao começar uma nova divisão.

- [ ] **Step 1: Escrever o e2e que falha.**
  - `a.mp4` + limite 35% em MB → `#results` com ≥ 3 links `download` cujos nomes batem com `partName`.
  - Limite maior que o arquivo → `#status` contém "já está abaixo do limite" e `#results` vazio.
  - Limite `0` → `#start` desabilitado.
  - Recarregar a página → `#limit` lembra o último valor.
- [ ] **Step 2:** Rodar → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar todos os testes (`node --test tests/`) → PASS. Tirar um screenshot (deviceScaleFactor 1) em largura de desktop e em 390 px, e conferir que não há rolagem horizontal.
- [ ] **Step 5:** Commit `feat: interface da página`.

### Task 5: Publicar e verificar

- [ ] **Step 1:** Publicar `index.html` como Artifact (no mesmo caminho do spike, se ele foi publicado de `index.html`; senão, um novo), com `files` = `src/*.js` + `vendor/**`, `icon: "video"` e uma descrição curta. Remover o `spike.html` (`null` em `files`, se ele foi publicado como arquivo extra).
- [ ] **Step 2:** No viewer real (artifact-emulator), dividir `a.mp4` com limite de 35% e confirmar os links "Baixar", sem erros no console.
- [ ] **Step 3:** Commit final; entregar o link ao usuário, com uma nota de que ele é privado até ser compartilhado.
