# Desenvolvimento & Workspace · Regras de negócio

ID: `RN-DEV-<n>`. Atualizado 2026-12-22.

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-DEV-001 | Sandbox é confinado | Comando fora da allowlist ou tentativa de escape → recusado; nunca `shell: true` | `server/infra/sandboxRunner.ts` (`validateSandboxCommand`) | `infraAdapters.test.ts` | implementada · prova parcial |
| RN-DEV-002 | Isolamento por usuário | Execução → diretório do sandbox por `user_id` | `sandboxRunner.ts` | `infraAdapters.test.ts` | implementada · prova parcial |
| RN-DEV-003 | Driver é explícito | `SANDBOX_DRIVER=docker_ephemeral` → container descartável (`docker run --rm`); default `local_confined` | `sandboxRunner.ts` | `infraAdapters.test.ts` | implementada · testada |
| RN-DEV-004 | Projeto de workspace tem dono | Acesso a projeto de outro usuário → recusa | `workspaceRouter`, repositórios de workspace | `contract:axum:workspace` | implementada · prova de contrato |
| RN-DEV-005 | Caminho de arquivo é normalizado | `path: "docs"` + `docs/arquivo.md` → `docs/arquivo.md`, nunca `docs/docs/arquivo.md` | `workspaceRouter.ts`; `workspace.rs` (`resolve_workspace_path`) | `contract:axum:workspace`; `cargo test` (`workspace_symbols_chama_o_worker_e_bloqueia_escape`) | implementada · prova de contrato |
| RN-DEV-006 | Escrita cria checkpoint | Escrever arquivo → checkpoint restaurável por id | `workspaceRouter` (`/ide/checkpoints/:id/restore`) | `contract:rust-writes:workspace` | implementada · prova de contrato |
| RN-DEV-007 | Export ZIP é confinado | `/export-zip` → gera o ZIP no backend a partir da pasta do projeto | `workspaceRouter`, `jszip`; `workspace.rs` (`export_zip`), `control_plane/zip.rs` | `contract:axum:workspace` (entradas e conteúdo nos 3 backends) | implementada · prova de contrato |
| RN-DEV-008 | Git é por projeto | Histórico/rollback → só no repositório daquele projeto | `workspaceRouter` (`/git-history`, `/rollback`) | `contract:sqlite:workspace` | implementada · prova de contrato |
| RN-DEV-009 | IDE aplica com checkpoint | `ide/apply` → escreve e salva checkpoint; restore volta o arquivo | `workspaceRouter` (`/ide/propose`, `/ide/apply`) | `contract:rust-writes:workspace` | implementada · prova de contrato |
| RN-DEV-010 | Histórico da IDE é próprio | Mensagem de coding session → `coding_session_messages`, não `chat_messages` | `workspaceRouter`, `coding_session_messages` | `contract:sqlite:workspace` | implementada · prova de contrato |
| RN-DEV-011 | Execução tem timeout | Comando demorado → encerrado, sem processo órfão | `sandboxRunner.ts` | `infraAdapters.test.ts` | implementada · prova parcial |

## Dívidas expostas

- As provas de confinamento são parciais: falta um teste adversarial de escape (path traversal, symlink, comando encadeado) no gate padrão.
