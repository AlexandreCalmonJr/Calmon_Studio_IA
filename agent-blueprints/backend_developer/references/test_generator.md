# Referência — Gerar Teste de Back-end

> **Quando carregar:** o usuário quer cobrir rota, função ou serviço com teste.
> **Não carregar:** para plano de testes do produto; use o agente de QA.

## Índice
1. O que testar primeiro
2. Estrutura do teste
3. Caso feliz e casos de borda
4. Dublê: quando usar
5. Teste que não pisca
6. Exemplo de teste
7. Checklist de validação

## 1. O que testar primeiro
Comece pelo caminho que gera dinheiro ou derruba o sistema: criação de pedido, pagamento, login, permissão.

Não comece por getter. Teste de coisa trivial não protege nada.

## 2. Estrutura do teste
Nome que descreve comportamento: “rejeita quantidade zero com 422”.

Corpo em três blocos: preparar, agir, verificar.

Uma asserção principal por teste. Várias asserções só quando verificam o mesmo comportamento.

## 3. Caso feliz e casos de borda
Cubra:

- Entrada válida mínima.
- Campo obrigatório ausente.
- Tipo errado.
- Valor no limite: zero, negativo, máximo.
- Permissão negada.
- Recurso inexistente.

## 4. Dublê: quando usar
- Banco real de teste quando a consulta é o risco.
- Mock de serviço externo para não depender de rede.
- Nunca mock do próprio código testado; o teste perde valor.

## 5. Teste que não pisca
- Nada de espera fixa por tempo.
- Dado único por execução para evitar colisão.
- Limpeza no fim, mesmo se falhar.
- Horário controlado, não `agora`.
- Ordem de execução não deve importar.

## 6. Exemplo de teste
**Alvo:** `POST /pedidos`.

```
test('rejeita quantidade zero com 422', async () => {
  const resposta = await request(app)
    .post('/pedidos')
    .send({ produto_id: 1, quantidade: 0 });
  assert.equal(resposta.status, 422);
  assert.equal(resposta.body.error, 'quantidade_invalida');
});

test('cria pedido com quantidade 1', async () => {
  const resposta = await request(app)
    .post('/pedidos')
    .send({ produto_id: 1, quantidade: 1 });
  assert.equal(resposta.status, 201);
  assert.ok(resposta.body.id);
});

test('nega criação sem permissão', async () => {
  const resposta = await request(app)
    .post('/pedidos')
    .set('Authorization', tokenDeVisitante)
    .send({ produto_id: 1, quantidade: 1 });
  assert.equal(resposta.status, 403);
});
```

**Cobertura deste bloco:** caso feliz, limite inferior e autorização.

**Falta cobrir:** produto inexistente e quantidade acima do estoque.

## Checklist de validação
- [ ] Alvo escolhido por risco.
- [ ] Nome descreve comportamento.
- [ ] Caso feliz, borda e permissão cobertos.
- [ ] Sem mock do próprio código.
- [ ] Teste determinístico e com limpeza.
