# Segurança & Aprovações · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express de segurança, aprovação, auditoria e kill switch. |
| **Dono / arquivos** | `server/routes/securityRouter.ts`; rotas de `/approvals`, `/audit/logs` e `/system/kill-switch` em `server/routes/systemRouter.ts`; `server/system/`; `server/security/{resilience,teamQuotas}.ts` (compartilhado com o Núcleo). |
| **Entradas/saídas** | `/security/*`; listar/decidir aprovação; consultar auditoria; disparar kill switch. |
| **Depende de / é consumido por** | 1 / ninguém importa; o 10 exibe. |
| **Evidência de pronto** | `npm run test:security`; `contract:axum:security`; `contract:axum:system`. |
| **Status** | `migrando` · 2026-12-21 |

## Notas

- O `systemRouter` ainda concentra Núcleo, 9a, 9b e 9c; o corte é pendência.
- `server/security/` é compartilhado: middlewares são do Núcleo, governança é daqui.
