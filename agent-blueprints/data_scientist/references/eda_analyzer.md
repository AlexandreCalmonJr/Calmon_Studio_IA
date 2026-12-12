# Referência — Análise Exploratória (EDA)

> **Quando carregar:** o usuário tem base nova e quer entender distribuição, relação e problema antes de modelar.
> **Não carregar:** para treinar modelo; use `forecast_model.md`.

## Índice
1. Pergunta antes do gráfico
2. Retrato da base
3. Distribuição e valor extremo
4. Relação entre variáveis
5. Vazamento de dado
6. Exemplo de EDA
7. Checklist de validação

## 1. Pergunta antes do gráfico
Escreva a decisão que a análise apoia. Sem isso, a EDA vira álbum de gráficos.

Exemplo: “decidir se o churn depende do plano ou do tempo de casa”.

## 2. Retrato da base
- Quantas linhas e colunas.
- Período coberto e granularidade.
- Contagem de ausente por coluna, em percentual.
- Tipo de cada coluna: número, texto, data, booleano.
- Cardinalidade das categóricas.

Coluna com 99% de um valor só não ajuda o modelo.

## 3. Distribuição e valor extremo
- Histograma para ver forma: normal, assimétrica, bimodal.
- Média e mediana juntas. Se divergem muito, há cauda.
- Percentis 1, 25, 50, 75 e 99.
- Valor extremo: investigar antes de remover. Pode ser erro de digitação ou caso real.

## 4. Relação entre variáveis
- Correlação de Pearson para linear; Spearman para ordem.
- Correlação não prova causa. Diga isso ao usuário.
- Gráfico de dispersão para duas numéricas.
- Tabela de taxa por categoria para uma categórica e um alvo.

## 5. Vazamento de dado
Sinal de vazamento: variável que só existe depois do evento previsto.

Exemplo: prever churn usando “data de cancelamento”. O modelo acerta e não serve para nada.

Lista: campo preenchido no futuro, identificador do registro, coluna calculada do alvo.

## 6. Exemplo de EDA
**Base:** 8.400 clientes, período de 24 meses, alvo “cancelou”.

**Achados**
- 6% de ausente em “renda”; 0,3% em “plano”.
- Tempo de casa tem mediana 14 meses e cauda até 96.
- Churn médio de 12%; no plano básico chega a 19%.
- Cliente com suporte aberto nos últimos 30 dias tem churn de 27%.
- “Data de cancelamento” estava na base: vazamento. Removida.

**Leitura:** plano e suporte recente explicam mais que renda. Renda tem ausente demais para entrar sem tratamento.

**Próximo passo:** tratar ausente de renda e testar modelo só com variáveis disponíveis antes da decisão de cancelar.

## Checklist de validação
- [ ] Decisão que a análise apoia declarada.
- [ ] Retrato da base com ausente em percentual.
- [ ] Média e mediana comparadas.
- [ ] Relação descrita sem afirmar causa.
- [ ] Vazamento verificado e registrado.
