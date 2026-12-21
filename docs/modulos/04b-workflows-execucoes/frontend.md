# Workflows & Execuções · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Editor visual de fluxo e visualização de execuções. |
| **Dono / arquivos** | `src/features/workflows/WorkflowCanvasView.tsx` (+ CSS module); `src/features/executions/{ExecutionsView,ExecutionDetailDrawer}.tsx`; `src/services/api/orchestration.ts`. |
| **Entradas/saídas** | Canvas de nós/arestas, execução manual, detalhe de run com passos e artefatos. |
| **Depende de / é consumido por** | API do 4b / consumido pelo 10 Shell. |
| **Evidência de pronto** | `npm run typecheck`; `npm run lint:a11y`. |
| **Status** | `estável` no legado; port para o frontend 4.0 pendente · 2026-12-21 |
