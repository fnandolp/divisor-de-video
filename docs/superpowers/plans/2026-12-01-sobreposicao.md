# Sobreposição entre partes — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cada parte a partir da segunda recomeça N segundos (padrão 5, ajustável de 0 a 60) antes do fim da anterior, e toda parte continua ≤ limite.

**Architecture:** O planejamento passa a gerar partes com início e fim próprios, sempre em quadros-chave. O FFmpeg corta o vídeo uma vez, com o muxer `segment`, em **todas** as fronteiras (inícios e fins), gerando pedaços contíguos. Cada parte é montada juntando seus pedaços com o demuxer `concat` (`-c copy`); uma parte de um pedaço só é entregue direto. Isso foi testado no FFmpeg nativo: `-ss` com `-c copy` recua um quadro-chave a mais em MKV e WebM, enquanto `segment` + `concat` deu partes exatas, sem erros de decodificação, em MP4, MKV, MOV, WebM, TS e MP4 sem áudio. A conferência do tamanho real e as novas tentativas com margem maior continuam iguais.

**Tech Stack:** o mesmo do projeto (JS puro, ffmpeg.wasm 0.12, `node:test`, Playwright).

**Spec:** `docs/superpowers/specs/2026-12-01-sobreposicao-design.md` (e o design original em `docs/2026-12-01-divisor-de-video-design.md`)

## Global Constraints
- Interface e mensagens em português do Brasil.
- Toda parte entregue ≤ limite, conferido em bytes reais.
- Nenhum trecho do vídeo fica fora de todas as partes.
- Recuo: padrão `5`, faixa 0–60 s, vírgula decimal aceita; 0 = sem sobreposição.
- O recomeço cai no último quadro-chave ≤ (fim da parte anterior − N). Se não houver um após o início da parte anterior, ou se o recuo não couber no limite, o recuo daquela emenda é reduzido até caber.
- Sem reprocessamento: só `-c copy`.
- Commits terminam com as linhas de atribuição do Claude (Co-Authored-By / Claude-Session).

## Review Focus
1. **Recuo maior que o que cabe no limite** (por exemplo 60 s com limite de 10 s de vídeo): não pode travar nem entrar em laço; reduz o recuo. Teste: unitário `planParts` com alvo de 1 s e recuo 5.
2. **Memória com pedaços + partes ao mesmo tempo:** os pedaços que nenhuma parte seguinte usa são apagados assim que possível; cada parte é lida e apagada logo após montada. Teste: unitário com FFmpeg falso conferindo que, ao final, `/out` está vazio e que nenhum pedaço é lido depois de apagado.
3. **TS com início ≠ 0 e WebM/MKV no `concat`:** e2e com recuo 5 em todos os formatos de teste.
4. **Recuo 0 mantém o comportamento de antes:** unitário (`planParts` com recuo 0 reproduz os cortes antigos) e e2e com recuo 0 em `a.mp4`.
5. **Valor inválido no campo** ("61", "-1", "abc"): botão desabilitado. Teste e2e de UI.

---

### Task 1: Núcleo — `planParts`, `parseOverlap`, `formatTime`, argumentos do FFmpeg

**Files:**
- Modify: `src/split-core.js` (remove `planCuts` e `buildSplitArgs`; adiciona o que está abaixo)
- Test: `tests/split-core.test.mjs` (os testes de `planCuts` viram testes de `planParts` com recuo 0)

**Interfaces:**
- Produces:
  - `planParts(packets: Packet[], targetBytes: number, overlapSec: number): Part[]`, em que `Part = {start: number, end: number|null}` (segundos relativos ao primeiro pacote; `end: null` = até o fim). Algoritmo:
    1. Os candidatos e a soma de bytes são calculados como no antigo `planCuts` (quadros-chave do stream de vídeo, `before(t)` por soma de prefixos).
    2. Laço, começando com `start = 0` e `prevEnd = 0`: se os bytes de `[start, ∞)` ≤ alvo, empurra `{start, end: null}` e termina. Senão, `end` = último candidato K > `max(start, prevEnd)` com bytes de `[start, K)` ≤ alvo. Se não houver, lança `LimitTooSmallError`. Empurra `{start, end}`.
    3. Próximo início: `s` = último candidato com `start < s ≤ end − overlapSec`. Se não houver, `s` = primeiro candidato > `start`.
    4. Enquanto `s < end` e a parte começando em `s` não conseguir terminar depois de `end` (nem caber até o fim), avança `s` para o candidato seguinte. Depois, `prevEnd = end` e `start = s`.
  - `parseOverlap(value: string|number): number` → segundos. Aceita vírgula. Lança `Error('Informe quantos segundos repetir, de 0 a 60.')` se o valor estiver vazio, não for numérico, for < 0 ou > 60.
  - `formatTime(sec: number): string` → arredonda para segundos; `"mm:ss"` abaixo de 1 h, `"h:mm:ss"` a partir de 1 h.
  - `boundariesOf(parts: Part[]): number[]` → todos os `start > 0` e `end ≠ null`, únicos e em ordem crescente.
  - `buildSegmentArgs(inputPath: string, ext: string, boundaries: number[]): string[]` → igual ao antigo `buildSplitArgs` (mesmo `-0.001`, mesmo faststart para mp4/m4v/mov), com saída em `/out/c_%03d.<ext>`.
  - `buildConcatArgs(listPath: string, ext: string, outPath: string): string[]` → `['-f','concat','-safe','0','-i',listPath,'-map','0','-c','copy', ...('-movflags','+faststart' para mp4/m4v/mov), outPath]`.
  - Mantém `parseLimit`, `parsePackets`, `partName`, `LimitTooSmallError`, `SAFETY_FACTORS`, `MAX_INPUT_BYTES`.

- [ ] **Step 1: Escrever os testes que falham.** Usa o vídeo sintético já existente nos testes: 10 s, 4400 B por segundo, quadro-chave a cada 1 s.
  - `planParts(synthetic(), 10_000, 0)` → `[{0,2},{2,4},{4,6},{6,8},{8,null}]`.
  - `planParts(synthetic(), 10_000, 1)` → `[{0,2},{1,3},{2,4},{3,5},{4,6},{5,7},{6,8},{7,9},{8,null}]`.
  - `planParts(synthetic(), 4400, 5)` → 10 partes contíguas `{0,1},{1,2},…,{9,null}` (recuo reduzido a 0, sem erro e sem laço).
  - `planParts(synthetic(), 4399, 0)` lança `LimitTooSmallError`.
  - Invariantes conferidas num laço sobre recuos `[0, 0.5, 1, 2, 3, 7]` com alvos `[4400, 9000, 13_200, 20_000]`:
    - `parts[0].start === 0` e `parts.at(-1).end === null`;
    - cada `start ≤ end` da parte anterior;
    - os `end` são estritamente crescentes;
    - os bytes de cada parte ≤ alvo;
    - para recuo inteiro ≥ 1, `start_i ≤ end_{i−1} − recuo` sempre que `end_{i−1} − start_{i−1} > recuo` e `(recuo + 1) · 4400 ≤ alvo` (existe quadro-chave para recuar e a parte seguinte ainda consegue avançar).
  - Vídeo deslocado em +1,4 s → as mesmas partes da versão sem deslocamento (tolerância 1e-9).
  - 500 mil pacotes com recuo 5 → termina e as partes cobrem tudo.
  - `parseOverlap('5') === 5`; `parseOverlap('2,5') === 2.5`; `parseOverlap('0') === 0`; lançam erro: `'61'`, `'-1'`, `'abc'`, `''`.
  - `formatTime(0) === '00:00'`; `formatTime(295) === '04:55'`; `formatTime(59.97) === '01:00'`; `formatTime(3725) === '1:02:05'`.
  - `boundariesOf([{start:0,end:2},{start:1,end:3},{start:2,end:null}])` → `[1,2,3]`.
  - `buildSegmentArgs('/in/x.mp4','mp4',[2,4])` contém `'1.999,3.999'`, `'movflags=+faststart'`, e termina com `'/out/c_%03d.mp4'`.
  - `buildConcatArgs('/l.txt','mkv','/p.mkv')` é exatamente `['-f','concat','-safe','0','-i','/l.txt','-map','0','-c','copy','/p.mkv']`; com `'mp4'`, contém `'-movflags','+faststart'` antes da saída.
- [ ] **Step 2:** Rodar `node --test tests/split-core.test.mjs` → FAIL (funções inexistentes).
- [ ] **Step 3:** Implementar no `src/split-core.js`.
- [ ] **Step 4:** Rodar `node --test tests/split-core.test.mjs` → PASS.
- [ ] **Step 5:** Commit `feat: planejamento de partes com sobreposição`.

### Task 2: Motor — cortar em pedaços e montar cada parte

**Files:**
- Modify: `src/engine.js`, `tests/engine.test.mjs`, `tests/engine.e2e.mjs`, `tests/harness.html`

**Interfaces:**
- Consumes: tudo da Task 1.
- Produces: `splitVideo(file, limitBytes, onProgress, { overlapSec = 0, ffmpeg } = {}): Promise<Array<{name, size, blob, start: number, end: number}>>`.
  - `start` e `end` são em segundos; o `end` da última parte é o maior tempo de pacote relativo.
  - Estágios de progresso: `'carregando' | 'analisando' | 'cortando' | 'montando' | 'conferindo'`. O estágio `'montando'` traz `{part: i, total: n}`.
  - Fluxo por tentativa:
    1. `planParts`, depois `boundariesOf`.
    2. `buildSegmentArgs` → pedaços `/out/c_000…`, em que o pedaço k cobre `[b_{k−1}, b_k)`.
    3. Para cada parte, em ordem: calcula seus pedaços (índices de `start` a `end` em `[0, …boundaries]`). Se for 1 pedaço, lê o pedaço. Se forem vários, grava `/out/list.txt` (`file '/out/c_00k.ext'` por linha) com `ffmpeg.writeFile`, roda `buildConcatArgs` para `/out/part.ext`, lê a saída e apaga `part` e `list`.
    4. Apaga cada pedaço assim que nenhuma parte seguinte o usar.
    5. Se alguma parte passar do limite, descarta o que foi feito e vai para o próximo fator.
  - O caso de lista de cortes vazia continua indo para o próximo fator.

- [ ] **Step 1: Atualizar os testes que falham.**
  - **`engine.test.mjs`:** o FFmpeg falso passa a entender dois tipos de `exec`:
    - `segment`: cria `boundaries.length + 1` pedaços, com tamanhos vindos da configuração da tentativa;
    - `concat`: lê `/out/list.txt` (novo `writeFile` no falso) e cria a saída com a soma dos tamanhos.

    O falso registra as leituras e as remoções, e falha o teste se um pedaço for lido depois de apagado. Os 2 testes atuais (refaz quando passa do limite; falha em português) continuam, agora com `overlapSec: 0`. Testes novos:
    - com `overlapSec: 1`, o resultado tem `start`/`end` iguais a `planParts`, e os tamanhos são a soma dos pedaços;
    - ao final, nenhum arquivo resta em `/out`.
  - **`harness.html`:** `runSplit(limit, overlap)` passa `{ overlapSec: overlap }` e devolve também `start`/`end` de cada parte.
  - **`engine.e2e.mjs`:** o laço de formatos passa a usar recuo 5. Além do que já é verificado:
    - (g) para cada i ≥ 2, `start_i ≤ end_{i−1} − 5` (os fixtures têm quadro-chave a cada 2 s; `g_lowbr.ts` a cada 2 s também);
    - (h) a duração real de cada parte (ffprobe) difere de `end − start` em no máximo 0,15 s.

    Mais um caso, `a.mp4` com recuo 0: as partes são contíguas (`start_i === end_{i−1}`) e a soma das durações fica dentro de ±0,2 s da original.
- [ ] **Step 2:** Rodar `node --test tests/engine.test.mjs tests/engine.e2e.mjs` → FAIL.
- [ ] **Step 3:** Implementar no `src/engine.js`.
- [ ] **Step 4:** Rodar `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: motor monta partes sobrepostas a partir de pedaços`.

### Task 3: Interface — campo de recuo e trecho de cada parte

**Files:**
- Modify: `index.html`, `src/app.js`, `tests/ui.e2e.mjs`, `LEIA-ME.md`

**Interfaces:**
- Consumes: `splitVideo` com `{ overlapSec }`, e `parseOverlap`/`formatTime` (Task 1).

Detalhes:
- Novo campo abaixo do limite: label "Repetir do fim da parte anterior", com `#overlap` (texto, `inputmode="decimal"`, valor inicial `5`) e o sufixo "segundos". Dica: "Facilita conferir as emendas. Use 0 para não repetir."
- `#start` fica desabilitado também quando `parseOverlap` lança erro. O valor é lembrado junto com o limite: chave `divisor-video.limite`, objeto `{value, unit, overlap}`; um valor antigo sem `overlap` resulta em 5.
- Cada linha de `#results` ganha `<span class="range">` com `formatTime(start) – formatTime(end)` (travessão com espaços).
- Status do estágio `montando`: "Montando a parte {i} de {n}…".
- `LEIA-ME.md`: um item em "Como usar" explicando o campo; e, nas características, a troca de "pode repetir uma fração de segundo" pela repetição configurável.

- [ ] **Step 1: Escrever os testes que falham** (`ui.e2e.mjs`):
  - página nova → `#overlap` vale `'5'`;
  - `#overlap` com `'61'`, depois `'-1'`, depois `'abc'` → `#start` desabilitado; com `'2,5'` → habilitado;
  - dividir `a.mp4` com 5,5 MB e recuo 5 → `#results .range` tem o mesmo número de linhas que os links. A primeira começa com `00:00`. Para i ≥ 2, o início (convertido de `mm:ss`) ≤ fim anterior − 5;
  - recarregar → `#overlap` lembra o valor `'7'` digitado antes.
- [ ] **Step 2:** Rodar `node --test tests/ui.e2e.mjs` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar `npm test` → PASS. Screenshot (deviceScaleFactor 1) a 1200 px e 390 px sem rolagem horizontal.
- [ ] **Step 5:** Commit `feat: campo de recuo e trecho de cada parte na lista`.
