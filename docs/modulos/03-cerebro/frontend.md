# Cérebro · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Telas e clientes de memória, conhecimento, notebooks e servidor do cérebro. |
| **Dono / arquivos** | `src/features/brain/` (8 painéis: memória, MCP, infra, python/lanes, dual mode, updates, files/API); `src/features/knowledge/` (vault, mapa mental, busca, documentos, federação de assistentes); `src/features/notebooks/NotebookWorkspaceView`; `src/services/brain/{secondBrain,brainArchitectureEngine}.ts`; `src/services/api/{brain,knowledge,notebooks,brainServer}.ts`. |
| **Entradas/saídas** | Painéis de administração do cérebro, busca e ingestão de documentos, workspace de notebooks e visualização do mapa de conhecimento. |
| **Depende de / é consumido por** | API do Cérebro / consumido pelo 10 Shell. |
| **Evidência de pronto** | `src/services/brain/*.test.ts`, `src/services/api/brainRealtime.test.ts`, `npm run typecheck`, `npm run lint:a11y`. |
| **Status** | `estável` no legado; port para o frontend 4.0 pendente · 2026-12-21 |

## Notas

- Nenhuma regra de indexação ou busca é reimplementada no cliente: a tela só chama a API do Cérebro.
- O mapa de conhecimento é visualização; a fonte é o índice do servidor.
