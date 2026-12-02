# Desktop Electron, Mobile Android, Docs, E2E e Scripts

## 1. `electron/` — Aplicativo Desktop (.exe / AppImage / DMG)
- `electron/main.mjs` — Processo principal Electron: garante instância única, gera segredos em `%APPDATA%/CalmonStudio/runtime-secrets.json`, aloca porta livre (preferência `3000`), inicia o servidor Express embarcado, aplica guardas de navegação (`isSafeExternalUrl`, `isInternalAppUrl`), gerencia janela principal + spotlight, System Tray e `autoUpdater`.
- `electron/preload.cjs` — Bridge segura via `contextBridge` sem habilitar `nodeIntegration`.

---

## 2. `android/` — Aplicativo Mobile Capacitor + JNI C++
- `capacitor.config.ts` (raiz) — Configuração do Capacitor 8 (`com.calmonstudio.mobile`).
- `android/app/src/main/AndroidManifest.xml` — Permissões, serviços e componentes Android.
- `android/app/src/main/cpp/calmon_llama_jni.cpp` + `CMakeLists.txt` — Ponte JNI C++ (`calmon_native_llm`) para inferência GGUF on-device.
- `android/app/src/main/java/com/calmonstudio/mobile/`:
  - `MainActivity.java` — Activity principal Capacitor.
  - `CalmonNativePlugin.java` — Plugin Capacitor expondo recursos nativos e inferência JNI ao frontend.
  - `CalmonBridgeService.java` — Serviço em background para manter conexão/notificações com o Cérebro.
  - `CalmonRemoteWidget.java` — Widget de tela inicial Android (`calmon_widget.xml` / `calmon_widget_info.xml`).

---

## 3. `docs/` — Site Estático e Guias
- `docs/index.html`, `docs/app.js`, `docs/styles.css`, `docs/.nojekyll` — Landing page estática (detecção de OS e busca da última release no GitHub).
- `docs/guias/arquitetura-api.md`, `docs/guias/guia-instalacao.md`, `docs/guias/release.md`, `docs/guias/seguranca-e-admin.md` — Guias operacionais e de release.
- `docs/documentacao/` — Documentação modular pasta por pasta e arquivo por arquivo.

---

## 4. `tests/e2e/` — Testes End-to-End (Playwright)
- `playwright.config.ts` (raiz) — Configuração do Playwright.
- `tests/e2e/smoke.spec.ts` — Smoke test da interface principal e health check.
- `tests/e2e/calmon-studio.spec.ts` — Fluxo completo de autenticação e navegação.
- `tests/e2e/assistant-companion.spec.ts` — Fluxo `/mobile-companion` e HUD em português.
- `tests/e2e/full-app.spec.ts` — Varredura E2E de todas as rotas da SPA.

---

## 5. Scripts Principais (`package.json`)

| Comando | O que executa |
| :--- | :--- |
| `npm run dev` / `npm start` | Sobe `server.ts` com `tsx` (API + Vite middleware + WebSocket `/ws` + Python sidecar). |
| `npm run sidecar:python` | Sobe o sidecar leve (`server.python_sidecar.main:app`) na porta `8001`. |
| `npm run sidecar:worker` | Sobe o worker completo (`services/python-worker`) na porta `8001`. |
| `npm run typecheck` / `npm run lint` | Verifica tipos TypeScript do frontend (`tsconfig.json`). |
| `npm run typecheck:server` | Verifica tipos TypeScript do backend (`tsconfig.server.json`). |
| `npm run build` | Compila TypeScript e gera bundle de produção do frontend em `dist/`. |
| `npm run build:server` | Gera bundle ESM do backend em `dist-server/server.mjs` via `esbuild`. |
| `npm run desktop:dev` / `desktop:win` / `desktop:linux` / `desktop:mac` | Compila frontend + backend e empacota/executa no Electron. |
| `npm test` | Executa toda a suíte unitária e de integração (`server/**` + `src/**` + `firestore.rules.test.ts` — 303 testes). |
| `npm run test:server` / `npm run test:services` | Executa isoladamente os testes do backend (`server/**`) ou do frontend (`src/services/**`). |
| `npm run test:e2e` | Executa a suíte E2E Playwright (`tests/e2e/`). |

