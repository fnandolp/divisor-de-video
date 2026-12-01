# Divisor de Vídeo

Página web que divide um vídeo em partes menores que um tamanho máximo, por exemplo para respeitar o limite de envio de um serviço.

- Corta sem reprocessar: cada parte tem a mesma qualidade, o mesmo formato (MP4, MKV, MOV, WebM, AVI, TS…) e toca sozinha, com imagem e som.
- Para facilitar a conferência, cada parte recomeça alguns segundos antes do fim da anterior (padrão 5 s, ajustável de 0 a 60). Como os cortes caem nos quadros-chave, a repetição real pode ficar um pouco maior ou menor que o pedido. Ela é reduzida automaticamente quando não cabe no limite ou quando seria maior que cerca de metade de uma parte. Confira os trechos mostrados na lista. Nenhum trecho do vídeo se perde, e o trecho repetido conta dentro do limite.
- Depois do corte, a página confere o tamanho real de cada parte. Se alguma passar do limite, ela refaz tudo com uma margem maior.
- O vídeo é processado no próprio computador de quem usa. Nada é enviado para a internet.
- Aceita vídeos de até 2 GB. Funciona no Chrome, Edge ou Firefox atualizados, no computador.

## Como publicar para a equipe

O site está no arquivo `dist/divisor-de-video-site.zip`, gerado por `scripts/build-site.sh`. São só arquivos estáticos, e qualquer hospedagem de sites estáticos serve. Duas opções gratuitas:

### Opção 1: Netlify Drop (a mais simples)
1. Descompacte `divisor-de-video-site.zip` numa pasta.
2. Abra https://app.netlify.com/drop e arraste essa pasta para a página.
3. Crie uma conta gratuita quando o site pedir, para o link não expirar.
4. Compartilhe o link gerado (algo como `https://nome-qualquer.netlify.app`) com os funcionários. Dá para trocar o nome nas configurações do site.

### Opção 2: GitHub Pages (já configurado neste repositório)
O arquivo `.github/workflows/pages.yml` publica o site automaticamente a cada push no branch `main`.
1. No repositório, vá em **Settings → Pages** e, em **Source**, escolha **GitHub Actions**.
2. Faça um push no `main` (ou rode o fluxo "Publicar no GitHub Pages" na aba **Actions**).
3. O site fica em `https://<seu-usuario>.github.io/divisor-de-video/`.

No plano gratuito do GitHub, o Pages só funciona em repositório **público**. O código não tem nada sigiloso, e os vídeos nunca saem do computador de quem usa.

### Usar só no seu computador, sem publicar
Abrir o `index.html` com dois cliques **não funciona**: o navegador bloqueia a ferramenta de corte em arquivos locais. Em vez disso, rode um servidor local dentro da pasta descompactada (precisa do Python instalado):

```bash
python -m http.server 8000
```

Depois abra http://localhost:8000 no navegador.

## Como usar
1. Abra a página e espere "Pronto para dividir." Na primeira vez, ela baixa a ferramenta de corte (cerca de 30 MB); depois o navegador guarda.
2. Escolha ou arraste o vídeo.
3. Informe o tamanho máximo de cada parte, em MB ou GB. 1 MB = 1.000.000 bytes; é a conta mais conservadora, então as partes cabem mesmo em serviços que contam MB de outro jeito.
4. Em **Repetir do fim da parte anterior**, escolha quantos segundos cada parte repete da anterior (0 para não repetir).
5. Clique em **Dividir vídeo** e baixe as partes, uma a uma ou com **Baixar todas**. Na primeira vez, o navegador pode perguntar se permite baixar vários arquivos. Ao lado de cada parte aparece o trecho do vídeo original que ela cobre (por exemplo `04:55 – 10:00`).

As partes recebem o nome do vídeo original seguido de `_parte01`, `_parte02`…

**Se aparecer "Limite pequeno demais…":** o limite é menor que o menor trecho que dá para cortar sem reprocessar o vídeo. Aumente o limite.

## Para desenvolvedores
- `src/split-core.js`: cálculo dos pontos de corte (funções puras).
- `src/engine.js`: corte com FFmpeg (WebAssembly).
- `src/app.js`: a interface.
- `vendor/`: cópia de `@ffmpeg/ffmpeg@0.12.15` e `@ffmpeg/util@0.12.2`. O núcleo `@ffmpeg/core@0.12.10` vem do CDN jsdelivr.
- Testes: `npm test`. Precisa de Node 22, Playwright com Chromium e `ffmpeg`/`ffprobe` instalados; os vídeos de teste são gerados por `tests/fixtures/make-fixtures.sh`.
