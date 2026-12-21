# Control Plane · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express e motores do control plane. |
| **Dono / arquivos** | `server/control-plane/` (`capabilityRegistry`, `capabilities`, `policyEngine`, `commandRegistry`, `idempotency`, `pendingIntentStore`, `autonomyGovernor`, `contextService`, `controlPlaneRouter`, `mcpServer`, `assistantBridge`, `assistantTools`); `server/routes/systemRouter.ts` (kill switch). |
| **Entradas/saídas** | `/control-plane/*`: health, capabilities, commands (help, resolve, execute), invoke, undo (latest, por id), approvals (list, decide), live (session, interrupt, mute, mode), context (snapshot, redact), proactivity (suggest, snooze). |
| **Depende de / é consumido por** | 1 / 4b e qualquer executor. |
| **Evidência de pronto** | `npm run smoke:control-plane`; `contract:axum:control-plane`; `npm run gen:control-plane-manifest`. |
| **Status** | `migrando` · 2026-12-21 |

## Notas

- `liveTransport` está nesta pasta mas é do módulo 2 (pasta ≠ dono).
- `metricsStore` está nesta pasta mas é do 9b.
- `assistantBridge`/`assistantTools` ligam o assistente às ferramentas; a política de uso é daqui.
