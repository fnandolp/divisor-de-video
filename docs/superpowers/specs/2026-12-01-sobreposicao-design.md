# Sobreposição entre partes — Design (curto)

## Por quê
Para conferir as emendas, cada parte (a partir da segunda) deve recomeçar alguns segundos antes do ponto onde a anterior terminou. Exemplo: a parte 1 vai até 5:00 e a parte 2 começa em 4:55.

## Objetivos
- Novo campo "Repetir do fim da parte anterior: [5] segundos". Padrão 5; 0 desliga a sobreposição. A página lembra o valor, como faz com o limite.
- **Toda parte final, incluindo o trecho repetido, continua ≤ limite.** A regra principal não muda.
- O recomeço cai no quadro-chave anterior a (fim da parte anterior − N s). Por isso a repetição real pode ser um pouco maior que N, o que o usuário aceitou.
- Pode sair uma parte a mais, e o corte fica um pouco mais lento. O usuário também aceitou as duas coisas.

## Não-objetivos
- Repetição exata ao segundo (exigiria reprocessar o vídeo).

## Anti-objetivos
- Parte acima do limite.
- Trecho do vídeo que não aparece em nenhuma parte.
- Corte que trava ou entra em laço com limites pequenos.

## Abordagens
- A) Cortar cada parte separadamente com `-ss início -t duração -c copy`. Descartada nos testes: em MKV e WebM a busca recuava um quadro-chave a mais.
- B) Cortar em pedaços em todas as fronteiras e juntar os pedaços de cada parte (`concat`). Implementada e depois descartada na revisão: congelava vídeo com legenda, falhava com anexos/timecode e travava o ffmpeg.wasm (uma execução por parte; ele degrada após ~100 execuções).
- **C) Partes em 2 "camadas" sem sobreposição interna, cada camada numa única passada do muxer `segment`.** **Escolhida.** Uma parte nunca começa antes do fim da penúltima, então as partes ímpares não se tocam entre si, nem as pares. Cada passada entrega as partes da sua camada inteiras, com o mesmo corte já testado em dezenas de formatos. São 2 passadas com recuo e 1 sem recuo.

## Decisões (minhas, corrija se quiser)
- **Valores do campo:** de 0 a 60 segundos, aceitando decimais com vírgula ("2,5"). Fora dessa faixa, o botão fica desabilitado.
- **Recuo reduzido automaticamente:** se o recuo pedido não couber no limite, ou se ele for maior que cerca de metade de uma parte (uma parte nunca começa antes do fim da penúltima), a página reduz o recuo daquela emenda. Assim o número de partes no máximo dobra. Se nem sem recuo couber, mostra o erro de hoje, "Limite pequeno demais…".
- **Um só caminho de corte:** com 0 s, há só uma camada e uma passada, o mesmo corte de antes.
- **Trecho de cada parte na lista:** a lista de resultados passa a mostrar o trecho do vídeo original que cada parte cobre, por exemplo `00:00 – 05:00` e `04:55 – 10:00`, para facilitar a conferência.
- **Tentativas:** a conferência do tamanho real e as novas tentativas com margem maior continuam valendo, como hoje.

## Fica a cargo de quem construir
- O detalhe dos argumentos do FFmpeg (busca exata no quadro-chave, vídeo com início ≠ 0), verificado por testes com vídeos reais.
