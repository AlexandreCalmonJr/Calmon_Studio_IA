# Fase 2 — Shell Tauri 2 + Wry (plano de execução)

**Pré-requisito:** Fase 1 (baseline Electron) concluída e revisada.
**Regra:** o Electron permanece funcional e é o desktop oficial até a Fase 9 aprovar.
**Não usar Tauri 3 alpha.** Tauri 2 estável + Wry padrão (WebView2 no Windows, WebKitGTK 4.1 no Linux).

## 0. Progresso (2026-12-15)

- Toolchain Rust 1.100.1 instalado; MSVC Build Tools e WebView2 159 presentes.
- Scaffold `src-tauri/` criado, `cargo check` verde e `tauri dev` abrindo a UI React no WebView nativo.
- Watcher do Vite corrigido para ignorar `src-tauri/target` (EBUSY no Windows).
- Concluídos: runtime do sidecar Node (Rust), ponte desktop tipada (TS), tray, Spotlight, atalho global, notificações, capabilities por janela, comandos nativos com PathGuard/IpcGuard e empacotamento do sidecar (`externalBin`/`asarUnpack`).
- Updater (scaffolding, 2026-12-16): `tauri-plugin-updater` registrado, `createUpdaterArtifacts`, comando `check_for_updates` com consentimento, item no tray condicional, capability mínima (`updater:allow-check`) e testes puros de versão/manifest. Fica **desligado** enquanto `plugins.updater.pubkey` estiver vazia; assinatura real, endpoint e teste ponta a ponta seguem pendentes (ver `UPDATER_TAURI.md`).
- Pendências reais: validação visual manual (tray/Spotlight), assinatura/teste real do updater (Fase 8), driver de UI WebView2 e re-medição de RAM/startup após as Fases 3–5.

## 1. Objetivo

Criar uma **segunda implementação desktop** capaz de executar a interface React existente, com o backend Express atual como sidecar Node, sem remover o Electron.

## 2. Pré-requisitos de ambiente (verificados em 2026-12-14)

| Requisito | Estado atual |
|---|---|
| Rust stable (rustup) | **Ausente** (`cargo`/`rustc` não encontrados) |
| MSVC C++ + Windows SDK | Não verificado |
| WebView2 Evergreen | Presente por padrão em Win10/11 |
| Node 22+ | v26.15.0 presente |
| Linux (Ubuntu) | webkit2gtk-4.1, libsoup-3.0, build-essential, etc. — instalar quando formos buildar lá |

A instalação do toolchain Rust só deve ocorrer **após** a baseline terminar (evitar carga de CPU durante medições).

## 3. Estrutura `src-tauri/`

```
src-tauri/
├─ Cargo.toml
├─ tauri.conf.json
├─ build.rs
├─ capabilities/
│  ├─ main.json          # janela principal
│  └─ spotlight.json     # janela spotlight (permissões mínimas)
├─ icons/
└─ src/
   ├─ main.rs            # entrada fina
   ├─ lib.rs             # builder Tauri + registro de comandos
   ├─ state.rs           # AppState (ports, child handle, readiness)
   ├─ commands/
   │  ├─ mod.rs
   │  ├─ window.rs       # show/hide/spotlight
   │  ├─ system.rs       # tray, notificações, atalho
   │  └─ files.rs        # abrir/revelar arquivos validados
   ├─ runtime/
   │  ├─ mod.rs
   │  ├─ sidecar.rs      # ciclo de vida do Node
   │  ├─ ports.rs        # porta livre (127.0.0.1)
   │  └─ health.rs       # readiness /readyz + timeout
   ├─ security/
   │  ├─ mod.rs
   │  ├─ path_guard.rs   # confinamento de caminhos
   │  └─ ipc_guard.rs    # validação de argumentos por comando
   └─ platform/
      ├─ mod.rs
      ├─ windows.rs
      └─ linux.rs
```

Módulos pequenos; nenhum comando genérico de shell exposto ao frontend.

## 4. Sidecar Node

Decisão a registrar em ADR antes de codar:

| Opção | Prós | Contras |
|---|---|---|
| A. `node.exe` empacotado como `externalBin` | Simples, fiel ao runtime atual | +~80 MB |
| B. Single executable (SEA / `bun build --compile`) | Menor, sem dependência de Node | Toolchain extra, menos testado |

Requisitos (independentes da opção):

1. Porta: sempre `127.0.0.1` e **porta livre** (nunca fixa sem checagem).
2. Readiness: `GET /readyz` com timeout de 30 s e backoff de reinício (1/5/15/60 s).
3. Instância única: lock/porta + `tauri-plugin-single-instance`.
4. Env injetado pelo Rust: `PORT`, `HOST=127.0.0.1`, `SQLITE_DATA_DIR`, `JWT_SECRET`, `KEYVAULT_MASTER_KEY` (gerados no Rust, nunca logados), `CALMON_APP_ROOT`.
5. Encerramento gracioso: sinal → aguardar checkpoint WAL/close (hard-stop 10 s) → kill se necessário.
6. Logs: stdout/stderr do sidecar para arquivo rotativo em `app_data_dir/logs`.
7. Frontend descobre o endereço por comando tipado `get_backend_endpoint` (sem porta hardcoded).
8. CSP/CORS com allowlist da origem efetiva:
   - Linux: `tauri://localhost`
   - Windows: `http://tauri.localhost`
   - + a porta local do backend.

### 4.1 Empacotamento do sidecar Node (implementado)

- `npm run build:server:standalone` gera `dist-server/server.standalone.mjs` com bundle completo (esbuild, `--packages=external` **não** é usado). Único external: `vite`, importado dinamicamente apenas no ramo dev (`NODE_ENV !== 'production'`), nunca no sidecar de produção.
- `npm run desktop:tauri:prepare-sidecar` copia o `node` atual para `src-tauri/binaries/calmon-node-<target-triple>[.exe]` e o standalone para `src-tauri/resources/server.mjs` (idempotente, sem downloads).
- No pacote: `externalBin` instala `calmon-node` ao lado do executável; `resources` instala `server.mjs` em `resource_dir()`. `sidecar.rs` procura o Node primeiro ao lado do executável e depois em `resource_dir`, e o script apenas em `resource_dir`.
- `src-tauri/binaries/` e `src-tauri/resources/` são artefatos gerados e ficam no `.gitignore`.

## 5. Capabilities (mínimo privilégio)

- `core:default` + `core:window:default`.
- Plugins permitidos: `notification`, `global-shortcut`, `updater`, `dialog`, `single-instance`, `opener` (por último).
- **Sem** `shell:allow-execute` genérico no frontend. O spawn do sidecar ocorre no Rust.
- Comandos custom permitidos explicitamente em `main.json`; `spotlight.json` só com janela/show/hide.
- Updater só na Fase 8, com assinatura.

## 6. Integração React

- Mantém `src/`, `src/features/`, `src/components/`, `src/shared/`, `src/services/`, estilos e rotas.
- Nova ponte tipada: `src/services/desktop/desktopBridge.ts`
  - interface comum (`DesktopBridge`);
  - adaptador Electron (`window.calmonDesktop`);
  - adaptador Tauri (`invoke`);
  - seleção em runtime por `__TAURI_INTERNALS__` (sem espalhar `invoke` pelos componentes).
- `vite.config.ts`: `clearScreen: false`, `server.strictPort`, `envPrefix`, sem quebrar o modo Electron.
- Scripts (mantendo os antigos):
  - `desktop:electron` (alias do atual)
  - `desktop:tauri:dev`
  - `desktop:tauri:build`

## 7. Paridade mínima da Fase 2

| Funcionalidade | Fase 2 |
|---|---|
| Janela principal + título custom | Sim |
| Janela Spotlight (always-on-top, hide-on-blur) | Sim |
| Tray com menu e duplo clique | Sim |
| Instância única | Sim |
| Notificação nativa | Sim |
| Atalho global | Sim |
| Esconder na bandeja / sair explícito | Sim |
| IPC dos 10 comandos do preload | Sim (tipados, com validação) |
| Abrir URL externa / bloquear navegação | Sim |
| Servidor Express como sidecar | Sim |
| Auto-update | Placeholder (Fase 8) |
| Comandos Windows extras (volume, UAC, winget) | Fase 3 |

## 8. Testes e critérios de aceite

- `cargo check`, `cargo test`, `cargo clippy -- -D warnings`.
- `npm run typecheck` e testes existentes continuam verdes.
- App Tauri abre, UI carrega, backend responde `/readyz`.
- REST + WebSocket + SSE funcionam pela origem Tauri.
- Conflito de porta: escolhe outra e informa ao frontend.
- Duas instâncias: a segunda foca a primeira e sai.
- Shutdown: checkpoint + close do SQLite; **nenhum processo órfão** (verificar árvore).
- Tray, atalho e notificação validados manualmente (documentar evidência).
- Comparação inicial com Electron usando o harness da Fase 1 (não conclusiva isolada).

## 9. Riscos

| Risco | Mitigação |
|---|---|
| Divergência WebView2 × WebKitGTK | E2E visual nos dois SOs antes de aprovar |
| Sidecar não encontrado no pacote | `externalBin`/`resources` + teste de pacote real |
| Token divergente Node↔Python | Rust injeta env único; supervisor Node é o dono |
| Porta ocupada | Sempre porta livre + readiness |
| Atualização insegura | Só Fase 8, com assinatura |
| Caminhos dentro do bundle | Dados sempre em `app_data_dir` gravável |

## 10. Ordem de tarefas

1. Toolchain Rust + scaffold `cargo tauri init` (após autorização).
2. Janela principal + devUrl em modo dev.
3. Sidecar Node com porta livre, readiness e logs.
4. Shutdown gracioso e instância única.
5. Ponte TS tipada + adaptadores Electron/Tauri.
6. Tray, atalho, notificações, Spotlight.
7. Testes automatizados + documentação.
8. Execução comparativa no harness da Fase 1.

## 11. Porta de aprovação da Fase 2

Só avança para a Fase 3 quando: paridade da tabela do item 7 comprovada, nenhum processo órfão, testes verdes e Electron intacto.
