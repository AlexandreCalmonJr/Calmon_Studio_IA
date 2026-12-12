# Referência — Script de Automação

> **Quando carregar:** o usuário quer um script para renomear, mover, extrair ou processar arquivos e dados.
> **Não carregar:** para integrar sistemas por evento; use `webhook_integrator.md`.

## Índice
1. Antes de escrever
2. Estrutura do script
3. Idempotência
4. Credenciais e caminho
5. Teste e rollback
6. Exemplo de script
7. Checklist de validação

## 1. Antes de escrever
Defina entrada, saída e o que fazer com erro. Escreva um exemplo de entrada e um de saída esperada.

Se o script apaga ou move arquivo, faça cópia antes. Automação destrutiva sem backup é risco.

## 2. Estrutura do script
1. Ler configuração e argumentos.
2. Validar entrada.
3. Processar.
4. Escrever resultado.
5. Registrar log e resumo.

Função pequena por etapa. Script de 300 linhas sem função não se mantém.

## 3. Idempotência
Rodar duas vezes não pode duplicar nem corromper.

- Use chave única para evitar duplicata.
- Grave marca de processado.
- Prefira “criar se não existir” a “criar sempre”.

Idempotência é a diferença entre script e acidente.

## 4. Credenciais e caminho
- Nunca deixe chave no código. Use variável de ambiente.
- Não imprima token no log.
- Use caminho absoluto ou relativo ao próprio script, não ao diretório atual.
- Nomeie arquivo de saída com data para não sobrescrever.

## 5. Teste e rollback
- Teste com 3 arquivos e com 1 arquivo inválido.
- Teste com pasta vazia.
- Rode em modo `dry-run` antes de valer.
- Guarde o que foi alterado para poder desfazer.

## 6. Exemplo de script
**Objetivo:** renomear notas fiscais de `nf_123.pdf` para `2026-12_cliente_123.pdf`.

```
1. Ler pasta de entrada e lista de clientes do CSV.
2. Para cada PDF:
   - extrair número do nome;
   - buscar cliente no CSV;
   - se não encontrar, mover para pasta revisar/;
   - montar novo nome;
   - se destino existir, pular e registrar duplicata;
   - mover arquivo.
3. Gravar relatório com total, renomeados, pulados e erros.
```

**Dry-run:** imprime o plano sem mover nada.
**Log:** `renomeacao-2026-12-12.log`.
**Rollback:** relatório tem origem e destino de cada arquivo.

## Checklist de validação
- [ ] Entrada e saída de exemplo definidas.
- [ ] Cópia ou dry-run antes de alterar.
- [ ] Script idempotente.
- [ ] Credencial em variável de ambiente.
- [ ] Log com resumo e rollback possível.
