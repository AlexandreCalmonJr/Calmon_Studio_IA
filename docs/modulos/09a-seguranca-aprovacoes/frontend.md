# Segurança & Aprovações · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Tela de segurança/Sentinel e caixa de aprovações. |
| **Dono / arquivos** | `src/features/security/`; `src/features/approvals/`; `src/services/api/{security,securityPhase5}.ts`; `src/services/security/sentinelSecurity.ts`. |
| **Entradas/saídas** | Ver postura de segurança, aprovar/negar pedido, consultar auditoria, acionar kill switch. |
| **Depende de / é consumido por** | API do 9a / consumido pelo 10 Shell. |
| **Evidência de pronto** | `src/services/security/sentinelSecurity.test.ts`; `npm run typecheck`; `npm run lint:a11y`. |
| **Status** | `estável` no legado; port para o frontend 4.0 pendente · 2026-12-21 |

## Notas

- A tela não decide nada: mostra a decisão do servidor e coleta a aprovação humana.
