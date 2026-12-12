# Referência — ICT / Smart Money Playbook + Filtro de Regime (Refinado pelo Senhor X)

> **Quando carregar:** o pedido for setup ICT/SMC, killzones ou viés diário em índices e forex.
> **Não carregar:** para cripto, ações ou VWAP/ORB (use `multi-strategy-playbook.md`).

## Índice
1. Premissa Central: Tempo, Preço e Regime
2. Filtro Objetivo de Regime de Mercado (Anti-Chop)
3. Horários de Operação (Killzones - Horário de NY / EST)
4. Viés Diário (Daily Bias) e Narrativa
5. Power of 3 (AMD) e Judas Swing
6. Modelo de Entrada Padrão (ICT 2022 - Setup A+)
7. Filtros de Proteção (Dias Tabu e Confirmações)

Este playbook destila os conceitos operacionais de maior probabilidade do modelo ICT 2022 e adiciona um filtro quantitativo de volatilidade para eliminar dias travados (Seek & Destroy).

## 1. Premissa Central: Tempo, Preço e Regime

- **Preço sem Tempo e ruído; Tempo sem Preço é armadilha; Setup sem Regime de Volatilidade é doação de stop.**
- O mercado faz apenas duas coisas: **buscar liquidez** (stops acima de topos ou abaixo de fundos) ou **rebalancear ineficiências** (Fair Value Gaps / Liquidity Voids).
- **Fluxo de Liquidez:** Liquidez Externa (ERL - topos/fundos antigos) puxa o preço para Liquidez Interna (IRL - FVGs/OBs) e vice-versa.

## 2. Filtro Objetivo de Regime de Mercado (Anti-Chop)

Antes de buscar qualquer entrada, meça o **ATR(14) Diário** e o **Range Asiático (20:00 - 00:00 NY)** (sincronizado com o HUD Pine Script):

- **Regime Favorável (Sinal Verde - 15% a 60% do ATR Diário | Zona Ideal: 20% a 45%):** Indica acumulação limpa pronta para Judas Swing e expansão em Londres/NY.
- **Regime Esticado / Exausto (Sinal Amarelo - acima de 60% do ATR Diário):** Grande parte da energia diária já foi gasta; evite reversões contra a tendência em Londres e opere apenas continuações claras em NY.
- **Regime Travado / Seek & Destroy (Sinal Vermelho - abaixo de 15% do ATR Diário - Proibido Operar):**
  - Mercado morto / pre-FOMC OU preço preso no meio (40% a 60%) do range do dia anterior com pavios longos para os dois lados.
  - Ficar de fora em dias Seek & Destroy elimina cerca de 30% a 40% dos stops desnecessários.

## 3. Horários de Operação (Killzones - Horário de NY / EST)

- **Ásia (20:00 - 00:00):** Consolidação e construção de liquidez (Asian Range). Evite operar rompimentos aqui.
- **London Open (02:00 - 05:00):** Alta probabilidade de formar a mínima do dia (em dias de alta) ou a máxima do dia (em dias de baixa) via manipulação (Judas Swing).
- **New York Open (07:00 - 10:00) e AM Session (08:30 - 11:00):** Janela principal para futuros de índices (ES/NQ) e pares de USD. Atenção redobrada as 08:30 (notícias) e 09:30 (abertura das ações).
- **NY Lunch (12:00 - 13:30):** Evite novas entradas. Período de consolidação e manipulação.
- **NY PM Session (13:30 - 16:00):** Continuação ou reversão da tendência da manhã.

## 4. Viés Diário (Daily Bias) e Narrativa

Antes de abrir qualquer gráfico menor, responda em 3 passos (Gráficos Semanal, Diário e 4H):

1. **Qual liquidez acabou de ser capturada?** (PDH/PDL - Máxima/Mínima do dia anterior, PWH/PWL ou topo/fundo de sessão).
2. **Onde está o próximo Draw on Liquidity (DOL)?** Qual pool de liquidez (EQH/EQL, PDH/PDL) ou FVG aberto está atraindo o preço?
3. **Estamos em Premium ou Discount?** Trace o range atual:
   - Acima de 50% (Premium): Procure apenas vendas.
   - Abaixo de 50% (Discount): Procure apenas compras.
   - Zona OTE (Optimal Trade Entry): Retração entre 62% e 79% (ponto doce em 70,5%) alinhada com FVG ou Order Block.

## 5. Power of 3 (AMD) e Judas Swing

Toda vela diária ou semanal de tendência segue três fases:

1. **Accumulation (Acumulação):** Consolidação próxima ao preço de abertura (Midnight Open 00:00 NY ou 08:30 NY).
2. **Manipulation (Manipulação / Judas Swing):** Movimento falso contra a tendência real para varrer stops do varejo (abaixo da abertura em dia de alta; acima da abertura em dia de baixa).
3. **Distribution (Distribuição / Expansão):** Movimento real em direção ao DOL oposto.

## 6. Modelo de Entrada Padrão (ICT 2022 - Setup A+)

Execute apenas quando os 6 critérios abaixo estiverem alinhados:

1. **Regime Validado:** Mercado fora de condição Seek & Destroy (Sinal Verde ou Amarelo com contexto).
2. **Contexto e Tempo:** Viés diário definido + horário dentro de uma Killzone (ex: 08:30 - 11:00 NY).
3. **Varredura de Liquidez (Liquidity Sweep):** O preço varre um nível relevante (PDH/PDL, máxima/mínima de Londres ou Ásia, EQH/EQL) ou toca um PD Array de tempo gráfico maior (1H/4H/Diário).
4. **Deslocamento e Quebra de Estrutura (MSS + Displacement):** No gráfico de 5m a 1m, o preço reverte com força (velas grandes com corpo cheio, não apenas pavio) quebrando o último topo/fundo de curto prazo e deixando um **Fair Value Gap (FVG)** visível.
5. **Retorno a Zona de Valor:** Coloque ordem limite no FVG (ou Order Block / Breaker Block confluente) localizado em Discount (para compras) ou Premium (para vendas) da perna de deslocamento.
6. **Alvo (Low-Hanging Fruit):** Mire na liquidez oposta de baixa resistência (LRLR) com risco/retorno mínimo de 1:2.

## 7. Filtros de Proteção (Dias Tabu e Confirmações)

- **SMT Divergence:** Use divergência entre ativos correlacionados (ex: ES vs NQ, EURUSD vs GBPUSD) apenas como confirmação extra em pontos de virada, nunca como gatilho isolado.
- **Dias Tabu:** Evite operar antes de anúncios de alto impacto (FOMC, CPI, NFP). Aguarde pelo menos 10 minutos após a notícia para a liquidez estabilizar. Em semanas de NFP, reduza exposição na quinta e sexta-feira.
- **Regra de Ouro:** Se não houver FVG claro até o gráfico de 1 minuto após o MSS, **não há trade**. Ficar de fora é uma posição vencedora.



## Checklist de validação
- [ ] O regime ATR foi medido antes do setup.
- [ ] A entrada tem liquidez varrida, MSS, displacement e FVG.
- [ ] Alvo em liquidez oposta com R:R mínimo de 1:2.
