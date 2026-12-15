# Harness de baseline desktop (Electron → Tauri · Fase 1)

Mede a linha de base do app desktop antes da migração para Tauri: inicialização,
repouso, navegação, latência de endpoints, RAG/embeddings, SQLite e
encerramento/reinício. O harness nunca altera código de produção e nunca mata
processos que não iniciou.

## Requisitos

- Node.js 22+ (o servidor usa `node:sqlite`; este ambiente roda Node 26).
- Windows para a árvore de processos via PowerShell/CIM (`Get-CimInstance
  Win32_Process`). Em outros SOs há fallback por `ps`, sem CPU por processo.
- `dist/` e `dist-server/` construídos para medir o mesmo bundle que o Electron
  executa (`npm run build` + `npm run build:server`). Se o bundle não existir, o
  harness cai para `node --import tsx server.ts`.
- Para os cenários de UI: `electron` e `playwright` instalados em
  `node_modules` (o binário do Electron é obrigatório).

## Como rodar

```powershell
# Smoke test curto (1 execução, janelas encurtadas) - NÃO é baseline
node scripts/bench/desktop-baseline.mjs --quick

# Baseline completo (3 execuções por cenário; cenário B leva ~10 min por execução)
node scripts/bench/desktop-baseline.mjs --runs=3

# Subconjunto
node scripts/bench/desktop-baseline.mjs --scenarios=A,B,F,G,H --runs=3

# Forçar servidor embarcado (sem shell Electron) ou Electron via Playwright
node scripts/bench/desktop-baseline.mjs --target=server --scenarios=A,F,G,H
node scripts/bench/desktop-baseline.mjs --target=electron --scenarios=A,C,H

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
| `--quick` | desligado | Smoke curto: 1 execução, janelas/iterações encurtadas |
| `--out=DIR` | `bench-results` | Diretório dos artefatos |
| `--target=auto\|server\|electron` | `auto` | `auto` usa Electron se disponível, senão server |
| `--keep-data` | desligado | Mantém diretórios temporários para depuração |
| `--verbose` | desligado | Log detalhado |
| `-h`, `--help` | — | Ajuda |

## Cenários

| ID | Cenário | O que mede | Estado |
| --- | --- | --- | --- |
| A | cold-start | ms até `/readyz` responder 200; RSS/CPU da árvore logo após pronto | implementado |
| B | idle | RSS e CPU em repouso nas janelas de 2 min e 10 min | implementado |
| C | navigation-10-modules | 10 rotas do SPA via Playwright Electron: ms até `domcontentloaded` + `#root` montado | requer Electron + Playwright |
| D | chat-streaming | `/api/v1/chat/stream` (SSE) de ponta a ponta | requires-follow-up |
| E | agent-execution | `/api/v1/agents/:role/task` | requires-follow-up |
| F | rag-embeddings | indexação de 20 documentos, busca e escrita de memória com embedding local | implementado |
| G | sqlite-operations | latência de endpoints que leem/escrevem SQLite (sessões, audit, runs, memórias, escrita de knowledge) | implementado |
| H | shutdown-restart | tempo de encerramento + tempo até a segunda instância responder `/readyz` | implementado |

D e E exigem um provedor de inferência (Ollama/Gemini) e um modelo
configurado. O harness não configura provedores para manter a medição
determinística, então esses cenários são marcados explicitamente como
`requires-follow-up` no relatório em vez de produzir números sem sentido.

## O que é medido em cada execução

- **Ambiente**: SO/versão/build, CPU/núcleos, RAM total/livre, Node, versão do
  app (`package.json`), Electron/Playwright, commit/branch/estado do git, data.
- **Árvore de processos**: descendentes do PID raiz que o harness iniciou,
  com RSS (`WorkingSetSize`) e CPU (`UserModeTime + KernelModeTime`),
  agregados por componente (`electron`, `node`, `python`, `postgres`, `other`).
- **Prontidão**: polling de `/readyz` a cada 100 ms até 200 (timeout de 120 s).
- **Latência**: `/livez`, `/readyz` e um endpoint autenticado
  (`GET /api/v1/system/health/details`) após abrir sessão local em loopback
  (`POST /api/v1/auth/local`) e concluir a troca de senha inicial obrigatória
  (`POST /api/v1/auth/change-password`). Relata p50/p95/p99, n, mín, máx, IQR e
  MAD.

Cada execução sobe uma instância nova com porta livre e diretório de dados
temporário (`SQLITE_DATA_DIR` no alvo server; `CALMON_USER_DATA_DIR` +
`CALMON_E2E=1` no alvo Electron). O sidecar Python é desativado
(`CALMON_ENABLE_PYTHON_WORKER=0`) e chaves de provedores/banco do ambiente são
removidas para não vazar dados reais nem alterar o resultado.

## Como interpretar

- Compare **medianas entre execuções**, nunca um único número. Com N < 3 o
  harness avisa que o resultado não é conclusivo.
- **IQR/MAD** mostram a dispersão. Uma mediana baixa com IQR alto significa
  resultado instável - repita antes de concluir.
- O startup do alvo Electron inclui o custo do Playwright e do modo E2E
  (janela oculta, sem tray/updater). Compare sempre Electron com Electron, ou
  server com server.
- RSS agregado soma páginas compartilhadas; use para comparação relativa.
- No Windows, o alvo server é encerrado via `TerminateProcess`; `shutdownMs`
  nesse alvo mede término forçado. Shutdown gracioso só é medido no Electron
  (via `app.close()` do Playwright).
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
- Não há injeção de falhas, limite de memória ou medição de GPU.
- O relatório quick serve para validar o harness, não para tomar decisão de
  migração.
