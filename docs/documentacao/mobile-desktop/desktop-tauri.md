# Desktop Tauri, companion e E2E

## Shell desktop

O único shell desktop do produto é o Tauri 2 (`src-tauri/`). A janela carrega `frontend-server/`; o backend Rust/Axum atende na porta pública e o Express roda internamente como fallback para domínios ainda não migrados.

- `src-tauri/tauri.conf.json` define a janela, o diretório `dist/` e os sidecars `calmon-node` e `calmon-api`.
- `src-tauri/src/runtime/sidecar.rs` supervisiona Node e Axum. O frontdoor Rust é padrão; `CALMON_AXUM_FRONTDOOR=0` seleciona o modo de compatibilidade Node.
- `npm run desktop:dev` abre o app Tauri em desenvolvimento.
- `npm run desktop:win`, `desktop:linux` e `desktop:mac` geram NSIS/MSI, AppImage/DEB e DMG.

## Mobile companion

O app mobile será um projeto separado. Este repositório mantém as APIs de companion e pareamento no backend, sem shell Android/Capacitor.

## E2E

`npm run test:e2e` executa Playwright no frontend web com backend de teste. O harness não automatiza a janela nativa Tauri; a validação do shell usa o runtime Tauri e os contratos HTTP/Axum.
