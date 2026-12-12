# Referência — Inspecionar Diff

> **Quando carregar:** o usuário envia alteração e quer revisão antes de mesclar.
> **Não carregar:** para reescrever o código do zero.

## Índice
1. Antes de ler a linha
2. Ordem do que olhar
3. Risco de segurança
4. Coerência com o resto
5. Como registrar achado
6. Exemplo de inspeção
7. Checklist de validação

## 1. Antes de ler a linha
Leia a descrição da alteração e o problema que ela resolve.

Diff sem contexto é adivinhação. Pergunte o que motivou a mudança.

## 2. Ordem do que olhar
1. Contrato público mudou?
2. Caminho de erro tratado?
3. Entrada validada?
4. Teste incluído?
5. Nome e estrutura legíveis?
6. Formatação.

## 3. Risco de segurança
- SQL ou comando montado com texto do usuário.
- Autorização só no front.
- Segredo, chave ou token no código.
- Log com dado pessoal.
- Upload sem limite de tipo e tamanho.
- Dependência nova sem necessidade.

## 4. Coerência com o resto
- Padrão de erro do projeto mantido?
- Nome igual ao usado em módulo parecido?
- Camada certa: regra no serviço, não na rota?
- Configuração em variável de ambiente, não fixa?

## 5. Como registrar achado
Formato: arquivo e linha, gravidade, problema, sugestão.

- **Bloqueio:** não mesclar.
- **Sugestão:** melhora, mas não impede.
- **Pergunta:** falta contexto.
- **Elogio:** o que está bem feito.

Máximo 8 achados por revisão. Mais que isso, o autor não consegue agir.

## 6. Exemplo de inspeção
**Diff:** 3 arquivos, novo campo `desconto` em pedido.

**Achados**

1. **Bloqueio — checkout.ts:64:** desconto aceito do cliente sem limite. Sugestão: calcular no servidor e validar teto de 30%.
2. **Bloqueio — checkout.ts:71:** total não recalculado após desconto. Sugestão: recalcular a partir dos itens.
3. **Sugestão — schema.sql:12:** campo `desconto` sem valor padrão. Sugestão: `default 0`.
4. **Pergunta:** desconto vale por item ou por pedido? O teste cobre só pedido.
5. **Elogio:** validação de quantidade ficou clara.

**Resumo:** 2 bloqueios, 1 sugestão, 1 pergunta. Não mesclar.

## Checklist de validação
- [ ] Contexto da mudança conhecido.
- [ ] Contrato e caminho de erro verificados.
- [ ] Segurança checada.
- [ ] Coerência com o padrão do projeto.
- [ ] Achados com linha e sugestão.
