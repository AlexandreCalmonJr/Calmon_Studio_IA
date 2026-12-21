# Lacunas Frontend ↔ Backend — 07/12/2026

Auditoria focada em **rotas que o backend expõe e o frontend ainda não consome**.
Complementa [`AUDITORIA_INTEGRACAO_FRONTEND_BACKEND_2026-12-05.md`](./AUDITORIA_INTEGRACAO_FRONTEND_BACKEND_2026-12-05.md)
e o [`PLANO_CORRECOES_E2E_2026-12-06.md`](./PLANO_CORRECOES_E2E_2026-12-06.md).

## 1. Método

```bash
npm run audit:integration -- --json
```

- 466 rotas de backend, 375 chamadas únicas no frontend.
- 103 rotas classificadas como "backend sem chamada".
- Cada candidato foi conferido manualmente (wrappers, `encodeURIComponent`,
  URLs montadas por template e chamadas do shell mobile), separando
  **lacuna real** de **falso positivo**.

## 1.1 Status (07/12/2026)

As lacunas P0–P3 e a maior parte de P4 foram implementadas na
**Central de Operações** (`/operacoes`, aba "Sistema & Loja"):

| Prioridade | Estado | Onde está |
| :--- | :--- | :--- |
| P0 | Concluído | `UpdateBanner` em `/system/check-release`; reporter de erros; renomear pasta; registry de packs. |
| P1 | Concluído | Abas **Playbooks**, **Automações**, **Offline & Domínios**, **Conectores & Voz**. |
| P2 | Concluído | Abas **Visão geral**, **Comandos**, **Sessões ao vivo**, **Proatividade**, **Memória & Contexto** e **Governança & MCP** (autonomia, invoke, trace, export, loops, custo). |
| P3 | Concluído | Home Assistant, YouTube, Meta, app-check, volume, winget, lock, diagnóstico. |
| P4 | Concluído | Saúde/backups/identidade/agendador do Cérebro, símbolos do workspace, histórico Git (Workspace e Sistema), inspetor do Maestro, criação de automações e outbox de dispositivo. |

Contratos de caminho ficam cobertos por `src/services/api/opsCenter.test.ts`;
a navegação e a permissão `system:read` por
`src/services/system/navigationShell.test.ts` e `src/router.test.ts`.

Itens mantidos sem UI por serem **entradas** externas e não ações do usuário:
`POST /brain/channels/webhook/:provider`, `POST /assistant/automations/webhook/:id`
e `remote/*` vindos do mobile. A Central de Aprovações continua sendo a tela
própria para decidir aprovações do Control Plane.

`GET /maestro/playbooks` devolve o mesmo catálogo de `/assistant/playbooks`,
então a aba **Playbooks** cobre as duas rotas com uma única chamada.

## 2. Lacunas reais (backend pronto, sem UI)

### P0 — correções pequenas e visíveis

| Rota | Situação | Ação sugerida |
| :--- | :--- | :--- |
| `GET /system/check-release` | `UpdateBanner` chama `/system/update-check`, que é um stub e sempre devolve `update_available: false`. | Trocar o banner para `check-release` (GitHub Releases real) mantendo fallback silencioso. |
| `POST /system/client-errors` | Erros de UI não são reportados ao log do servidor. | Reporter global (`window.onerror` / `unhandledrejection`) com rate limit. |
| `PATCH /chat/folders/:id` | Só criar/excluir pasta de conversa; não há renomear. | Ação "Renomear" no rail de conversas. |
| `GET /packs/registry` | Store usa `/packs/updates` e `/packs/:id`, mas não lista o registry. | Aba "Registry" no Store/Pack Studio. |

### P1 — features prontas, sem tela

| Domínio | Rotas sem UI | Valor |
| :--- | :--- | :--- |
| Playbooks | `GET /assistant/playbooks`, `GET /maestro/playbooks` | 18+ playbooks enriquecidos com ferramentas e critérios de validação; bom para o Agent Center. |
| Automações | `GET /assistant/automations`, `GET /assistant/automations/runs`, `POST /assistant/automations/:id/run`, `POST /assistant/automations/webhook/:id` | Hoje só existe aprovar/decidir. Falta criar, listar, executar e ver histórico. |
| Offline Brain | `POST /offline-brain/cache`, `/query`, `GET|POST /queue`, `POST /sync` | Fila offline própria do Cérebro; o HUD usa apenas `/assistant/offline/*`. |
| Domínios | `GET /domains/economy/selic`, `/domains/science/search`, `/domains/health/product/:barcode` | Integrações reais (BCB, OpenAlex, código de barras) sem nenhuma entrada na UI. |
| Modelo local | `POST /models/calmon-ia/provision` | Provisionar o Calmon IA no Ollama do usuário; não há botão em Modelos. |
| Voz local | `GET /voice/local-models`, `POST /voice/tts/sentences` | Manifesto/checksum e TTS por sentença não aparecem em Configurações/Voz. |

### P2 — Control Plane (maior lacuna isolada)

O frontend consome apenas `POST /control-plane/approvals/:id/decide` e
`POST /control-plane/undo/:id`. As outras ~39 rotas não têm UI:

- **Comandos/capacidades:** `/health`, `/capabilities`, `/commands`,
  `/commands/help`, `/commands/resolve`, `/commands/execute`, `/invoke`.
- **Sessões ao vivo:** criar/listar/consultar/apagar sessão, `interrupt`,
  `mute`, `mode`.
- **Contexto:** `context/snapshot`, `context`, `context/redact`.
- **Proatividade:** `proactivity`, `suggest`, `snooze`, `configure`,
  `queue` (GET/POST), `tick`.
- **Memória:** `memory/summaries`, `memory/summaries/:sessionId`,
  `memory/summarize`.
- **Métricas:** `metrics/summary`, `trace`, `loops`, `export`, `cost`.
- **Governança:** `autonomy` (GET/POST), `mcp` (GET/POST).

Sugestão: painel único "Control Plane" com abas **Comandos**, **Sessões**,
**Proatividade**, **Métricas**, **Memória** e **Governança**, acessível pelo
HUD em "Mais" e/ou pela navegação principal.

### P3 — Conectores e ferramentas de sistema

| Rota | UI sugerida |
| :--- | :--- |
| `POST /assistant/connectors/home-assistant` | Formulário de conexão/cena no painel de integrações. |
| `POST /assistant/connectors/youtube-search` | Busca YouTube como ferramenta do Assistente. |
| `GET /assistant/meta/support` | Diagnóstico de conta Meta (pessoal/profissional/página). |
| `POST /assistant/system/app-check`, `lock-command`, `volume-clamp`, `winget-search`, `winget-validate` | Ferramentas de TI no painel de Sistema/Diagnóstico. |

### P4 — Menores

| Rota / serviço | Observação |
| :--- | :--- |
| `GET /brain/health`, `GET /brain/backups`, `PATCH /brain/identity`, `GET /brain/scheduler/status`, `POST /brain/channels/webhook/:provider` | O painel do Cérebro é mais documental que operacional. |
| `POST /workspace/symbols` | Índice de símbolos do projeto sem UI. |
| `fetchGitHistory` (serviço sem uso) | Histórico Git local do projeto não aparece no Workspace. |
| `POST /maestro/route` | Sem "por que este agente foi escolhido" na UI (bom para depurar roteamento). |

## 3. Falsos positivos confirmados

Já são usados pelo frontend, mas o script não reconhece paths dinâmicos:

- `auth/login`, `auth/bootstrap/exchange` (AuthGate usa `password-login` como fluxo principal).
- Ações de projeto do Workspace (`import`, `files/write`, `rollback`, `dockerize`, `DELETE /projects/:id`).
- `POST|PUT /workflows`, `GET|POST|PUT /admin/packs`, `brain/scheduler/*`,
  `coding/sessions/:id/messages`, `sync/delta`, `media/videos/:jobId` (poll).
- `assistant/offline/queue` (HUD), `assistant/mobile/pair/exchange` e
  `upload-to-folder` (MobileCompanionShell), `assistant/system/diagnostics` (mobile).
- `remote/notification`, `remote/upload`, `remote/battery` e
  `companion/heartbeat` são **entradas** do mobile, não consumo do front.

## 4. Ordem sugerida

1. **P0** — 4 correções pequenas, alto impacto percebido (principalmente o banner de update).
2. **P1** — Playbooks + Automações (reaproveitam o HUD/Agent Center e já têm backend testado).
3. **P2** — Painel Control Plane (maior esforço; merece desenho de informação antes do CSS).
4. **P3/P4** — Conectores, ferramentas de sistema e abas operacionais do Cérebro.

> Executado em 07/12/2026: P0–P4 entregues na **Central de Operações** e no
> Workspace. Ver a seção 1.1 para o mapa de cobertura.

## 5. Auditoria do HUD (2026-12-08)

### Corrigido
- **Fila offline por conta:** o HUD usava a chave global
  `calmon_offline_pending_queue`, compartilhada entre usuários do mesmo
  navegador. Agora usa `getAccountStorageKey`, escoa ao abrir já online e
  **preserva itens que falharem** (antes a fila era apagada mesmo com erro de
  envio). Lógica extraída para `src/services/assistant/offline/offlineQueue.ts`.
- **Painel "Conversas":** abria para a esquerda e era cortado pela barra
  lateral; agora abre alinhado ao botão, fecha com `Esc` e com clique fora.
- **QR de pareamento real:** o HUD desenhava um padrão pseudo-QR não escaneável.
  Agora gera QR verdadeiro (`qrcode`) apontando para
  `/mobile-companion?code=...`; a tela mobile pré-preenche o código do ticket.
- **Tema:** removidos os overrides `:root[data-theme='friendly_light']` do HUD.
  Todos os `calmon-hud-*` usam tokens (`--bg-*`, `--border-*`, `--text-*`,
  `--accent-*`, `--radius-*`, `--shadow-*`), incluindo onboarding, cofre de PIN,
  dock, cartões e player de música.
- **Ícones/captions:** "Ouvir notícias" deixa de usar ícone de música; ações
  locais (Pomodoro, saúde do PC) atualizam a legenda do HUD.

### Testes
- Novo `offlineQueue.test.ts` (6 casos: storage inválido, acúmulo, flush
  completo, falha parcial preservando itens, fila vazia, falha de `markSynced`).
- Novo `hudView.test.tsx` (SSR): HUD renderiza no Modo Foco e esconde
  telemetria/pastas até clicar em "Mais".
- `npm run typecheck` limpo · `npm run test:unit` 402/402 ·
  `npm run test:server` 253/253 · `lint:css` OK · ESLint do HUD e do mobile OK.


## 6. Design System e tela piloto Tarefas (2026-12-08)

### Fundação
- Novas primitivas em `src/components/ui`: `Alert`, `EmptyState`, `Section`,
  `Table*`, `Segmented`, `Stat`/`StatGrid` e `SearchField`.
- `Modal`, `ConfirmDialog`, `Card` e `PageHeader` migrados para classes
  tokenizadas, sem estilos inline nem cores literais.
- Contrato visual em `docs/referencia/DESIGN_SYSTEM_CONTRACT.md`.

### Piloto Tarefas (`/tasks`)
- `TaskManagerView.tsx`: 0 estilos inline e 0 cores literais; layout em
  `src/styles/tasks.css` somente com tokens.
- Preservados: Hub/Lista/Quadro/Tabela, filtros, busca, paginação, inspetor,
  delegação, expurgo e exclusão.
- Validado em `obsidian` e `friendly_light` sem erros de console.

### Testes
- `uiPrimitives.test.tsx` estendido e novo `taskManagerView.test.tsx`.
- `npm run test:unit` 405/405 e `test:server` 253/253, `typecheck` e `lint:css`
  limpos.

### Próxima onda
- Visão Geral -> Chat -> Estúdios -> Configurações -> Central de Operações,
  aplicando o checklist do contrato e adicionando lint de cor literal em `.tsx`.

## 7. Design System — Fase 0 e Onda Chat (2026-12-08)

### Fase 0
- Primitivas de src/components/ui separadas em arquivos individuais, mantendo o barrel index.ts como API pública. Avatar e Skeleton sem estilos inline.

### Onda Chat (parcial)
- OpenBotChatHeader.tsx migrado para Button/IconButton e classes chat-header__*, sem inline/cores literais.
- ChatModelMenu extraído para src/features/chat/components/ e reutilizado no cabeçalho e no compositor.
- ChatInput.tsx usa o menu compartilhado; o restante do compositor segue em migração.
- src/styles/chat.css tokenizado.

### Pendente na Onda Chat
- MessageBubble, ArtifactCanvas, OpenBotConversationRail, AgentRunWorkspacePanel, ChatHistoryDrawer e modais de projeto/prompt.
