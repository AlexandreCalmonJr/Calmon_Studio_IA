# Contrato do Design System — Calmon Studio

> Documento de referência para padronizar UI/UX sem trocar a identidade do app.
> Base: tokens globais + primitivas React em `src/components/ui`.
> Piloto concluído: tela **Tarefas** (`/tasks`).
> Guardrail ativo: `npm run lint:tokens` (cor literal e estilo inline).
> Estado medido em 09/12/2026: ver seção 10.

## 1. Decisão de arquitetura

Não adotar Material UI nem reescrever tudo de uma vez. O app já tem um design
system funcional, mas ele convivia com um segundo sistema legado:

| Camada | Situação anterior | Direção |
| :--- | :--- | :--- |
| Tokens | `src/styles/tokens.css` com temas `obsidian`, `friendly_light`, `soft_dusk`, `oled` e acentos. | Fonte única de cor, raio, sombra, espaço e movimento. |
| Primitivas novas | `src/components/ui` (`ds-*`) usadas em poucas telas. | Passam a ser o caminho oficial para componentes. |
| Legado | `btn`, `calmon-input`, `calmon-settings-card`, estilos inline e cores literais. | Congelado; migrado por ondas, sem quebrar comportamento. |

O objetivo é **convergir**, não substituir a linguagem visual.

## 2. Regras invioláveis

1. **Nenhuma cor literal em `.tsx`.** Use `var(--token)`. Exceções funcionais
   (ex.: QR code com contraste próprio) devem ser justificadas no código com
   um comentário `ds-allow-literal` na linha. O `lint:tokens` bloqueia cor
   nova; o que já existe está em `scripts/design-token-baseline.json` e só
   pode diminuir.
2. **Nenhum `!important` em CSS.** O `lint:css` bloqueia.
3. **Sem estilos inline para layout/aparência.** Quando um valor for dinâmico
   (cor de agente, progresso), exponha uma **custom property** via
   `style={{ '--agent-color': color }}` e consuma no CSS. O `lint:tokens`
   também conta `style={{` por arquivo e reprova se o número subir.
4. **Componente antes de `div` estilizada.** Botão, input, badge, alerta,
   vazio, seção, tabela e modal têm primitiva.
5. **Acessibilidade integrada:** foco visível, `aria-*` correto, contraste
   WCAG AA, navegação por teclado e texto além do ícone.
6. **Mudar apresentação e interação, não contrato.** Endpoints, permissões e
   regras de negócio permanecem intactos durante a migração.
7. **Nada de segredo no código.** Credenciais seguem em `.env` (gitignored).

## 3. Tokens

Consulte `src/styles/tokens.css`. Grupos principais:

- **Superfícies:** `--bg-primary`, `--bg-secondary`, `--bg-tertiary`,
  `--bg-surface`, `--bg-elevated`, `--bg-input`, `--bg-hover`, `--bg-active`.
- **Bordas:** `--border-color`, `--border-subtle`, `--border-hover`,
  `--border-accent`.
- **Texto:** `--text-primary`, `--text-secondary`, `--text-muted`.
- **Acento:** `--accent-color`, `--accent-btn`, `--accent-hover`,
  `--accent-light`, `--accent-soft`, `--border-accent`.
- **Semânticos:** `--success-*`, `--warning-*`, `--danger-*`, `--info-*`,
  `--purple-*` (`-color`, `-soft`, `-text`).
- **Geometria:** `--radius-sm|md|lg|xl|pill`, `--space-1..8`.
- **Elevação:** `--shadow-xs|sm|md|lg|panel`.
- **Movimento:** `--motion-fast|base|slow`.
- **Camadas:** `--z-sticky|dropdown|drawer|modal|toast`.

### Regra de uso semântico

- Texto sobre fundo claro/escuro usa `--*-text` (calibrado para contraste).
- Fundos de estado usam `--*-soft`.
- Ícones decorativos usam `currentColor` ou o token de texto do contexto.
- Cores de dados (ex.: cor de um agente) entram por custom property, nunca
  hardcoded no CSS da tela.

## 4. Primitivas oficiais

Exportadas por `src/components/ui/index.ts`.

| Primitiva | Uso | Classes base |
| :--- | :--- | :--- |
| `Button`, `IconButton` | Ações e ícones com rótulo acessível; variantes `primary`, `secondary`, `outline`, `ghost`, `danger`, `danger-ghost`; tamanhos `xs`, `sm`, `md`, `lg`; prop `block` para largura total | `ds-btn`, `ds-btn--*` |
| `Input`, `Textarea`, `Select`, `SearchField` | Formulários e busca | `ds-field`, `ds-control`, `ds-search` |
| `Card`, `CardHeader`, `CardBody`, `CardFooter`, `Panel` | Superfícies e painéis | `ds-card*` |
| `Badge`, `StatusIndicator` | Estado e categoria | `ds-badge*` |
| `Alert` | Aviso contextual (info/sucesso/aviso/erro) | `ds-alert*` |
| `EmptyState` | Lista/tabela sem dados | `ds-empty*` |
| `Section` | Bloco com título, subtítulo e ações | `ds-section*` |
| `Table*` | Tabelas com cabeçalho, linha interativa e truncamento | `ds-table*` |
| `Segmented` | Alternância de modo/filtro com teclado | `ds-segmented*` |
| `Stat`, `StatGrid` | Métricas compactas | `ds-stat*` |
| `Tabs` | Abas de conteúdo | `ds-tabs`, `ds-tab` |
| `Skeleton`, `SkeletonCard` | Carregamento | `ds-skeleton` |
| `Drawer` | Painel lateral | `ds-drawer*` |
| `Modal` | Diálogo acessível com foco preso | `ds-modal*` |
| `ConfirmDialog` | Confirmação destrutiva | `ds-modal*`, `ds-confirm*` |
| `Switch`, `Checkbox`, `Radio` | Controles | `ds-check*`, `ds-switch*` |
| `Avatar`, `Divider` | Identidade e separação | `ds-avatar`, `ds-divider*` |
| `Tooltip`, `Dropdown` | Ajuda e menu | `ds-tooltip*`, `ds-dropdown*` |
| `Breadcrumb` | Navegação hierárquica | `ds-breadcrumb*` |
| `PageHeader` | Cabeçalho de tela | `calmon-page-header*` |

> `PageHeader` permanece em `src/shared/layout` por compatibilidade, mas já usa
> apenas classes e tokens. O cabeçalho de tela deve ser sempre ele.

### Estrutura física

Cada primitiva (ou família coesa) vive em seu próprio arquivo, e o barrel
`index.ts` é a única API pública:

- `Button.tsx` / `IconButton.tsx`
- `Card.tsx` / `CardHeader.tsx` / `CardBody.tsx` / `CardFooter.tsx` / `Panel.tsx`
- `Input.tsx` / `Textarea.tsx` / `Select.tsx` / `SearchField.tsx` / `Field.tsx`
- `Badge.tsx` / `StatusIndicator.tsx`
- `Alert.tsx` / `EmptyState.tsx`
- `Table.tsx` / `TableWrap.tsx` / `TableCells.tsx`
- `Stat.tsx` / `StatGrid.tsx`
- `Skeleton.tsx` / `SkeletonCard.tsx`
- `Checkbox.tsx` / `Radio.tsx` / `Switch.tsx`
- `Tooltip.tsx` / `Dropdown.tsx` / `Avatar.tsx` / `Divider.tsx`

Não importe de arquivos internos do DS em telas: use `components/ui`.
Componentes específicos de uma feature vivem em
`src/features/<feature>/components/` (ex.: `ChatModelMenu`).

## 5. Utilitários permitidos

Para layout repetitivo sem criar CSS por tela:

- `ds-stack` — coluna com gap.
- `ds-inline` — linha com gap e quebra.
- `ds-grid-auto` — grade responsiva.
- `ds-grow` — ocupa o espaço disponível.
- `ds-muted`, `ds-mono` — tipografia auxiliar.

Classes específicas de tela são aceitáveis (ex.: `tasks-*`), desde que:
- usem **somente tokens**;
- fiquem em um CSS próprio da feature;
- não reintroduzam cores literais nem `!important`.

## 6. Migração em ondas

1. **Fundação (feito):** primitivas que faltavam, `Modal`/`ConfirmDialog`/
   `PageHeader` sem estilos inline, utilitários e contrato.
2. **Fase 0 (feito):** primitivas separadas em arquivos individuais com barrel,
   sem mudança de API pública.
3. **Piloto (feito):** `/tasks` com 4 modos (Hub, Lista, Quadro, Tabela),
   filtros, paginação, inspetor, delegação e confirmações.
4. **Onda 1 — Chat (concluída em 09/12/2026):** cabeçalho, seletor de modelo
   compartilhado (`ChatModelMenu`), compositor, `MessageBubble`, `ArtifactCanvas`,
   rail de conversas, painéis de execução, modais e `MarkdownMessage`.
5. **Onda 2 — Visão Geral (concluída em 09/12/2026):** 3 botões em `Overview` e
   `ModelUsageCharts`.
6. **Onda 3 — Estúdios (concluída em 09/12/2026):** 54 botões em 7 arquivos.
   Restam 2 `<a>` de download no `CreativeMediaStudioView`.
7. **Onda 4 — Configurações (concluída em 09/12/2026):** 51 botões em 15
   arquivos. A pasta `src/features/settings` não tem mais `.btn`.
8. **Onda 5 — Central de Operações (concluída em 09/12/2026):** 68 botões em
   11 arquivos. A pasta `src/features/ops` não tem mais `.btn`.
9. **Onda 6 — Shell do app (concluída em 09/12/2026):** 56 botões em 15
   arquivos de `src/shared` (`AppTopBar`, `PrimaryRail`, `AgentDock`,
   `LaunchpadOverlay`, modais e `CodeViewer`/`DiffViewer`). Resta 1 `<a>` no
   `UpdateBanner`.
10. **Onda 7 — Resto do app (concluída em 09/12/2026):** 558 botões em 92
    arquivos, pelo script `scripts/migrate-btn-to-button.mjs` (505 literais, 49
    com ternário de variante e 4 à mão). Nenhum `<button>` usa `.btn`.
    Sobram 12 usos em `<a>`, que não viram `<button>`.
11. **Script de migração (feito):** `node scripts/migrate-btn-to-button.mjs`
    simula; com `--write` grava. Trata `className` literal e template com um
    ternário, põe `type="submit"` em botão sem `type` dentro de `<form>` e
    lista os casos fora do padrão.
12. **Guardrails (feito):** `scripts/lint-design-tokens.mjs` dentro de
   `npm run lint`. Bloqueia cor literal e estilo inline acima do baseline por
   arquivo. Revisão de PR usa o checklist da seção 7.

Cada onda deve entregar:
- captura em tema escuro e claro;
- `npm run typecheck`, `test:unit`, `test:server`, `lint:css`;
- nenhuma mudança de contrato/endpoint;
- acessibilidade verificada por teclado.

## 7. Checklist de PR

- [ ] Sem `#hex`, `rgb()`, `rgba()` ou nomes de cor em `.tsx`.
- [ ] Sem `style={{}}` para layout; custom property só para dado dinâmico.
- [ ] Componentes usam primitivas ou classes tokenizadas.
- [ ] Foco visível e operável por teclado.
- [ ] `aria-label` em botões que só têm ícone.
- [ ] Texto e contraste legíveis nos temas `obsidian` e `friendly_light`.
- [ ] `lint:css` sem `!important`.
- [ ] `npm run lint:tokens` passa, e o baseline não foi editado para caber.
- [ ] Testes SSR das primitivas novas.

## 8. Resultado do piloto Tarefas

- `TaskManagerView.tsx`: **0 estilos inline** (antes ~154) e **0 cores
  literais**; cor de agente via `--agent-color`.
- `src/styles/tasks.css`: layout da tela inteiramente tokenizado.
- Primitivas usadas: `PageHeader`, `Segmented`, `SearchField`, `Select`,
  `Button`, `IconButton`, `Card`, `Alert`, `EmptyState`, `Table*`,
  `ConfirmDialog`.
- Teste SSR estendido em `src/components/ui/uiPrimitives.test.tsx` cobre
  `Alert`, `EmptyState`, `Section`, `Segmented`, `Stat`, `SearchField` e
  `Table*`.

## 9. Resultado da Onda Chat

- `OpenBotChatHeader.tsx`: **0 estilos inline** e **0 cores literais**; usa
  `Button`/`IconButton` e classes `chat-header__*`.
- `ChatModelMenu` extraído para `src/features/chat/components/`, consumido pelo
  cabeçalho e pelo compositor; elimina o dropdown de modelos duplicado.
- `ChatInput.tsx`: seletor de modelo migrado para o componente compartilhado
  (remoção de ~120 linhas de estilos inline). O restante do compositor segue
  em migração.
- `src/styles/chat.css` tokenizado e importado em `src/index.css`.
- Teste SSR em `src/features/chat/chatComponents.test.tsx`.
- Capturas validadas em `obsidian` e `friendly_light`, sem erros de console.

## 10. Estado medido (09/12/2026)

Contagem em `src/**/*.tsx`, sem arquivos de teste: **215 arquivos**.

| Medida | Número | Leitura |
| :--- | ---: | :--- |
| Arquivos que importam `components/ui` | 20 | O caminho oficial ainda não é o dominante. |
| `className="btn ..."` | 12 | Só em `<a>` (downloads e links). Nenhum `<button>`. |
| Template string de `className` com `btn ...` | 0 | Migração de botão concluída. |
| `style={{` | 4.604 | Baseline do `lint:tokens`. Só pode cair. |
| Cor literal (hex + `rgb`) | 1.069 | 663 hex e 406 `rgba`. Baseline do `lint:tokens`. |
| Valores soltos em `px` | 5.707 | Falta escala de tipografia, espaço e breakpoint. |

O baseline fica em `scripts/design-token-baseline.json`, com 165 arquivos.
Ele registra apenas arquivos com ocorrência. Arquivo novo tem limite zero.

### Entregue neste ciclo

- `npm run lint` voltou a passar (três correções de erro e acessibilidade).
- Guardrail `lint:tokens` com baseline, isenção por `ds-allow-literal` e
  `--update` para travar queda.
- `EmptyState` e `Skeleton` passaram a existir uma vez só, em
  `components/ui`. `StateFeedback` ficou com `ErrorBanner`.
- Onda Chat, primeira tela migrada de `.btn` para primitiva:
  `CitationInspectorDrawer.tsx` usa `Button` e `IconButton` em tamanho `xs`.
  O tamanho `xs` foi criado no DS com os mesmos valores do `.btn-xs` e do
  `.btn-icon-sm` antigos.
- `ChatSessionSettingsDrawer.tsx`: os 3 botões usam `Button` e `IconButton`.
- `ds-btn--primary` e `ds-btn--secondary` agora seguem o `.btn-primary` e o
  `.btn-secondary` antigos: peso 600 e borda transparente no primary; fundo
  `--bg-tertiary` e hover `--bg-surface` no secondary.
- `ds-btn--sm` e `ds-btn--xs` seguem o valor que de fato chega à tela: o
  `features.css` (importado depois do `base.css`) sobrescreve `.btn-sm` para
  `min-height: 36px` / `padding: 7px 14px` e `.btn-xs` para `min-height: 32px` /
  `padding: 5px 12px`. O DS estava menor (30px e 30px) e foi corrigido.
- `ds-btn--icon` usa `--radius-pill`, como o `.btn-icon` e o `.btn-icon-sm`
  legados. O tamanho `lg` mantém `--radius-md`, como o `.btn-icon-lg`.
- `ds-btn--icon.ds-btn--sm` tem `32px × 32px`, igual ao `.btn-icon`; o
  `xs` tem `26px × 26px`, igual ao `.btn-icon-sm`. Antes o `sm` media
  `30px × 36px`, fora do quadrado do legado.
- Os botões de ícone têm `min-width` igual à largura, como o `.btn-icon` e o
  `.btn-icon-sm`. Sem isso, o flex do cabeçalho do chat comprimia o botão de
  nova aba de `32px` para `16px`.
- Abaixo de `680px`, o `.btn` legado cresce para `44px`. `ds-btn--md` de texto
  acompanha com `44px`; o de ícone fica quadrado, porque o legado esticava o
  `.btn-icon` para `32px × 44px`.
- `ds-btn--lg` passou de `42px` para `40px`, igual ao `.btn-lg`. O ícone `lg`
  passou de `42px` para `44px` e ficou quadrado, igual ao `.btn-icon-lg`.
- `.ds-btn:active` usa `opacity: 0.92` e `.ds-btn svg` usa `flex-shrink: 0`,
  como o `.btn` legado.
- Base do `.ds-btn` igual ao `.btn`: `letter-spacing: -0.005em`, desabilitado com
  `opacity: 0.48` e anel de foco `--accent-light` com `--focus-ring-accent`.
- `ds-btn--danger-ghost` e `ds-btn--block` criados com os valores do
  `.btn-danger-ghost` e do `.btn-block` antigos. `Button` aceita `variant="danger-ghost"`
  e `block`.
- `MessageBubble.tsx`: os 15 botões passaram a usar `Button`/`IconButton`. Os 4
  downloads continuam em `<a>` com `.btn`, porque `<a>` não vira `<button>`.
- Onda Chat concluída: 84 botões migrados em 10 arquivos. `OpenBotConversationRail`
  (14), `ArtifactCanvas` (14), `AgentRunWorkspacePanel` (8), `PromptLibraryModal`
  (8), `StudioProjectModal` (6), `ChatProjectModal` (4), `ChatHistoryDrawer`
  (4), `CompareSplitView` (3), `ChatMaster` (3) e `MarkdownMessage` (1).
  Restam 6 usos em elementos que não são `<button>`: 4 `<a>` de download no
  `MessageBubble`, 1 `<a>` no `AgentRunWorkspacePanel` e 1 `<label>` de upload
  no `StudioProjectModal`.
- `ds-btn--success` criado com os valores do `.btn-success`. `Button` aceita
  `variant="success"`; `MarkdownMessage` e o `ArtifactCanvas` usam essa variante
  quando a cópia ou a aplicação termina.
- `ds-btn--start`, `ds-btn--between` e `ds-btn--pill` criados com os valores do
  `.btn-start`, `.btn-between` e `.btn-pill` antigos.

### Próximos por valor

1. Migração de botão concluída: 0 `<button>` com `.btn` em `src`.
2. CSS legado: as regras `.btn*` globais foram removidas em 17/12/2026.
   O `appBuilderEngine.ts` gera um app autocontido com o próprio CSS
   embutido (`.btn` definido dentro do HTML exportado), então não depende
   do `base.css`.
3. Regras mortas de `chat.css` removidas
   (`.chat-message__deliverable-card button.btn-primary` e `button.btn-sm`).
4. Criar tokens de tipografia, espaço e breakpoint.
5. Dar `aria-live` aos estados assíncronos.
6. Trocar abas manuais por `Tabs` ou `Segmented`.

### Pendência conhecida

`src/features/chat/messageBubble.test.tsx` falha no seletor
`.chat-message__bubble--assistant {`. O `chat.css` só tem
`.chat-message__bubble--assistant + .calmon-tabular`, e a falha já existia antes
da onda de botões. Falta decidir se a regra base do balão assistente deve
voltar ou se o teste deve apontar para o seletor real.

## 11. CSS Modules + tokens (decisão de 15/12/2026)

**Decisão:** a partir desta fatia, a UI nova é escrita com **CSS Modules
colocalizados por componente + tokens CSS**. Não entraram Tailwind,
styled-components nem emotion. A identidade visual passa a ser **Linear
monochrome, tema dark, densidade balanceada** (claro depois, sem mudar a
identidade).

### Estrutura

- `src/styles/tokens.css` é a fonte única: paleta (`--color-*` como aliases
  canônicos sobre os tokens legados `--bg-*`, `--border-*`, `--text-*`),
  escala tipográfica, espaçamento em múltiplos de 4px, raio (6/8/12), sombras
  suaves e movimento. Tokens antigos foram preservados para não quebrar as
  páginas que ainda os usam.
- `src/components/ui/layout/` é o **kit de layout v2**, com entrada própria em
  `layout/index.ts`: `Page`, `PageHeader`, `Section`, `Toolbar`, `EmptyState`,
  `DataTable` e `FormField`. Cada primitiva tem seu `.module.css`.
- `src/shared/layout/AppShell.tsx` (+ `AppShell.module.css`) é o shell
  reutilizável: rail de navegação, topbar, área principal, painel contextual
  opcional e slot de dock, além de skip link e backdrop móvel.
- O barril legado `src/components/ui/index.ts` continua válido. Ele não é
  alterado nesta fase porque os testes SSR rodam no Node, que não importa
  arquivos CSS; o kit v2 é consumido pela entrada `components/ui/layout` até a
  migração das demais páginas.

### Migração incremental por módulo

1. Escolha um módulo e abra a página principal.
2. Troque o contêiner por `Page` e o cabeçalho por `PageHeader` do kit.
3. Substitua blocos por `Section`/`Toolbar`/`EmptyState`/`DataTable`/`FormField`.
4. Mova o layout restante para um `<Feature>.module.css` colocalizado, usando
   somente tokens (`var(--color-*)`, `var(--space-*)`, `var(--font-size-*)`).
5. Remova `style={{}}`; quando o valor for dinâmico, exponha uma custom
   property via CSS (exceção documentada no item 2 das regras invioláveis).
6. Valide `npm run typecheck`, `npm run build` e as specs Playwright de
   acessibilidade e responsividade da rota.

### Piloto desta fatia

`Overview` e a telemetria de modelos (`ModelUsageCharts`) usam o kit e módulos
próprios: zero `style={{}}`, `recharts` continua em chunk lazy e as listas
operacionais usam `EmptyState`/`DataTable`. O `App` adota o `AppShell` sem
alterar rotas nem a lógica de navegação.

### Pendências desta trilha

- Migrar as demais páginas e só depois remover os CSS globais monolíticos.
- Adicionar o asset da fonte Inter (hoje o stack cai para `system-ui`).
- Preparar os grupos de navegação WORKSPACE / ARTIFICIAL INTELLIGENCE /
  DEVELOPMENT / SYSTEM / SETTINGS sem remover páginas atuais.
- Painel contextual sob demanda: o `AppShell` já aceita o slot; falta o
  consumidor real.
- ~~Corrigir a violação de contraste pré-existente em `/models`~~ resolvido
  (os componentes passaram a usar `var(--success-text)`).

## 12. Identidade de acento (decisão de 16/12/2026)

**Regra:** base **monochrome** com **laranja comedido** apenas para destaque e
estado ativo. O laranja Calmon (`#F97316`) não é cor decorativa nem de grandes
superfícies: aparece em indicador de aba ativa, item selecionado, anel de foco
contextual e realce de estado. Botões primários e ênfases neutras usam a escala
de texto/superfície.

Tokens previstos:
- `--accent-active` (laranja) para estado ativo/selecionado.
- `--accent-highlight-soft` para o fundo sutil do item ativo.
- `--accent-neutral` para o botão primário monochrome.

Qualquer uso do laranja fora desses casos é decorativo e deve ser revisado.

## 13. Atualização de 17/12/2026

- **Tailwind v4 entrou no frontend novo** (`src/styles/tailwind.css`, sem preflight), importado pela thread AI-native; CSS Modules continua no legado e nos componentes do kit. Isso revisa a decisão da seção 11.
- **IA do redesign consolidada**: AI Studio é a entrada única de IA na navegação (`/assistente` segue rota direta do HUD), `/security` abre Settings > Segurança, e Models (`/models`) é página própria separada de AI Providers (Settings).
- **Agregadores**: Files (`/files`), Git & Repositórios (`/git`), Histórico de Execuções (`/executions`), Terminal (`/coding/terminal`) e Models; as entradas de navegação e os pacotes preservaram os ids de tab (só os caminhos ganharam aliases).
- **CSS global morto** é auditado por `scripts/report-dead-css.mjs`; a primeira passada removeu 149 regras e `tasks.css`, validada pela bateria E2E de responsivo/a11y.
