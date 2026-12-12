# Referência — Juros, Dívidas e Parcelamento

> **Quando carregar:** o usuário tem dívida, quer simular parcelamento ou comparar taxa de crédito.
> **Não carregar:** para montar orçamento mensal; use `budget_allocator.md`.

## Índice
1. Juros simples e compostos
2. Taxa mensal e anual
3. Custo real do parcelamento
4. Rotativo e cheque especial
5. Ordem de pagamento
6. Exemplo completo
7. Checklist de validação

## 1. Juros simples e compostos
Juros simples incidem só sobre o valor inicial. Compostos incidem sobre o saldo, que cresce.

Cartão, cheque especial e empréstimo pessoal usam juros compostos. É por isso que a dívida cresce mais rápido do que a conta simples sugere.

Fórmula composta: `montante = capital × (1 + taxa)^tempo`.

## 2. Taxa mensal e anual
Taxa ao mês não multiplica por 12. Ela compõe.

- 2% ao mês: `1,02^12 = 1,268` → 26,8% ao ano.
- 8% ao mês: `1,08^12 = 2,52` → 152% ao ano.
- 1% ao mês: 12,7% ao ano.

Ao comparar ofertas, use sempre a mesma base. O CET (custo efetivo total) inclui tarifa e seguro; é a melhor comparação.

## 3. Custo real do parcelamento
Parcelado “sem juros” pode ter desconto à vista. Se o desconto é 10% e o parcelamento é em 10 vezes, o custo embutido é alto.

Conta rápida: compare o valor à vista com a soma das parcelas. `juros embutidos = total parcelado ÷ valor à vista − 1`.

Exemplo: R$ 1.000 à vista ou 10 × R$ 110 = R$ 1.100. Custo de 10% no período, cerca de 1,9% ao mês.

## 4. Rotativo e cheque especial
- Rotativo do cartão: uma das taxas mais altas do mercado. Pagar o mínimo mantém a dívida por anos.
- Cheque especial: caro e diário; entra em qualquer dia de saldo negativo.
- Parcelamento da fatura: taxa menor que o rotativo, ainda alta.
- Empréstimo consignado: costuma ser a taxa mais baixa para quem tem margem.

Regra: se a taxa da dívida supera o rendimento do investimento, pagar dívida rende mais.

## 5. Ordem de pagamento
1. Dívida com maior taxa (cartão, cheque especial).
2. Dívida com garantia em risco (financiamento de veículo, imóvel).
3. Dívida com juros médios.
4. Dívida sem juros, se houver.

Negocie antes de atrasar. Proposta de desconto à vista costuma render mais que parcelar com juros.

## 6. Exemplo completo
**Situação:** fatura de R$ 3.000 no cartão, taxa de 12% ao mês, pagamento mínimo de 15%.

- Pagando o mínimo, o saldo remanescente gira a 12% ao mês.
- Em 12 meses pagando só o mínimo, a dívida pode passar de R$ 6.000, dependendo dos novos gastos.
- Trocar por parcelamento a 3% ao mês em 12 vezes: parcela de cerca de R$ 301, total R$ 3.615.
- Empréstimo a 2% ao mês em 12 vezes: parcela de R$ 284, total R$ 3.404.

**Leitura:** qualquer troca abaixo do rotativo reduz o custo. A melhor é a de menor CET, com parcela que caiba no orçamento.

**Alerta:** parcelar sem parar de usar o cartão recria a dívida. Diga isso ao usuário.

## Checklist de validação
- [ ] Base da taxa informada (mês ou ano).
- [ ] Conversão feita por composição, não multiplicação.
- [ ] CET considerado quando disponível.
- [ ] Parcela comparada com a capacidade do orçamento.
- [ ] Nenhuma promessa de aprovação ou desconto.
