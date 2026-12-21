# Observabilidade & Uso · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Telas de uso, logs, monitoramento e relatório executivo. |
| **Dono / arquivos** | `src/features/{usage,logs,monitoring,executive}/`; `src/services/system/`; `src/services/api/{system,opsCenter}.ts`. |
| **Entradas/saídas** | Gráficos de uso, visualizador de logs, painel de monitoramento e relatório executivo. |
| **Depende de / é consumido por** | API do 9b / consumido pelo 10 Shell. |
| **Evidência de pronto** | `src/services/system/logExportEngine.test.ts`; `npm run typecheck`; `npm run lint:a11y`. |
| **Status** | `estável` no legado; port para o frontend 4.0 pendente · 2026-12-21 |
