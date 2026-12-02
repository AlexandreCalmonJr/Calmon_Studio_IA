# Backend de Domínio (`server/agents/`, `providers/`, `security/`, `studios/`, `media/`, etc.)

## 1. `server/agents/` — Runtime, Orquestração e Orçamento
- `agentRuntime.ts` — `buildAgentRuntimeContext`, `resolveAgentTargetModel` (precedência de 5 níveis), `resolveActiveSkillsForAgent` e otimização de prefixo KV-cache.
- `agentToolLoop.ts` — `planAutonomousToolActions`, `executeAutonomousToolLoop` (Sandbox + MCP JSON-RPC 2.0) e `computeRunObservabilityStats`.
- `contextBudget.ts` — `compactHistory` (compressão em 2 estágios), `truncateMessageContent`, `estimateTokens`, `buildProgressRecitation`.
- `durableRunEngine.ts` — `DurableRunEngine`: persiste `agent_runs`, `agent_run_steps` e `run_artifacts` com retomada após falha.
- `iterationBudget.ts` — `IterationBudget`: limites de passos, profundidade de handoffs e teto de tokens com avisos 70/90/100%.
- `nativeToolCalling.ts` — `buildGeminiFunctionDeclarations`, `buildOpenAiToolDeclarations`, `executeNativeToolCall` e `resolveConfinedWorkspaceFile`.
- `worktreeAgentLoop.ts` — `runIsolatedWorktreeCheck` em worktrees Git.
- Testes: `agentRuntime.test.ts`, `agentToolLoop.test.ts`, `nativeToolCalling.test.ts`.

## 2. `server/providers/` — Gateway Multi-Provedor e Cofre
- `providerEngine.ts` — Catálogo `EXTERNAL_PROVIDERS`, criptografia AES-256-GCM (`encryptProviderSecret`, `decryptProviderSecret`), cookie `HttpOnly` (`VAULT_COOKIE_NAME`), anti-SSRF, ping e chat.
- `hybridAiEngine.ts` — Roteamento híbrido (Gemini com `ThinkingLevel`, Ollama, Hugging Face, provedores externos), `classifyPromptComplexity` e `resolveAutoTierModel`.
- `providerHttpHelpers.ts` — `fetchWithTimeout`, `linkAbortSignal`, `extractProviderHttpError`, `formatProviderNetworkError`.
- Testes: `providerEngine.test.ts`, `modelTiering.test.ts`.

## 3. `server/security/` — Hardening, Rate Limit, Resiliência e Cotas
- `serverHardening.ts` — `parseCookies`, `verifyWebSocketUpgrade`, `handleGlobalServerError`, `resolveSafeProjectFilePath`, `validateSafeExternalUrl`, `resolveBootstrapAdminEmail`.
- `rateLimiter.ts` — `serverRateLimit`, `expressRateLimit`, `RATE_LIMITS`, `getClientIp`.
- `redaction.ts` — `redactSecrets`, `redactDeep` (mascaramento de chaves/tokens/senhas).
- `resilience.ts` — `CircuitBreaker`, `providerCircuits`, `withRetry`, `computeFullJitterBackoff`, `parseRetryAfterMs`, `isRetryableStatus`.
- `teamQuotas.ts` — `evaluateUserQuotaStatus`, `sanitizeQuotaPatch` (cotas diárias e teto mensal USD).
- Testes: `rateLimiter.test.ts`, `resilience.test.ts`, `serverHardening.test.ts`, `teamQuotas.test.ts`.

## 4. `server/maestro/` — Orquestração do Modo Assistente
- `maestroEngine.ts` — `routeMaestroCommand`, `ENRICHED_AGENT_PLAYBOOKS`, `buildExcelGenUiDashboard`, `buildProfessorLesson`, `adaptMaestroPlanOnFailure`, `shouldAgentTriggerWebFallback`.
- Testes: `maestroEngine.test.ts`, `assistantRouter.test.ts`.

## 5. `server/media/` — Mídia Criativa e Música
- `mediaEngine.ts` — `generateStudioImage`, `startStudioVideoJob`, `formatGeminiMediaError`.
- `musicResolver.ts` — `resolveYouTubeTrack`, `extractYouTubeVideoIds`, `buildYouTubeEmbedUrl` (sem chave de API).
- `musicPreview.ts` — `searchDeezerPreviews`, `mapDeezerTracks` (fallback ~30s via Deezer).
- Testes: `musicPreview.test.ts`, `musicResolver.test.ts`.

## 6. `server/studios/` — Estúdios e Geração de Artefatos
- `androidAppServer.ts` — `resolveAndroidMobileConfig`, `packageAndroidProjectToZip`.
- `appBuilderServer.ts` — `generateAppBlueprint`, `packageProjectToZipBuffer`.
- `artifactEngine.ts` — `generateStructuredArtifact`, `runRoundtableDeliberation` (slides, PDFs, mesa-redonda).
- `chatStudioLogic.ts` — `validateMultimodalAttachments`, `estimateInferenceTelemetry`, citações RAG, variáveis de prompt e diff.
- `githubImporterServer.ts` — `inspectGitHubRepository`.
- `spreadsheetServer.ts` — `generateSpreadsheetSpec`, `renderSpreadsheetToXlsxBuffer` (`exceljs`).
- Teste: `chatStudioLogic.test.ts`.

## 7. Demais Pastas de Domínio
- **`server/integrations/`**: `domainConnectors.ts` (BCB Selic, IBGE IPCA, OpenAlex, OpenFoodFacts, RSS, WhatsApp HMAC, Calendar, Spotify, `ProactivityEngine`), `integrationsEngine.ts` (GitHub/Figma) + `domainConnectors.test.ts`.
- **`server/mobile/`**: `companionPairingEngine.ts`, `remoteDiscovery.ts` (UDP `41234`) + `companionPairingEngine.test.ts`, `syncAndRemote.test.ts`.
- **`server/notebooks/`**: `notebookEngine.ts` (`NotebookEngine`, `ensureNotebookSchema`, `isSafePublicWebUrl`) + `notebookEngine.test.ts`.
- **`server/system/`**: `itTechEngine.ts` (`ALLOWED_LAUNCHER_APPS`, `sanitizeWingetPackageId`, `resolveAllowedAppLaunch`, `acquireSystemActionLock`) + `itTechEngine.test.ts`.
- **`server/voice/`**: `ttsEngine.ts` (`VOICE_CATALOG_PT_BR`, `LOCAL_VOICE_MODEL_MANIFEST`, `resolveVoiceFallbackChain`) + `ttsEngine.test.ts`.

