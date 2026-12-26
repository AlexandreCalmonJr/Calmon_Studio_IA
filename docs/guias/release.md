# Release — Calmon Studio Desktop Tauri

Os instaladores desktop são produzidos pelo Tauri. O backend público é Axum; o Express permanece como fallback interno para domínios ainda pendentes.

## Pré-requisitos

- Node.js 22, Rust stable e toolchains do sistema exigidas pelo Tauri.
- `npm ci` e `npm ci --prefix frontend-server`.
- Versão alinhada entre `package.json`, `src-tauri/Cargo.toml` e `src-tauri/tauri.conf.json`.

## Gerar instaladores

Execute no sistema operacional de destino:

```bash
npm run desktop:win   # NSIS + MSI
npm run desktop:linux # AppImage + DEB
npm run desktop:mac   # DMG
```

Os comandos compilam o frontend, o sidecar Node, a API Axum e preparam os artefatos que o bundle Tauri precisa. Linux e macOS usam o Python do sistema; o runtime Python standalone empacotado está preparado para Windows.

## Publicar no GitHub Releases

O workflow `.github/workflows/build-desktop.yml` cria os bundles Tauri e os publica quando a tag `v*` é enviada. O updater assinado está desativado até configurar a chave pública e os segredos de assinatura; os instaladores podem ser publicados sem esses segredos.

## Rollback

1. Remova ou marque como indisponível a release problemática.
2. Publique uma versão superior com a correção.
3. Nunca reutilize uma versão já publicada.
