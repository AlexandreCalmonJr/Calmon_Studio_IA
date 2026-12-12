# Referência — Depurar Erro com Log

> **Quando carregar:** há erro em produção ou comportamento estranho e o usuário tem log ou stack trace.
> **Não carregar:** para propor correção já identificada; use `propose_diff.md`.

## Índice
1. Ler o erro inteiro
2. Ordem de investigação
3. Correlação por id
4. Reproduzir
5. Causa provável contra causa certa
6. Exemplo de depuração
7. Checklist de validação

## 1. Ler o erro inteiro
Leia a última linha primeiro e depois a primeira. A mensagem está no meio.

Procure: tipo do erro, arquivo e linha, e a primeira chamada do seu código na pilha.

Erro genérico como “algo deu errado” não é log; é sintoma.

## 2. Ordem de investigação
1. O erro é novo ou sempre existiu?
2. Começou com deploy, migração ou mudança de configuração?
3. Afeta todos ou um caso específico?
4. Repete no mesmo horário?
5. O que mudou no volume de requisição?

## 3. Correlação por id
Use id de correlação entre requisição, log e banco.

Sem id, você junta eventos por horário e chuta.

Peça ao usuário o id da requisição com erro.

## 4. Reproduzir
Reproduza com o menor caso possível: mesmo payload, mesmo usuário, mesmo ambiente se der.

Se não reproduz, registre o que falta: dado específico, permissão, horário.

## 5. Causa provável contra causa certa
Diga “causa provável” quando não há prova. Não feche diagnóstico sem confirmação.

Confirmação: teste que falha antes e passa depois, ou log com valor esperado.

## 6. Exemplo de depuração
**Erro:** `TypeError: Cannot read properties of undefined (reading 'valor')` em `checkout.ts:88`.

**Leitura:** em `checkout.ts:88`, `item` chegou indefinido em algum pedido.

**Investigação:** só ocorre com pedido criado antes da migração de ontem; 37 casos em 12 mil.

**Causa provável:** pedido antigo sem `itens` após migração que criou a coluna.

**Confirmação:** consulta encontrou 37 pedidos com `itens` nulo e criados antes da data da migração.

**Correção:** tratar lista vazia e preencher dados na migração.

**Prevenção:** validação no carregamento e alerta para campo nulo em tabela crítica.

## Checklist de validação
- [ ] Erro lido por inteiro, com arquivo e linha.
- [ ] Mudança recente verificada.
- [ ] Id de correlação usado.
- [ ] Caso reproduzido ou lacuna declarada.
- [ ] Causa confirmada por teste ou log.
