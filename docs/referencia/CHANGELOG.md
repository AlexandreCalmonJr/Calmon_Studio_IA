# Changelog — Calmon Studio

## Auditoria de páginas + correção de escrita (2026-12-09)

### Correção
- `server/state/authSessionManager.ts`: a verificação de origem da sessão
  passou a ler `x-forwarded-host` e a exigir o token double-submit. Antes,
  proxies que reescrevem o `Host` faziam toda escrita autenticada devolver 403.

### Migração de botão (resto)
- 18 botões em 11 arquivos que usavam `className={cond ? 'btn ...' : 'btn ...'}`
  direto no JSX. O script passou a tratar esse formato.

### Documentação
- Novo `docs/referencia/AUDITORIA_PAGINAS_2026-12-09.md` com as 35 rotas.
- Novo `docs/referencia/PLANO_TRATATIVA_ERROS.md` com as 3 ondas.

### Ambiente
- Sidecar Python instalado (`.venv`, perfil core). `/health` em 8001 responde
  `online`, e as telas de voz/companion saem do estado offline.

### Layout (onda 2)
- `.calmon-page-header__main` ganhou largura mínima de 320px; as abas do
  `/models` descem de linha em vez de espremer o título.
- Cartões da `/store`: título em até 2 linhas e botão de instalar com quebra de
  texto, sem encostar em "Detalhes".

## Migração de botão concluída + script (2026-12-09)

### Script
- Novo `scripts/migrate-btn-to-button.mjs`: migra `<button className="btn ...">`
  para `Button`. Simula por padrão e grava com `--write`. Trata `className`
  literal e template com um ternário de variante, adiciona `type="submit"` em
  botão sem `type` dentro de `<form>` e lista os casos fora do padrão.

### Onda 7 — resto do app
- 558 botões migrados em 92 arquivos: 505 literais pelo script, 49 com ternário
  de variante e 4 à mão.
- 12 `<a>`/`<label>` de download e link passaram a usar classes `ds-btn--*`.
- `src` ficou sem `<button className="btn ...">`.

### Mantido
- `base.css` mantém `.btn*` porque o `appBuilderEngine` gera HTML de app com
  `class="btn btn-ghost"`.

### CSS
- Removidas as regras mortas `button.btn-primary` e `button.btn-sm` do card de
  entregáveis em `chat.css`.

### Verificação
- `npm run lint` limpo.
- Fluxos & Automações e Central de Agentes abertos sem erro de console.

## Design System: Onda Chat e Visão Geral (2026-12-09)

### Botões alinhados ao legado
- `ds-btn--sm` e `ds-btn--xs` com `36px` e `32px`, iguais ao valor efetivo do
  `features.css`. O ícone `sm` ficou `32×32` com `min-width`; o `xs`, `26×26`.
- `ds-btn--lg` com `40px` e ícone `lg` com `44×44`.
- Variante `success` e utilitários `start`, `between` e `pill` no DS.
- `:active` com `opacity: 0.92` e `svg` com `flex-shrink: 0`.

### Ondas
- Chat: 84 botões migrados em 10 arquivos. Restam 6 usos em `<a>` e `<label>`.
- Visão Geral: 3 botões migrados em `Overview` e `ModelUsageCharts`.
- Estúdios: 54 botões migrados em 7 arquivos (`studios` e `studio`). Restam 2
  `<a>` de download no `CreativeMediaStudioView`.
- Configurações: 51 botões migrados em 15 arquivos. A pasta `settings` ficou
  sem `.btn`.
- Central de Operações: 68 botões migrados em 11 arquivos. A pasta `ops` ficou
  sem `.btn`.
- Shell do app: 56 botões migrados em 15 arquivos de `src/shared` (topo, rail,
  dock, launchpad, modais, `CodeViewer` e `DiffViewer`). Resta 1 `<a>` no
  `UpdateBanner`. Novo `.ds-btn--badge-warning` para o selo de aprovações.

### Verificação
- `npm run lint` limpo.
- Paridade medida no navegador em `friendly_light` e `obsidian`.
- `messageBubble.test.tsx` falha no seletor `.chat-message__bubble--assistant {`,
  que já faltava antes desta mudança.

## Design System: Fase 0 + Onda Chat (2026-12-08)

### Fase 0 — primitivas em arquivos individuais
- `src/components/ui` foi quebrado em um componente por arquivo, mantendo o
  barrel `index.ts` como API pública:
  - `Button` + `IconButton`; `Card` + `CardHeader` + `CardBody` + `CardFooter` +
    `Panel`; `Badge` + `StatusIndicator`; `Alert` + `EmptyState`;
  - `Checkbox` + `Radio` + `Switch`; `Tooltip` + `Dropdown`; `Avatar` +
    `Divider`; `Table` + `TableWrap` + `TableCells`; `Stat` + `StatGrid`;
    `Skeleton` + `SkeletonCard`; `Input` + `Textarea` + `Select` +
    `SearchField` + `Field` (moldura compartilhada).
- Removidos os arquivos agregados `Feedback.tsx`, `ToggleControls.tsx`,
  `OverlayPrimitives.tsx` e `DisplayPrimitives.tsx`.
- `Avatar` e `Skeleton` deixaram de usar `style` inline: tamanho por classe
  (`ds-avatar--sm|md|lg`) e dimensões por custom properties
  (`--skeleton-width`/`--skeleton-height`).

### Onda Chat — primeira fatia
- Novo `src/features/chat/components/ChatModelMenu.tsx`: seletor de modelo
  compartilhado entre cabeçalho e compositor, com `role="listbox"`,
  `aria-selected`, fechamento por `Esc` e sem estilos inline.
- `OpenBotChatHeader.tsx` migrado para `Button`/`IconButton` do DS e classes
  `chat-header__*`; **0 estilos inline** e **0 cores literais**, com abas,
  chip de projeto, ferramentas e seletor de modelo.
- `ChatInput.tsx` passou a consumir o `ChatModelMenu`, removendo o dropdown de
  modelos duplicado e ~120 linhas de estilos inline.
- Novo `src/styles/chat.css` (tokenizado) importado em `src/index.css`.

### Testes
- Novo `src/features/chat/chatComponents.test.tsx` (SSR): menu aberto/fechado e
  cabeçalho sem estilos inline.
- Runners `test`, `test:unit` e `test:services` incluem
  `src/features/chat/*.test.tsx`.
- `npm run typecheck` limpo, `test:unit` 408/408, `test:server` 253/253 e
  `lint:css` OK (10 arquivos CSS).

## Design System internos + tela piloto Tarefas (2026-12-08)

### Fundação do Design System
- **Novas primitivas** em `src/components/ui`: `Alert` e `EmptyState`
  (`Feedback.tsx`), `Section`, `Table*` (`TableWrap`, `Table`, `TableHead`,
  `TableBody`, `TableRow`, `TableHeaderCell`, `TableCell`), `Segmented`,
  `Stat`/`StatGrid` e `SearchField` (em `Input.tsx`). Todas exportadas por
  `index.ts`.
- **`Modal`, `ConfirmDialog`, `Card` e `PageHeader`** deixaram de usar estilos
  inline/cores literais e passaram a classes tokenizadas (`ds-modal*`,
  `ds-confirm__description`, `ds-card__heading`/`__actions`,
  `calmon-page-header__main/__heading/__icon`).
- **`design-system.css`** ganhou blocos tokenizados para segmented, alert,
  empty state, section, table, stats, search, modal e utilitários
  (`ds-stack`, `ds-inline`, `ds-grid-auto`, `ds-grow`, `ds-muted`, `ds-mono`).
- **Contrato escrito:** `docs/referencia/DESIGN_SYSTEM_CONTRACT.md` com tokens,
  regras invioláveis, mapa de primitivas, ondas de migração e checklist de PR.

### Tela piloto: Tarefas (`/tasks`)
- `TaskManagerView.tsx` reescrito sobre o DS: **0 estilos inline** (antes ~154)
  e **0 cores literais**; cor de agente entra por custom property
  `--agent-color`.
- Novas classes em `src/styles/tasks.css` (importado em `src/index.css`) para
  hub de delegação, inspetor, lista densa, quadro, tabela e paginação, todas
  baseadas em tokens.
- Fluxos preservados: 4 modos (Hub/Lista/Quadro/Tabela), filtros, busca,
  paginação, inspetor, delegação por especialista, expurgo e exclusão com
  `ConfirmDialog`.
- Validado no navegador nos temas `obsidian` e `friendly_light`, sem erros de
  console.

### Testes
- `src/components/ui/uiPrimitives.test.tsx` estendido para `Alert`,
  `EmptyState`, `Section`, `Segmented`, `Stat`, `SearchField` e `Table*`.
- Novo `src/features/tasks/taskManagerView.test.tsx` (SSR do shell DS).
- Runners `test` e `test:unit` passam a incluir
  `src/components/ui/*.test.tsx` e `src/features/tasks/*.test.tsx`.
- `npm run typecheck`, `test:unit` 405/405, `test:server` 253/253 e
  `lint:css` OK.

## Auditoria do HUD do Assistente (2026-12-08)

### Visual e tema
- **HUD 100% tokens:** removido o bloco de overrides `friendly_light`; todas as
  superfícies (`calmon-hud-topbar`, sidecards, spotlight, docked, música,
  sessões, onboarding, cofre de PIN, input dock) usam `--bg-*`, `--border-*`,
  `--text-*`, `--accent-*`, `--radius-*` e `--shadow-*`. O Modo Foco e o modo
  completo agora seguem qualquer tema sem CSS específico.
- **Painel "Conversas":** passou a abrir alinhado ao botão (antes era cortado
  pela barra lateral), fecha com `Esc` e com clique fora.
- **Detalhes:** "Ouvir notícias" ganhou ícone de notícias; ações locais
  (Pomodoro/Saúde do PC) atualizam a legenda; o palco do avatar virou classe
  própria (`calmon-hud-avatar-stage`), sem `!important`.

### Funções
- **Fila offline por conta:** pedidos feitos sem rede usam chave escopada por
  conta; ao reconectar, a fila é escoada e itens com falha **permanecem salvos**
  para a próxima tentativa. Lógica em
  `src/services/assistant/offline/offlineQueue.ts`, com flush ao abrir já online.
- **QR de pareamento real:** o HUD gera um QR verdadeiro (`qrcode`) com
  `/mobile-companion?code=...`; a tela do celular lê o parâmetro, pré-preenche o
  código e abre o diálogo de conexão.

### Testes
- `offlineQueue.test.ts` (6 casos) e `hudView.test.tsx` (SSR, 2 casos).
- `npm run typecheck` limpo · `test:unit` 402/402 · `test:server` 253/253 ·
  `lint:css` OK · ESLint do HUD/mobile OK.

## Central de Operações (2026-12-07)

### Backend consumido pelo frontend
- **Nova rota `/operacoes`** ("Sistema & Loja") com a **Central de Operações**, reunindo Control Plane, automações, playbooks, Cérebro Offline, domínios, conectores e ferramentas de sistema.
- **Control Plane:** saúde/capacidades/comandos, resolução e execução com confirmação por risco, ajuda de comandos, sessões ao vivo (`mute`/`mode`/`interrupt`/`close`), contexto e redação de PII, proatividade (configuração, snooze, fila, tick), resumos de memória, métricas (resumo, trace, loops, custo, export), undo, autonomia por capacidade, `invoke` e servidor **MCP** JSON-RPC.
- **Playbooks & Automações:** catálogo enriquecido, execução manual, histórico de runs, criação autorizada de regras e **outbox de dispositivo** (`delivered`/`acked`/`failed`).
- **Offline Brain:** fila delta, enfileiramento/sincronização, cache semântico e consulta local.
- **Domínios:** Selic (BCB), artigos (OpenAlex), produto por código de barras (Open Food Facts) e inspetor de roteamento do Maestro.
- **Conectores & Voz:** Home Assistant, YouTube, suporte Meta, manifesto Kokoro/Piper, TTS por sentença e provisionamento do Calmon IA local no Ollama.
- **Sistema & Cérebro:** allowlist de apps, clamp de volume, winget, bloqueio, diagnóstico, símbolos do workspace, histórico Git, saúde/backups/identidade/agendador do Cérebro e criação de backup.
- **Workspace:** o modal "Central de Ações" do projeto agora abre o **histórico Git** (checkpoints/commits com hash, mensagem, autor e data) sem sair da tela.
- **P0 anterior:** reporter de erros do cliente, `check-release` no banner, renomear pastas de conversa e registry de packs.

### Testes
- `src/services/api/opsCenter.test.ts`: contratos de caminho e método para Control Plane, playbooks, automações, outbox, offline brain, domínios, voz, Cérebro, governança e MCP.
- `navigationShell.test.ts` + `router.test.ts`: descoberta da nova rota, ícone e permissão `system:read`.
- `npm run typecheck` limpo; `npm run test:server` 253/253; testes da Central de Operações 5/5.

## Correções E2E (2026-12-06)

### Confiabilidade
- **Cache semântico:** correspondência agora exige sobreposição de palavras de conteúdo (além da similaridade de trigramas) e ignora prefixos instrucionais ("em uma frase", "explique"). Perguntas diferentes com o mesmo prefixo deixam de devolver a resposta de outra pergunta.
- **Roteamento de provedor:** o chat "Automático" deixa de falhar com `GEMINI_API_KEY não configurada` quando o agente aponta para Gemini sem chave; usa o provedor padrão do cofre/ambiente. Chave fornecida apenas por variável de ambiente passa a ser reconhecida.
- **Default NVIDIA:** alterado para `nvidia/nemotron-3.5-lightning-30b-a3b` (o anterior pendurava).
- **Modelo ao salvar chave:** smoke test curto do `default_model`; modelos descontinuados são recusados (422 `model_not_supported`) e instabilidade vira aviso, sem bloquear a chave. Modelos EOL conhecidos ficam ocultos do inventário.
- **Roteamento:** perguntas gerais usam o Maestro em vez do primeiro agente da lista (reconhece `calmon_master` e o alias persistido `jarvis_master`); "pesquise"/"arquitetura" não são mais confundidos com pedido de UI. Golden set com 42 frases reais protege o classificador.

### Estúdio Criativo
- **Planilhas com IA:** timeout curto (12 s) sem retry e fallback automático para o modelo pronto; o usuário sempre recebe um `.xlsx`.
- **Imagem/vídeo:** inventário de modelos passa a expor `capabilities`; seletores só listam modelos compatíveis. Requisições inválidas retornam 422 com códigos acionáveis (`model_not_image_capable`, `image_provider_missing`, `provider_timeout`, `content_blocked`).
- **UX:** aviso e CTA "Configurar chave" quando não há provedor de imagem/vídeo; timeouts do cliente ajustados ao servidor.

### Produto
- **Erros do chat:** mensagens técnicas (nomes de variáveis/chaves) não aparecem mais na bolha; detalhe fica em log e no run durável.
- **Login:** cards de perfil duplicados ("Shot User") são deduplicados por nome + perfil.
- **HUD:** novo **Modo Foco** (padrão) com avatar, três ações rápidas e o campo de conversa; telemetria, painéis laterais, cartões e controles avançados ficam atrás do botão **Mais / Menos**. A preferência é salva por conta. No tema claro, dock/campo de mensagem e onboarding passam a usar tokens do tema.
- **HUD:** contador de aprovações pendentes não sobrepõe mais o card de sistema; superfícies escuras do Assistente agora seguem o tema claro via tokens.
- **Repositório:** `.jarvis-brain/` (WAL/SHM) adicionado ao `.gitignore`.

### Testes
- Novos: `offlineBrainEngine.test.ts`, `providerVaultHelpers.test.ts`, `modelRouting.test.ts`, `modelCapabilities.test.ts`, `spreadsheetServer.test.ts`, `mediaRouter.test.ts`, `agentFallback.test.ts`.
- `npm run test:server`: 253/253 · `npm run typecheck`: limpo.

## Unreleased (2026-12-09)

### Auditoria e tratativa de erros
- **Onda 3:** vazio por modo em `/tasks`; caminho de liberação de módulo validado; teste de origem CSRF; script `scripts/audit-pages.mjs` (`npm run audit:pages`).

## v3.2.0 (2026-11-27)

### Novidades
- **Fim do PWA & App Mobile Android Nativo (Capacitor):**
  - Removido `vite-plugin-pwa`, `manifest.json` e `src/shared/pwa/`; fila offline migrada para `src/shared/network/`.
  - Projeto Android nativo (`android/`) com todas as 28 rotas do Calmon Studio, `ForegroundService`, Widget na tela inicial (`CalmonRemoteWidget`) e recebimento `ACTION_SEND`.
  - Ponte C++/NDK (`calmon_native_llm`) compilada via CMake para validação de modelos `.gguf` offline e configuração de Keystore Release.
- **Controle Remoto Estilo KDE Connect & Executor Admin:**
  - Trackpad WebSocket `/ws` com scroll de 2 dedos e Worker Win32 persistente via `stdin`.
  - **Screen Peek** ("Ver Tela do PC"), **Wake-on-LAN** (UDP porta 9), **Ring My Phone** ("Tocar Celular"), **Modo Apresentação** (Slides), **Sensor de Bateria** e **Descoberta LAN (UDP 41234)**.
  - Ações Administrativas Nível 2 protegidas por **Biometria Nativa** no Android e auditoria.
- **Sincronização Total Desktop ⇄ Mobile & Fallback de IA:**
  - `GET/POST /api/v1/sync/delta` sincronizando agentes, sessões de chat, skills e mídias; fallback automático para a IA do Desktop quando não houver modelo local no celular.
- **Auto-Updater Multi-Plataforma & Desktop Spotlight:**
  - `electron-updater` + `latest*.yml` (Windows/Linux/macOS), `checkAppUpdate`/`downloadAndInstallApk` (Android) e `UpdateBanner` global.
  - Atalho global **`Ctrl + Shift + Space`** com mini-janela flutuante *Always-on-Top*, Modo Tray turbinado e notificações nativas.
- **IA Avançada, Banco, Segurança & Documentação:**
  - Daemon pós-conversa do Hermes (`hermesDaemon.ts`), helper de *git worktree* (`worktreeAgentLoop.ts`), suporte `.calmonrules`/`CLAUDE.md` e bloco colapsável `<think>`.
  - Rate Limiting em rotas remotas/voz, `schema_migrations` versionado no SQLite, `PageShell.tsx`, `useVoiceCapture.ts`, `docs/` técnicos e tutoriais no `LearningCenterView`.
