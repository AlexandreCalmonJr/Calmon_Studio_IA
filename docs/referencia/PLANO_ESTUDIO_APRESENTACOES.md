# Plano — Estúdio de Apresentações (frontend novo)

Superfície atual: `frontend-server/src/components/PresentationStudioPage.tsx` (casca visual: lista de slides, canvas e painel Roteiro IA / Layout / Estilos).
Estado: UI de protótipo, com estado local e dados estáticos. Nada persiste e nenhuma ação de edição/IA/exportação funciona.

## Fase 1 — Editor utilizável (local)
1. **Conteúdo editável no canvas**: título, subtítulo, colunas/bullets editáveis por slide (`contentEditable` controlado ou campos no painel).
2. **Gestão de slides**: adicionar, duplicar, excluir e reordenar; seleção sincronizada com o outline.
3. **Layout e estilo aplicados**: escolher layout/paleta/tema no painel altera o canvas de verdade.
4. **Persistência local**: salvar o deck em `localStorage` com autosave e indicador honesto ("Salvo localmente" só quando for verdade).
- Aceite: editar, recarregar a página e reencontrar o deck idêntico.

## Fase 2 — IA no roteiro
5. **Prompt de ajuste ligado a LLM** (reuso do `/api/v1/chat/stream` via `lib/chat.ts`): gerar outline, adicionar seção, reescrever slide.
6. **Outline vivo**: editar/remover itens, expandir seções, marcar slide atual/próximo.
- Aceite: ajuste da IA aparece no outline e no canvas, com cancelamento e erro inline.

## Fase 3 — Apresentar e exportar
7. **Modo Apresentar**: fullscreen, setas/Espaço/Esc, foco preso e anúncio do slide.
8. **Exportar PPTX/PDF**: reaproveitar o gerador do app antigo (`exportArtifactToPptx`/export de artefatos) num endpoint ou portando a lib para o frontend novo.
- Aceite: arquivo exportado abre com o conteúdo do deck; apresentar funciona por teclado.

## Fase 4 — Integração com projetos
9. Decks por projeto do workspace (`/workspace/projects`), listagem e abertura.
10. Estados de loading/erro/vazio; backups entram na página Backups.

## Qualidade (transversal)
- A11y: `tablist`/`tabpanel` corretos no painel, canvas focalizável com atalhos, contraste das miniaturas.
- Responsivo: modo compacto abaixo de `lg` (hoje empilha e pode estourar a altura).
- Testes: smoke Playwright (abrir, trocar slide, trocar aba, editar e persistir) + testes unitários da lógica do deck.

## Ordem recomendada
Fase 1 → Fase 2 → Fase 3 → Fase 4, revisando a parte visual ao final de cada fase.
