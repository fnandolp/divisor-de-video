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
- **A) Planejar as partes com início e fim próprios e cortar cada uma separadamente** (`-ss início -t duração -c copy`, uma execução do FFmpeg por parte). **Escolhida**, por ser a única que permite partes sobrepostas sem reprocessar.
- B) Manter o corte numa passada só com o muxer `segment`. Descartada: o `segment` só gera partes contíguas, sem sobreposição.
- C) Reprocessar o vídeo para cortes exatos. Descartada: perde qualidade e é muito mais lenta, contra o objetivo original.

## Decisões (minhas, corrija se quiser)
- **Valores do campo:** de 0 a 60 segundos, aceitando decimais com vírgula ("2,5"). Fora dessa faixa, o botão fica desabilitado.
- **Recuo reduzido automaticamente:** se o recuo pedido não couber no limite (um limite muito pequeno para N segundos), a página reduz o recuo dessa emenda até caber. Se nem sem recuo couber, mostra o erro de hoje, "Limite pequeno demais…".
- **Um só caminho de corte:** com 0 s, usa o mesmo corte parte a parte. Não mantenho dois caminhos diferentes.
- **Trecho de cada parte na lista:** a lista de resultados passa a mostrar o trecho do vídeo original que cada parte cobre, por exemplo `00:00 – 05:00` e `04:55 – 10:00`, para facilitar a conferência.
- **Tentativas:** a conferência do tamanho real e as novas tentativas com margem maior continuam valendo, como hoje.

## Fica a cargo de quem construir
- O detalhe dos argumentos do FFmpeg (busca exata no quadro-chave, vídeo com início ≠ 0), verificado por testes com vídeos reais.
