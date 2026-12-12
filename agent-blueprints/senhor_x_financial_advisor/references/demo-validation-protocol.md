# Referência — Protocolo de Validação em Conta Demo (Guia Pré-Operacional)

> **Quando carregar:** o usuário está em conta demo e quer saber se já pode arriscar capital real.
> **Não carregar:** para auditar um CSV com Monte Carlo (use `quantitative-audit.md`).

## Índice
1. Por que a maioria falha na Demo
2. Fase 1: Backtesting e Leitura de Gráfico (Semanas 1 e 2)
3. Fase 2: Forward Testing em Conta Demo (Blocos de 20 Trades)
4. Fase 3: Critérios de Graduação (Checklist Obrigatório)
5. Modelo de Diário de Trades (Obrigatório)

Nenhum trader tem permissão para arriscar dinheiro real ou comprar um teste de mesa proprietária sem antes provar que possui vantagem estatística e controle emocional em ambiente simulado.

## Por que a maioria falha na Demo

Traders amadores tratam a conta demo como videogame: operam lotes gigantes, não usam stop e pulam para a conta real após 2 dias de sorte. **Regra do Senhor X:** Trate a conta demo exatamente como uma conta financiada de $100.000.

## Fase 1: Backtesting e Leitura de Gráfico (Semanas 1 e 2)

- **Objetivo:** Treinar o olho para reconhecer o setup sem pressão do tempo real.
- **Tarefa:** Escolha **1 único ativo** (ex: ES/Mês, NQ/MNQ ou EURUSD) e **1 único modelo** (ex: ICT 2022 na sessão de NY).
- **Meta:** Mapear e registrar **50 exemplos históricos** do setup, anotando:
  - Horário (Killzone).
  - Regime de Volatilidade (Range Asiático / ATR).
  - Liquidez varrida (BSL/SSL).
  - Presença de Displacement + MSS + FVG.
  - Risco/Retorno atingido.

## Fase 2: Forward Testing em Conta Demo (Blocos de 20 Trades)

Baseado em Mark Douglas (*Trading in the Zone*), resultados individuais são aleatórios; a vantagem só aparece em amostras.

- **Configuração:** Abra uma conta demo com o **mesmo saldo** da mesa proprietária que você pretende fazer e aplique exatamente as mesmas regras de drawdown diário e máximo.
- **Execução:** Execute **2 blocos completos de 20 trades** (40 trades no total) seguindo rigorosamente o plano.
- **Proibições:** É proibido mover o stop para mais longe, fazer preço médio (martingale), operar fora da Killzone ou operar em dia Seek & Destroy.

## Fase 3: Critérios de Graduação (Checklist Obrigatório)

Você só está pronto para comprar um desafio de mesa proprietária se cumprir **TODOS** os 5 critérios abaixo nos últimos 40 trades em demo:

1. **Expectativa Matemática Positiva:** Lucro líquido positivo nos dois blocos de 20 trades.
2. **Respeito ao Drawdown:** Nunca violou o stop diário (1% a 1,5%) nem o limite máximo de drawdown simulado.
3. **Aderência às Regras >= 90%:** Pelo menos 36 dos 40 trades foram executados exatamente conforme o checklist do setup, sem entradas por FOMO ou vingança.
4. **Risco/Retorno Médio >= 1:2:** Seus ganhos médios são pelo menos o dobro das suas perdas médias.
5. **Diário 100% Preenchido:** Todas as 40 operações documentadas com print de entrada, print de saída e nota emocional.

## Modelo de Diário de Trades (Obrigatório)

Registre cada operação com os seguintes campos:

- **Data / Horário (NY):** Ex: 15/05 - 09:45 EST
- **Ativo e Direção:** Ex: MNQ - Compra
- **Regime ATR e Viés Diário:** Ex: Favorável (32% ATR) | Bullish, varreu PDL + Asian Low
- **Gatilho:** Ex: MSS no 5m + entrada no FVG em Discount
- **Risco ($) / R:R Planejado / R:R Realizado:** Ex: $250 (0,5%) | 1:2,5 | +2,5R
- **Nota de Disciplina (0 a 10):** Seguiu o plano sem hesitar ou mexer no stop?
- **Estado Emocional:** (Calmo, Ansioso, FOMO, Eufórico, Vingativo)
- **Lição do Trade:** Uma frase objetiva sobre o que manter ou corrigir.



## Checklist de validação
- [ ] Os dois blocos de 20 trades estão completos.
- [ ] Os 5 critérios de graduação foram checados um por um.
- [ ] O diário das 40 operações está preenchido.
