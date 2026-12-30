# Funções, Motores Puros e Clientes API (`src/services/`)

## 1. `src/services/api/` — Clientes REST Tipados (`/api/v1/*`)
- `index.ts` — Re-exporta todos os módulos de API.
- `client.ts` — `getApiBase`, `API_BASE`, `handleApiResponse`.
- Módulos de domínio: `agents.ts`, `androidApp.ts`, `appBuilder.ts`, `brain.ts`, `brainServer.ts`, `chat.ts`, `coding.ts`, `companionPhase6.ts`, `creativeStudio.ts`, `githubImporter.ts`, `hardware.ts`, `integrations.ts`, `knowledge.ts`, `models.ts`, `notebooks.ts`, `orchestration.ts`, `packs.ts`, `profile.ts`, `security.ts`, `securityPhase5.ts`, `skills.ts`, `studios.ts`, `system.ts`, `workspace.ts`.

## 2. `src/services/agents/` — Motores de Agentes
- `agentCoreEngine.ts` (+ `.test.ts`) — Schema do núcleo individual de agentes (`buildDefaultAgentCore`, `sanitizeAgentCorePatch`, `evaluateAgentCoreReadiness`).
- `agentRules.ts` — `canUninstallAgent` (protege `calmon_master`).
- `agentSync.ts` (+ `.test.ts`) — `resolveDockAgents`, `resolveQuickChatAgents`, `sortAgentsCustomFirst`.
- `agentTemplates.ts` (+ `.test.ts`) — Biblioteca `AGENT_TEMPLATE_LIBRARY` (30 templates), filtros e payloads de instalação.
- `multiOrchestrator.ts` (+ `.test.ts`) — `planMultiAgentExecution`, `detectInvokedAgents`, `detectDeliverableKind`, `parseWorkflowPromptToGraph`.

## 3. `src/services/assistant/` — Identidade, HUD e Música
- `assistantHudEngine.ts` (+ `.test.ts`) — Estados do HUD, cores do anel LED (`resolveLedRingColors`), coreografia de cards e Pomodoro.
- `assistantIdentity.ts` (+ `.test.ts`) — Nome do assistente, saudação por horário e modo `simple` vs `engineering`.
- `mascots.ts` — Catálogo de mascotes, cores e humores (`MASCOT_CATALOG`).
- `musicIntent.ts` (+ `.test.ts`) — `extractMusicQuery`, `isMusicStopCommand`, `buildYouTubeEmbedUrl`, `extractYouTubeVideoId`.

## 4. `src/services/brain/` — Arquitetura e Segundo Cérebro
- `brainArchitectureEngine.ts` (+ `.test.ts`) — Perfis de Cérebro, validação de URL, `.calmon-pack` e gerador de artefatos dual-mode (`buildDualModeServerArtifacts`).
- `secondBrain.ts` (+ `.test.ts`) — Embeddings locais no cliente, `searchBrainMemories` e `distillConversationToMemory`.

## 5. `src/services/chat/` — Sessão, Modelos e Transporte
- `chatModels.ts` — `parseChatModelOptions`.
- `sessionHelpers.ts` (+ `.test.ts`) — `canDeleteConversationCard`, `filterOutDeletedSession`.
- `sessionTransport.ts` — `apiFetch` com `credentials: 'include'` e cache curto de `/auth/me`.
- `chatHistoryPersistence.test.ts` — Testes de persistência local com proteção `QuotaExceededError`.

## 6. `src/services/mobile/` — Runtime Mobile
- `localMobileAi.ts` — URL do host pareado, catálogo `RECOMMENDED_MOBILE_MODELS` (GGUF) e runtime nativo.
- `mobileStorage.ts` — Wrapper para `Capacitor Preferences` com fallback síncrono.

## 7. `src/services/providers/` — Hardware e Saúde de Provedores
- `hardwareAdvisor.ts` (+ `.test.ts`) — `evaluateVramFit`, `computeAgentRecommendations`, perfis de hardware.
- `modelRecommendationEngine.ts` — `buildAgentModelRecommendations`, `isChatCapableModelId`.
- `providerHealthMetrics.ts` (+ `.test.ts`) — Classificação de latência, barras de sinal 0–4 e resumo agregado.
- `providerPingValidation.ts` (+ `.test.ts`) — Máquina de estados pré-salvamento com fingerprint FNV-1a.

## 8. `src/services/security/` — Segurança, Auth e Criptografia no Cliente
- `accountScope.ts` — Isolamento de chaves em `localStorage` por conta (`getAccountStorageKey`).
- Identidade e perfil — API local e armazenamento com escopo de perfil; não há sincronização Firebase/Firestore.
- `secureVaultCrypto.ts` — Web Crypto API (`AES-GCM` 256-bit) + `scrubLegacyPlaintextApiKeys`.
- `sentinelSecurity.ts` (+ `.test.ts`) — `scanAndRedactPii`, `inspectThreatArtifact`, `evaluateAgentFolderPermission`, `buildSimpleUnifiedDiff`.
- `userProfile.ts` — Leitura/escrita do perfil de usuário por conta.

## 9. `src/services/store/` — Loja, Pacotes e Catálogos
- `domainCatalog.ts` (+ `.test.ts`) — Catálogos de categorias de agentes, domínios de skills e presets.
- `hubStore.ts` (+ `.test.ts`) — Cache reativo `HubDomainStore` via `useSyncExternalStore`.
- `integrationsCatalog.ts` (+ `.test.ts`) — Parsers GitHub/Figma/Markdown e mascaramento de segredos.
- `modulePackEngine.ts` (+ `.test.ts`) — Catálogo `MODULE_PACK_CATALOG` e desbloqueio de abas por pacote.
- `packageVersionEngine.ts` (+ `.test.ts`) — Semver, reconciliação de versões e frescor de sync.
- `storeAppsCatalog.ts` — Catálogo `STORE_APPS` e conectores customizados.
- `unifiedStoreEngine.ts` (+ `.test.ts`) — Sumário e filtros da loja unificada.

## 10. `src/services/studios/` — Motores dos Estúdios
- `androidAppEngine.ts` (+ `.test.ts`) — Normalização de package ID, QR payload e geração de projeto Capacitor + Kotlin.
- `appBuilderEngine.ts` (+ `.test.ts`) — Presets e scaffolding de projetos Android/Windows.
- `artifactExporters.ts` (+ `.test.ts`) — Exportação dinâmica para PDF (`jspdf`), PPTX (`pptxgenjs`) e PNG.
- `githubImporterEngine.ts` (+ `.test.ts`) — Parser de URLs GitHub e inspeção estática de repositórios.
- `spreadsheetEngine.ts` (+ `.test.ts`) — Presets financeiros, fórmulas Excel e exportação CSV UTF-8 BOM.

## 11. `src/services/system/` — Shell, Temas e Logs
- `logExportEngine.ts` (+ `.test.ts`) — Filtro de logs e exportação CSV/JSON com proteção contra formula injection.
- `navigationShell.ts` (+ `.test.ts`) — Catálogo `NAV_MODULES_CATALOG`, favoritos do dock e cálculo de clearance.
- `themeEngine.ts` (+ `.test.ts`) — Temas (`friendly_light`, `obsidian`, `soft_dusk`, `oled`, `auto`), cores de acento e densidade.

## 12. `src/services/voice/` — Voz e Calibração
- `browserSpeech.ts` (+ `.test.ts`) — Fallback de fala via Web Speech API e reprodução de áudio base64.
- `voiceCalibration.ts` (+ `.test.ts`) — Calibração em 3 etapas, cálculo de volume e persistência.
- `voiceCompanion.ts` (+ `.test.ts`) — `detectWakeWord` (PT-BR), `buildContextualGreeting`, `enqueueOfflineCommand` e `validatePairingCode`.

