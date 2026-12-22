# 7 · Desenvolvimento & Workspace

**Camada:** L3 (Experiências) · **Status:** rascunho acordado · **Depende de:** 1 Núcleo, 4a Agentes, 4b Execuções · **É usado por:** 8 Integrações, 10 Shell.
**Atualizado:** 2026-12-22

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Dar ao usuário um lugar real para código e arquivos: IDE, terminal sandbox, projetos locais, Git/GitHub e construtor de apps. |
| **Fronteira** | Não é dono de chat, memória ou modelo. Executa código, escreve arquivo e versiona. |
| **API pública** | `workspaceRouter` (`/workspace/*`, `/ide/*`, `/architecture/analyze`); `sandboxRunner` (`local_confined`/`docker_ephemeral`); no Rust `workspace.rs`. |
| **Dados** | `coding_session_messages`, `sandbox_sessions`. Arquivos do projeto vivem no disco (fora do banco). Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `sandbox.output`, `workspace.file.changed`. Consome `run.*` (coding agent), `approval.requested`. |
| **Dependências** | 1, 4a, 4b. |
| **Pronto** | Sandbox confinado com teste de escape; contrato de workspace (leitura/escrita/checkpoint) fechado; fluxos Git/GitHub cobertos; E2E da IDE. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-DEV-*) | rascunho |
| [`node.md`](./node.md) | Express: workspace, IDE, sandbox | rascunho |
| [`rust.md`](./rust.md) | `workspace.rs` (projetos, arquivos, checkpoint) | rascunho |
| [`dados.md`](./dados.md) | 2 tabelas + disco | rascunho |
| [`frontend.md`](./frontend.md) | features coding/files/git/github/workspace | rascunho |
| [`contratos.md`](./contratos.md) | `contract:*` de workspace | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- Arquivo do usuário no disco é do 7; documento de estúdio no banco é do 6.
- O sandbox é o primeiro executor seguro e será reusado pelo Runtime do SO (11) e pelo Calmon.
- `coding_session_messages` é histórico da IDE, separado de `chat_messages`.
- O domínio `workspace` está migrado 21/21 no Axum (0 adiadas), provado por `contract:axum:workspace`.
- `open-root`, `open-folder` e `open-code` respondem `web_mode` estático; a abertura real no SO é do 11 Runtime do SO.

## Aberto

- O importador GitHub e o servidor de app Android moram em `server/studios/`; pertencem ao 7.
- OAuth do GitHub: operações git no 7, pareamento de conta no 8?
