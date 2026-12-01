# Divisor de Vídeo — Design (curto)

## Por quê
Os vídeos precisam respeitar o limite de tamanho de envio de um serviço. A ferramenta é usada pelo dono e pelos funcionários em PCs, por um link compartilhado.

## Objetivos
- Página web em português: o usuário escolhe o vídeo (botão ou arrastar e soltar) e informa o tamanho máximo (número + MB/GB).
- Gera quantas partes forem necessárias, e **cada parte fica abaixo do limite** (o tamanho real é conferido depois do corte).
- Mantém o formato (mesmo container e codecs) e a qualidade, sem reprocessar o vídeo. Cada parte toca sozinha, com imagem e som.
- Nomes das partes: `nome_parte01.ext`, `nome_parte02.ext`… Cada uma tem seu botão de baixar.
- Barra de progresso e mensagens claras de erro.

## Não-objetivos
- Vídeos acima de ~2 GB (limite de memória do navegador). A página avisa e recusa.
- Cortes exatos fora dos quadros-chave e reprocessamento do vídeo.
- Contas, login ou servidor.

## Anti-objetivos (seria um fracasso)
- Uma parte maior que o limite.
- Uma parte que não toca ou fica sem som.
- Vídeo enviado para algum servidor.

## Abordagem
Estas foram as opções consideradas:
- **A) Processamento no navegador (FFmpeg compilado para WebAssembly).** Escolhida. Não há instalação, o vídeo fica privado e a página vira um link para compartilhar.
- B) Servidor num PC do escritório. Descartada: exige instalação e um PC sempre ligado.
- C) Programa instalado em cada PC. Descartada: não gera um link para compartilhar.

## Decisões (minhas, corrija se quiser)
- Os cortes caem nos quadros-chave. As emendas podem repetir alguns segundos entre uma parte e outra, mas nunca perdem trecho.
- Uma margem de segurança fica abaixo do limite. Se uma parte passar do limite, ela é refeita menor, automaticamente.
- O último tamanho máximo usado fica lembrado no navegador.
- Publicada como página privada no claude.ai. Você decide com quem compartilhar o link.
- Risco a verificar primeiro: se a hospedagem da página permite carregar o FFmpeg. Se não permitir, entrego o arquivo HTML para você hospedar onde preferir.

## Fica a cargo de quem construir
- O método exato para achar os pontos de corte (lista de quadros-chave vs. tentativa e ajuste).
- O layout visual, seguindo um padrão limpo.
