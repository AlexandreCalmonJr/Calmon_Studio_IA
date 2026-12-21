# Núcleo · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates que provam o Núcleo e cobertura de cada regra `RN-NUC-*`. |
| **Dono / arquivos** | `server/state/*.test.ts`, `server/security/*.test.ts`, `server/brain/*.test.ts`, testes inline do `calmon-storage`, `src/features/auth/AuthLoginScreen.test.tsx`. |
| **Entradas/saídas** | Comando → verde/vermelho; a cobertura por regra é a rastreabilidade do `regras.md`. |
| **Depende de / é consumido por** | Código do Núcleo / é o gate dos módulos que dependem dele. |
| **Evidência de pronto** | Gates abaixo verdes; nenhuma regra `implementada` sem prova ou com dívida declarada. |
| **Status** | `paridade` parcial · 2026-12-21 |

## Gates

| Comando | Cobre | Status |
|---|---|---|
| `npm run typecheck` | tipos do frontend e do servidor TS | — |
| `npm run typecheck:server` | tipos do backend com `config/tsconfig.server.json` | — |
| `npx tsx --test server/state/*.test.ts server/security/*.test.ts server/brain/*.test.ts` | Núcleo Node | — |
| `npm run test:server` | todo o backend Node | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | crates Rust (auth, vault, lease, storage) | — |
| `npm run contract:vault-crypto` | paridade do cofre | — |
| `npm run contract:axum:auth` | paridade das rotas de auth | — |
| `npm run contract:sqlite:security` | paridade SQLite do domínio security | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-NUC-001 sessão expira | `authSessionSecurity.test.ts` | parcial |
| RN-NUC-002 atributos do cookie | — | **sem prova** |
| RN-NUC-003 CSRF | `csrfOriginGuard.test.ts` | — |
| RN-NUC-004 token admin default | `authSessionSecurity.test.ts` | — |
| RN-NUC-005 escopo de dono | `ownerScope.test.ts`, `workspaceOwnerScope.test.ts` | — |
| RN-NUC-006/009 cofre | `vaultSecret.test.ts`, `contract:vault-crypto` | — |
| RN-NUC-007/008 PIN e caminho | `vaultSecret.test.ts` | — |
| RN-NUC-010 redação de segredo | — | **sem prova** |
| RN-NUC-011 lease | testes do `writer_lease` | — |
| RN-NUC-012 limite de corpo | `bodyLimits.test.ts` | — |
| RN-NUC-013 rate limit | `rateLimiter.test.ts`, `assistantRateLimit.test.ts` | — |
| RN-NUC-014 proxy confiável | `rateLimiter.test.ts` | parcial |
| RN-NUC-015 CORS | `corsAllowlist.test.ts` | — |
| RN-NUC-016 headers | `securityHeaders.test.ts` | — |
