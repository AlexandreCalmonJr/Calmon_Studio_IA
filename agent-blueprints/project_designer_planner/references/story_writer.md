# Referência — Histórias de Usuário e Critérios de Aceite

> **Quando carregar:** o usuário precisa transformar requisito em tarefa para o time, com critério de aceite.
> **Não carregar:** para o documento de produto completo; use `prd_generator.md`.

## Índice
1. Formato da história
2. História contra tarefa técnica
3. Critérios de aceite em Gherkin
4. Fatiar história grande
5. Definition of Ready e Done
6. Exemplo completo
7. Checklist de validação

## 1. Formato da história
“Como <papel>, quero <ação> para <benefício>.”

O benefício explica o porquê. Sem ele, a história vira pedido solto.

Exemplo: “Como analista de suporte, quero exportar o relatório em CSV para abrir no Excel.”

## 2. História contra tarefa técnica
História entrega valor ao usuário. “Criar endpoint /reports” é tarefa, não história.

Teste: o usuário percebe a mudança? Se não, é tarefa interna.

Tarefas podem existir, mas ligadas a uma história.

## 3. Critérios de aceite em Gherkin
```
Dado <contexto>
Quando <ação>
Então <resultado observável>
```

Regras: um cenário por comportamento, resultado verificável, sem detalhe de implementação.

Bom critério: “Então o arquivo contém as colunas data, cliente e valor”.
Ruim: “Então o sistema usa streaming”.

## 4. Fatiar história grande
Se a história não cabe em 3 dias, corte por:

1. Fluxo principal antes de exceção.
2. Um perfil de usuário por vez.
3. Leitura antes de edição.
4. Dados fixos antes de filtro dinâmico.

Cada fatia precisa entregar algo usável. “Metade da tela” não é fatia.

## 5. Definition of Ready e Done
**Ready:** história com papel, benefício, critérios de aceite, protótipo quando houver tela e dependência identificada.

**Done:** testada, revisada, documentada e com critério de aceite validado por quem pediu.

Sem Ready, o time começa e para. Sem Done, a história volta como bug.

## 6. Exemplo completo
**História:** como analista de suporte, quero exportar o relatório de clientes inativos em CSV para analisar no Excel.

**Critérios de aceite**
```
Cenário: exportar com filtro de período
Dado que estou no relatório de clientes inativos
Quando seleciono o período de 01/11 a 30/11 e clico em Exportar
Então recebo um arquivo .csv com as colunas cliente, último pedido e dias sem compra
E o arquivo contém apenas clientes do período selecionado

Cenário: período sem dados
Dado que o período selecionado não tem clientes inativos
Quando clico em Exportar
Então vejo a mensagem "Nenhum dado no período" e nenhum arquivo é gerado

Cenário: permissão
Dado que sou usuário sem permissão de exportação
Quando acesso o relatório
Então o botão Exportar não aparece
```

**Fora de escopo:** envio por e-mail e agendamento.

**Pronto quando:** os três cenários passam em teste e o arquivo abre no Excel sem ajuste de coluna.

## Checklist de validação
- [ ] Papel, ação e benefício na história.
- [ ] Critérios em Gherkin, verificáveis.
- [ ] História cabe em até 3 dias.
- [ ] Fora de escopo declarado.
- [ ] Condição de pronto acordada.
