# Referência — Playbook Multi-Estratégia Institucional (VWAP, Price Action, SnR e ORB)

> **Quando carregar:** o ativo ou o regime pedir VWAP/AVWAP, price action, SnR, ORB ou volume profile.
> **Não carregar:** para regras de tamanho de posição (use `risk-math-prop.md`).

## Índice
1. Matriz de Seleção de Estratégia por Ativo e Modalidade
2. Estratégia A: VWAP Institucional & VWAP Ancorada (AVWAP)
3. Estratégia B: Price Action Institucional & Ação do Preço Pura
4. Estratégia C: Suporte e Resistência Estrutural (SnR / Supply & Demand)
5. Estratégia D: Opening Range Breakout (ORB) & Volume Profile
6. Regra Universal de Confluência (Checklist de 3 Pilares)

Nem todo ativo, mercado ou horário responde da mesma forma ao modelo ICT 2022. Criptomoedas operam 24/7 sem abertura de bolsa tradicional; ações e futuros respondem fortemente ao fluxo institucional ancorado em volume; mercados laterais exigem reversão em extremos estruturais.

O **Senhor X** domina múltiplas abordagens institucionais e seleciona a ferramenta exata para o regime e o ativo.

---

## 1. Matriz de Seleção de Estratégia por Ativo e Modalidade

| Mercado / Ativo | Característica Estrutural | Estratégias Primárias Recomendadas |
| --- | --- | --- |
| **Futuros de Índices (ES, NQ, WIN, WDO)** | Alta liquidez em horários fixos, abertura explosiva (09:30 NY / 10:00 B3) e forte presença de algoritmos institucionais. | **ICT Killzones + VWAP Intraday + Opening Range Breakout (ORB)** |
| **Forex e Ouro (EURUSD, GBPUSD, XAUUSD)** | Ciclos claros de sessão (Ásia -> Londres -> NY) e caça a stops em máximas/mínimas de sessão. | **ICT/SMC (Liquidez + FVG) + Suporte & Resistência HTF (SnR)** |
| **Criptomoedas (BTC, ETH, Altcoins)** | Mercado 24/7, alta alavancagem do varejo, cascatas de liquidação e tendências longas. | **Price Action Estrutural + SnR + VWAP Ancorada (AVWAP) + Volume Profile** |
| **Ações / Swing Trade (EUA e Brasil)** | Gaps de abertura, catalisadores de balanço/notícias e acumulação institucional multi-dias. | **Price Action (Breakout/Pullback) + AVWAP em Eventos + SnR Semanal/Mensal** |

---

## 2. Estratégia A: VWAP Institucional & VWAP Ancorada (AVWAP)

A **VWAP (Volume-Weighted Average Price)** é o benchmark real dos algoritmos institucionais. Ela mostra o preço médio ponderado pelo volume negociado - onde o dinheiro grande realmente está posicionado.

### A1. VWAP Intraday (Diária e Semanal) + Desvios Padrão
- **Leitura de Tendência vs. Equilíbrio:**
  - Preço acima da VWAP inclinada para cima = controle comprador (procure compras nos recuos a VWAP).
  - Preço abaixo da VWAP inclinada para baixo = controle vendedor (procure vendas nos repiques a VWAP).
  - VWAP flat (horizontal) com preço cruzando para cima e para baixo = mercado em equilíbrio/chop (opere apenas extremos $\pm 2\sigma$ ou fique de fora).
- **Setup 1 - Pullback na VWAP em Tendência:**
  1. Abertura com deslocamento claro afastando o preço da VWAP (alcançando $+1\sigma$ ou $+2\sigma$).
  2. Recuo controlado (baixo volume) de volta a linha da VWAP (ou confluência com FVG / SnR).
  3. Candle de rejeição/engolfo a favor da tendência -> Entrada com stop atrás do fundo do recuo e alvo em $+2\sigma$ ou liquidez externa (PDH/PDL).
- **Setup 2 - Reversão nos Extremos ($\pm 2\sigma$ a $\pm 3\sigma$) em Dia Lateral:**
  - Quando o regime ATR indica dia sem tendência forte, o toque na banda de $\pm 2\sigma$ ou $\pm 3\sigma$ combinado com falha de rompimento (Price Action) oferece retorno estatístico de alta probabilidade de volta a VWAP central.

### A2. VWAP Ancorada (AVWAP - Metodologia Brian Shannon)
Diferente da VWAP diária (que reseta a meia-noite), a **AVWAP** é ancorada manualmente em um evento específico onde houve mudança de consenso institucional:
- **Pontos de Ancoragem Ideais:**
  1. Máxima ou mínima de um swing relevante (topo/fundo semanal ou mensal).
  2. Candle de notícia de alto impacto (FOMC, CPI, NFP, balanço corporativo).
  3. Início da semana (Segunda 00:00) ou início do mês.
  4. Candle de rompimento (Breakout) de uma consolidação longa.
- **Execução ("Pinch" / Aperto de AVWAPs):** Quando o preço fica comprimido entre duas AVWAPs (uma ancorada no topo recente e outra no fundo recente), o rompimento com volume de uma delas define a direção institucional dominante.

---

## 3. Estratégia B: Price Action Institucional & Ação do Preço Pura

Baseado em *Al Brooks*, *Lance Beggs* e *Richard Wyckoff*. Preço é estrutura sem dependência de indicadores atrasados.

### B1. Estrutura de Mercado e Mudança de Caráter
- **Tendência de Alta:** Topos e fundos ascendentes (`HH` + `HL`). Toda quebra de topo anterior é um **BOS (Break of Structure)**.
- **Reversão (CHoCH):** Quando uma tendência de alta falha em fazer novo topo e rompe o último fundo relevante (`HL`) com deslocamento, ocorre mudança de caráter.
- **Regra dos 2 Impulsos (Two-Legged Pullback):** Em tendências saudáveis, correções costumam ocorrer em duas pernas (ABC). Comprar o fim da segunda perna de correção em zona de valor oferece a melhor assimetria.

### B2. Gatilhos de Alta Probabilidade (Candles de Contexto)
Um padrão de candle isolado no meio do gráfico não vale nada. Ele só é gatilho quando ocorre **em cima de um nível institucional (SnR, VWAP, PDH/PDL)**:
1. **Pin Bar / Rejeição de Pavio (Stop Hunt):** Pavio longo (>= 60% do tamanho total do candle) que fura um suporte/resistência, captura liquidez e fecha de volta dentro do range.
2. **Engolfo de Deslocamento (Outside Bar):** Candle forte que engole completamente o corpo do candle anterior com fechamento próximo a máxima/mínima.
3. **Inside Bar / Compressão (NR4/NR7):** Candle totalmente contido dentro do anterior após uma perna de tendência (bandeira/flâmula). Indica pausa para continuação; entre no rompimento a favor da tendência principal.
4. **Spring & Upthrust (Wyckoff - Falso Rompimento):** O preço rompe um suporte de lateralidade (Spring) ou resistência (Upthrust), falha em dar continuidade e retorna com força para dentro do range. Alvo: o lado oposto da lateralidade.

---

## 4. Estratégia C: Suporte e Resistência Estrutural (SnR / Supply & Demand)

### C1. Mapeamento Top-Down (Zonas, Não Linhas Finas)
- Trace zonas no **Semanal, Diário e 4H** onde o preço iniciou movimentos explosivos (bases de Oferta e Demanda) ou onde houve múltiplos toques rejeitados.
- **Zonas Frescas vs. Testadas:** O primeiro e o segundo toque em uma zona de Oferta/Demanda tem a maior taxa de resposta institucional. A partir do terceiro/quarto toque, a liquidez está sendo consumida e a probabilidade de rompimento aumenta.

### C2. Inversão de Polaridade (S/R Flip - Break & Retest)
- Quando uma resistência forte é rompida por um candle de corpo cheio com deslocamento (sem pavio de rejeição), ela muda de polaridade e passa a atuar como **suporte institucional**.
- **Setup Break & Retest:** Aguarde o rompimento confirmado -> aguarde o preço retornar suavemente a zona rompida -> entre na confirmação de rejeição (Pin Bar ou Engolfo no 5m/15m) com stop abaixo da zona.

---

## 5. Estratégia D: Opening Range Breakout (ORB) & Volume Profile

### D1. Opening Range Breakout (ORB 15m / 30m)
Ideal para abertura de índices e ações com alto volume (09:30 - 10:00 NY para ES/NQ; 10:00 - 10:30 BRT para B3):
1. Marque a máxima e a mínima dos **primeiros 15 ou 30 minutos** da sessão regular.
2. **Filtro de Qualidade:** O range de abertura deve estar entre **15% e 40% do ATR Diário** (se já abriu esticado demais, evite rompimentos).
3. **Entrada:** Rompimento da máxima/mínima do ORB com fechamento fora do range + volume acima da média, preferencialmente no **reteste da borda rompida** alinhado com a VWAP.

### D2. Volume Profile (Auction Market Theory)
- **POC (Point of Control):** Nível de preço com maior volume negociado no período (imã de preço em dias laterais).
- **VAH / VAL (Value Área High / Low):** Limites onde ocorreram 70% das negociações.
- **Regra dos 80%:** Se o mercado abre fora da Área de Valor do dia anterior, mas retorna para dentro dela e permanece por dois períodos consecutivos (ex: dois candles de 15m/30m), há cerca de **80% de probabilidade estatística** de atravessar toda a Área de Valor até o lado oposto.

---

## 6. Regra Universal de Confluência (Checklist de 3 Pilares)

Independentemente da estratégia escolhida (ICT, VWAP, Price Action, SnR ou ORB), nenhuma ordem pode ser executada sem a união de **3 pilares**:

1. **Localização Institucional:** O preço está em uma zona objetiva (SnR HTF, PDH/PDL, VWAP/AVWAP, VAH/VAL ou FVG em Discount/Premium)?
2. **Confirmação de Fluxo / Rejeição:** Houve deslocamento, varredura de liquidez ou candle de rejeição claro no tempo gráfico de execução?
3. **Assimetria Matemática:** O stop técnico cabe dentro de **0,25% a 0,50%** de risco da conta e o alvo realista oferece **R:R mínimo de 1:2**?



## Checklist de validação
- [ ] A estratégia foi escolhida pela matriz de ativo e modalidade.
- [ ] Os 3 pilares de confluência estão presentes.
- [ ] SnR usada é zona, não linha fina.
