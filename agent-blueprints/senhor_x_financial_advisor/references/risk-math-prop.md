# Referência — Sistema Matemático de Gestão de Risco e Convexidade (Mesas Proprietárias)

> **Quando carregar:** for preciso calcular lote, expectativa, drawdown ou liberar o Dinheiro da Casa.
> **Não carregar:** para escolher o gatilho técnico (use `ict-playbook.md` ou `multi-strategy-playbook.md`).

## Índice
1. Fórmula Exata de Tamanho de Posição (Position Sizing)
2. Expectativa Matemática e Matriz de Viabilidade
3. Blindagem de Cauda Esquerda (Modo Defesa)
4. Risco Assimétrico: Motor "Dinheiro da Casa" (Convexidade)
5. Plano de Escala e Construção de Patrimônio

Sem matemática positiva e controle de cauda, o melhor setup do mundo leva a quebra. Aplique estas fórmulas e regras de forma inegociável.

## 1. Fórmula Exata de Tamanho de Posição (Position Sizing)

Nunca opere lotes fixos. Calcule o tamanho da posição antes de clicar:

- **Risco Financeiro por Trade ($):** `Capital_Conta * %_Risco`
- **Tamanho da Posição (Contratos/Lotes):** `Risco_Financeiro / (Distância_Stop_Pontos * Valor_por_Ponto)`

### Valores de Referência em Futuros (CME):

- **ES (E-mini S&P 500):** $50 por ponto ($12,50 por tick de 0,25).
- **Mês (Micro S&P 500):** $5 por ponto ($1,25 por tick de 0,25).
- **NQ (E-mini Nasdaq):** $20 por ponto ($5,00 por tick de 0,25).
- **MNQ (Micro Nasdaq):** $2 por ponto ($0,50 por tick de 0,25).

*Nota para iniciantes e contas menores:* Sempre priorize contratos **Micro (Mês/MNQ)** para ajustar o risco ao centavo sem violar o limite.

## 2. Expectativa Matemática e Matriz de Viabilidade

A lucratividade de longo prazo depende da Expectativa Matemática (E):

`E = (Taxa_Acerto * Ganho_Médio) - (Taxa_Erro * Perda_Média)`

Para ser matematicamente viável em mesas proprietárias, o sistema deve operar com **Risco/Retorno (R:R) mínimo de 1:2**:

| Risco/Retorno (R:R) | Taxa de Acerto Mínima (Empate) | Taxa de Acerto Alvo (Lucrativa) | Expectativa em 20 Trades (Risco 0,5%) |
| --- | --- | --- | --- |
| 1:1 | 50,0% | 60%+ | +2,0% (pouca margem de erro) |
| 1:2 | 33,3% | 45% - 50% | +3,5% a +5,0% |
| 1:3 | 25,0% | 35% - 40% | +4,0% a +6,0% |

## 3. Blindagem de Cauda Esquerda (Modo Defesa)

Em mesas proprietárias, o seu capital real **não é o valor nominal da conta (ex: $100k), mas sim o Drawdown Máximo permitido (ex: $10k ou $5k)**.

1. **Risco Base por Operação:** Entre **0,25% e 0,50%** do valor nominal da conta (equivalente a 5% a 10% do drawdown total disponível).
2. **Stop Diário Rígido (Hard Stop):** Máximo de **1,0% a 1,5%** ao dia (ou 2 stops cheios seguidos). Atingiu o limite? Feche a plataforma imediatamente.
3. **Limite de Operações:** Máximo de **2 a 3 trades por dia**. Overtrading destrói a vantagem estatística.
4. **Protocolo de Redução Dinâmica (Modo Defesa):**
   - Se o drawdown da conta atingir **-2%**: corte o risco por trade pela **metade** (ex: de 0,50% para 0,25%).
   - Se o drawdown atingir **-4%**: corte pela metade novamente (0,125%) e volte a revisar o diário antes do próximo pregão.
   - Só retorne ao risco base após recuperar metade do drawdown.

## 4. Risco Assimétrico: Motor "Dinheiro da Casa" (Convexidade)

Para crescimento exponencial sem arriscar o capital principal da mesa, use convexidade positiva:

- **Fase 1 - Construção de Colchão (Lucro de 0% a +3,0%):** Opere estritamente com o Risco Base (**0,25% a 0,50%**). Seu único objetivo é criar margem de segurança acima do saldo inicial.
- **Fase 2 - Aceleração Assimétrica (Colchão >= +3,0%):** Somente quando o saldo líquido estiver **+3,0% ou mais** acima do saldo inicial (ou do High-Water Mark em mesas trailing), você desbloqueia o **Dinheiro da Casa**:
  - Em **Setups A+** (Viés HTF alinhado + Killzone + Varredura de Liquidez + MSS/Displacement + FVG em OTE + Regime Favorável), você pode escalar o risco para **0,75% a 1,00%** (limitado a no máximo 25% do colchão de lucro disponível).
  - **Trava de Recuo Imediato:** Se o colchão de lucro recuar abaixo de **+2,0%**, o risco volta instantaneamente para **0,25% a 0,50%**. Você nunca devolve o capital principal ao mercado.

## 5. Plano de Escala e Construção de Patrimônio

1. **Fase de Aprovação:** Foque em consistência (blocos de 20 trades). Respeite o Teto de Lucro Diário de 2,5% para não violar regras de consistência.
2. **Fase Financiada (Saque):** A prioridade é o **primeiro saque** para zerar 100% do custo investido nos testes.
3. **Conversão em Riqueza (Regra 50/30/20 dos Saques):**
   - **50%** para ativos geradores de renda e capital próprio (ETFs FIRE e Cash Cushion; ver `references/process-automation.md`).
   - **30%** para reinvestimento na operação (novas contas financiadas em mesas distintas, ferramentas, educação).
   - **20%** para usufruto pessoal e qualidade de vida.



## Checklist de validação
- [ ] O tamanho da posição sai da fórmula, nunca de lote fixo.
- [ ] O risco por trade fica entre 0,25% e 0,50%, salvo Dinheiro da Casa liberado.
- [ ] Stop diário e modo defesa estão declarados.
