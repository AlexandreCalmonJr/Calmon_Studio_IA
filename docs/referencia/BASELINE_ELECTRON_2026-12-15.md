# Linha de base Electron — 2026-12-15 (Fase 1)

**Alvo:** Electron 45.5.0 via Playwright (modo E2E: janela oculta, sem tray/updater) · **3 execuções por cenário** · app `calmon-dashboard@3.2.0` · commit `5c67147`.

**Ambiente:** Windows 11 Pro 10.0.26300 x64 · Intel i5-8265U (4c/8t) · 32 GB RAM · Node v26.15.0.
Artefatos brutos: `bench-results/desktop-baseline-2026-12-15T01-24-01-845Z.{json,md}` (não versionados).

## Resultados (mediana de 3 execuções)

| Cenário | Métrica | Mediana | IQR |
|---|---|---|---|
| A cold-start | startup até `/readyz` | **2082,5 ms** | 40,55 |
| A | `/livez` p95 | 1,42 ms | 0,23 |
| A | `/readyz` p95 | 1,23 ms | 0,31 |
| A | endpoint autenticado p95 | 1,86 ms | 1,42 |
| B idle | CPU após 2 min | **3,31%** | 0,65 |
| B idle | CPU após 10 min | **2,93%** | 0,09 |
| B idle | Δ RSS após 10 min | −22,5 MB | 2,7 |
| C navegação | p50 / p95 (10 módulos) | 134,1 / 290 ms | 18,7 / 359,7 |
| F RAG | retrieval p95 | 8,35 ms | 5,27 |
| F RAG | escrita c/ embedding p95 | 4,02 ms | 2,54 |
| G SQLite | agregado p95 | 4,67 ms | 0,56 |
| H shutdown | encerramento | 131 ms | 17,1 |
| H shutdown | reinício até pronto | 1930,6 ms | 20,05 |

**RAM em cold-start:** 444,9 MB RSS somados (5 processos) · CPU acumulada 3,83 s.
Composição: main 139,7 MB · renderer 170,8 MB · GPU 59,3 MB · utility 67,3 MB · crashpad 7,8 MB.

## Origem do CPU ocioso (10 min, por processo)

| Processo | CPU em repouso | Observação |
|---|---|---|
| Renderer | ~1,41% | animações CSS infinitas (18), rAF sem pausa, polling de 60 s |
| Utility | ~0,95% | serviço auxiliar do Chromium |
| Main | ~0,54% | inclui o backend Express no mesmo processo |
| GPU | ~0,06% | composição |

**Conclusão:** ~2,4% do repouso é custo de WebView/renderer, não do shell. A troca Electron→Tauri não elimina isso sozinha; o ataque correto é no frontend (pausar rAF em `document.hidden`, reduzir animações infinitas e polling). O backend responde por apenas ~0,5%.

## Leitura contra as metas do plano

| Meta | Status com a baseline |
|---|---|
| ≥15% menos RAM em repouso | Referência 445 MB → alvo ≤ ~378 MB. Não mensurável até existir o shell Tauri. |
| ≥10% melhoria no startup | Alvo ≤ ~1874 ms. |
| CPU ociosa ~0 | Baseline ~3%: não é atingido só trocando a casca. |
| Sem regressão de latência | Referências acima registradas. |

## Limitações

- Modo E2E e custo do Playwright incluídos no startup.
- RSS soma working sets por processo; páginas compartilhadas são contadas mais de uma vez.
- D (chat streaming) e E (agente) dependem de provedor de IA configurado; sem número honesto hoje.
- O alvo `server` mede o backend sem o shell; não substitui esta baseline.
