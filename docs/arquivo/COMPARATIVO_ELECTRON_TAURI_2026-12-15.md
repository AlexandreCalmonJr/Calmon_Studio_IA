# Comparativo Electron × Tauri 2 — 2026-12-15

**Método:** mesmo harness (`scripts/bench/desktop-baseline.mjs`), 3 execuções por cenário, janela oculta em ambos, dados temporários, Windows 11 · i5-8265U · 32 GB.
Artefatos brutos: `bench-results/` (não versionados).

| Métrica | Electron 45.5 | Tauri 2.13 + WebView2 | Meta | Veredito |
|---|---|---|---|---|
| Startup até `/readyz` | **2082 ms** | **3235 ms** (IQR 57) | ≥10% melhor | ❌ pior ~55% |
| RAM total no start (RSS) | **445 MB** | **~589 MB** (577–599) | ≥15% menor | ❌ pior ~32% |
| CPU ociosa 2 min | 3,31% | **0,64%** | ~0 | ✅ |
| CPU ociosa 10 min | 2,93% | **0,26%** | ~0 | ✅ |
| `/readyz` p95 | 1,23 ms | 1,01 ms | sem regressão | ✅ |
| Endpoint autenticado p95 | 1,86 ms | 1,41 ms | sem regressão | ✅ |
| RAG retrieval p95 | 8,35 ms | 1,97 ms | sem regressão | ✅ |
| SQLite agregado p95 | 4,67 ms | ~1,0–2,3 ms | sem regressão | ✅ |
| Shutdown | 131 ms | **150 ms** (IQR 5) | sem regressão | ✅ (~igual) |
| Reinício até pronto | 1931 ms | 3448 ms | — | ⚠️ pior |
| Navegação UI / chat / agente | C medido; D/E sem provedor | requires-follow-up | paridade | ⏳ pendente |

## Composição dos processos

- **Electron:** 5 processos, 445 MB (main 140 · renderer 171 · GPU 59 · utility 67 · crashpad 8).
- **Tauri:** 10 processos, ~589 MB (shell 32 · WebView2 ~424 · Node sidecar ~131 · apoio ~17).

A diferença de RAM vem de o Tauri manter **WebView2 + um backend Node separado**, enquanto o Electron integra Chromium e Node num único runtime.

## Veredito contra as portas de aprovação

- **CPU ociosa: aprovado** (ganho real e grande, após pausar render oculto e remover repintura de `box-shadow`).
- **Startup: reprovado** (Tauri mais lento).
- **RAM: reprovado** (Tauri maior).
- **Latência/shutdown: aprovados**.
- **Paridade funcional: incompleta** (UI C não automatizável no WebView2; D/E dependem de provedor).

**Conclusão:** a premissa "Tauri consome menos" **não se confirmou** nesta aplicação em modo dev. Não há base para remover o Electron. Antes de qualquer decisão, medir o build **release/empacotado** do Tauri (sem overhead de debug) e investigar a RAM do WebView2 e do sidecar Node. O ganho de CPU ociosa é legítimo e pode ser portado também para o Electron.

## Release (build otimizado, `CALMON_BENCH_TAURI_PROFILE=release`)

3 execuções, mesmo método:

| Métrica | Electron | Tauri release | Meta | Veredito |
|---|---|---|---|---|
| Startup até `/readyz` | **2082 ms** | **4017 ms** (IQR 98) | ≥10% melhor | ❌ pior ~93% |
| RAM total no start | **445 MB** | **~581 MB** (580–583) | ≥15% menor | ❌ pior ~31% |
| CPU ociosa 2 min | 3,31% | **0,59%** | ~0 | ✅ |
| CPU ociosa 10 min | 2,93% | **0,26%** | ~0 | ✅ |
| Shutdown | 131 ms | **134 ms** (IQR 4,5) | sem regressão | ✅ |
| Reinício até pronto | 1931 ms | 3526 ms | — | ⚠️ pior |

O build release confirma o diagnóstico: otimização não muda a conclusão. O custo dominante continua sendo WebView2 + sidecar Node separado.

## Limitações

- Modo dev, janela oculta; startup Tauri inclui backend Node separado.
- RSS soma working sets de todos os processos (páginas compartilhadas contadas mais de uma vez).
- D/E sem provedor no ambiente da baseline; C sem driver de UI WebView2.
