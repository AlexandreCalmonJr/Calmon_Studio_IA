# Shell & Entrega · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 10 e cobertura de cada `RN-SHL-*`. |
| **Dono / arquivos** | `src/router.test.ts`, `src/components/ui/*.test.tsx`, `src/features/chat/*.test.tsx`, `tests/e2e/`, `tests/e2e-electron/`, linters de CSS/token/a11y. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 10. |
| **Evidência de pronto** | Todos os gates verdes no CI. |
| **Status** | `parcial` · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npm run typecheck` | tipagem do frontend | — |
| `npm run lint:css` | CSS | — |
| `npm run lint:tokens` | design tokens | — |
| `npm run lint:a11y` | acessibilidade | — |
| `npm run build` / `build:server` | build | — |
| `npm run test:e2e` | E2E no navegador | — |
| `npm run test:e2e:desktop` | E2E no Electron | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-SHL-001 tokens | `lint:css`, `lint:tokens` | — |
| RN-SHL-002 limites de código | revisão | **não automatizada** |
| RN-SHL-003 sem regra no cliente | revisão | parcial |
| RN-SHL-004 acessibilidade | `lint:a11y` | — |
| RN-SHL-005 cliente de API tipado | revisão | parcial |
| RN-SHL-006 Tailwind só no novo | revisão | parcial |
| RN-SHL-007 appBus | revisão | parcial |
| RN-SHL-008 sem segredo no browser | `secureVaultCrypto` + revisão | parcial |
| RN-SHL-009 paridade antes de aposentar | revisão | parcial |
| RN-SHL-010 build reprodutível | `build`, `build:server` | parcial |
| RN-SHL-011 shell desktop | `test:e2e:desktop` | parcial |
| RN-SHL-012 mobile real | — | **decisão pendente** |
