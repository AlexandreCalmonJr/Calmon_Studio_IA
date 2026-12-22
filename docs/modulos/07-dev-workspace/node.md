# Desenvolvimento & Workspace · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express de projeto local, IDE e sandbox. |
| **Dono / arquivos** | `server/routes/workspaceRouter.ts`; `server/infra/sandboxRunner.ts`; `server/studios/{githubImporterServer,androidAppServer}.ts` (a mover para cá). |
| **Entradas/saídas** | `/workspace/projects*` (CRUD, import, file, write, memory, git-history, rollback, preview, export-zip, dockerize, open-root/folder/code), `/ide/*` (workspace, propose, apply, checkpoint restore), `/architecture/analyze`, `/workspace/symbols`. |
| **Depende de / é consumido por** | 1, 4a, 4b / 8, 10. |
| **Evidência de pronto** | `npm run test:server` (infra); `contract:axum:workspace`; `contract:sqlite:workspace`; `contract:rust-writes:workspace`. |
| **Status** | `migrando` · domínio `workspace` migrado 21/21 no Axum; escrita Rust sob flag · 2026-12-22 |

## Notas

- `sandboxRunner` é o único ponto que executa comando; os drivers e a allowlist vivem nele.
- Rotas de abertura de pasta/terminal (`open-folder`, `open-code`): respondem `web_mode` estático; a abertura real no SO pertence ao 11 Runtime do SO.
