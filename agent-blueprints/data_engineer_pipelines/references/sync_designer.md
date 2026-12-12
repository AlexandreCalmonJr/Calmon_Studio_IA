# Referência — Sincronização Incremental

> **Quando carregar:** o usuário precisa manter tabela copiada e atualizada sem recarregar tudo.
> **Não carregar:** para desenho geral de camadas; use `etl_architect.md`.

## Índice
1. Estratégia por tabela
2. Coluna de controle
3. Carga incremental
4. Exclusão e atualização
5. Reprocesso e conferência
6. Exemplo de sincronização
7. Checklist de validação

## 1. Estratégia por tabela
- **Completa:** tabela pequena ou sem coluna confiável. Recarrega tudo.
- **Incremental por data:** usa `atualizado_em`.
- **Incremental por id:** usa faixa de identificador.
- **CDC:** lê log de alteração. Mais preciso e mais complexo.

Escolha pelo volume e pela confiabilidade da coluna de controle.

## 2. Coluna de controle
Precisa ser confiável e monotônica.

- `atualizado_em` preenchido em toda alteração, inclusive exclusão lógica.
- `id` crescente ajuda, mas não captura atualização.
- Fuso da coluna importa: compare no mesmo fuso.
- Guarde a marca d'água do último valor processado.

## 3. Carga incremental
1. Ler marca d'água.
2. Buscar registros acima dela.
3. Carregar no destino com `MERGE` por chave.
4. Atualizar marca d'água só depois do sucesso.
5. Registrar quantidade lida e gravada.

Atualizar a marca antes do commit perde dado em falha.

## 4. Exclusão e atualização
- Exclusão física não aparece em carga incremental. Use exclusão lógica (`deleted_at`).
- Linha atualizada precisa sobrescrever, não duplicar. Chave única resolve.
- Registro que desapareceu da origem: comparar contagem e marcar como inativo, não apagar direto.

## 5. Reprocesso e conferência
- Reprocesso por intervalo de data, sempre idempotente.
- Conferência diária: contagem por dia na origem e no destino, com tolerância.
- Conferência de soma para valor monetário.
- Se divergir, parar a carga e investigar antes de publicar.

## 6. Exemplo de sincronização
**Tabela:** pedidos, 2 milhões de linhas, 8 mil novas por dia.

- Estratégia: incremental por `atualizado_em`.
- Marca d'água: última data processada com sucesso.
- Chave: `pedido_id`.
- Operação: `MERGE` (insere ou atualiza).
- Exclusão: `deleted_at` preenchido na origem.
- Frequência: a cada hora.

**Conferência:** contagem do dia na origem igual à do destino; diferença máxima de 0.

**Falha comum:** pedido editado com `atualizado_em` nulo. Correção: preencher na origem e recarregar os últimos 7 dias.

## Checklist de validação
- [ ] Estratégia escolhida por tabela.
- [ ] Coluna de controle confiável e no fuso certo.
- [ ] Marca d'água atualizada após sucesso.
- [ ] Exclusão tratada com lógica.
- [ ] Conferência diária de contagem e soma.
