# Referência — Consulta SQL para Análise

> **Quando carregar:** o usuário precisa escrever ou revisar consulta para responder pergunta de negócio.
> **Não carregar:** para montar painel; use `kpi_designer.md`.

## Índice
1. Da pergunta ao SELECT
2. Estrutura da consulta
3. Junção que duplica linha
4. Filtro no WHERE e no HAVING
5. Data e fuso
6. Exemplo completo
7. Checklist de validação

## 1. Da pergunta ao SELECT
Escreva a pergunta em uma frase e o grão: uma linha por pedido, por cliente ou por dia.

Grão errado é a causa mais comum de número inflado.

## 2. Estrutura da consulta
```sql
SELECT cliente_id,
       COUNT(*) AS pedidos,
       SUM(valor) AS total
FROM pedidos
WHERE status = 'pago'
  AND data_pedido >= DATE '2026-11-01'
GROUP BY cliente_id
ORDER BY total DESC
LIMIT 20;
```

SELECT, FROM, WHERE, GROUP BY, HAVING, ORDER BY, LIMIT. Leia nesta ordem.

## 3. Junção que duplica linha
`JOIN` de pedido com item multiplica linhas. Se depois você soma valor do pedido, o total dobra.

Correções:
- Agregar antes de juntar.
- Usar subconsulta ou CTE.
- Conferir contagem antes e depois do JOIN.

Sempre compare `COUNT(*)` da tabela base com o resultado da consulta.

## 4. Filtro no WHERE e no HAVING
- `WHERE` filtra linha antes de agrupar.
- `HAVING` filtra grupo depois de agrupar.

Erro comum: filtrar soma no `WHERE`. Soma não existe antes do `GROUP BY`.

## 5. Data e fuso
- Coluna de data pode estar em UTC; o relatório é local.
- `BETWEEN` com data inclui hora 00:00 do fim; em coluna com hora, use intervalo aberto.
- Mês fechado: `< primeiro dia do mês seguinte`.
- Cuidado com data em texto; converta antes de comparar.

## 6. Exemplo completo
**Pergunta:** quais 10 clientes mais faturaram em novembro de 2026, e quantos pedidos cada um teve?

```sql
WITH base AS (
  SELECT p.cliente_id,
         p.id AS pedido_id,
         p.valor
  FROM pedidos p
  WHERE p.status = 'pago'
    AND p.data_pedido >= DATE '2026-11-01'
    AND p.data_pedido <  DATE '2026-12-01'
)
SELECT c.nome,
       COUNT(*) AS pedidos,
       SUM(b.valor) AS faturamento
FROM base b
JOIN clientes c ON c.id = b.cliente_id
GROUP BY c.nome
HAVING SUM(b.valor) > 1000
ORDER BY faturamento DESC
LIMIT 10;
```

**Conferência:** total dos 10 clientes deve ser menor que o faturamento total de novembro. Se for maior, há duplicata no JOIN.

## Checklist de validação
- [ ] Grão da consulta declarado.
- [ ] Contagem conferida antes e depois do JOIN.
- [ ] Filtro de data com intervalo correto.
- [ ] WHERE e HAVING usados no lugar certo.
- [ ] Total conferido com outra fonte.
