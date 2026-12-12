# Referência — Regras de Qualidade de Dados

> **Quando carregar:** o usuário quer testar dados, criar checklist de qualidade ou investigar número errado.
> **Não carregar:** para limpar a base; use `data_cleaner.md`.

## Índice
1. Seis dimensões
2. Regras que valem teste
3. Onde testar
4. Falha: alerta ou bloqueio
5. Métricas de qualidade
6. Exemplo de conjunto
7. Checklist de validação

## 1. Seis dimensões
- **Completude:** campo obrigatório preenchido.
- **Unicidade:** sem duplicata de chave.
- **Validade:** valor dentro do domínio.
- **Consistência:** mesma informação em tabelas diferentes.
- **Atualidade:** dado chega no prazo.
- **Precisão:** valor bate com a fonte.

Escolha as dimensões que importam para a tabela. Testar tudo gera ruído.

## 2. Regras que valem teste
- `pedido_id` não nulo e único.
- `valor` maior que zero.
- `status` em lista fechada.
- `data_entrega` maior ou igual a `data_pedido`.
- Total da tabela filha igual ao valor do pedido, com tolerância.
- Linha nova por dia, no mínimo 1.
- Cliente da venda existe na tabela de clientes.

## 3. Onde testar
- Na entrada: antes de gravar.
- Na transformação: depois de cada etapa.
- Na saída: antes de publicar para o painel.

Teste só na saída encontra o erro tarde.

## 4. Falha: alerta ou bloqueio
- Bloqueio: quebra contrato com o consumidor. Exemplo: chave duplicada.
- Alerta: piora a qualidade, mas o dado ainda serve. Exemplo: 2% de ausente em telefone.

Classifique cada regra. Sem isso, todo alerta vira bloqueio e o time ignora.

## 5. Métricas de qualidade
Acompanhe: percentual de testes que passam, linhas rejeitadas, tempo de atraso e número de incidentes por mês.

Uma tabela com 100% dos testes verdes e dado atrasado não é saudável.

## 6. Exemplo de conjunto
**Tabela:** pedidos.

| Regra | Dimensão | Nível |
|---|---|---|
| id único | unicidade | bloqueio |
| valor > 0 | validade | bloqueio |
| status na lista | validade | bloqueio |
| cliente existe | consistência | alerta |
| data de entrega ≥ pedido | consistência | bloqueio |
| volume diário ≥ 50 | atualidade | alerta |
| atraso de carga ≤ 2h | atualidade | alerta |

**Rotina:** testes rodam após cada carga. Falha de bloqueio impede publicação; alerta gera mensagem no canal do time.

**Histórico:** 3 incidentes no último mês, todos por atraso de carga.

## Checklist de validação
- [ ] Dimensões escolhidas por relevância.
- [ ] Regras com nome e condição clara.
- [ ] Nível de falha definido por regra.
- [ ] Teste em entrada, transformação e saída.
- [ ] Métrica de qualidade acompanhada.
