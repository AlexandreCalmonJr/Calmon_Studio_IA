# Frontend: Shell, Hooks, Contexto, Tipos e Componentes Compartilhados (`src/`)

## 1. Raiz de `src/` e Configuração Frontend

| Arquivo | Responsabilidade |
| :--- | :--- |
| `index.html` | HTML raiz da SPA com fontes (`Plus Jakarta Sans`, `DM Sans`, `JetBrains Mono`) e metadados PWA. |
| `vite.config.ts` | Vite 6 + `@vitejs/plugin-react` + `rollup-plugin-visualizer` + chunks manuais (`vendor-*`). |
| `tsconfig.json` | Config TypeScript do frontend (`include: ["src"]`, `strict: true`, `jsx: react-jsx`). |
| `src/main.tsx` | Entrypoint React: instala `installSessionTransport()`, inicializa `initDynamicTheme()` e monta `<App />`. |
| `src/App.tsx` | Shell principal: `AuthGate`, roteamento SPA, `React.lazy`, `PrimaryRail`, `AgentDock`, `AppTopBar`, modais globais e `AssistantIdentityProvider`. |
| `src/router.ts` (+ `router.test.ts`) | Roteamento SPA baseado na History API (`TAB_PATHS`, `KNOWN_TABS`, `tabFromLocation`, `pathForTab`, `updateDocumentTitle`). |
| `src/api.ts` | Re-exporta todos os clientes REST de `src/services/api/`. |
| `src/index.css` | Entrypoint CSS que importa `src/styles/{tokens,base,shell-layout,features}.css`. |

---

## 2. `src/types/`, `src/context/`, `src/data/` e `src/styles/`

- **`src/types.ts` & `src/types/`**:
  - `chat.ts` — Anexos, telemetria, citações, configurações de sessão, `humanizeLabel`.
  - `agents.ts` — `AgentInfo`, `SkillInfo`, `AgentVersionSnapshot`, mapas de rótulos PT-BR.
  - `system.ts` — `SystemHealth`, `ApprovalRequestItem`, rótulos de projetos/operações.
- **`src/context/`**: `AssistantIdentityContext.tsx` (identidade do assistente, modo `simple` vs `engineering`, Firebase Auth).
- **`src/data/`**: `agentsCatalog.ts` (`ALL_26_AGENTS` com metadados visuais e missões iniciais).
- **`src/styles/`**: `tokens.css` (variáveis de tema), `base.css`, `shell-layout.css` (rail, dock, topbar, launchpad) e `features.css`.

---

## 3. `src/hooks/` — Hooks de Estado e Streaming

| Arquivo | Responsabilidade |
| :--- | :--- |
| `useChatStream.ts` | Streaming SSE (`streamChatMessage`), sessões, anexos, transcrição de áudio, rollback e export Markdown. |
| `chatStreamHelpers.ts` | `buildCompletedTaskData` e `detectStreamArtifacts`. |
| `useShellPreferences.ts` | Persistência de preferências visuais do shell e alternância de tema. |
| `useSystemPolling.ts` | Polling de `/health`, aprovações, recursos do host e assinatura WebSocket. |
| `useVoiceCapture.ts` | Captura de microfone no navegador + transcrição (`transcribeVoiceAudio`). |
| `useWakeWordListener.ts` | Escuta contínua de *wake word* e preferências de fala automática. |

---

## 4. `src/shared/` — Camada Compartilhada

| Subpasta | Arquivos |
| :--- | :--- |
| `state/` | `appBus.ts` (+ `appBus.test.ts`): pub/sub tipado (`emitAppEvent`, `subscribeAppEvent`). |
| `network/` | `useOfflineQueue.ts` (fila offline), `OfflineIndicator.tsx` (banner offline). |
| `layout/` | `AppTopBar.tsx`, `PageHeader.tsx`, `PageShell.tsx`, `StateFeedback.tsx` (`ErrorBanner`; estado vazio e carregamento vêm de `components/ui`). |
| `navigation/` | `PrimaryRail.tsx`, `AgentDock.tsx`, `LaunchpadOverlay.tsx`, `DynamicIsland.tsx`, `AiOrbButton.tsx`, `NavIcon.tsx`. |
| `common/` | `Modal.tsx`, `ConfirmDialog.tsx`, `Toast.tsx`, `CodeViewer.tsx`, `DiffViewer.tsx`, `CommandPalette.tsx`, `ApprovalPromptHost.tsx`, `GuidedTour.tsx`, `SetupWizardModal.tsx`, `InitialPasswordChangeModal.tsx`, `UserProfileModal.tsx`, `MascotAvatar.tsx`, `UpdateBanner.tsx`. |

