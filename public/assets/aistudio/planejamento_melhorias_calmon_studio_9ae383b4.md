# Planejamento Completo de Melhorias — Calmon Studio (Desktop)

> [!NOTE]
> Este planejamento consolida todas as melhorias de **estabilidade, resiliência, performance, banco de dados, segurança, UX/UI e limpeza de código** levantadas na auditoria e aprimoradas com **boas práticas de produção em IA/Agentes (Anthropic, OpenTelemetry GenAI, OpenBot, Hermes Agent, Claude Code, Codex, Gemini CLI, Manus AI, xAI Grok), UX/UI Desktop e soluções reais do Stack Overflow / GitHub** — **sem adicionar novas funcionalidades**.

---

## Fase 1 — Resiliência de IA, Orquestração & Contexto (`Backend`)
**Arquivos-alvo:** [providerEngine.ts](file:///c:/Users/Administrator/Frontend_JarvisHub/server/providerEngine.ts), [hybridAiEngine.ts](file:///c:/Users/Administrator/Frontend_JarvisHub/server/hybridAiEngine.ts), `server/providerHttpHelpers.ts`, [server.ts](file:///c:/Users/Administrator/Frontend_JarvisHub/server.ts)

1. **Arquitetura defensiva empilhada (`Circuit Breaker → Retry → AbortController`):**
   - **Circuit Breaker leve por provedor (`CLOSED` / `OPEN` / `HALF-OPEN`):** Se um provedor externo falhar repetidamente em uma janela curta, abrir o circuito e falhar rápido (*fast-fail*) para o próximo provedor saudável sem travar o event loop ou acumular sockets.
   - **Retry inteligente com Exponential Backoff + Full Jitter:** Repetir (até 2–3x) apenas erros transitórios (`429`, `500–599`, falhas de rede/abort), usando *Full Jitter* (`Math.random() * min(maxMs, baseMs * 2^attempt)`) para evitar *retry storms*, respeitando `Retry-After` quando presente, e nunca repetindo `400`/`401`/`403`.
2. **Fallback automático do `auto` / `auto_hybrid` & Model Tiering:**
   - Quando `requestedModel` for `'auto'`, `'auto_hybrid'` ou vazio e Gemini/Ollama estiverem indisponíveis, utilizar automaticamente `req.externalProvider` (ex.: NVIDIA NIM) antes de falhar tentando Ollama local.
   - **Model Tiering por complexidade:** Direcionar tarefas simples (roteamento, classificação, extração) para modelos rápidos/leves e reservar modelos *frontier*/*reasoning* para planejamento, pesquisa profunda e depuração complexa.
   - **Determinismo antes de autonomia (Anthropic *Effective Agents*):** Usar código determinístico em fluxos previsíveis, reservando loops autônomos apenas para tarefas abertas.
3. **Timeout de TTFT (*Time-to-First-Token*) + Streaming limpo (`AbortController` + `function_call`):**
   - Separar timeout de conexão/primeiro token (elevado para `45s–60s` em modelos *reasoning* como `minimaxai/minimax-m3.1-flash`, `deepseek-reasoner`, `o3-mini`) do restante do stream.
   - Propagar `AbortSignal` quando o cliente HTTP desconectar ou cancelar, chamando `reader.cancel()` imediatamente para encerrar sockets abertos e economizar tokens.
   - **Separação de chunks `function_call` vs. texto (padrão Gemini CLI):** Evitar vazar JSON parcial bruto de chamadas de ferramenta no stream de texto exibido ao usuário.
4. **Structured Outputs, `reasoning.effort` & Estado de Raciocínio (Gemini + Grok):**
   - Nas etapas internas de roteamento, classificação e orquestração, usar validação estrita de schema (`Zod` / `response_schema`) com `temperature` baixa (`0.0–0.2`) e parâmetros estáveis de sampling.
   - **Ajuste de `reasoning.effort` por complexidade** e **preservação de estado de *reasoning* entre turnos** nos loops multi-turn de ferramentas.
5. **Orquestração segura & Orçamento de Tokens (Hermes, OpenBot, Claude Code, Codex & Manus AI):**
   - **Orçamento de iterações (`IterationBudget`) + Teto de Tokens + Anti-loop em handoffs:** Limitar profundidade de delegação multi-agente (ex.: A → B → A), impor teto de tokens por execução e injetar avisos estruturais de convergência ao atingir ~70% e ~90% do orçamento de passos.
   - **Recitação de progresso contra *lost-in-the-middle* (Manus AI):** Manter resumo do plano/progresso atual próximo ao final do contexto em tarefas longas.
   - **Preservação de erros no turno ativo (Manus AI):** Manter stack traces e erros reais de ferramentas no contexto imediato para autocorreção na iteração seguinte.
   - **Escopo de paralelismo, Hooks determinísticos (`PreToolUse` / `PostToolUse`) & Mitigação de Alucinações:** Executar sequencialmente escritas no mesmo recurso, validar ações em código, preferir patches estruturados e exigir verificação pós-edição / confirmação em ações irreversíveis.
6. **Proteção de KV-Cache & Compressão de Contexto em 2 estágios (Manus + Hermes + Claude Code):**
   - **Prefixos estritamente estáticos e *append-only*:** Nunca injetar timestamps, IDs aleatórios ou dados voláteis no início do system prompt; manter definições de ferramentas fixas e mover variáveis dinâmicas para o final do contexto para maximizar acertos de KV-Cache / Prompt Caching.
   - **Compactação em 2 estágios:** Truncamento zero-cost de outputs antigos fora do turno ativo (referenciando arquivos quando grandes) + *sliding-window* com âncoras preservando início e turnos recentes.
7. **Telemetria GenAI & Correlação (`X-Correlation-ID` + OpenTelemetry GenAI):**
   - Gerar/propagar `crypto.randomUUID()` via `x-request-id` / `X-Correlation-ID` e registrar nos logs estruturados JSON: modelo solicitado vs. modelo efetivo (`gen_ai.response.model` após fallback), latência de TTFT, contagem de tokens e motivo de retry/erro.

---

## Fase 2 — Hardening SQLite WAL, Backups & Graceful Shutdown (`Banco de Dados & Servidor`)
**Arquivos-alvo:** [sqliteBrainStore.ts](file:///c:/Users/Administrator/Frontend_JarvisHub/server/brain/sqliteBrainStore.ts), [server.ts](file:///c:/Users/Administrator/Frontend_JarvisHub/server.ts)

1. **Pragmas completos de produção na inicialização:**
   - Garantir em toda conexão: `PRAGMA journal_mode = WAL;`, `PRAGMA synchronous = NORMAL;`, `PRAGMA busy_timeout = 5000;`, `PRAGMA foreign_keys = ON;` e `PRAGMA cache_size = -64000;` (~64 MB de cache em RAM para acelerar consultas de sessões e memória).
2. **Cache de *Prepared Statements* & Singleton Único (padrão `better-sqlite3` / GitHub):**
   - Nunca chamar `db.prepare()` dentro de loops ou intervalos frequentes (evita recompilação de bytecode VDBE e pressão de GC/memória); armazenar statements preparados em cache e garantir instância singleton única do banco.
3. **Prevenção de *Checkpoint Starvation*, Índices & `PRAGMA optimize`:**
   - Manter transações de leitura curtas (nunca executar I/O de rede ou processamento pesado dentro de transação SQLite).
   - Executar `PRAGMA wal_checkpoint(PASSIVE)` periódico e `PRAGMA optimize` na inicialização/shutdown para manter estatísticas de índices atualizadas sem custo de `ANALYZE` completo.
   - Revisar índices (e busca textual eficiente / FTS5 onde aplicável, padrão Hermes Agent) para evitar *full table scans* no histórico e no Cérebro conforme o volume cresce.
4. **Backups online seguros (`db.backup()`):**
   - Garantir que qualquer rotina de backup/exportação do banco utilize a Online Backup API nativa do `better-sqlite3` (`await db.backup(...)`), nunca cópia crua de arquivo (`fs.copyFile`), evitando corrupção em modo WAL.
5. **Probes `/livez` e `/readyz` + Shutdown gracioso em 3 fases (`SIGTERM` / `SIGINT`):**
   - Separar liveness (`/livez`) de readiness (`/readyz`, retornando `503` quando `isShuttingDown = true`).
   - No shutdown: parar novas conexões → aguardar streams ativos finalizarem/salvarem estado parcial (com safeguard `setTimeout` de `10s`) → executar `PRAGMA wal_checkpoint(TRUNCATE)` e `db.close()`.
6. **Migrações aditivas idempotentes:**
   - Garantir que checagens de colunas novas em tabelas legadas executem sempre fora do `if (currentVersion >= SCHEMA_USER_VERSION) return`.

---

## Fase 3 — Performance Frontend, Streaming & Electron (`Desktop`)
**Arquivos-alvo:** [vite.config.ts](file:///c:/Users/Administrator/Frontend_JarvisHub/vite.config.ts), [main.mjs](file:///c:/Users/Administrator/Frontend_JarvisHub/electron/main.mjs), [ServerLogsView.tsx](file:///c:/Users/Administrator/Frontend_JarvisHub/src/features/logs/ServerLogsView.tsx), [ChatHistoryDrawer.tsx](file:///c:/Users/Administrator/Frontend_JarvisHub/src/features/chat/ChatHistoryDrawer.tsx)

1. **Bundle Splitting & Build Vite (`vite.config.ts`):**
   - Configurar `manualChunks` separando `react`/`react-dom` e bibliotecas pesadas (`recharts`, `exceljs`, `jspdf`, `pptxgenjs`) em chunks dedicados.
   - Ajustar `assetsInlineLimit` para evitar embutir imagens grandes em base64 no JS e auditar o bundle com `rollup-plugin-visualizer` (em dev/audit) para eliminar imports pesados acidentais.
2. **Renderização de Streaming em Buffer (`rAF` / 30–50ms) & Markdown Resiliente:**
   - Agrupar chunks SSE recebidos antes de atualizar estado React (`requestAnimationFrame` ou janela de 30–50ms) para evitar re-renders a cada token e picos de CPU.
   - Garantir que blocos de código (` ``` `) ou marcações incompletas durante o streaming não quebrem o layout.
3. **Ciclo de vida, Single-Instance & Recuperação de Crash no Electron (`electron/main.mjs`):**
   - **Single-Instance Lock (`app.requestSingleInstanceLock()`):** Impedir duas instâncias concorrentes disputando SQLite/porta local; ao tentar abrir uma segunda instância, restaurar e focar a janela existente.
   - **Eliminar "White Flash":** Inicializar com `show: false` + `backgroundColor: '#09090b'` e exibir apenas em `mainWindow.once('ready-to-show', () => mainWindow.show())`.
   - **Monitoramento de Crash (`render-process-gone` / `unresponsive`):** Registrar `details.reason` (ex.: OOM) e recuperar a janela de forma limpa sem deixar tela branca travada.
   - Desreferenciar janela em `'closed'` (`mainWindow = null`), manter *background throttling* ativo quando minimizada e prever fallback opcional de `app.disableHardwareAcceleration()`.
4. **Prevenção de Memory Leaks em IPC & Streams React (`useEffect` cleanup):**
   - Garantir que toda assinatura IPC retorne função `unsubscribe` (`removeListener`) executada no cleanup do `useEffect`.
   - Vincular `AbortController` no `useEffect` de streams SSE/fetch para abortar conexões e evitar `setState` em componentes desmontados.
5. **Reduzir chamadas redundantes e virtualizar listas longas:**
   - Evitar re-fetch repetido de `/api/v1/models` e `/api/v1/auth/me` ao alternar sub-abas embutidas.
   - Aplicar `content-visibility: auto` (ou virtualização) em `ServerLogsView` e `ChatHistoryDrawer` para pular layout/paint de itens fora da viewport e manter 60fps constantes.

---

## Fase 4 — Polimento UX/UI, Acessibilidade & Desktop Nativo (`Frontend`)
**Arquivos-alvo:** [tokens.css](file:///c:/Users/Administrator/Frontend_JarvisHub/src/styles/tokens.css), [features.css](file:///c:/Users/Administrator/Frontend_JarvisHub/src/styles/features.css), [StateFeedback.tsx](file:///c:/Users/Administrator/Frontend_JarvisHub/src/shared/layout/StateFeedback.tsx)

1. **Limpeza de cores hardcoded no tema claro (`friendly_light`):**
   - Substituir valores escuros/laranjas hardcoded em `features.css` por tokens semânticos de `tokens.css`.
2. **Comportamento nativo Desktop, CSS moderno & Prevenção de CLS:**
   - Padronizar `cursor: default` e `user-select: none` em cabeçalhos, badges e barras de ferramentas; manter seleção livre apenas em respostas, código e logs.
   - Aplicar `:focus-visible` (anel de foco apenas para navegação por teclado), `@media (prefers-reduced-motion: reduce)`, `font-variant-numeric: tabular-nums` em contadores/tokens/latência/logs e `overscroll-behavior: contain` em modais, drawers e painéis roláveis.
   - Definir dimensões explícitas (`width`/`height` ou `aspect-ratio`) em avatares, ícones e skeletons para eliminar *Cumulative Layout Shift* (CLS).
3. **Transparência Agêntica & *Progressive Disclosure* (OpenBot, Grok, Claude Code & Codex):**
   - **Blocos de raciocínio (*Thinking*) e *Tool Calls* recolhíveis:** Exibir indicador discreto enquanto ativo e recolher automaticamente após concluir (ex.: *"Pensou por Xs"* / ação executada), truncando payloads longos com opção de expandir para manter a linha do tempo limpa.
   - **Status claro do agente ativo & Confirmações inequívocas:** Exibir qual agente/etapa está atuando durante orquestrações (em vez de spinner genérico) e destacar confirmações/alterações com resumo claro e botões inequívocos.
   - **Indicador de uso de contexto refinado:** Limiares visuais sutis (neutro → atenção acima de ~80%) com `tabular-nums`.
4. **Auto-Scroll Inteligente & UI Otimista no Chat:**
   - Manter auto-scroll no fim durante o streaming e destravar apenas em interação real do usuário (`wheel`, seleção de texto ou seta pra cima), evitando falsos positivos por redimensionamento do DOM.
   - Renderizar mensagem do usuário imediatamente no envio (UI otimista), limpar input e alternar botão para Stop sem esperar round-trip.
5. **Resiliência de UI (`ErrorBoundary` granular), `StateFeedback` & Acessibilidade (`Esc` / `aria-live`):**
   - Isolar `ErrorBoundary` por painel/feature (com botão local de recuperação) para que um erro em uma view não derrube o app inteiro.
   - Reaproveitar `LoadingSkeleton`, `EmptyState` e `ErrorBanner` nas views que ainda usam blocos manuais (`AgentOfficeView`, `BrainServerHubView`).
   - Usar região única `aria-live="polite"` para anunciar conclusão ou status (*"Pensando..."*) sem spam de tokens em leitores de tela, e padronizar `Esc` para fechar popovers/modais com restauração de foco.
6. **Rascunho de entrada no Chat/Coding:**
   - Preservar texto digitado no `ChatInput` e `CodingAgentView` ao alternar entre abas na mesma sessão.

---

## Fase 5 — Segurança Electron/Web, Agentes, Docker & Limpeza (`Infra`)
**Arquivos-alvo:** [main.mjs](file:///c:/Users/Administrator/Frontend_JarvisHub/electron/main.mjs), [index.html](file:///c:/Users/Administrator/Frontend_JarvisHub/index.html), [.env.example](file:///c:/Users/Administrator/Frontend_JarvisHub/.env.example), `Dockerfile`, `public/`

1. **Hardening do `BrowserWindow`, Preload e IPC (`electron/main.mjs`):**
   - Garantir explicitamente `nodeIntegration: false`, `contextIsolation: true` e `sandbox: true` no `webPreferences`.
   - Expor apenas ações específicas via `contextBridge.exposeInMainWorld` (nunca expor `ipcRenderer` cru) e validar `event.senderFrame.url` + tipos/allowlist nos handlers `ipcMain.handle`.
2. **Controle estrito de navegação e `window.open`:**
   - Interceptar `will-navigate` e `setWindowOpenHandler` usando `new URL(url)` (nunca `.startsWith()` ingênuo), bloqueando redirecionamentos internos indevidos e abrindo links externos (`https://`) apenas via `shell.openExternal`.
3. **Segurança agêntica & Workspace Isolation (OpenBot + Claude Code + Codex):**
   - **Validação estrita e *fail-closed* de parâmetros de ferramentas:** Tratar argumentos gerados por LLM como entrada não confiável (validar schemas/tipos e bloquear *path traversal* antes de executar).
   - **Proteção de diretórios críticos & *Trust Gating*:** Confinar escritas ao workspace autorizado, proteger `.git` e arquivos sensíveis contra sobrescrita acidental, e nunca carregar/executar configs ou MCPs locais de projetos não confiáveis sem aprovação explícita.
   - **Redação automática de credenciais (AI Hooks):** Sanitizar chaves de API (`nvapi-...`, `sk-...`, tokens `Bearer`) antes de gravar logs, histórico no SQLite ou retornar mensagens de erro.
4. **Content Security Policy (CSP) Dev vs. Produção:**
   - Permitir `http://localhost` / `ws://localhost` apenas em desenvolvimento (HMR do Vite) e travar `script-src`/`default-src` estritamente para `'self'` em produção no `index.html` / headers.
5. **Hardening Docker & Config:**
   - Garantir `Dockerfile` multi-stage com usuário non-root (`nodeuser`), `npm ci --omit=dev` e `HEALTHCHECK` apontando para `/livez`.
   - Sincronizar `.env.example` (documentando `NVIDIA_API_KEY=` e variáveis de provedores suportados).
6. **Auto-Update & Repositório de Releases (`electron-updater` + `package.json` / `electron/main.mjs`):**
   - Configurar `publish` no `electron-builder` (GitHub Releases ou feed HTTPS dedicado) e integrar `electron-updater` no `electron/main.mjs` com verificação automática em background.
   - Garantir feed estritamente HTTPS, verificação de integridade/assinatura e prompt não intrusivo ao usuário (*"Nova atualização pronta — reiniciar agora ou mais tarde"*), eliminando o envio manual de instaladores a cada melhoria.
   - Documentar e validar o comando de geração/publicação de release (`latest.yml` + instalador).
7. **Padronizar erros da API e remover assets PWA obsoletos:**
   - Garantir formato `{ detail, code }` sem vazamento de stack traces em produção e remover arquivos PWA não utilizados no modo Desktop.

---

## Fase 6 — Validação Completa & Auditoria
- `npm run typecheck` e `npm run typecheck:server`: `0` erros.
- `npm run build`: build otimizado com `manualChunks` e auditoria de tamanho dos chunks.
- `npm test`: `100%` dos testes unitários e de integração passando (incluindo fallback/retry/circuit breaker, preservação de KV-cache/prefixos estáticos, anti-loop e orçamento de tokens/iterações, validação de schema/tools, redação de segredos e shutdown/WAL sem `SQLITE_BUSY`).
- `npm run test:e2e`: suíte Playwright completa passando em modo Desktop.
- `docker compose config --quiet`: configuração Docker válida.
- Checklist de segurança Electron/CSP e configuração de **Auto-Update / Releases** verificados (`contextIsolation`, `sandbox`, `will-navigate`, `setWindowOpenHandler`, `requestSingleInstanceLock`, `electron-updater` / `publish`).
