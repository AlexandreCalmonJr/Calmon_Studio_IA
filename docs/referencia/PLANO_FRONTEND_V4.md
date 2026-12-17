# Frontend 4.0 — Plano master

**Estratégia:** substituição incremental (strangler). O shell e o design system novos coexistem com as páginas antigas até a paridade de cada módulo. Nenhum big bang; nenhuma funcionalidade removida.

**Sequência acordada (2026-12-16):** primeiro refinar o backend (grupos do ADR-017, G10 e empacotamento); depois construir o frontend novo **ao lado** do antigo, rota a rota, com gate de paridade; só ao final remover o legado. Não se apaga o frontend atual antes do substituto estar aprovado.

> **Backend:** a ordem, o escopo e o andamento da convergência para Rust estão no [ADR-017](./ADR-017-BACKEND-RUST.md); índice das fases em [PLANO_CONSOLIDADO_2026-12-15](./PLANO_CONSOLIDADO_2026-12-15.md). O frontend não altera contrato de API por causa dessa migração.

## Base já pronta

- Kit de layout v2 (`src/components/ui/layout/`), AppShell, tokens Dark Obsidian, CSS Modules.
- Páginas principais migradas (Overview, AI Studio, Agents, Projects, Code Studio, Workflows, Models, Settings, Logs, Uso, Brain, Ops, Security, GitHub, Skills, Pack Store, Tasks, Architecture, Executive, Learning, Remote, Hardware, Notebooks, Approvals, Companion, Studios, Pack Studio Admin, Monitoring, Services, Storage, About).
- 39 rotas com 0 violações axe; 156 checagens responsivas.
- `@assistant-ui/react` instalado (POC de runtime do chat em andamento).
- Inter no projeto.

## Decisões de direção

- Estilo Linear, densidade balanceada, monochrome com laranja só em destaque/estado ativo.
- Single-user: sem organizações, times, convites, papéis multiusuário nem painel de usuários.
- Tailwind v4 sobre os nossos tokens no frontend novo; CSS Modules permanece apenas no legado até a remoção.
- Assistant-ui como runtime das superfícies de chat (adapter do nosso SSE), não como template visual.
- Ideias aproveitadas: CoT visual e tool cards (LocalAgent-UI); tauri-specta/knip/jscpd/ast-grep (tauri-template); gestão de modelos (LLMLaunchpad); UX de MCP (tuui); `rig-core` como referência para IA em Rust (AIChatBot).

## Fases

### Fase 0 — Inventário e contratos
- Mapear cada tela ao endpoint/estado que consome (`REDESIGN_IA_MAPEAMENTO.md`).
- Congelar contratos de API tocados; nenhuma rota renomeada sem alias.
- Gate: nenhuma tela sem dono ou contrato.

### Fase 1 — Núcleo de design e shell
- Tokens finais, primitivas, AppShell, navegação simplificada, Command Palette.
- Gate: a11y + responsivo nas rotas existentes; nenhuma rota perdida.

### Fase 2 — Superfícies de IA (assistant-ui)
- Runtime do chat com adapter do nosso SSE; AI Studio e HUD.
- Componentes de IA: Composer, Message, Reasoning, ToolCard, Sources, Approval, Branch, Presence, ContextMeter, ModelChip, Voice.
- Gate: streaming, cancelamento, ferramentas, aprovações e histórico funcionando com paridade de contrato.

### Fase 3 — Workspace e desenvolvimento
- Projects, Code Studio, Workflows, Knowledge, Models, Agents com paridade funcional.

### Fase 4 — Sistema e configurações
- Monitoring, Services, Storage, About, Logs, Uso, Settings restantes.

### Fase 5 — Limpeza e QA
- Remover CSS global morto e páginas legadas sem consumidor.
- Rodar a bateria Playwright completa, contraste, teclado e responsivo.
- `knip`/`jscpd` para código morto e duplicação.

## Regras de engenharia do frontend novo

Critérios obrigatórios em toda fatia do frontend 4.0:

- **Estrutura feature-sliced:** `src/app` (shell/bootstrap), `src/pages`, `src/features/<feature>/{ui,model,api,lib}`, `src/shared/{ui,lib,api,config}`. Nada de pastas por tipo de arquivo misturando domínios.
- **Tamanho controlado:** componente ≤ ~200 linhas, arquivo ≤ ~300 linhas, hook ≤ ~120. Acima disso, quebrar em subcomponentes, hooks ou helpers.
- **Um componente por arquivo**, export nomeado, props tipadas, sem `any`.
- **Reutilização obrigatória:** a segunda ocorrência de um padrão vira primitiva em `shared/ui`. Duplicação detectada por `jscpd` no gate.
- **Separação clara:** componente só apresenta; lógica em hooks (`model/`); acesso a dados em `api/`; utilitários puros em `lib/`.
- **Estilo:** Tailwind v4 no frontend novo, com tema derivado dos tokens. Regras: variantes com `cva`; proibido valor arbitrário de cor ou espaçamento fora da escala; nenhuma cor literal; nenhuma regra global nova por página (global só reset/base). CSS Modules apenas no legado.
- **Acessibilidade:** foco visível, labels, landmarks, contraste AA, teclado em todo componente interativo.
- **Testes:** todo componente compartilhado com teste; toda rota com spec Playwright de a11y e responsivo.
- **Sem código morto:** `knip` limpo; nenhum export sem consumidor.
- **Documentação curta:** cada feature com README de 5 linhas explicando responsabilidade e contratos.

## Portas de aprovação (cada fase)

- [ ] Typecheck e build verdes.
- [ ] Testes unitários e Playwright da rota verdes.
- [ ] Nenhuma funcionalidade removida (checklist de paridade).
- [ ] 0 violações axe critical/serious.
- [ ] Rollback possível (página antiga preservada até o gate).

## Riscos

| Risco | Mitigação |
|---|---|
| Perder funcionalidade em telas grandes | Migração módulo a módulo + checklist de paridade |
| UI sem cobertura de testes | Expandir specs Playwright por rota antes de remover a antiga |
| Retrabalho de design | Fonte de verdade única (este plano + contrato do design system) |
| Conflito com o backend em migração | Nenhum contrato de API alterado pelo frontend |

## Estado

- Fases 1–4 em grande parte executadas para as páginas existentes.
- POC do assistant-ui fechada em 17/12/2026: streaming SSE, cancelamento, histórico de threads, cartões de ferramenta e aprovações (decisão pelo endpoint `/approvals/:id/decide`), com specs `ai-studio-thread` e `coding-terminal`.
- Agregadores estruturais concluídos: Monitoring, Services, Storage, About, Files, Git & Repositórios e Histórico de Execuções; Models separado de AI Providers; `/coding/terminal` como sub-rota do Code Studio.
- IA consolidada: AI Studio é a entrada única de IA na navegação (`/assistente` segue como rota direta do HUD), `/security` abre Settings > Segurança, e `/ai-studio` e `/projects` são os caminhos canônicos com aliases para as URLs antigas.
- CSS legado: primeira passada concluída (149 regras mortas + `tasks.css`), com o guardrail `scripts/report-dead-css.mjs`.
- Pendente: QA final (bateria E2E completa), consolidar px avulsos em tokens, aposentar os CSS globais restantes e as decisões de produto de longo prazo (o que AI Studio e Files significam).
