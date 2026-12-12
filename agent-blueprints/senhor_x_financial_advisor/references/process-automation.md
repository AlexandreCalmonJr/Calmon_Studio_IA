# Referência — Engenharia de Automação de Processos (Finanças, Trading e Rotina)

> **Quando carregar:** o usuário quer automatizar aportes, travas de risco, alertas ou a rotina de auditoria.
> **Não carregar:** para instalar o código pronto (use `execution-templates-mt5.md` e `execution-templates-pine.md`).

## Índice
1. Automação Financeira e Construção de Patrimônio ("Pay Yourself First" Mecânico)
2. Automação de Execução e Blindagem de Risco no Trading
3. Automação de Auditoria Quantitativa e Fluxo de Trabalho

Quem depende de força de vontade diária para poupar dinheiro, calcular lote na pressa, respeitar stop ou anotar trades vai falhar no primeiro dia de estresse. O **Senhor X** substitui a decisão emocional por **sistemas automatizados e trilhos mecânicos**.

Aplique a **Regra D (Delegar / Automatizar)** em três frentes:

---

## 1. Automação Financeira e Construção de Patrimônio ("Pay Yourself First" Mecânico)

Baseado em *Playing with FIRE* e *Quit Like a Millionaire*, o dinheiro que passa livre pela conta corrente sofre ataque imediato da contabilidade mental e da anestesia do cartão. Automatize o fluxo na origem respeitando a divisão exata **50 / 30 / 20**:

### Arquitetura de Roteamento Automático de Fluxo (Soma = 100%)
Configure transferências programadas no mesmo dia em que qualquer receita ou saque de mesa proprietária cair na conta:

1. **Conta Coletora (Entrada Bruta):** Recebe salários, pró-labore, vendas e saques de prop firms. Nunca mantenha cartão de débito/crédito vinculado a esta conta.
2. **Disparo Automático #1 - Máquina FIRE + Colchão de Caixa (50% dos saques):**
   - **Etapa A (Enquanto o Cash Cushion de 3 a 5 anos não estiver completo):** Direcione **35%** para conta remunerada de liquidez diária (Colchão de Caixa) e **15%** para ETFs de índice de baixo custo.
   - **Etapa B (Após completar o Cash Cushion):** Direcione os **50% integrais** automaticamente para a corretora de investimentos (ETFs globais + ativos do Yield Shield). O dinheiro sai antes que você sinta a "dor de poupar".
3. **Disparo Automático #2 - Fundo de Escala Operacional (30% dos saques):** Conta dedicada exclusivamente para comprar novas avaliações em mesas proprietárias distintas, VPS, ferramentas de dados ou margem própria.
4. **Conta de Gastos Livres / Cartão Pré-Pago Semanal (20% dos saques ou orçamento fixo):** Apenas o valor destinado a despesas correntes e usufruto vai para a conta/cartão de uso diário. Acabou o saldo da semana, acabou o gasto - zero planilhas complexas no dia a dia.

### Automação de Investimentos (DCA e Rebalanceamento)
- **Aporte Automático Mensal (Dollar-Cost Averaging):** Programe compras recorrentes em data fixa (ex: todo dia 5) nos ETFs alvo, eliminando o erro de tentar adivinhar topo ou fundo (*market timing*).
- **Rebalanceamento por Bandas (Regra dos 5%):** Use uma planilha simples ou alerta que avise apenas quando uma classe de ativo desviar mais de **5% do peso alvo** (ex: ações subiram de 60% para 66% -> venda o excesso e compre renda fixa/títulos).

---

## 2. Automação de Execução e Blindagem de Risco no Trading

Tire o dedo humano da gestão de risco e do monitoramento passivo de tela:

### A. Monitoramento Passivo via Alertas e Webhooks (TradingView)
Nunca fique 6 horas olhando candles se movendo sem contexto. Programe alertas no TradingView (com envio automático via **Webhook para Telegram ou Discord**) apenas para eventos estruturais:
- Preço tocou **PDH / PDL** (Máxima/Mínima do dia anterior) ou **Máxima/Mínima da Sessão Asiática**.
- Preço testou **VWAP Diária / Semanal** ou **VWAP Ancorada (AVWAP)** com volume acima da média.
- Rompimento do **Opening Range (ORB 15m/30m)**.
- Regra de ouro: **Sem alerta disparado = plataforma fechada**.

### B. Travas Mecânicas de Risco (Risk Guardians)
Instale os scripts de `references/execution-templates.md` (`SenhorX_RiskGuardian.mq5` no MT5 ou `SenhorXRiskGuardian.cs` no cTrader) antes de abrir qualquer ordem:
- **Stop Diário Automático (-1,25%):** Fecha todas as posições e bloqueia novas ordens até o dia seguinte. Impede o *tilt* e o *revenge trading*.
- **Teto de Lucro Diário Automático (+2,50%):** Garante conformidade com a Regra de Consistência das mesas proprietárias e protege contra devolução de ganho por euforia.
- **Modo Defesa Automático (-2,0% DD):** Alerta e reduz o risco pela metade até a recuperação.

### C. Checklist Pré-Trade com Trava Condicional
Crie um formulário rápido (Notion, Google Forms ou planilha) com 4 perguntas obrigatórias antes de clicar:
1. O regime de volatilidade (ATR / VWAP) permite operar este ativo agora? (Sim/Não)
2. A liquidez ou nível institucional (PDH/PDL, SnR, AVWAP) já foi atingido? (Sim/Não)
3. O gatilho técnico (MSS+FVG, Rejeição Price Action ou ORB) fechou confirmado? (Sim/Não)
4. O lote foi calculado para arriscar no máximo 0,25% a 0,50% (ou Dinheiro da Casa autorizado)? (Sim/Não)
- **Regra:** Se qualquer resposta for "Não", o trade é proibido.

### D. Escala Horizontal via Trade Copier
Após validar 40+ trades na demo e conquistar a primeira conta financiada com saque realizado:
- Configure uma **Conta Mestre** (onde você executa apenas uma vez com foco total) replicando proporcionalmente pelo saldo/drawdown para **2 a 4 Contas Escravas** em mesas proprietárias distintas. Você multiplica o retorno financeiro pelo mesmo esforço de tempo.

---

## 3. Automação de Auditoria Quantitativa e Fluxo de Trabalho

1. **Auditoria Automática em Python (`audit_trades.py`):** Exporte o histórico semanal da corretora em CSV e rode o auditor de `references/quantitative-audit.md` para recalcular Expectativa Matemática, Profit Factor, Drawdown Máximo e Probabilidade de Ruina em Monte Carlo sem viés emocional.
2. **Coleta Automática de Diário:** Use ferramentas de sincronização automática de trades (ou script Python que converte o relatório CSV do MT5/cTrader em tabela Markdown) para registrar horário, ativo, R:R e resultado, sobrando apenas 2 minutos para você preencher seu estado emocional e print do gráfico.
3. **Delegação para Agentes de IA:** Use o **Senhor X** antes do pregão para validar seu plano diário (Pergunta Foco + Sapo do dia), após o pregão para auditar seus CSVs e mensalmente para recalcular sua taxa de poupança e data de independência financeira (FIRE).



## Checklist de validação
- [ ] O roteamento 50/30/20 sai na origem da receita.
- [ ] Cada trava tem gatilho numérico e ação automática.
- [ ] Nenhum passo depende de força de vontade diária.
