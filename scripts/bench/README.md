# Harness de baseline desktop (Electron → Tauri · Fase 1)

Mede a linha de base do app desktop durante a migração Electron → Tauri:
inicialização, repouso, navegação, latência de endpoints, RAG/embeddings,
SQLite e encerramento/reinício. O harness nunca altera código de produção e
nunca mata processos que não iniciou.

## Requisitos

- Node.js 22+ (o servidor usa `node:sqlite`; este ambiente roda Node 26).
- Windows para a árvore de processos via PowerShell/CIM (`Get-CimInstance
  Win32_Process`). Em outros SOs há fallback por `ps`, sem CPU por processo.
- `dist/` e `dist-server/` construídos para medir o mesmo bundle que o Electron
  executa (`npm run build` + `npm run build:server`). Se o bundle não existir, o
  harness cai para `node --import tsx server.ts`.
- Para D/E: uma chave de provedor de IA no ambiente (`NVIDIA_API_KEY`,
  `GEMINI_API_KEY`, `OPENAI_API_KEY`, ...), herdada só no processo sob teste.
  Sem chave, D/E ficam `requires-follow-up`.
- Para os cenários de UI: `electron` e `playwright` instalados em
  `node_modules` (o binário do Electron é obrigatório).
- Para o alvo Tauri: executável de dev em
  `src-tauri/target/debug/calmon-desktop.exe` (rode `npm run desktop:tauri:dev`
  ou `cargo build` em `src-tauri` uma vez), runtime WebView2 instalado e sessão
  interativa (o alvo abre a janela real). A porta 3000 precisa estar livre.

## Como rodar

```powershell
# Smoke test curto (1 execução, janelas encurtadas) - NÃO é baseline
node scripts/bench/desktop-baseline.mjs --quick

# Baseline completo (3 execuções por cenário; cenário B leva ~10 min por execução)
node scripts/bench/desktop-baseline.mjs --runs=3

# D/E no backend com um provedor do ambiente (a chave NUNCA vai para o relatório;
# o harness só a herda no processo sob teste)
$env:NVIDIA_API_KEY = '<sua-chave>'
node scripts/bench/desktop-baseline.mjs --target=server --scenarios=D,E --runs=1 --ai-iterations=3

# Mesmo D/E no app Electron/Tauri: medem o backend compartilhado via SSE, não a UI
node scripts/bench/desktop-baseline.mjs --target=electron --scenarios=D,E --runs=1
node scripts/bench/desktop-baseline.mjs --target=tauri --scenarios=D,E --runs=1

# Subconjunto
node scripts/bench/desktop-baseline.mjs --scenarios=A,B,F,G,H --runs=3

# Forçar servidor embarcado (sem shell Electron) ou Electron via Playwright
node scripts/bench/desktop-baseline.mjs --target=server --scenarios=A,F,G,H
node scripts/bench/desktop-baseline.mjs --target=electron --scenarios=A,C,H

# Shell Tauri 2 em modo dev (reutiliza um backend Node controlado pelo harness)
node scripts/bench/desktop-baseline.mjs --target=tauri --scenarios=A,B,F,G,H --runs=3

# Conferir o plano do alvo Tauri (não inicia nada, não abre janela)
node scripts/bench/desktop-baseline.mjs --target=tauri --dry-run

# Saída em outro diretório
node scripts/bench/desktop-baseline.mjs --out=bench-results/local
```

Os relatórios saem em `bench-results/desktop-baseline-<timestamp>.json` e `.md`
(diretório descartável: não faça commit dos artefatos brutos).

## Flags

| Flag | Padrão | Descrição |
| --- | --- | --- |
| `--scenarios=A,B,...` | `A,B,C,D,E,F,G,H` | Cenários a executar |
| `--runs=N` | `3` (quick: `1`) | Execuções independentes por cenário |
| `--iterations=N` | `25` (quick: `5`) | Iterações cronometradas por endpoint |
| `--ai-iterations=N` | `3` (quick: `1`) | Iterações de streaming SSE em D/E |
| `--ai-model=MODELO` | do provedor | Modelo opcional enviado em D/E |
| `--stream-timeout=MS` | `180000` (quick: `60000`) | Timeout total de cada stream SSE (o de inatividade é metade, até 60 s) |
| `--agent-role=ROLE` | `calmon_master` | Agente usado no cenário E |
| `--quick` | desligado | Smoke curto: 1 execução, janelas/iterações encurtadas |
| `--out=DIR` | `bench-results` | Diretório dos artefatos |
| `--target=auto\|server\|electron\|tauri` | `auto` | `auto` usa Electron se disponível, senão server; `tauri` precisa ser explícito |
| `--dry-run` | desligado | Mostra alvo efetivo, portas, entradas e cenários aplicáveis sem iniciar nada |
| `--keep-data` | desligado | Mantém diretórios temporários para depuração |
| `--verbose` | desligado | Log detalhado |
| `-h`, `--help` | — | Ajuda |

## Cenários

| ID | Cenário | O que mede | Estado |
| --- | --- | --- | --- |
| A | cold-start | ms até `/readyz` responder 200; RSS/CPU da árvore logo após pronto | implementado |
| B | idle | RSS e CPU em repouso nas janelas de 2 min e 10 min | implementado |
| C | navigation-10-modules | 10 rotas do SPA via Playwright Electron: ms até `domcontentloaded` + `#root` montado | requer Electron + Playwright |
| D | chat-streaming | `/api/v1/chat/stream` (SSE) no backend: TTFT, duração, tokens/s | implementado (requer chave de provedor no ambiente) |
| E | agent-execution | `/api/v1/agents/:role/stream` (SSE) no backend: TTFT, duração, tokens/s | implementado (requer chave de provedor no ambiente) |
| F | rag-embeddings | indexação de 20 documentos, busca e escrita de memória com embedding local | implementado |
| G | sqlite-operations | latência de endpoints que leem/escrevem SQLite (sessões, audit, runs, memórias, escrita de knowledge) | implementado |
| H | shutdown-restart | tempo de encerramento + tempo até a segunda instância responder `/readyz` | implementado |

D e E medem o **backend Express via SSE**, sem UI: D usa
`POST /api/v1/chat/stream` e E usa `POST /api/v1/agents/<role>/stream`
(padrão `calmon_master`) depois de abrir sessão local. Eles só rodam quando há
uma chave de provedor no ambiente do operador (`NVIDIA_API_KEY`,
`GEMINI_API_KEY`, `OPENAI_API_KEY`, ...); o harness herda essas variáveis apenas
no processo sob teste de D/E, nunca grava os valores em logs/relatórios e mantém
os demais cenários sem provedor para preservar o determinismo. Sem chave, ambos
ficam `requires-follow-up`. As métricas são TTFT (ms até o primeiro evento de
token SSE), duração total, eventos de token recebidos, tokens/s, p50/p95/p99 e
contagem de erros/não-2xx; o SSE é parseado com timeout total, timeout de
inatividade e cancelamento do fetch/reader.

No alvo Tauri (`--target=tauri`), A, B, F, G e H são medidos; C (navegação)
fica `requires-follow-up` porque não há driver de UI para WebView2 no harness.
D/E rodam contra o backend Node compartilhado via SSE quando há provedor no
ambiente (não medem a janela/WebView2). O shell roda em modo dev (build debug)
reutilizando o backend Node iniciado pelo harness via `CALMON_TAURI_DEV_URL`; a
janela real do WebView2 é aberta, sem automação de UI.

## Como o alvo Tauri funciona

1. O harness exige a porta **3000 livre** e aborta com mensagem clara se
   estiver ocupada: o `devUrl` do shell Tauri é fixo em
   `http://localhost:3000` (`src-tauri/tauri.conf.json`), então o backend sobe
   nela, como no `npm run desktop:tauri:dev`.
2. Sobe o backend Node na porta 3000 com `SQLITE_DATA_DIR` temporário,
   `CALMON_ENABLE_PYTHON_WORKER=0` e as mesmas sanitizações do alvo server.
3. Spawn de `src-tauri/target/debug/calmon-desktop.exe` com
   `CALMON_TAURI_DEV_URL` apontando para esse backend e
   `APPDATA`/`LOCALAPPDATA`/`WEBVIEW2_USER_DATA_FOLDER` redirecionados para o
   diretório temporário da execução.
4. Startup = tempo até `/readyz` responder e os processos `calmon-desktop.exe`
   + `msedgewebview2.exe` existirem na árvore. Não mede paint do DOM.
5. A árvore de processos agrega duas raízes (shell Tauri e backend Node),
   separando `tauri-shell`, `webview2`, `node` e demais componentes.
6. No encerramento, `WM_CLOSE` é postado direto no HWND das janelas do shell
   (`Tauri Window` primeiro, inclusive oculta: `EnumWindows` + `PostMessage`);
   se não houver HWND ou a raiz não sair no timeout, o harness força a árvore e
   verifica que nenhum PID observado sobreviveu.

O backend do alvo Tauri roda com `NODE_ENV=production` (mesmo bundle do alvo
server/Electron), não com o middleware Vite do `npm run dev`. Isso mantém a
medição determinística e comparável; o preço é que o frontend servido é o
`dist/` construído.

## O que é medido em cada execução

- **Ambiente**: SO/versão/build, CPU/núcleos, RAM total/livre, Node, versão do
  app (`package.json`), Electron/Playwright, commit/branch/estado do git, data.
- **Árvore de processos**: descendentes do(s) PID(s) raiz que o harness iniciou,
  com RSS (`WorkingSetSize`) e CPU (`UserModeTime + KernelModeTime`),
  agregados por componente (`electron`, `tauri-shell`, `webview2`, `node`,
  `python`, `postgres`, `other`).
- **Prontidão**: polling de `/readyz` a cada 100 ms até 200 (timeout de 120 s).
  No alvo Tauri o startup também espera o shell + WebView2 aparecerem.
- **Latência**: `/livez`, `/readyz` e um endpoint autenticado
  (`GET /api/v1/system/health/details`) após abrir sessão local em loopback
  (`POST /api/v1/auth/local`) e concluir a troca de senha inicial obrigatória
  (`POST /api/v1/auth/change-password`). Relata p50/p95/p99, n, mín, máx, IQR e
  MAD.
- **D/E (backend SSE)**: `POST /api/v1/chat/stream` e
  `POST /api/v1/agents/<role>/stream` com sessão local e provedor herdado do
  ambiente. Por iteração: status HTTP, ms até headers, TTFT (primeiro evento de
  token), duração total, eventos de token, tokens/s (total e só geração),
  conclusão (`done`/`final`), timeout/abort e erros. O relatório agrega
  p50/p95/p99 e contagens; nenhum texto gerado é gravado.

Cada execução sobe uma instância nova com porta livre e diretório de dados
temporário (`SQLITE_DATA_DIR` no alvo server; `CALMON_USER_DATA_DIR` +
`CALMON_E2E=1` no alvo Electron; `SQLITE_DATA_DIR` + `WEBVIEW2_USER_DATA_FOLDER`
+ `APPDATA`/`LOCALAPPDATA` no alvo Tauri). O sidecar Python é desativado
(`CALMON_ENABLE_PYTHON_WORKER=0`) e chaves de provedores/banco do ambiente são
removidas para não vazar dados reais nem alterar o resultado — a exceção são
D/E, que herdam as chaves de provedor apenas no processo sob teste (sem expor
valores no relatório).

## Como interpretar

- Compare **medianas entre execuções**, nunca um único número. Com N < 3 o
  harness avisa que o resultado não é conclusivo.
- **IQR/MAD** mostram a dispersão. Uma mediana baixa com IQR alto significa
  resultado instável - repita antes de concluir.
- O startup do alvo Electron inclui o custo do Playwright e do modo E2E
  (janela oculta, sem tray/updater). Compare sempre Electron com Electron, ou
  server com server.
- **Tauri x Electron**: compare A/B/F/G/H com cautela. O startup Tauri inclui o
  backend Node + shell Tauri + WebView2, e não o Playwright; o Electron inclui
  Playwright e o renderer. F/G/H (API, SQLite, shutdown) são os mais comparáveis;
  A é indicativo e B depende do número de processos WebView2. C não é medido no
  Tauri; D/E medem o backend compartilhado via SSE quando há provedor, então são
  comparáveis entre alvos (a variância vem do provedor, não do shell).
- RSS agregado soma páginas compartilhadas; use para comparação relativa.
- No Windows, o alvo server é encerrado via `TerminateProcess`; `shutdownMs`
  nesse alvo mede término forçado. Shutdown gracioso é medido no Electron
  (via `app.close()` do Playwright) e no Tauri (WM_CLOSE no HWND da janela,
  mesmo oculta); no Tauri `shutdownMs` mede só WM_CLOSE→saída do shell, e o
  término forçado é apenas fallback.
- "Cold start" não limpa cache do SO: a primeira execução após um build/scan
  de antivírus pode ser muito mais lenta que as seguintes.
- O benchmark SQLite direto (`npm run bench:sqlite`, em
  `scripts/bench/sqlite-read-bench.ts`) é complementar ao cenário G: ele mede o
  store local sem HTTP.

## Limitações conhecidas

- Somente a máquina atual; não há controle de plano de energia, GPU ou carga
  externa. Feche outros apps pesados antes de comparar execuções.
- Processos de vida curta podem escapar entre amostras do PowerShell (~1 s).
- Cenários de UI dependem de Electron + Playwright; sem o binário, ficam
  `requires-follow-up`.
- O alvo Tauri abre a janela real do WebView2 e exige sessão interativa; não é
  adequado a CI sem display. C não tem automação de UI no Tauri; D/E medem o
  backend via SSE, não a janela.
- No alvo Tauri, a porta 3000 precisa estar livre: o `devUrl` do shell é fixo
  nela (`src-tauri/tauri.conf.json`), então o harness não reaproveita um
  servidor de dev/app já em execução.
- Não há injeção de falhas, limite de memória ou medição de GPU.
- D/E dependem do provedor externo: latência e tokens variam com rede/carga do
  provedor. "Tokens" são eventos de token SSE (não a contagem do tokenizador) e
  p95/p99 com 3 iterações são apenas indicativos.
- O relatório quick serve para validar o harness, não para tomar decisão de
  migração.
