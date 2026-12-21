# Estúdios · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As 4 tabelas de projeto, documento, índice e versão de artefato do estúdio. |
| **Dono / arquivos** | `server/brain/models.ts`, repositórios de estúdio, `artifactEngine.ts`. |
| **Entradas/saídas** | Projeto → documentos → chunks → versões de artefato. |
| **Depende de / é consumido por** | Núcleo (schema/lease) / 7 (projetos de app), 9b (uso). |
| **Evidência de pronto** | `contract:sqlite:studios`, `contract:sqlite:studio-extensions`. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `studio_projects` | projeto de estúdio | `studiosRouter` |
| `studio_project_documents` | documentos do projeto | `studiosRouter` |
| `studio_project_chunks` | chunks para busca no projeto | pipeline do estúdio |
| `artifact_versions` | versões de artefato gerado | `artifactEngine` |

## Notas

- O binário do artefato fica no storage confinado; a tabela guarda metadado/versão.
- `studio_module_usage` é do 9b, não daqui.
