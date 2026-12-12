# Referência — Detectar Anomalia nos Dados

> **Quando carregar:** o usuário desconfia de erro na planilha, valor fora do padrão ou lançamento duplicado.
> **Não carregar:** para resumo geral dos dados; use `csv_analyzer.md`.

## Índice
1. O que conta como anomalia
2. Métodos simples
3. Duplicata e lançamento repetido
4. Valor fora de faixa
5. Mudança de padrão no tempo
6. Exemplo de varredura
7. Checklist de validação

## 1. O que conta como anomalia
- Valor muito acima ou abaixo do histórico.
- Data impossível: 31 de fevereiro, ano 202.
- Duplicata de nota ou pedido.
- Categoria vazia ou “outros” em excesso.
- Número negativo onde não deveria existir.
- Registro com valor zero em coluna obrigatória.

Anomalia é sinal para conferir, não prova de erro. Diga isso ao usuário.

## 2. Métodos simples
- **Faixa:** mínimo e máximo aceitável por categoria.
- **Desvio:** valor acima de 3 desvios-padrão da média.
- **Percentil:** acima do percentil 99.
- **Regra de negócio:** desconto acima de 30%, frete acima de 15% do pedido.
- **Comparação:** mesmo cliente, mesmo dia, valor diferente.

Comece pela regra de negócio. É a mais fácil de explicar e a que menos dá falso positivo.

## 3. Duplicata e lançamento repetido
Procure por chave: número de nota, pedido, comprovante, combinação de data + valor + fornecedor.

Atenção: compra legítima repetida no mesmo dia existe. Confirme antes de apagar.

Registre sempre: quantas linhas, qual critério e qual valor total envolvido.

## 4. Valor fora de faixa
Defina faixa por categoria com o histórico, não com achismo:

- Alimentação: R$ 50 a R$ 800 por lançamento.
- Transporte: R$ 10 a R$ 400.
- Moradia: valor fixo mensal.

Um lançamento de R$ 4.500 em alimentação é anomalia até prova contrária.

## 5. Mudança de padrão no tempo
Compare semana a semana e mês a mês. Mudança abrupta de 40% merece pergunta.

Causas comuns: campanha, mudança de fornecedor, erro de importação, lançamento em dobro.

## 6. Exemplo de varredura
**Base:** 2.400 lançamentos de 6 meses.

**Achados**
1. 6 linhas com data inválida (31/02 e 00/00).
2. 9 duplicatas por nota fiscal, somando R$ 7.320.
3. 4 lançamentos de alimentação acima de R$ 1.500.
4. 1 valor negativo em “receita”.
5. Categoria vazia em 3% das linhas.
6. Gasto com fornecedor X subiu 62% em maio.

**Tratamento sugerido:** corrigir data pelo comprovante; remover duplicata após confirmação; revisar os 4 lançamentos altos com o usuário; investigar o fornecedor X.

**Impacto:** R$ 7.320 de duplicata representam 4,1% do total do período.

## Checklist de validação
- [ ] Regras de negócio aplicadas primeiro.
- [ ] Duplicata confirmada antes de remover.
- [ ] Faixa definida com histórico.
- [ ] Impacto financeiro calculado.
- [ ] Nenhuma linha apagada sem registro.
