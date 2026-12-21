# Núcleo · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Backend Express do kernel: auth, estado, segurança HTTP e base SQLite. |
| **Dono / arquivos** | `server.ts` (fiação e ordem dos middlewares); `server/routes/authRouter.ts`; base de `server/routes/systemRouter.ts`; `server/state/`; `server/security/`; `server/brain/{models,sqliteBrainSchema,sqliteBrainStore,brainStoreFacade}.ts` + `repos/{authRepo,brainProfilesRepo}.ts`; `server/loadEnv.ts`. |
| **Entradas/saídas** | Rotas `/auth/*` (login por senha, registro pessoal, logout, `me`, perfis, usuários, bootstrap/exchange, firebase-session, local-security setup/unlock/challenge, change-password) e a base de `/system/*`; middlewares `requireAuth`, `jsonBodyLimits`, `corsAllowlist`, `securityHeaders`, `expressRateLimit`, `payloadErrorHandler`. |
| **Depende de / é consumido por** | Nada / todos os módulos. |
| **Evidência de pronto** | `npm run typecheck:server`; `npm run test:server` (pastas `state`, `security`, `brain`); `npm run contract:axum:auth`. |
| **Status** | `migrando` · auth com escrita Rust sob flag (`CALMON_RUST_WRITES=auth`) · 2026-12-21 |

## Notas

- O `systemRouter` ainda mistura responsabilidades de módulos diferentes: logs/métricas/diagnóstico (9b), aprovação e audit (9a), hardware (5), backup (9c). O corte por prefixo é um item aberto do módulo.
- `server/state/serverState.ts` é o ponto de fiação de sessão, usuários e perfis; os testes de `ownerScope` e `statePersistence` são a garantia base.
