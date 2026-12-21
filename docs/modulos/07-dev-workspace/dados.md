# Desenvolvimento & Workspace · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As 2 tabelas do 7, mais os arquivos do projeto no disco. |
| **Dono / arquivos** | `server/brain/models.ts`, `workspaceRouter`, `sandboxRunner.ts`. |
| **Entradas/saídas** | Histórico da IDE e sessões de sandbox no banco; código do usuário no disco. |
| **Depende de / é consumido por** | Núcleo (schema/lease) / 4a (coding agent), 9b (uso). |
| **Evidência de pronto** | `contract:sqlite:workspace`. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `coding_session_messages` | histórico da IDE | `workspaceRouter` |
| `sandbox_sessions` | sessões de execução no sandbox | `sandboxRunner.ts` |

## Disco (fora do banco)

| Caminho | Conteúdo | Dono |
|---|---|---|
| pasta do projeto do usuário | código e arquivos | 7 |
| `SQLITE_DATA_DIR/sandbox_workspaces` | diretório confinado por usuário | 7 |

A regra de um escritor vale para o banco; o disco é concorrente por natureza e protegido pelo confinamento de caminho.
