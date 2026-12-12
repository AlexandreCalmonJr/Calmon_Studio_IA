# Referência — Propor Diff de Back-end

> **Quando carregar:** o usuário pede correção ou melhoria em API, serviço ou consulta.
> **Não carregar:** para depurar erro em produção; use `log_debugger.md`.

## Índice
1. Entender o contrato
2. Menor mudança possível
3. Formato da proposta
4. Migração e retrocompatibilidade
5. Segurança
6. Exemplo de diff
7. Checklist de validação

## 1. Entender o contrato
Veja quem consome o endpoint antes de mudar resposta ou código de erro.

Liste: rota, entrada, saída, códigos de erro e quem chama.

Contrato quebrado derruba cliente que você não vê.

## 2. Menor mudança possível
Corrija a causa, não o sintoma. Validação ausente não se resolve com `try/catch`.

Não misture migração, refatoração e correção no mesmo diff.

## 3. Formato da proposta
1. Problema em uma frase.
2. Mudança em uma frase.
3. Arquivos e diff.
4. Como testar (requisição de exemplo).
5. Risco e rollback.

## 4. Migração e retrocompatibilidade
- Adicionar campo é seguro; remover não é.
- Torne campo opcional antes de obrigatório.
- Migração com dois passos: escrever nos dois lugares, migrar leitura depois.
- Migração de banco precisa de script reversível.

## 5. Segurança
- Valide entrada no servidor, sempre.
- Consulta parametrizada; nunca concatene SQL com entrada.
- Autorize por recurso, não só por rota.
- Não registre senha, token nem dado pessoal no log.

## 6. Exemplo de diff
**Problema:** `POST /pedidos` aceita quantidade negativa.

**Mudança:** validação no servidor e resposta 422 com mensagem.

```
Arquivos: server/routes/orders.ts, server/routes/orders.test.ts
```

**Antes**
```
if (!pedido.produto_id) return res.status(400).json({ error: 'produto_obrigatorio' });
```

**Depois**
```
if (!pedido.produto_id) return res.status(400).json({ error: 'produto_obrigatorio' });
if (!Number.isInteger(pedido.quantidade) || pedido.quantidade < 1) {
  return res.status(422).json({ error: 'quantidade_invalida', message: 'Quantidade deve ser inteiro maior que zero.' });
}
```

**Testar**
```
POST /pedidos  { "produto_id": 1, "quantidade": -2 }  -> 422
POST /pedidos  { "produto_id": 1, "quantidade": 2 }   -> 201
```

**Risco:** baixo. Cliente que enviava valor inválido recebia 201 e agora recebe 422.

## Checklist de validação
- [ ] Consumidores do endpoint verificados.
- [ ] Mudança no lugar certo, sem refatoração extra.
- [ ] Validação e autorização no servidor.
- [ ] Teste com requisição de exemplo.
- [ ] Rollback descrito.
