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
| `Button`, `IconButton` | Ações e ícones com rótulo acessível; tamanhos `xs`, `sm`, `md`, `lg` | `ds-btn`, `ds-btn--*` |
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
4. **Onda 1 — Chat (em andamento):** cabeçalho, seletor de modelo compartilhado
   (`ChatModelMenu`) e compositor parcial. Restam `MessageBubble`,
   `ArtifactCanvas`, rail de conversas e painéis de execução.
5. **Ondas seguintes:** Visão Geral → Estúdios → Configurações → Central de
   Operações.
6. **Guardrails (feito):** `scripts/lint-design-tokens.mjs` dentro de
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

## 9. Resultado da Onda Chat (primeira fatia)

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
| Arquivos que importam `components/ui` | 9 | O caminho oficial ainda não é o dominante. |
| `className="btn ..."` | 819 | Legado congelado; migra por ondas. |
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
- `ds-btn--sm` foi alinhado ao `.btn-sm`: `min-height: 30px`, `padding: 5px 11px`,
  `font-size: 0.79rem` e `gap: 5px`. Os quatro valores batem com o legado.
- Base do `.ds-btn` igual ao `.btn`: `letter-spacing: -0.005em`, desabilitado com
  `opacity: 0.48` e anel de foco `--accent-light` com `--focus-ring-accent`.

### Próximos por valor

1. Migrar o `.btn` legado para `Button` (819 usos, por pasta).
2. Criar tokens de tipografia, espaço e breakpoint.
3. Dar `aria-live` aos estados assíncronos.
4. Trocar abas manuais por `Tabs` ou `Segmented`.
5. Reduzir o CSS legado depois da migração de botão.
