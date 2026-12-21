# Estúdios · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express dos estúdios criativos e de mídia. |
| **Dono / arquivos** | `server/routes/{studiosRouter,studioExtensionsRouter,mediaRouter,presentationsRouter,brandKitsRouter}.ts`; `server/studios/{artifactEngine,appBuilderServer,androidAppServer,githubImporterServer,spreadsheetServer}.ts`; `server/media/{mediaEngine,musicResolver,musicPreview}.ts`. |
| **Entradas/saídas** | Projetos e documentos de estúdio, geração de mídia, apresentações, brand kits, extensões, exportação de artefato. |
| **Depende de / é consumido por** | 1, 3, 5 / 8 (entrega), 10 (UI). |
| **Evidência de pronto** | `npm run test:server`; `contract:axum:studios`; `contract:axum:media`; `contract:axum:studio-extensions`. |
| **Status** | `migrando` · estúdios com escrita Rust sob flag · 2026-12-21 |

## Notas

- `githubImporterServer` e `androidAppServer` moram nos estúdios, mas servem ao 7 (Dev & Workspace): fronteira a revisar.
- A geração de binário depende de `exceljs`, `jspdf`, `pptxgenjs` e `jszip` no Node; no Rust ainda não há equivalente completo (grupo de binários do ADR-017).
