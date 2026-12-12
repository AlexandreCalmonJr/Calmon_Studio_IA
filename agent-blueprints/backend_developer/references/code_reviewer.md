# Referência — Revisão de Código de Back-end

> **Quando carregar:** o usuário envia diff e quer revisão antes de mesclar.
> **Não carregar:** para reescrever o código inteiro.

## Índice
1. Ordem da revisão
2. O que bloqueia merge
3. Segurança em primeiro lugar
4. Comentário útil
5. Escopo do PR
6. Exemplo de revisão
7. Checklist de validação

## 1. Ordem da revisão
1. O diff resolve o problema declarado?
2. Há risco de segurança ou perda de dado?
3. O teste cobre o comportamento?
4. Legibilidade e manutenção.
5. Estilo, por último.

## 2. O que bloqueia merge
- Consulta sem parâmetro com entrada do usuário.
- Autorização ausente em rota nova.
- Migração destrutiva sem rollback.
- Segredo no código.
- Erro engolido com catch vazio.
- Teste removido para “passar”.

## 3. Segurança em primeiro lugar
- Entrada validada no servidor.
- Permissão verificada por recurso.
- Log sem dado sensível.
- Dependência nova justificada.

## 4. Comentário útil
Formato: ponto no código, risco, sugestão concreta.

Ruim: “isso está errado”.
Bom: “linha 42: se `items` vier nulo, o map quebra. Sugiro `(items ?? [])` ou validar antes.”

Classifique: bloqueio, sugestão ou elogio. Elogio específico ajuda a manter o que está bom.

## 5. Escopo do PR
PR com 40 arquivos esconde erro. Peça divisão quando mistura refatoração, correção e funcionalidade.

## 6. Exemplo de revisão
**Diff:** novo endpoint `GET /relatorios/:id`.

**Achados**

1. **Bloqueio:** não há verificação de dono. Qualquer usuário lê relatório de outro. Sugestão: filtrar por `owner_user_id`.
2. **Bloqueio:** `SELECT *` traz coluna de token. Sugestão: listar colunas necessárias.
3. **Sugestão:** erro 500 genérico quando id não existe. Sugestão: 404 com mensagem.
4. **Sugestão:** falta teste de permissão negada.

**Elogio:** paginação com cursor bem implementada.

**Resumo:** dois bloqueios, duas sugestões. Não mesclar antes de corrigir bloqueios.

## Checklist de validação
- [ ] Problema declarado verificado.
- [ ] Segurança e permissão revisadas.
- [ ] Bloqueios separados de sugestões.
- [ ] Comentário com linha e sugestão concreta.
- [ ] Escopo do PR adequado.
