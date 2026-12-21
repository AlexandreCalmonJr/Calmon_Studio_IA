# Chat & Assistente · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Tela de chat, HUD do assistente, Modo Live e biblioteca de prompts. |
| **Dono / arquivos** | `src/features/chat/` (ChatMaster, ChatInput, MessageBubble, ArtifactCanvas, CompareSplitView, rail, drawers, `assistantUi`); `src/features/assistant/` (`hud`, `cards`, `mascot`); `src/services/chat/`; `src/services/assistant/` (`core`, `hud`, `intents`, `voice`, `sessions`, `music`, `offline`, `automation`). |
| **Entradas/saídas** | Conversa com streaming, renderização Markdown/mídia, canvas de artefato, HUD de voz e comandos. |
| **Depende de / é consumido por** | API do 2 / consumido pelo 10 Shell. |
| **Evidência de pronto** | `src/features/chat/*.test.tsx`, `src/services/chat/*.test.ts`, `src/services/assistant/__tests__/*`, `npm run typecheck`, `npm run lint:a11y`. |
| **Status** | `estável` no legado; port para o frontend 4.0 pendente · 2026-12-21 |

## Notas

- Nenhuma regra de execução no cliente: o front só mostra o stream e envia comandos.
- O HUD é a interface do Live (2b); a voz real depende do 5 (motores) e do 8 (transporte).
