# Baseline desktop Electron → Tauri (Fase 1)

Documento de método do harness `scripts/bench/desktop-baseline.mjs`. A fonte de
verdade operacional (flags, cenários, limitações) está em
[`scripts/bench/README.md`](../../scripts/bench/README.md); este doc registra o
porquê e como usar a linha de base na decisão de migração.

## Contexto

A migração Electron → Tauri precisa provar que o novo shell não piora
inicialização, memória em repouso, navegação, latência do servidor embarcado e
encerramento. A linha de base é medida **do código atual**, não de números em
documentação antiga: o harness sobe o próprio app e coleta tudo em tempo de
execução.

O servidor embarcado continua sendo Node/Express nas duas fases. O que muda é o
shell (Electron vs Tauri) e o runtime do processo principal. Por isso o harness
separa:

- **alvo Electron** (`--target=electron`): app completo via Playwright Electron,
  modo E2E (`CALMON_E2E=1`, janela oculta, sem tray/updater), dados em diretório
  temporário. É a linha de base principal.
- **alvo server** (`--target=server`): apenas `dist-server/server.mjs` com
  `SQLITE_DATA_DIR` temporário. Serve como fallback quando o binário do Electron
  não está disponível e para isolar o custo do servidor do custo do shell.
- **alvo Tauri** (`--target=tauri`): shell Tauri 2 de dev
  (`src-tauri/target/debug/calmon-desktop.exe`) reutilizando um backend Node
  controlado pelo harness via `CALMON_TAURI_DEV_URL`, com `SQLITE_DATA_DIR`,
  `WEBVIEW2_USER_DATA_FOLDER` e `APPDATA`/`LOCALAPPDATA` temporários. O backend
  sobe na porta 3000 (o `devUrl` do shell é fixo nela), então a porta precisa
  estar livre. Mede startup até `/readyz` + shell/WebView2, repouso, RAG, SQLite
  e reinício; C fica `requires-follow-up` (sem driver de UI WebView2) e D/E
  medem o backend via SSE quando há provedor. Exige sessão interativa.

`--target=auto` (padrão) usa Electron quando o binário existe e cai para server
caso contrário, registrando o motivo no relatório. O alvo Tauri é sempre
explícito (`--target=tauri`) e `--dry-run` mostra o plano sem abrir janela.

## Método

1. Cada cenário roda em **instâncias novas**, uma por execução, com porta livre e
   diretório de dados descartável.
2. O padrão é **3 execuções por cenário**; o relatório agrega mediana, mínimo,
   máximo, IQR e MAD. Uma execução isolada nunca é tratada como conclusão.
3. A prontidão é o tempo até `GET /readyz` responder 200 (o servidor só fica
   pronto depois de abrir SQLite e hidratar o estado).
4. A latência mede `/livez`, `/readyz` e um endpoint autenticado após sessão
   local em loopback + troca de senha inicial. Cada endpoint tem warmup e
   iterações cronometradas; falhas HTTP não entram no percentil.
5. D/E medem o backend Express via SSE (`POST /api/v1/chat/stream` e
   `POST /api/v1/agents/<role>/stream`) quando há chave de provedor no ambiente:
   TTFT até o primeiro evento de token, duração total, eventos de token, tokens/s
   e erros/não-2xx, com timeout e cancelamento do fetch. Os valores das chaves
   nunca entram no relatório e só D/E as herdam no processo sob teste.
6. A árvore de processos é limitada aos descendentes do PID raiz iniciado pelo
   harness. Nada fora dela é lido para agregação nem encerrado. No alvo Tauri há
   duas raízes (shell e backend Node), agregadas por componente
   (`tauri-shell`, `webview2`, `node`, ...).
7. O relatório grava ambiente, configuração, amostras brutas e resumo em JSON,
   além de um Markdown legível.
8. No alvo Tauri (Windows), o encerramento do cenário H posta `WM_CLOSE`
   (0x0010) diretamente no HWND das janelas top-level do processo raiz do shell,
   incluindo janelas ocultas (`EnumWindows` + `GetWindowThreadProcessId` +
   `PostMessage`, via PowerShell/Add-Type, sem dependência npm). `shutdownMs` é
   o tempo do post até a saída do processo raiz, medido por `Stopwatch` no
   próprio PowerShell (sem o custo de subir o PowerShell). Se o HWND não for
   encontrado ou a raiz não sair no timeout, o harness cai no `taskkill /T`,
   força a árvore como fallback e registra o aviso no relatório. O backend Node e
   a limpeza do diretório ficam fora dessa métrica (o total do stop aparece em
   `shutdown.ms`).

## Cenários e decisão

| ID | Cenário | Uso na decisão |
| --- | --- | --- |
| A | cold-start | Orçamento de tempo até prontidão; comparar mediana Electron vs Tauri |
| B | idle | Vazamento/consumo em repouso; comparar RSS e CPU a 2 e 10 min |
| C | navegação de 10 módulos | Percepção de UI; p95 por módulo |
| D | chat streaming | Backend SSE com provedor do ambiente; TTFT/duração/tokens/s (não é paint da UI) |
| E | execução de agente | Backend SSE (`/agents/:role/stream`) com provedor do ambiente; TTFT/duração/tokens/s |
| F | RAG/embeddings | Indexação, busca e escrita com embedding local |
| G | SQLite via API | Latência de leitura/escrita no store real |
| H | encerramento/reinício | Tempo de close e de nova prontidão |

Critérios sugeridos para a Fase 1 (a definir com o time antes de comparar):

- A e H: Tauri não pode ficar acima do p95 do Electron.
- B: RSS em repouso não pode crescer mais que o baseline em 10 min.
- C: p95 de navegação dentro do orçamento percebido (ex.: 1 s por módulo).
- F/G: comparar p95 do servidor embarcado entre shells; o servidor deve ser o
  mesmo, então diferenças grandes indicam regressão de integração.

## O que é comparável entre Electron e Tauri

- **Comparável com cautela**: F (RAG/embeddings) e G (SQLite via API) medem o
  mesmo backend Node; H (encerramento/reinício) mede o custo do shell e do
  backend.
- **Indicativo**: A (startup). O Electron inclui Playwright + renderer em modo
  E2E oculto; o Tauri inclui backend Node + shell Tauri + WebView2 visível, e o
  marco é `/readyz` + processos do shell, não paint do DOM.
- **Parcialmente comparável**: B (repouso), pois o número de processos WebView2
  difere do Chromium do Electron; compare tendência de RSS/CPU, não valor
  absoluto.
- **Não comparável**: C não é medido no Tauri (sem driver de UI WebView2). Use o
  alvo Electron para C.
- **D/E (backend SSE)**: comparáveis entre server/Electron/Tauri porque medem o
  mesmo backend Express, não a UI; a variância vem do provedor externo, não do
  shell.

## Estado atual

No ambiente de desenvolvimento atual (Windows 11, Electron 45, Playwright),
`node scripts/bench/desktop-baseline.mjs --quick` executa o alvo Electron com
sucesso e produz o relatório em `bench-results/`. O modo quick usa 1 execução e
janelas encurtadas: serve para smoke test, **não** é baseline. D e E estão
implementados no nível do backend SSE: sem chave de provedor no ambiente eles
permanecem `requires-follow-up`; com chave (ex.: `NVIDIA_API_KEY`) medem
TTFT/duração/tokens/s do chat e do agente sem UI.

O alvo Tauri foi implementado (`--target=tauri`, com `--dry-run` validado sem
abrir janela) e mede A/B/F/G/H; C fica `requires-follow-up` e D/E medem o backend
compartilhado via SSE quando há provedor. A execução completa do baseline Tauri
ainda não foi feita: exige sessão interativa, porta 3000 livre e o exe de dev
atualizado.

## Follow-ups

- Rodar D/E com um provedor real (chave no ambiente) e registrar a análise; se
  for preciso determinismo forte, avaliar um mock oficial de SSE.
- Adotar um driver de UI para WebView2 (ex.: tauri-driver/WebDriver) para medir C
  no alvo Tauri.
- Executar `--runs=3` completo em máquina de referência e versionar a análise
  (não os artefatos brutos) para a comparação com Tauri.
- Definir orçamentos numéricos de A/B/C/H antes de iniciar a Fase 2.
- Repetir o smoke em CI apenas se houver display/Electron disponível; caso
  contrário, limitar CI ao alvo server e à validação de sintaxe.
