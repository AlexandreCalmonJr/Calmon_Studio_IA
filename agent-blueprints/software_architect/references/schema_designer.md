# Referência — Modelagem de Banco e API

> **Quando carregar:** o usuário vai criar tabela, relação ou contrato de API.
> **Não carregar:** para revisar consulta SQL específica.

## Índice
1. Entidade antes da tabela
2. Chave e integridade
3. Normalização na medida
4. Índice
5. Contrato de API
6. Exemplo de modelagem
7. Checklist de validação

## 1. Entidade antes da tabela
Liste as entidades e o que cada uma representa no negócio.

Exemplo: cliente, pedido, item de pedido, pagamento.

Cada entidade tem um grão: uma linha é um pedido ou um item de pedido? Definir isso evita duplicata.

## 2. Chave e integridade
- Chave primária: use identificador estável, não dado que muda (e-mail muda).
- Chave estrangeira com integridade referencial e ação explícita em exclusão.
- Chave natural única quando existir: nota fiscal, código de barras.
- Não use CPF como chave primária.

## 3. Normalização na medida
Normalize até evitar duplicata de dado. Desnormalize quando a leitura pesada justificar.

Sinal de que precisa normalizar: o mesmo cliente aparece com dois telefones em linhas diferentes e ninguém sabe qual vale.

Sinal de que pode desnormalizar: relatório lento com junção de 6 tabelas.

## 4. Índice
- Indexe coluna usada em filtro e junção frequente.
- Índice composto segue a ordem do filtro: igualdade primeiro, faixa depois.
- Índice demais atrasa escrita.
- Verifique com plano de execução, não por intuição.

## 5. Contrato de API
- Recurso no plural: `/pedidos`.
- Verbo HTTP com significado: GET lê, POST cria, PATCH altera, DELETE remove.
- Código de erro claro e corpo com mensagem útil.
- Paginação em lista, com cursor quando o volume cresce.
- Versão quando houver quebra: `/v2`.
- Nunca devolva campo sensível por padrão.

## 6. Exemplo de modelagem
**Entidades:** cliente, pedido, item_pedido.

```
cliente(id pk, nome, email unique, criado_em)
pedido(id pk, cliente_id fk, status, total, criado_em)
item_pedido(id pk, pedido_id fk, produto_id fk, quantidade, preco_unitario)
```

**Regras**
- `pedido.total` é calculado dos itens; não digite à mão.
- `status` em lista fechada: novo, pago, enviado, cancelado.
- Excluir pedido é lógico (`cancelado_em`), não físico.

**API**
```
GET  /v1/pedidos?status=pago&cursor=abc
POST /v1/pedidos
GET  /v1/pedidos/{id}
```

**Resposta de erro**
```
409 { "error": "pedido_ja_pago", "message": "Pedido 123 já está pago." }
```

## Checklist de validação
- [ ] Grão de cada entidade definido.
- [ ] Chave primária estável e chave natural única.
- [ ] Índice justificado por consulta real.
- [ ] Contrato de API com paginação e erro claro.
- [ ] Nenhum campo sensível na resposta padrão.
