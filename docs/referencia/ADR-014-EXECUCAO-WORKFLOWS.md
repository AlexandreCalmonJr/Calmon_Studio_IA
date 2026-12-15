# ADR-014 — Execução de workflows permanece no Express até o runtime Rust de IA

**Status:** Aceito · 2026-12-15

## Contexto

O domínio `workflows` foi migrado parcialmente para o Axum: 2 rotas de leitura e 4 de CRUD (`create`, `update`, `generate`, `delete`) sob flag/lease, com equivalência e contrato de escrita provados. Restam `POST /workflows/:id/run`, `POST /office/roundtable` e `POST /artifacts/generate`.

Ao inspecionar `workflowsRouter.ts:290-349`, a rota `run` itera os nós do fluxo, chama `runHybridInference` (motor de IA completo), muta `serverState` (agentes no escritório, fluxo, execuções), emite eventos WebSocket e persiste. `roundtable` repete o padrão com múltiplos agentes; `artifacts/generate` usa bibliotecas Node de geração (PPTX/PDF/PNG).

## Decisão

As três rotas de execução permanecem no Express até que exista um runtime de IA em Rust (inferência, ferramentas, streaming e ponte de eventos WS). O domínio `workflows` é considerado **fechado para dados** (leitura + CRUD em Rust).

## Justificativa

Portar essas rotas agora exigiria portar o runtime de agentes/IA inteiro, duplicando regra de negócio em duas implementações. O plano permite explicitamente exceções documentadas por domínio.

## Consequências

- Nenhuma duplicação de lógica de IA.
- O caminho Node continua sendo o único para execução de fluxos e roundtable.
- Reavaliar quando o runtime Rust de IA existir; a flag `CALMON_RUST_WRITES=workflows` cobre apenas o CRUD.
