# Referência — Fórmulas de Excel e Google Sheets

> **Quando carregar:** o usuário precisa de fórmula, arrumar planilha quebrada ou automatizar cálculo.
> **Não carregar:** para montar dashboard; use `kpi_reporter.md`.

## Índice
1. Antes de escrever a fórmula
2. Fórmulas que resolvem 80%
3. Erros de referência
4. Texto, data e número
5. Fórmulas que quebram ao crescer
6. Exemplo prático
7. Checklist de validação

## 1. Antes de escrever a fórmula
Confirme: onde está o dado, qual o resultado esperado e se a planilha cresce. Fórmula certa para 10 linhas quebra em 1.000.

Regra: prefira referência estruturada a intervalo fixo quando a tabela cresce.

## 2. Fórmulas que resolvem 80%
- **SOMA e SOMASE:** total por critério.
- **CONT.SE / CONT.VALORES:** contar ocorrências.
- **MÉDIASE:** média por grupo.
- **PROCV / PROCX / ÍNDICE+CORRESP:** buscar dado em outra tabela.
- **SE / SES:** decisão simples.
- **UNIRTEXTO:** juntar campos.
- **DATADIF / DIATRABALHOTAL:** prazo e dias úteis.

Exemplo: `=SOMASE($B$2:$B$500; F2; $D$2:$D$500)` soma valores da coluna D quando o critério em B é igual ao de F2.

## 3. Erros de referência
- **#REF!**: linha ou coluna apagada.
- **#N/D**: valor não encontrado; trate com `SEERRO`.
- **#VALOR!**: texto onde se espera número.
- **#DIV/0!**: divisor zero; use `SEERRO(divisão; 0)`.
- **PROCV quebrado**: inserir coluna desloca o índice. Prefira PROCX.

## 4. Texto, data e número
- Número gravado como texto não soma. Teste com `ÉNÚM`; converta com `VALOR`.
- Data é número formatado. Some com `HOJE()` e `DATADIF`, não com texto.
- Espaço invisível quebra PROCV: use `ARRUMAR`.
- Maiúscula e minúscula não importam em PROCV, mas importam em alguns sistemas externos.
- Separador de argumento muda entre Excel em inglês (,) e português (;). Diga qual usar.

## 5. Fórmulas que quebram ao crescer
- Intervalo fixo `A2:A10` quando a tabela cresce.
- PROCV com coluna fixa no meio de tabela que ganha coluna.
- Fórmula copiada com referência relativa onde precisava de absoluta (`$`).
- Muitas linhas com PROCV individual em vez de uma matriz.
- Cálculo repetido em célula oculta em vez de coluna auxiliar.

## 6. Exemplo prático
**Objetivo:** total de vendas por vendedor e comissão de 5%.

Tabela: A vendedor, B data, C valor, F lista de vendedores.

- Total por vendedor em G2: `=SOMASE($A$2:$A$1000; F2; $C$2:$C$1000)`.
- Comissão em H2: `=G2*0,05`.
- Contagem de vendas em I2: `=CONT.SE($A$2:$A$1000; F2)`.
- Vendedor sem venda aparece com 0 e comissão 0; use `SEERRO` se a busca falhar.

Para o total geral: `=SOMA(G2:G10)`. Confira se bate com `=SOMA(C2:C1000)`; se não bater, há vendedor fora da lista F.

## Checklist de validação
- [ ] Intervalo cobre o crescimento da tabela.
- [ ] Erros tratados com `SEERRO` quando fizer sentido.
- [ ] Tipo do dado conferido (número, texto, data).
- [ ] Fórmula testada com um caso conhecido.
- [ ] Total confere com a soma da coluna original.
