# ADR-006 — Retomar Tauri 2 como alvo do Calmon Studio IA 4.0

**Status:** Aceito · 2026-12-15 · **Substitui o ADR-005**

## Contexto

O ADR-005 havia decidido manter o Electron após as medições mostrarem Tauri com +31% de RAM e +93% de startup. O dono do produto reavaliou: o objetivo do 4.0 é uma base desktop mais leve e nativa, e a medição atual reflete um estágio em que o backend ainda roda inteiro como sidecar Node. A expectativa de ganho depende de migrar responsabilidades para Rust e re-medir a cada etapa.

## Decisão

Prosseguir com **Tauri 2 + Rust** como alvo do 4.0, seguindo as Fases 3 (Rust core) e 4 (backend Axum por domínio). O **Electron permanece funcional como referência e alternativa** até a auditoria final aprovar a troca.

## Regras

- Nenhuma remoção do Electron antes da paridade funcional comprovada.
- Cada domínio migrado para Axum mantém os contratos HTTP/JSON/WS/SSE e testes de contrato; rotas não migradas continuam no Express.
- O banco não migra simultaneamente ao backend (SQLite permanece até a fase própria).
- Toda etapa é medida com o harness da Fase 1; sem evidência não se declara ganho.

## Consequências

- O shell Tauri (`src-tauri/`) volta a ser caminho principal, com o Electron como linha de base.
- O custo de RAM/startup atual é um ponto de partida a ser reduzido pela migração gradual, não um veredito.
- Reverter continua possível: a árvore Electron está intacta.

## Critérios de reavaliação

- Se após as Fases 3–5 as metas (≥15% menos RAM, ≥10% startup) continuarem não atingidas, a decisão volta à mesa com os números finais.
