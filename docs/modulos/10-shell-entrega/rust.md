# Shell & Entrega · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Shell desktop Tauri 2 (`src-tauri/`). |
| **Dono / arquivos** | `src-tauri/` (config, comandos nativos, updater); scripts em `scripts/desktop/`. |
| **Entradas/saídas** | Janela nativa, comando do shell, atualização; serve o frontend buildado. |
| **Depende de / é consumido por** | 1–9 pelas APIs públicas / ninguém. |
| **Evidência de pronto** | `npm run desktop:tauri:build`; E2E do shell. |
| **Status** | `migrando` · Electron é o oficial; Tauri é alvo 4.0 · 2026-12-21 |

## Notas

- O Tauri não reimplementa regra: é a janela e a ponte para o backend local.
- O updater é documentado em `docs/referencia/UPDATER_TAURI.md`.
