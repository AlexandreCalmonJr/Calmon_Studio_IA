# Segurança & Aprovações · Regras de negócio

ID: `RN-SEG-<n>`. Atualizado 2026-12-21.

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-SEG-001 | Auditoria é append-only e exclusiva do 9a | Qualquer módulo → publica evento; só o 9a grava `audit_logs` | `server/system/`, `systemRouter` (`/audit/logs`) | `contract:sqlite:security` | implementada · prova de contrato |
| RN-SEG-002 | Ação privilegiada exige aprovação registrada | Pedido de aprovação → só executa após `decide` | `systemRouter` (`/approvals`, `/approvals/:id/decide`) | `systemApprovals.test.ts` | implementada · testada |
| RN-SEG-003 | Kill switch bloqueia o sistema | Kill switch ligado → novas ações privilegiadas recusadas | `systemRouter` (`/system/kill-switch`), `killSwitchGuard` (4a) | `killSwitchRoutes.test.ts`, `killSwitchGuard.test.ts` | implementada · testada |
| RN-SEG-004 | RBAC limita rota | Papel `auditor` tentando escrever → 403; `admin`/`developer`/`auditor` têm escopos distintos | `authSessionManager`, routers | `contract:axum:security` | implementada · prova parcial |
| RN-SEG-005 | Regras do Firestore isolam por dono | Leitura de documento de outro usuário → negada; admin liberado | `firebase/firestore.rules` | `tests/unit/firestore.rules.test.ts` | implementada · testada |
| RN-SEG-006 | Quota por equipe/plano é aplicada | Uso acima da quota → recusa/reserva | `server/security/teamQuotas.ts` | `teamQuotas.test.ts` | implementada · testada |
| RN-SEG-007 | Diagnóstico exportado é sanitizado | Gerar bundle → nenhuma chave, senha ou token | `systemRouter` (`/system/diagnostics-bundle`), `redaction.ts` | `contract:axum:system` | implementada · prova parcial |
| RN-SEG-008 | Falha de dependência não derruba o servidor | Dependência lenta/fora → timeout/circuito, servidor responde | `server/security/resilience.ts` | `resilience.test.ts` | implementada · testada |
| RN-SEG-009 | Aprovação é escopada por dono | Decidir aprovação de outro usuário → recusa | `systemRouter`, `serverState` | `systemApprovals.test.ts` | implementada · prova parcial |
| RN-SEG-010 | Auditoria não é editável pela API | Chamada de update/delete em audit → 404/405 | `systemRouter` | — | implementada · sem prova |

## Dívidas expostas

- RN-SEG-010 não tem teste dedicado (é garantido só por ausência de rota).
- RBAC (RN-SEG-004) e escopo da aprovação (RN-SEG-009) têm prova parcial.
