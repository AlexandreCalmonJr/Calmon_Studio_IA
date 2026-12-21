# Control Plane · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar o comportamento do control plane nos dois runtimes e o manifesto. |
| **Dono / arquivos** | `scripts/contract/axum-control-plane.mjs`, `scripts/contract/control-plane-manifest.ts`. |
| **Entradas/saídas** | `pass`/`fail` por rota; manifesto gerado. |
| **Depende de / é consumido por** | Runtimes do 4c. |
| **Evidência de pronto** | `contract:axum:control-plane` em `pass` por 72 h e manifesto sem diff. |
| **Status** | `migrando` · 2026-12-21 |

| Script | Cobre |
|---|---|
| `contract:axum:control-plane` | health, capabilities, commands, invoke, undo, approvals, live, context, proactivity |
| `gen:control-plane-manifest` | gera `control_plane_manifest.json` |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (se o domínio tiver escrita), `CALMON_INTERNAL_EVENT_TOKEN`.
