# Auditoria de integração Frontend ↔ Backend — 05/12/2026

Complemento à [`AUDITORIA_PROJETO_2026-12-04.md`](./AUDITORIA_PROJETO_2026-12-04.md), com foco
exclusivo nas lacunas de contrato entre o cliente React (`src/`) e a API Express
(`server/`). Não avalia build, testes ou segurança; avalia **o que o backend expõe
sem UI** e **o que a UI chama sem backend**.

## 1. Escopo

| Item | Cobertura |
| :--- | :--- |
| Rotas backend | `server/routes/*.ts`, `server/brain/brainRouter.ts`, `server/control-plane/controlPlaneRouter.ts`, rotas de `server.ts` |
| Chamadas frontend | `src/**/*.{ts,tsx}` (`apiFetch`, `fetch`, helpers `get/post/put/patch/deleteJson`, template strings e concatenações) |
| Prefixos | `/api/v1` (server.ts:368) e `/api/v1/brain` (brainRouter) |
| Excluído | `src/services/brain/brainArchitectureEngine.ts` (catálogo documental), `*.test.ts`, `docs/openapi/*` |

O `server.ts` monta a API **somente** em `/api/v1`; não existe alias `/api`.

## 2. Método e uso de agentes

1. **Inventário mecânico** de rotas e chamadas, com normalização de `:param`,
   `${...}` e query string antes do diff.
2. **Auditoria semântica por subagente** em duas frentes: (a) rotas backend sem
   consumidor, com descrição funcional; (b) telas/componentes sem fiação de API,
   estado só-local e componentes órfãos.
3. **Verificação manual** de cada candidato, para separar lacuna real de falso
   positivo do extrator (método em ternário, URLs dinâmicas, wrappers).
4. O script usado é reproduzível; ver §9.

## 3. Resumo quantitativo

| Métrica | Bruto | Após triagem |
| :--- | ---: | ---: |
| Definições de rota no backend | 463 | — |
| Chamadas distintas no frontend (`MÉTODO + path`) | 375 | — |
| Rotas backend sem nenhuma chamada | 105 | **82** (79 funcionalidades + 3 infra) |
| Chamadas frontend sem rota backend | 17 | **10 contratos quebrados** |
| Funções de API exportadas (`src/services/api`) | 320 | — |
| Funções de API sem consumidor | 15 | **13 clientes reais + 2 helpers** |

Somando as 79 funcionalidades sem chamada e as 13 rotas cujo cliente existe mas
não é usado, há **92 endpoints sem superfície de UI**. Os 17 candidatos
frontend-only caem para 10: 8 eram falso positivo de detecção de método.

## 4. Parte A — Backend sem consumo no frontend

### A.1 Control Plane — 39 de 41 rotas

Só duas rotas têm UI hoje: `POST /control-plane/undo/:id`
(`controlPlaneRouter.ts:341`, usado em `AssistantHudView.tsx:1813`) e
`POST /control-plane/approvals/:id/decide` (`controlPlaneRouter.ts:353`, usado em
`AssistantHudView.tsx:1723,1771`).

| Grupo | Rotas não consumidas | Linhas |
| :--- | :--- | :--- |
| Health / capabilities / comandos | `GET /health`, `GET /capabilities`, `GET /commands`, `GET /commands/help`, `POST /commands/resolve`, `POST /commands/execute`, `POST /invoke` | 194–296 |
| Undo | `GET /undo`, `POST /undo/latest` | 316, 321 |
| Aprovações | `GET /approvals` | 346 |
| Live | `POST /live/session`, `GET /live/sessions`, `GET /live/session/:id`, `DELETE /live/session/:id`, `POST .../interrupt`, `POST .../mute`, `POST .../mode` | 372–414 |
| Contexto | `POST /context/snapshot`, `GET /context`, `POST /context/redact` | 421–440 |
| Proatividade | `GET /proactivity`, `POST /suggest`, `POST /snooze`, `POST /configure`, `GET /queue`, `POST /queue`, `POST /tick` | 447–499 |
| Memória | `GET /memory/summaries`, `GET /memory/summaries/:sessionId`, `POST /memory/summarize` | 504–519 |
| Métricas | `GET /metrics/summary`, `GET /metrics/trace`, `GET /metrics/loops`, `GET /metrics/export`, `GET /metrics/cost` | 546–589 |
| Autonomia | `GET /autonomy`, `POST /autonomy` | 593, 597 |
| MCP | `GET /mcp`, `POST /mcp` | 611, 620 |

**Impacto:** comandos universais, undo, contexto, proatividade, métricas e
autonomia estão implementados e testados no backend, mas não há tela que os
opere. É a maior lacuna isolada do projeto (39 rotas). Antes de expor, decidir se
o Control Plane é API interna (documentar) ou produto (criar painel).

### A.2 Assistant — 15 de 20 rotas candidatas

Têm chamada (mesmo que por caminho divergente): `POST /security/pin`,
`POST /security/pin/verify`, `POST /mobile/pair/exchange`,
`POST /mobile/upload-to-folder`, `GET /system/diagnostics`.

| Rota | Arquivo:linha | Função |
| :--- | :--- | :--- |
| `POST /assistant/automations/webhook/:id` | `assistantAutomationRoutes.ts:29` | Webhook HMAC externo (entrada, não UI) |
| `GET /assistant/automations` | `assistantAutomationRoutes.ts:99` | Lista automações do usuário |
| `GET /assistant/automations/runs` | `assistantAutomationRoutes.ts:113` | Histórico de execuções |
| `POST /assistant/automations/:id/run` | `assistantAutomationRoutes.ts:128` | Execução manual de automação |
| `GET /assistant/playbooks` | `assistantRouter.ts:170` | Catálogo de playbooks |
| `GET /assistant/offline/queue` | `assistantRouter.ts:397` | Lista fila offline (UI só envia/POST) |
| `GET /assistant/meta/support` | `assistantRouter.ts:424` | Suporte a contas Meta |
| `POST /assistant/connectors/home-assistant` | `assistantRouter.ts:433` | Ação no Home Assistant |
| `POST /assistant/connectors/youtube-search` | `assistantRouter.ts:447` | Busca no YouTube |
| `POST /assistant/system/app-check` | `assistantRouter.ts:465` | Valida abertura de app |
| `POST /assistant/system/volume-clamp` | `assistantRouter.ts:470` | Limita volume do sistema |
| `POST /assistant/system/winget-validate` | `assistantRouter.ts:477` | Valida pacote winget |
| `GET /assistant/system/lock-command` | `assistantRouter.ts:492` | Comando de bloqueio da estação |
| `GET /assistant/system/winget-search` | `assistantRouter.ts:501` | Pesquisa winget |
| `POST /assistant/mobile/action-card` | `assistantRouter.ts:609` | Card acionável para o celular |

**Impacto:** não há UI para listar/historiar/executar automações nem para os
controles de PC (`app-check`, `volume-clamp`, `winget-*`, `lock-command`). A
`automationOutbox` cobre apenas a fila de ações do desktop.

### A.3 Brain — 5 rotas

| Rota | Linha | Função |
| :--- | :--- | :--- |
| `GET /brain/health` | `brainRouter.ts:160` | Health de DB/Gemini/Ollama/Redis (infra) |
| `PATCH /brain/identity` | `brainRouter.ts:231` | Nome do cérebro/assistente |
| `GET /brain/backups` | `brainRouter.ts:962` | Lista backups SQLite |
| `GET /brain/scheduler/status` | `brainRouter.ts:1084` | Estado do daemon do agendador |
| `POST /brain/channels/webhook/:provider` | `brainRouter.ts:1190` | Webhook assinado de canal externo (infra) |

**Impacto:** a UI gerencia jobs do scheduler, mas não mostra o status do daemon
nem lista/restaura backups. Identidade do Brain só é editável se houver outro
caminho (não há chamada a `/brain/identity`).

### A.4 Cérebro offline — 5 rotas

`POST /offline-brain/cache` (`maestroRouter.ts:84`), `POST /offline-brain/query`
(:97), `GET /offline-brain/queue` (:104), `POST /offline-brain/queue` (:109) e
`POST /offline-brain/sync` (:117). **Nenhuma referência em `src/`.** A fila
offline usada pelo HUD é a de `/assistant/offline/*`, não esta.

### A.5 Maestro e domínios — 6 rotas

| Rota | Linha | Função |
| :--- | :--- | :--- |
| `GET /maestro/playbooks` | `maestroRouter.ts:23` | Playbooks do Maestro |
| `POST /maestro/route` | `:27` | Roteamento de comando |
| `POST /maestro/excel-dashboard` | `:67` | Dashboard GenUI de planilha |
| `GET /domains/economy/selic` | `:125` | Selic (BCB) |
| `GET /domains/science/search` | `:133` | OpenAlex |
| `GET /domains/health/product/:barcode` | `:146` | Open Food Facts |

**Impacto:** três integrações de domínio prontas e sem tela; o roteador Maestro
não é exercitado pelo HUD (que usa `/assistant/command`).

### A.6 Controle remoto — 3 rotas

`POST /remote/notification` (`remoteControlRouter.ts:380`),
`POST /remote/upload` (:393) e `POST /remote/battery` (:502). São endpoints de
**entrada do app móvel**; a ausência de chamada no web client é esperada. Ainda
assim, `RemoteControlView` não exibe bateria/notificações recebidas — a leitura
também não existe.

### A.7 Sistema — 2 rotas

- `GET /system/check-release` (`systemRouter.ts:556`): consulta a última release
  no GitHub. A UI usa o `/system/update-check` simplificado (`:587`), então o
  comparador de versão completo fica morto.
- `POST /system/client-errors` (`systemRouter.ts:598`): nenhum error boundary ou
  handler do cliente envia erros ao servidor.

### A.8 Voz — 2 rotas

`GET /voice/local-models` (`voiceCompanionRouter.ts:260`) e
`POST /voice/tts/sentences` (:268). A UI usa `/voice/engines` e `/voice/tts`; o
manifesto de modelos locais e a segmentação por sentença não são consumidos.

### A.9 Rotas avulsas — 6

| Rota | Linha | Observação |
| :--- | :--- | :--- |
| `POST /learning/progress` | `authRouter.ts:469` | UI usa `PUT` com payload incompatível (ver F-02) |
| `GET /media/videos/:jobId/file` | `mediaRouter.ts:272` | UI só consulta o job; download usa `file_url` se presente |
| `POST /models/calmon-ia/provision` | `modelsRouter.ts:822` | Provisionamento Ollama sem botão |
| `GET /packs/registry` | `packsRouter.ts:313` | Registro remoto de packs sem tela |
| `PATCH /chat/folders/:id` | `studioExtensionsRouter.ts:68` | UI cria/apaga pastas, não renomeia |
| `POST /workspace/symbols` | `workspaceRouter.ts:637` | Indexação de símbolos via worker sem uso |

## 5. Parte B — Frontend chamando contrato inexistente

### F-01 (P0) Troca de senha chama rota errada

`InitialPasswordChangeModal.tsx:39` chama `POST /api/v1/auth/password/change`; o
backend expõe `POST /api/v1/auth/change-password` (`authRouter.ts:269`). Não há
alias. Como o modal é montado em `App.tsx:1263` e usado na troca obrigatória, o
fluxo tende a receber 404 e bloquear o usuário.

> **Status (05/12/2026): corrigido.** A URL passou a ser `/auth/change-password`
> (`InitialPasswordChangeModal.tsx:39`). Regressão em
> `tests/e2e/phase1-contracts.spec.ts` (F-01).

### F-02 (P1) Progresso de aprendizado: método e payload incompatíveis

`LearningCenterView.tsx:324` envia `PUT /learning/progress` com
`{ completed_ids }`. O backend só aceita `POST` e espera `{ completed_modules }`
(`authRouter.ts:464-477`). O `catch` marca `syncState='offline'`, então o
progresso fica só em `localStorage` sem erro visível.

> **Status (05/12/2026): corrigido.** A UI lê `completed_modules` e envia `POST`
> com `{ completed_modules }` (`LearningCenterView.tsx:295,325,328`). Regressão
> em `tests/e2e/phase1-contracts.spec.ts` (F-02).

### F-03 (P1) Relatório executivo chama 3 rotas que não existem

`ExecutiveReportView.tsx` (montado em `App.tsx:1088`) chama:

| Chamada | Arquivo:linha | Backend |
| :--- | :--- | :--- |
| `GET /intelligence/tech-debt/:projectId` | `studios.ts:103` | inexistente |
| `GET /intelligence/productivity-roi` | `studios.ts:110` | inexistente |
| `GET /intelligence/executive-report` | `studios.ts:115` | inexistente |

Não há `intelligence/*` em `server/`, `services/` ou `scripts/`. A tela abre,
mas as três seções falham.

> **Status (05/12/2026): corrigido.** `server/routes/intelligenceRouter.ts:333-346`
> implementa as três rotas com dados reais já existentes (tarefas, telemetria de
> inferência e arquivos legíveis do workspace), registrado em `server.ts:185`.
> Regressão em `tests/e2e/phase1-contracts.spec.ts` (F-03).

### F-04 (P1) Mobile Companion usa `/api/...` sem `/v1`

`MobileCompanionShell.tsx` monta URLs com `${host}/api/...` e
`${pairedHost}/api/...`, enquanto o servidor só atende `/api/v1`:

| Chamada | Linha |
| :--- | ---: |
| `POST /api/assistant/command` | 65, 128 |
| `POST /api/assistant/mobile/pair/exchange` | 89 |
| `GET /api/assistant/system/diagnostics` | 150 |
| `POST /api/assistant/mobile/upload-to-folder` | 173 |
| `POST /api/assistant/automations/decide` | 196 |

São 5 endpoints distintos em 6 pontos de chamada. Pareamento, diagnóstico,
upload e decisão de automação falham com 404.

> **Status (05/12/2026): corrigido.** As 6 chamadas usam `/api/v1/assistant/...`
> (`MobileCompanionShell.tsx:65,89,128,150,173,196`). Regressão em
> `tests/e2e/phase1-contracts.spec.ts` (F-04).

## 6. Parte C — UI/opções não ligadas ao backend

### C.1 (P1) Gateway híbrido com formulário órfão

`HybridGatewayConfig.tsx:51` implementa provedor, base URL, orçamento, teste e
salvamento, mas **não é importado por nenhuma view**. Os clientes
`fetchHybridConfig` (`models.ts:38`), `saveHybridConfig` (`:44`) e
`testHybridConnection` (`:64`) não têm consumidor, embora o backend exponha
`GET/POST /models/hybrid-config` (`modelsRouter.ts:228,240`) e
`POST /models/hybrid-config/test` (:281). Hoje a UI só mostra um selo em
`ModelManagerView.tsx:635`.

### C.2 (P2) Busca no histórico de chat é local

`ChatHistoryDrawer.tsx:434-439` filtra apenas os títulos já carregados. O backend
tem `GET /chat/search` (`chatRouter.ts:249`) e o cliente `searchChatHistory`
(`chat.ts:368`) está sem uso. Busca não encontra conversas fora da lista atual.

### C.3 (P1) Cyber Shield e isolamento de rede sem controle

`fetchCyberShieldStatus` (`security.ts:52`) e `toggleNetworkIsolation`
(`security.ts:61`) não têm consumidor. As rotas existem
(`securityRouter.ts:66,76`). `SecurityCenterView.tsx:3-7` importa apenas
Containment, DevSecOps, Sentinel e Permissions; não há status do escudo nem
botão de isolamento.

### C.4 (P2) Histórico Git por projeto ausente

`fetchGitHistory` (`workspace.ts:156`) não é usado; a rota
`GET /workspace/projects/:id/git-history` existe (`workspaceRouter.ts:281`).
Nenhuma tela de workspace/IDE exibe commits.

### C.5 (P2) Preferências de notificação só em memória

`GeneralAndAccountSection.tsx:41-44` inicializa `notifyTaskCompletion`,
`notifySecurityAlerts`, `soundEffects` e `dailyDigest` com `useState(true/false)`.
Os handlers só alteram estado e a própria tela avisa em `:551` que as opções
"ficam guardadas apenas nesta sessão". Não há endpoint de preferências nem
`localStorage`.

### C.6 (P2) Memórias de agente só no modal órfão

`fetchAgentMemories` (`agents.ts:140`) e `deleteAgentMemory` (`:158`) são usados
apenas por `AgentDetailModal.tsx:120,185`, componente que não é importado em
lugar nenhum. `AgentCenterView.tsx` não tem nenhuma referência a memória; o CRUD
de memórias fica inacessível.

### C.7 (P3) Catálogo de ferramentas e lista MCP divergentes

`fetchTools` (`agents.ts:183`) não é usado, embora `GET /tools` exista
(`agentsRouter.ts:816`). As telas de agente usam a constante
`KNOWN_MCP_SERVERS` (`agentCoreEngine.ts:116`) em vez de
`fetchMcpServersApi` (`brainServer.ts:535`), que já é usado no
`BrainMcpPanel.tsx:46`. Resultado: configuração de agente pode listar servidores
desatualizados.

### C.8 (P3) Runtime MCP sem painel

`fetchMcpRuntimeApi` (`brainServer.ts:825`) não é usado; a rota
`GET /brain/mcp/runtime` existe (`brainRouter.ts:1078`). Não há indicador de
saúde/ferramentas expostas em runtime.

### C.9 (P2/P3) Clientes de API prontos, sem consumidor — 13

Todos foram verificados com contagem de referências fora de `src/services/api`
(zero). O backend correspondente existe.

| Cliente (arquivo:linha) | Rota backend | Tela afetada |
| :--- | :--- | :--- |
| `fetchHybridConfig` `models.ts:38` | `GET /models/hybrid-config` | Gateway híbrido |
| `saveHybridConfig` `models.ts:44` | `POST /models/hybrid-config` | Gateway híbrido |
| `testHybridConnection` `models.ts:64` | `POST /models/hybrid-config/test` | Gateway híbrido |
| `searchChatHistory` `chat.ts:368` | `GET /chat/search` | Histórico de chat |
| `fetchCyberShieldStatus` `security.ts:52` | `GET /security/cyber-shield-status` | Segurança |
| `toggleNetworkIsolation` `security.ts:61` | `POST /security/network-isolation` | Segurança |
| `fetchGitHistory` `workspace.ts:156` | `GET /workspace/projects/:id/git-history` | Workspace/IDE |
| `fetchTools` `agents.ts:183` | `GET /tools` | Agentes |
| `fetchAgent` `agents.ts:10` | `GET /agents/:role` | Agentes |
| `runAgentPlayground` `agents.ts:166` | `POST /agents/:role/playground` | Playground (só streaming) |
| `runAutonomousAgentTask` `agents.ts:208` | `POST /agents/:role/task` | Tarefa (só streaming) |
| `sendChatMessage` `chat.ts:22` | `POST /chat` | Chat (só streaming) |
| `fetchMcpRuntimeApi` `brainServer.ts:825` | `GET /brain/mcp/runtime` | Brain/MCP |

Excluídos por serem helpers internos, não lacunas: `handleApiResponse`
(`client.ts:10`) e `invalidateModelsCache` (`models.ts:10`).

### C.10 Componentes órfãos

| Componente | Arquivo:linha | Situação |
| :--- | :--- | :--- |
| `HybridGatewayConfig` | `HybridGatewayConfig.tsx:51` | Lacuna real; cobre C.1 |
| `AgentDetailModal` | `AgentDetailModal.tsx:58` | Substituído pelo Inspector, mas era o único com memórias (C.6) |
| `HolographicCoreC` | `HolographicCoreC.tsx:28` | Visual alternativo nunca montado |
| `ModelStatusHero` | `ModelStatusHero.tsx:14` | Redundante com o header atual |

`CompanionOfflineTab` não é lacuna: o pai `AssistantHudView` já chama
`/assistant/offline/queue` e `/assistant/offline/sync`.

## 7. Falsos positivos e limitações do inventário

- **Método em ternário**: `saveWorkflowRecord` (`orchestration.ts:99`) e
  `saveAdminCustomPack` (`packs.ts:85`) escolhem `PUT`/`POST` em runtime; o
  extrator assume `GET`. Por isso `/workflows` e `/admin/packs` aparecem como
  frontend-only/backend-only, mas estão corretos.
- **Wrappers de aprovação**: `workspace.ts:46-60,101,147,170` passam `method`
  dentro de `requestWithHumanApproval`, fora do alcance do regex.
- **URL dinâmica em auth**: `AuthGate.tsx:326` monta o endpoint em variável;
  `/auth/login` e `/auth/bootstrap/exchange` são usados, mas aparecem como
  backend-only.
- **Services contam como consumo**: o script varre `src/services/api`, então uma
  rota com cliente morto (C.9) não aparece em backend-only. Por isso os dois
  levantamentos devem ser lidos juntos.
- **`${host}` no mobile**: a variante sem `pairedHost` não foi detectada pelo
  regex; foi verificada à mão em F-04.
- **Infra**: `/livez`, `/readyz`, `GET /brain/health` e os dois webhooks de
  entrada não são lacunas de produto.

## 8. Priorização

| Prioridade | Item | Ação |
| :--- | :--- | :--- |
| **P0** | F-01 troca de senha | Trocar a URL para `/auth/change-password` e cobrir com teste |
| **P0** | F-04 mobile sem `/v1` | Prefixar as 6 chamadas com `/api/v1` ou criar alias no servidor |
| **P1** | F-03 relatório executivo | Implementar `intelligence/*` ou remover/desabilitar a tela |
| **P1** | F-02 progresso de aprendizado | Usar `POST` + `completed_modules` |
| **P1** | C.1 gateway híbrido | Montar `HybridGatewayConfig` em Modelos |
| **P1** | C.3 Cyber Shield / isolamento | Expor status e toggle em Segurança |
| **P2** | C.2 busca de chat | Usar `/chat/search` no drawer |
| **P2** | C.4 histórico Git | Adicionar aba no workspace |
| **P2** | C.5 notificações | Persistir preferências (backend ou storage) |
| **P2** | C.6 memórias de agente | Montar o modal ou migrar o CRUD para o Inspector |
| **P2** | `/remote` sem gate de admin | Alinhar `canAccessTab` com `requireRole('admin')` |
| **P3** | A.2/A.4/A.5 | Decidir expor ou documentar como API-only |
| **P3** | Contraste do botão "Entrar agora" | Escurecer `#ea580c` até 4,5:1 |
| **P3** | C.7/C.8 | Substituir listas fixas por `/mcp/servers` e exibir runtime |

Critério: P0 quebra fluxo obrigatório; P1 quebra uma tela inteira ou esconde
controle de segurança; P2 degrada uma funcionalidade; P3 é dívida de superfície.

> **Corrigidos em 05/12/2026 (Fase 1):** F-01, F-04, F-03, F-02 e o gate de admin
> do `/remote`. Evidências e resultados na §14.

## 9. Como reproduzir

O diff é gerado por `scripts/audit-integration.mjs`:

```bash
npm run audit:integration
```

O script imprime o resumo, as rotas sem chamada, as chamadas sem rota e os
exports de API sem consumidor. Ele é heurístico: os falsos positivos da §7
continuam exigindo triagem manual. Para o detalhe completo, use `--json`.

## 10. Recomendações estruturais

1. **Fechar os contratos quebrados primeiro** (F-01 a F-04). São correções
   pequenas e de alto impacto.
2. **Estender o `contract:node:gen`** para cobrir todas as rotas, não só as
   schematizadas em `server/security/routeSchemas.ts`. Hoje o contrato não
   detecta F-01/F-02/F-03.
3. **Adicionar um teste de fumaça por tela crítica** que monte o componente com
   `fetch` mockado e asserte método + path. Isso teria pego os quatro F.
4. **Rodar `npm run audit:integration` no CI** e falhar em regressão de
   `backendOnly`/`unusedApiExports` acima de um baseline acordado.
5. **Decidir o status do Control Plane, assistant avançado, offline-brain,
   Maestro e domínios**: expor em painel ou marcar explicitamente como API
   interna na documentação. Hoje são ~79 funcionalidades sem porta de entrada.
6. **Substituir listas fixas por dados do backend** (`KNOWN_MCP_SERVERS`,
   presets de provedor) para evitar divergência silenciosa.
7. **Persistir preferências de usuário** (notificações, aprendizado) no backend,
   não em estado de sessão.

## 11. Anexo — arquivos citados

- `server.ts:368` — montagem única em `/api/v1`.
- `server/control-plane/controlPlaneRouter.ts:194-620` — 41 rotas.
- `server/routes/assistantAutomationRoutes.ts:29-128`,
  `server/routes/assistantRouter.ts:170-609` — automações e controles do assistant.
- `server/routes/maestroRouter.ts:23-146` — Maestro, offline-brain e domínios.
- `server/routes/authRouter.ts:269,464-477` — troca de senha e aprendizado.
- `server/routes/workspaceRouter.ts:281,637` — git-history e símbolos.
- `src/shared/common/InitialPasswordChangeModal.tsx:39` — F-01.
- `src/features/learning/LearningCenterView.tsx:324` — F-02.
- `src/services/api/studios.ts:103-115` + `src/features/executive/ExecutiveReportView.tsx` — F-03.
- `src/features/mobile/MobileCompanionShell.tsx:65-196` — F-04.
- `src/features/models/HybridGatewayConfig.tsx:51` — C.1.
- `src/features/settings/sections/GeneralAndAccountSection.tsx:41-44,551` — C.5.

## 12. Verificação Playwright (05/12/2026)

Validação empírica em navegador real (Chromium headless), com o servidor de
produção (`npx tsx server.ts`) e SQLite temporário. Novo spec:
`tests/e2e/frontend-verification.spec.ts`. A varredura usa a **conta `admin`**
semeada pelo servidor (`ADMIN_PASSWORD` determinístico definido em
`config/playwright.config.ts`), para cobrir também as telas administrativas.

| Verificação | Resultado |
| :--- | :--- |
| Suíte E2E completa (13 testes) | **12 passam**, 1 falha pré-existente de acessibilidade |
| Rotas canônicas percorridas (`TAB_PATHS`) | **35/35 renderizam** |
| ErrorBoundary / telas vazias / exceções JS | **0** |
| Respostas 5xx de API | **0** |
| Respostas 4xx de API | **1** — `GET /intelligence/productivity-roi` → 404 (admin, em `/executive-report`) |
| Erros de console | **1** — o mesmo 404 |

### 12.1 Contratos quebrados confirmados na prática

| Achado | Evidência empírica |
| :--- | :--- |
| F-01 | `POST /api/v1/auth/password/change` → **404**; `POST /api/v1/auth/change-password` existe (rejeita payload). |
| F-02 (API) | `PUT /api/v1/learning/progress` → **404/405**; `POST` com `completed_modules` existe. |
| F-02 (UI) | Clicar em "Marcar como Concluído" em `/learning` dispara **PUT** e recebe erro — o guia fica só no `localStorage`. |
| F-03 | As três rotas `intelligence/*` → **404**. Com admin, `/executive-report` chama `productivity-roi` ao abrir e já mostra erro. |
| F-04 | `GET /api/assistant/system/diagnostics` devolve **HTML** (fallback do SPA), não JSON; a versão `/api/v1/...` existe. |

> Esses resultados são o retrato **antes** das correções. F-01, F-02, F-03,
> F-04 e o gate do `/remote` foram corrigidos em 05/12/2026 — ver §14.

### 12.2 Novos achados da execução

1. **(P2) `/remote` visível para `developer`, API só para `admin`.**
   Com admin a tela funciona (200). Com a conta `developer`, porém,
   `canAccessTab` (`src/App.tsx:327-354`) não bloqueia `remote`, enquanto
   `remoteControlRouter.ts:188` aplica `requireRole('admin')` a todo `/remote`:
   a tela abre e `GET /api/v1/remote/status` responde 403. Correção: incluir
   `remote` no mesmo ramo de `advisor`/`server_logs` (`authRole === 'admin'`).
   **Corrigido na §14.**

2. **(P3) Contraste insuficiente no botão de login.**
   `a11y.spec.ts` falha em `color-contrast`: botão "Entrar agora" com
   `#ffffff` sobre `#ea580c` = **3,55:1** (mínimo 4,5:1). É a única violação
   axe-core da página inicial.

3. **Limite de registro afeta a suíte.**
   `RATE_LIMITS.authRegister` permite **5 registros/hora por IP**
   (`server/security/rateLimiter.ts:72`). Os specs existentes criam 4 contas por
   execução; qualquer teste novo que registre conta derruba o sexto registro com
   **429**. O novo spec evita o problema autenticando como admin. Recomenda-se
   elevar o limite em ambiente de teste ou compartilhar estado de sessão.

### 12.3 Passada funcional em `/assistente` (admin)

A varredura de rotas só abre a página; este teste exercita os controles:

| Passo | Resultado |
| :--- | :--- |
| Onboarding "Bem-vindo ao Modo Assistente" | fecha corretamente; sem backdrop preso |
| HUD / saúde | "Cérebro: Sincronizado", voz, LEDs e ações rápidas presentes |
| Painel **Conversas** | abre/fecha; listagem de sessões sem 4xx/5xx |
| Envio de comando (`Olá, tudo bem?`) | `POST /assistant/command` < 400; resposta do Maestro renderizada |
| Persistência | conversa listada com 2 mensagens |
| **Modo Studio** | navega para `/chat` |
| Erros de console / exceções | 0 |

Observação: o servidor registrou `assistant.llm_fallback` (Ollama local
`calmon-ia:latest` retornou 404), mas o HUD tratou o fallback sem quebrar a
tela. Regressão coberta por `tests/e2e/assistant-hud.spec.ts`.

### 12.4 Varredura por abas (todas as páginas)

Cada uma das 35 rotas foi aberta e todas as abas/sub-abas visíveis
(`role=tab` e `.jarvis-subnav-btn`) foram clicadas, com medição por aba.

| Métrica | Resultado |
| :--- | ---: |
| Páginas percorridas | 35 |
| Abas/sub-abas clicadas | **121** |
| Abas vazias | **0** |
| Falhas de clique | **0** |
| 4xx / 5xx ao trocar de aba | **0 / 0** |
| Exceções / erros de console | **0 / 0** |

Abas por página: `/store` 23, `/models` 15, `/settings` 15, `/agents` 11,
`/skills` 11, `/brain-server` 9, `/tasks` 7, `/knowledge` 5, `/pack-studio` 5,
`/security` 4, `/learning` 4, `/companion` 4, `/android-app` 4,
`/creative-studio` 3, `/chat` 1.

As outras 20 rotas são single-view (sem abas): `/assistente`,
`/mobile-companion`, `/office`, `/coding`, `/overview`, `/workspace`,
`/approvals`, `/advisor`, `/logs`, `/workflows`, `/usage`, `/backend-studio`,
`/quality`, `/design`, `/executive-report`, `/remote`, `/app-builder`,
`/github-import`, `/architecture` e `/studios`. Para essas, a cobertura é a
abertura da página — mais o teste funcional dedicado do `/assistente` (§12.4).

> A varredura **não dispara ações de escrita** (instalar, executar, enviar) em
> massa; ela valida navegação/renderização de cada aba. Fluxos transacionais
> continuam cobertos pelos specs específicos.

### 12.5 Artefatos

- `test-results/frontend-verification/report.json` — inventário por rota
  (texto, overflow, 4xx/5xx, console, pageerror).
- `test-results/frontend-verification/executive_report.png` — captura do 404
  em `/executive-report` com a conta admin.
- `test-results/frontend-tabs/tabs.json` — resultado por página/aba da varredura
  de 121 abas.
- Execução: `npx playwright test --config config/playwright.config.ts frontend-verification.spec.ts`.

> Observação: a varredura de rotas **não** exercita todas as ações sob demanda
> (buscar chat, trocar senha inicial). F-01/F-03 são confirmados por chamada
> direta à API; F-02 também por interação de UI; F-03 também na carga de
> `/executive-report` como admin.

## 13. Verificação módulo a módulo (05/12/2026, pacotes instalados)

A varredura anterior (§12) abria as 35 rotas no estado de banco novo, em que
**10 módulos ainda aparecem bloqueados** ("Instale o pacote … para liberar este
módulo"). Para cobrir esses módulos de verdade, esta passada instala os 5
pacotes oficiais como admin, via `POST /api/v1/packs/:id/install`:

| Pacote | Módulos liberados |
| :--- | :--- |
| `engineering_architecture` | `backend_studio`, `design`, `quality`, `executive_report` |
| `fullstack_dev` | `coding`, `workspace`, `github_import`, `app_builder` |
| `security_soc` | `approvals` |
| `creative_productivity` | `creative_studio`, `office`, `skills` (já pré-instalado) |
| `voice_mobile_local` | `advisor` |

Os 5 retornaram **200**. Depois disso, cada rota foi aberta e todas as
abas/sub-abas visíveis foram clicadas; em cada visão foram acionados apenas
botões de leitura/atualização (`Atualizar`, `Recarregar`, `Reanalisar`,
`Reescanear`, `Recarregar testes`), sem escrita destrutiva.

### 13.1 Resultado da varredura

| Métrica | Resultado |
| :--- | ---: |
| Pacotes instalados | **5/5** |
| Páginas percorridas | 35 |
| Módulos ainda bloqueados | **0** |
| Abas/sub-abas clicadas | **134** |
| Ações de leitura acionadas | **138** |
| Respostas 5xx | **0** |
| Exceções JS / telas quebradas | **0** |
| Rotas com 4xx | **1** (`/executive-report`, F-03) — **0 após a §14** |

Cobertura por página (abas / ações):

| Página | Abas | Ações | Página | Abas | Ações |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `/chat` | 1 | 0 | `/store` | 23 | 36 |
| `/office` | 0 | 1 | `/backend-studio` | 2 | 2 |
| `/coding` | 2 | 1 | `/quality` | 0 | 1 |
| `/overview` | 0 | 1 | `/design` | 6 | 0 |
| `/workspace` | 4 | 5 | `/executive-report` | 0 | 0 |
| `/tasks` | 7 | 8 | `/learning` | 4 | 0 |
| `/agents` | 11 | 12 | `/settings` | 15 | 3 |
| `/skills` | 11 | 18 | `/companion` | 4 | 0 |
| `/knowledge` | 5 | 5 | `/remote` | 0 | 1 |
| `/models` | 15 | 4 | `/creative-studio` | 3 | 1 |
| `/approvals` | 0 | 1 | `/app-builder` | 0 | 0 |
| `/security` | 4 | 1 | `/github-import` | 0 | 0 |
| `/advisor` | 0 | 1 | `/android-app` | 4 | 1 |
| `/logs` | 0 | 0 | `/brain-server` | 8 | 32 |
| `/workflows` | 0 | 0 | `/architecture` | 0 | 1 |
| `/usage` | 0 | 1 | `/pack-studio` | 5 | 1 |
| `/assistente` | 0 | 0 | `/mobile-companion` | 0 | 0 |
| `/studios` | 0 | 0 | | | |

### 13.2 Achados confirmados

| # | Severidade | Achado | Evidência |
| :--- | :--- | :--- | :--- |
| 1 | **P1 (F-03) — corrigido** | `/executive-report` chamava 3 rotas inexistentes | `404` em `intelligence/productivity-roi`, `intelligence/tech-debt/jarvis-ai-hub` e `intelligence/executive-report`; corrigido na §14, nova varredura com **0 4xx** |
| 2 | **P2** | Delegação de tarefa falha com **502** quando não há LLM | `POST /agents/jarvis_master/task` → `502` com `detail` legível ("Ollama … fetch failed"). O 502 é tratado com toast, mas o endpoint não degrada como `/assistant/command` (que responde 200 com fallback) |
| 3 | **P3** | Python worker de hardware offline gera fallback silencioso | `[python-worker] GET /hardware/scan falhou: fetch failed` no servidor, sem impacto na UI de `/advisor` (renderizou 2.204 caracteres) |

> A linha 1 foi corrigida na Fase 1 (§14). As linhas 2 e 3 seguem em aberto e
> entram na Onda 2 do plano.

O restante dos fluxos funcionais passou:

| Módulo | Ação exercitada | Resultado |
| :--- | :--- | :--- |
| Chat | Enviar mensagem | `POST /chat/stream` < 400 |
| Arquitetura | Reanalisar | `GET /architecture/analyze` → 200 |
| Estúdios | Favoritar | `PUT /studios/preferences/favorite` < 400 |
| Android | Novo QR | `POST /devices/pair/init` < 400 |
| Modelos | Testar provedores ao vivo | `POST /system/provider-diagnostics` < 500 |
| Loja | Estado dos pacotes | 5 com "Remover", 0 pendentes de instalação |

### 13.3 Artefatos e reprodução

- `docs/referencia/artefatos/modulos/modules.json` — resultado por página/aba
  (texto, abas, ações, 4xx/5xx, console e exceções). Diretório persistente (não
  é apagado pelo `test-results/` do Playwright).
- `tests/e2e/frontend-modules.spec.ts` — varredura com instalação de pacotes.
- `tests/e2e/frontend-modules-flows.spec.ts` — fluxos funcionais por módulo.
- Execução: `npx playwright test --config config/playwright.config.ts frontend-modules.spec.ts frontend-modules-flows.spec.ts`
  (ou `npm run test:e2e:modules`).

> Observação: sem os pacotes instalados, a varredura de §12 contava 121 abas e
> tratava 10 módulos como páginas de bloqueio. Com os pacotes, sobem para 134
> abas e 35/35 páginas renderizam conteúdo real.

Plano de execução das correções, em fases e por módulo:
[PLANO_MODULO_A_MODULO_2026-12-05.md](./PLANO_MODULO_A_MODULO_2026-12-05.md).

## 14. Fase 1 aplicada — contratos P0/P1 (05/12/2026)

As cinco correções da Onda 1 foram implementadas e cobertas por um spec dedicado:
`tests/e2e/phase1-contracts.spec.ts`.

### 14.1 O que mudou

| Item | Antes | Depois | Arquivo |
| :--- | :--- | :--- | :--- |
| **F-01** troca de senha | `POST /auth/password/change` (404) | `POST /auth/change-password` | `src/shared/common/InitialPasswordChangeModal.tsx:39` |
| **F-02** aprendizado | `PUT` + `completed_ids` | `POST` + `completed_modules` (leitura e escrita) | `src/features/learning/LearningCenterView.tsx:295,325,328` |
| **F-03** relatório executivo | 3 rotas inexistentes | `intelligence/*` com dados reais | `server/routes/intelligenceRouter.ts:333-346`, `server.ts:185` |
| **F-04** mobile companion | 6 chamadas `/api/...` | 6 chamadas `/api/v1/...` | `src/features/mobile/MobileCompanionShell.tsx:65,89,128,150,173,196` |
| **Gate `/remote`** | developer abria e tomava 403 | developer recebe "Acesso não disponível" sem chamar a API | `src/App.tsx:329-330` |

### 14.2 Como o relatório executivo é montado

O novo `intelligenceRouter` não inventa métricas; ele agrega o que já existe:

| Rota | Fonte real |
| :--- | :--- |
| `GET /intelligence/productivity-roi` | `serverState.tasksList` (tarefas concluídas) + `serverState.telemetryRecords` (tokens/custo/inferências locais) |
| `GET /intelligence/tech-debt/:projectId` | arquivos declarados no projeto do workspace, lidos do disco; fallback para `serverState.ideFiles`; fallback final explícito para metadados |
| `GET /intelligence/executive-report` | consolida projeto + dívida técnica + ROI em Markdown; a seção global de uso só aparece para admin |

Premissas documentadas na resposta (`assumptions`): referência de nuvem de
US$ 0,005 por 1k tokens, câmbio de referência de R$ 5,40 e 0,42h poupada por
tarefa. Quando há telemetria local, os tokens reais substituem a estimativa de
4.500 tokens/tarefa. Quando não há arquivo legível, a fonte é marcada como
`metadata` e a limitação entra nas recomendações.

### 14.3 Resultado da execução

| Verificação | Resultado |
| :--- | ---: |
| `phase1-contracts.spec.ts` | **5/5 passed** |
| Regressão transversal (`frontend-verification` + `frontend-modules` + `frontend-modules-flows`) | **11/11 passed** |
| Rotas percorridas pós-correção | 35, **0 4xx**, **0 5xx**, 0 exceções |
| Módulos com pacotes instalados | 35 páginas, **134 abas**, **138 ações**, **0 bloqueados** |
| F-01 rota antiga / rota correta | 404 / 401 (rota existe e valida) |
| F-02 UI | `POST /learning/progress` 200 com `completed_modules` |
| F-03 UI + API | 3 chamadas `intelligence/*` 200; relatório renderizado no `<pre>` |
| F-04 pareamento e diagnóstico | apenas `/api/v1/assistant/...`; zero chamadas legadas |
| Gate `/remote` | admin vê o módulo; developer vê bloqueio sem `403` de API |

> **Importante para reproduzir E2E:** o `webServer` roda em
> `NODE_ENV=production` e serve o `dist/` pré-compilado. Depois de qualquer
> alteração no frontend é obrigatório rodar `npm run build` antes do Playwright,
> caso contrário o teste exercita o bundle antigo. Foi exatamente o que
> aconteceu na primeira tentativa da Fase 1.

### 14.4 Artefatos

- `tests/e2e/phase1-contracts.spec.ts` — regressão dos cinco contratos.
- `tests/e2e/frontend-verification.spec.ts` — atualizado para validar os
  contratos corrigidos (antes ele afirmava os defeitos).
- `npm run test:e2e` — suíte completa; `npm run test:e2e:modules` — módulos.

## 15. Fase 2 aplicada — núcleo diário (05/12/2026)

A Onda 2 corrigiu dois defeitos de contrato e cobriu os sete módulos do núcleo
diário com testes de API e de UI em `tests/e2e/phase2-contracts.spec.ts`.

### 15.1 O que mudou

| Item | Antes | Depois | Arquivo |
| :--- | :--- | :--- | :--- |
| **Tarefas sem LLM** | `POST /agents/:role/task` devolvia **502** cru quando o Ollama não respondia | falha de LLM vira **200** `{ status: 'degraded', error_code: 'llm_unavailable', retryable: true }`, sem persistir tarefa; erros reais seguem 502 `agent_task_failed` | `server/routes/agentsRouter.ts:652-685` |
| **Aviso de tarefa degradada** | frontend recarregava a lista e limpava o prompt | toast `warning` com dica de Ollama, prompt preservado, sem reload | `src/features/tasks/TaskManagerView.tsx:81-91` |
| **Busca de conversas (UI)** | rail filtrava apenas a lista local já carregada | rail consulta `GET /chat/search` com debounce de 300 ms e descarta respostas obsoletas; seção "Resultados no conteúdo" | `src/features/chat/OpenBotConversationRail.tsx` |
| **Busca por título** | `searchChatForUser` usava `INNER JOIN` com mensagens, então sessão sem mensagens era invisível | complemento por título em `chat_sessions` quando o LIKE de mensagens não preenche o limite | `server/brain/repos/chatRepo.ts:423-500` |
| **Drawer legado** | mantinha filtro local | mesma busca por conteúdo do rail (helpers reaproveitados) | `src/features/chat/ChatHistoryDrawer.tsx:383-432,836-936` |

### 15.2 Cobertura por módulo

| Módulo | Contrato verificado | Resultado |
| :--- | :--- | :--- |
| `/tasks` | chamada sem modelo local → `200` + `llm_unavailable`; UI mostra aviso e mantém prompt | ✅ |
| `/chat` | `GET /chat/search?query=` encontra sessão pelo título; UI renderiza trecho e envia a query digitada | ✅ |
| `/workflows` | gerar por prompt → cron inválido bloqueia → cron válido salva → executar devolve todos os passos `success` | ✅ |
| `/store` | remover pacote oficial → reinstalar → estado `installed` volta a `true` (API e cartão da UI) | ✅ |
| `/office` | Mesa Redonda conclui e renderiza veredito | ✅ |
| `/overview` | atalhos rápidos visíveis e "Atualizar métricas" dispara `GET /system/inference-telemetry` | ✅ |
| `/assistente` | regressão mantida em `assistant-hud.spec.ts` | ✅ |

### 15.3 Resultado da execução

| Verificação | Resultado |
| :--- | ---: |
| `phase2-contracts.spec.ts` | **10/10 passed** (4 contratos de API + 6 fluxos de UI) |
| Teste unitário da busca (`chatStudioLogic.test.ts`) | **6/6 passed** — cobre conteúdo e título sem mensagens |
| Regressão transversal (`frontend-verification` + `frontend-modules` + `frontend-modules-flows`) | **11/11 passed** |
| Rotas percorridas | 35, **0 4xx**, **0 5xx**, 0 exceções, 0 `console.error` |
| Módulos com pacotes instalados | 35 páginas, **134 abas**, **138 ações**, **0 bloqueados** |
| `npx tsc --noEmit` | 0 erros |
| `npm run build` | sucesso |

### 15.4 Observações e dívidas remanescentes

- A busca por **conteúdo** na UI é testada com `page.route` porque o ambiente
  E2E não tem LLM para gravar mensagens (`persistChatTurnRelational` só roda
  após inferência). O contrato real de busca é exercitado por **título**.
- `validateCronSchedule` aceita valores como `99 99 99 99 99` (só valida 5
  campos e dígitos) — endurecer na Fase 9 se virar requisito de produto.
- “Salvar” e “Salvar Fluxo” em `/workflows` não têm `data-testid`; os testes
  usam o nome acessível do botão.
- Conectores da Loja ainda são **locais** (localStorage): o token digitado não
  é enviado ao backend apesar do texto “credenciais criptografadas”. Fica para
  a fase de Conhecimento/Integrações.
- P3 mantidos: `python-worker /hardware/scan` offline (timeout 900 ms) e
  contraste "Entrar agora" 3,55:1 (Fase 9).

### 15.5 Artefatos

- `tests/e2e/phase2-contracts.spec.ts` — 10 testes.
- `server/studios/chatStudioLogic.test.ts` — busca por título/conteúdo.







