# Referência — Wireframe e Especificação de Tela

> **Quando carregar:** o usuário precisa desenhar tela, fluxo ou especificar layout para desenvolvimento.
> **Não carregar:** para auditoria de usabilidade de tela pronta; use `ux_auditor.md`.

## Índice
1. Antes de desenhar
2. Anatomia da tela
3. Fluxo em três passos
4. Especificação para o time
5. Estados obrigatórios
6. Exemplo de especificação
7. Checklist de validação

## 1. Antes de desenhar
Defina: usuário, tarefa principal, contexto de uso (celular na rua? desktop no escritório?) e o que conta como sucesso.

Tela sem tarefa definida vira coleção de componentes.

## 2. Anatomia da tela
- **Cabeçalho:** título e ação principal.
- **Conteúdo:** o que a pessoa veio ver.
- **Ações secundárias:** menores e menos visíveis.
- **Navegação:** fixa ou por menu.
- **Feedback:** onde aparece erro e confirmação.

Hierarquia: um elemento dominante por tela.

## 3. Fluxo em três passos
1. Entrada: como a pessoa chega.
2. Tarefa: o caminho mínimo para concluir.
3. Saída: o que ela vê depois e para onde pode ir.

Conte cliques. Acima de 3 passos para tarefa simples, há o que cortar.

## 4. Especificação para o time
Cada tela entrega: objetivo, componentes, conteúdo, estados, comportamento responsivo e regra de erro.

Nomeie componente pelo que faz: “botão-salvar”, não “botão-azul”.

## 5. Estados obrigatórios
Toda tela precisa de: vazio, carregando, com dados, erro e sem permissão.

Estado vazio tem ação: “nenhum relatório ainda. Criar o primeiro”.

Carregando com tempo estimado quando passar de 2 segundos.

## 6. Exemplo de especificação
**Tela:** lista de relatórios.

**Objetivo:** encontrar e abrir um relatório em menos de 15 segundos.

**Componentes**
- Cabeçalho com título “Relatórios” e botão primário “Novo relatório”.
- Campo de busca com filtro por período.
- Lista com nome, data e status.
- Ação por item: abrir, duplicar, excluir.

**Estados**
- Vazio: ilustração leve, texto e botão “Criar primeiro relatório”.
- Carregando: esqueleto com 5 linhas.
- Erro: mensagem “Não foi possível carregar” com botão “Tentar de novo”.
- Sem permissão: lista somente leitura, sem botão de excluir.

**Responsivo:** em celular, lista em cartões; filtro em folha inferior.

**Regra:** excluir pede confirmação com nome do relatório.

## Checklist de validação
- [ ] Usuário, tarefa e contexto definidos.
- [ ] Um elemento dominante por tela.
- [ ] Fluxo com no máximo 3 passos para tarefa simples.
- [ ] Cinco estados especificados.
- [ ] Comportamento responsivo descrito.
