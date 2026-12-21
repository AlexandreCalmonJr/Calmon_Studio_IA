# Control Plane · Regras de negócio

ID: `RN-CP-<n>`. Atualizado 2026-12-21.

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-CP-001 | Capacidade é registrada e resolvida por nome | Pedido de capacidade desconhecida → `deny` | `capabilityRegistry.ts`, `capabilities.ts` | `commandRegistry.test.ts` | implementada · testada |
| RN-CP-002 | Comando é idempotente | Mesma chave de idempotência → devolve o resultado anterior, não executa de novo | `idempotency.ts` | `idempotency.test.ts` | implementada · testada |
| RN-CP-003 | Aprovação pendente bloqueia | Ação que exige aprovação → fica pendente até decisão | `pendingIntentStore.ts` | `pendingIntentStore.test.ts` | implementada · testada |
| RN-CP-004 | Undo registra ação reversível | Ação com undo disponível → entrada no ledger consultável | `controlPlaneRouter` (`/undo`) | `contract:axum:control-plane` | implementada · prova de contrato |
| RN-CP-005 | Autonomia é limitada | Ação acima do nível de autonomia → exige aprovação humana | `autonomyGovernor.ts` | `contract:axum:control-plane` | implementada · prova parcial |
| RN-CP-006 | Contexto é redigido antes de sair | Snapshot de contexto → PII/segredo redigidos | `contextService.ts` | `contract:axum:control-plane` | implementada · prova de contrato |
| RN-CP-007 | Comando desconhecido não executa | Texto sem comando resolvido → `help`/recusa, sem efeito | `commandRegistry.ts` | `goldenIntents.test.ts`, `commandRegistry.test.ts` | implementada · testada |
| RN-CP-008 | Manifesto é gerado e verificado | Mudança de rota/capacidade → manifesto atualizado por script e conferido | `control_plane_manifest.json`, `scripts/contract/control-plane-manifest.ts` | `npm run gen:control-plane-manifest` | implementada · verificação manual |
| RN-CP-009 | Kill switch encerra | Kill switch ligado → novas capacidades recusadas | `killSwitchGuard.ts` (4a), `systemRouter` | `killSwitchRoutes.test.ts` | implementada · testada |

## Dívidas expostas

- RN-CP-005 tem prova parcial (sem teste dedicado do governor).
- RN-CP-008 depende de rodar o script; não está no CI padrão.
- Decide, mas não persiste: aprovação, idempotência e undo vivem em memória.
