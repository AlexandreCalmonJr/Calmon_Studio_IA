# Fluxos Principais do Sistema

## 1. Inicialização (Boot)

```mermaid
flowchart TD
    A["Entrada: npm run dev / Electron / Docker"] --> B["server.ts: startServer()"]
    B --> C["Probes /livez e /readyz"]
    B --> D["buildApiRouter()"]
    D --> E["createLocalSqliteBrainStore() (SQLite WAL)"]
    E --> F["hydrateServerStateFromSqlite()"]
    F --> G["createHubInfraRegistry()"]
    G --> H["Monta 22 roteadores em /api/v1/* + /api/v1/brain/*"]
    B --> I{"NODE_ENV == production?"}
    I -- Sim --> J["Serve dist/ estático + fallback index.html"]
    I -- Não --> K["Vite middlewareMode (HMR/WS desativado)"]
    B --> L["HTTP server.listen() + WebSocketServer /ws"]
    L --> M["startRemoteDiscoveryBeacon() (UDP 41234)"]
    L --> N["startPythonSidecarSupervisor() (porta 8001)"]
```

- **Electron (`electron/main.mjs`)**: garante instância única, gera segredos em `%APPDATA%/CalmonStudio/runtime-secrets.json`, aloca porta livre (preferência `3000`), sobe o servidor Node embarcado e cria janela principal + spotlight + System Tray.
- **Docker Compose (`docker-compose.yml`)**: sobe `brain` (Node), `postgres` (`pgvector`), `redis`, `ollama`, `python-worker` e `go-gateway`.

---

## 2. Autenticação, Cofre de Chaves e RBAC

```mermaid
sequenceDiagram
    participant UI as Frontend (AuthGate / sessionTransport)
    participant Auth as authRouter + authSessionManager
    participant Vault as providerEngine + providerVaultHelpers
    participant DB as SQLite (authRepo / vaultRepo)

    UI->>Auth: POST /api/v1/auth/login (ou /auth/bootstrap)
    Auth->>DB: Valida PBKDF2/scrypt e grava sessão em auth_sessions
    Auth-->>UI: Cookie HttpOnly (jarvis_session) + token de sessão
    UI->>Vault: POST /api/v1/models/vault (chave de API externa)
    Vault->>Vault: Cifra com AES-256-GCM (encryptProviderSecret)
    Vault->>DB: Persiste envelope em provider_vault_keys
    Vault-->>UI: Cookie HttpOnly jarvis_provider_vault sincronizado
```

- **Camadas de proteção**: `serverHardening.ts` (cookies `HttpOnly`, CSRF, `verifyWebSocketUpgrade`), `rateLimiter.ts` (janela deslizante por IP + rota), `redaction.ts` (mascaramento de segredos em logs/erros) e `requireAuth` / `requirePackStudioRole`.

---

## 3. Chat, Roteamento Híbrido, RAG e Tool Loop

```mermaid
flowchart LR
    U["ChatMaster / useChatStream"] -->|POST /api/v1/chat/stream| CR["chatRouter"]
    CR --> TB["TokenQuotaManager + teamQuotas"]
    CR --> AR["agentRuntime: buildAgentRuntimeContext()\n(Persona + SOUL/MEMORY + Skills + contextBudget)"]
    CR --> RAG["projectSemanticRag / workspaceMemoryStore\n(FTS5 + Vetores + Citações)"]
    CR --> HAE["hybridAiEngine: route & auto-tiering\n(Gemini / Ollama / HuggingFace / Externos)"]
    HAE --> RES["resilience (CircuitBreaker + Retry Full Jitter)"]
    CR --> NTC["nativeToolCalling (list, read, RAG, memory)"]
    CR --> ATL["agentToolLoop (Sandbox + MCP JSON-RPC 2.0)"]
    ATL --> DRE["durableRunEngine (agent_runs, steps, artifacts)"]
    CR -->|SSE chunks + telemetria| U
    CR -.->|Pós-resposta assíncrono| HD["hermesDaemon: scheduleHermesDistill()"]
```

---

## 4. Assistente (Maestro HUD), Voz e Música

1. **Wake Word / Captura**: `useWakeWordListener` + `voiceCompanion.ts` detectam frases em PT-BR (ex.: *"Ei Calmon"*).
2. **Roteamento Maestro**: `AssistantHudView.tsx` envia o turno para `assistantRouter.ts` / `maestroRouter.ts`; `maestroEngine.ts` classifica o domínio (`dados_excel`, `economia`, `ciencia`, `saude`, `professor`, `coding`, `arquitetura`, `seguranca`, `design`, `documentos`) e aciona `domainConnectors.ts` (BCB Selic, IBGE IPCA, OpenAlex, OpenFoodFacts, RSS).
3. **Voz (TTS / STT)**: `voiceCompanionRouter.ts` + `ttsEngine.ts` tentam Google Chirp 3, Kokoro/Piper local, Cartesia, ElevenLabs, OpenAI TTS e Edge Neural; offline, `browserSpeech.ts` usa Web Speech API.
4. **Música**: `musicIntent.ts` detecta pedidos musicais; `musicResolver.ts` busca `videoId` no YouTube sem chave de API e `musicPreview.ts` (Deezer ~30s) atua como fallback.

---

## 5. Mobile Companion, Sync e Controle Remoto

- **Descoberta LAN**: `remoteDiscovery.ts` responde `CALMON_DISCOVER` na porta UDP `41234`.
- **Pareamento**: `companionPairingEngine.ts` + `androidAppServer.ts` geram ticket temporário e QR Code (`buildPairingQrPayload`); o app troca o ticket por token persistente de dispositivo.
- **WebSocket `/ws`**: `server.ts` autentica o upgrade via `verifyWebSocketUpgrade` e despacha `remote_input` (`executeRemoteInput`) e `terminal_exec` (somente `admin`, validado por `validateSandboxCommand`).
- **Offline**: `useOfflineQueue.ts` + `OfflineBrainEngine` enfileiram comandos sem rede e sincronizam ao reconectar (`/api/v1/sync/*`).

