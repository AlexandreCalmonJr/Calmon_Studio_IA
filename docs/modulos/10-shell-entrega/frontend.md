# Shell & Entrega · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Frontend principal, design system e integração com Tauri. |
| **Dono / arquivos** | `frontend-server/`; `src/services/` e `src/shared/` ainda contêm bibliotecas compartilhadas em extração; `index.html` gerado pelo Vite do frontend principal. |
| **Entradas/saídas** | Shell da aplicação, navegação, design system e empacotamento web. |
| **Depende de / é consumido por** | Todas as APIs dos módulos / ninguém. |
| **Evidência de pronto** | `npm run build`; `npm run desktop:dev`; E2E web e contratos Axum. |
| **Status** | `principal e empacotado` · extração das bibliotecas de `src/` pendente · 2026-12-26 |

## Notas

- `frontend-server/` é a interface principal; a UI antiga não entra no build.
- Somente desktop: o shell mobile Capacitor foi removido; o app mobile real será um projeto separado.
- `src/services/api/*` concentra os clientes de API: candidato a migrar para junto de cada feature.
