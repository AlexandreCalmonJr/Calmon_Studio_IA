# ADR-005 — Shell desktop permanece Electron

**Status:** Aceito · 2026-12-15
**Contexto:** Fases 1–2 do plano de modernização do Calmon Studio IA.

## Contexto

Avaliamos substituir o Electron por Tauri 2 + Wry. Foi construído um shell Tauri funcional (janela, tray, Spotlight, atalho global, sidecar Node em Rust, ponte IPC tipada, CORS/CSRF/WS endurecidos) e medidos ambos com o mesmo harness, 3 execuções por cenário, janela oculta, builds debug e release.

## Evidência

| Métrica | Electron 45 | Tauri release | Meta do plano |
|---|---|---|---|
| Startup até `/readyz` | **2082 ms** | 4017 ms | ≥10% melhor |
| RAM no start (RSS) | **445 MB** | ~581 MB | ≥15% menor |
| CPU ociosa (10 min) | 2,93% | **0,26%** | ~0 |
| Shutdown | 131 ms | 134 ms | sem regressão |

Relatório completo: `docs/referencia/COMPARATIVO_ELECTRON_TAURI_2026-12-15.md`.

## Decisão

Manter o **Electron** como shell desktop oficial. O shell Tauri permanece no repositório (`src-tauri/`) como experimento documentado, sem participar do build padrão.

## Justificativa

As duas metas centrais (RAM e startup) não foram atingidas; pelo critério do próprio plano, isso impede a substituição. O único ganho forte (CPU ociosa) proveio de otimizações no frontend compartilhado, que também beneficiam o Electron. O custo dominante do Tauri é o WebView2 somado ao sidecar Node separado.

## Consequências

- O foco volta para otimizações independentes do shell: worker Python, performance do chat, SQLite assíncrono, segurança P1.
- O trabalho Tauri (Rust core, sidecar, CORS) fica preservado como referência.

## Critérios de reavaliação

- Redução substancial da RAM do WebView2 ou mudança de requisito (distribuição Linux, tamanho de instalador, updater nativo).
- Necessidade de um núcleo nativo em Rust que justifique o shell Tauri.
