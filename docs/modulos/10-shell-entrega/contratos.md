# Shell & Entrega · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Contrato de UI, de design system e de build — não há contrato de API próprio. |
| **Dono / arquivos** | `docs/referencia/DESIGN_SYSTEM_CONTRACT.md`; `scripts/design-token-baseline.json`; `scripts/lint-{css,design-tokens}.mjs`; `docs/openapi/node.json` (consumido, não gerado aqui). |
| **Entradas/saídas** | `pass`/`fail` de lint de token, CSS e acessibilidade; build de frontend e servidor. |
| **Depende de / é consumido por** | Contratos de API de todos os módulos / nada. |
| **Evidência de pronto** | `npm run lint`, `npm run build`, `npm run desktop:dev` e builds Tauri multiplataforma. |
| **Status** | `parcial` · gate automatizado só para parte das regras · 2026-12-21 |

## Gates de contrato

| Gate | Cobre |
|---|---|
| `npm run lint:css` | `!important`, estrutura dos CSS modules |
| `npm run lint:tokens` | cor literal fora de token |
| `npm run lint:a11y` | acessibilidade em `src/**/*.tsx` |
| `npm run typecheck` | tipagem (sem `any` declarado) |
| `npm run build` / `build:server` | build do front e do backend |

Flags relevantes: nenhuma específica; o shell consome as APIs pelo endereço do servidor local.
