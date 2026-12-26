# ADR-006 — Retomar Tauri 2 como alvo do Calmon Studio IA 4.0

**Status:** Superado em 2026-12-26 pela decisão de usar exclusivamente Tauri · **Substitui o ADR-005**

> A decisão registrada em 2026-12-26 escolhe Tauri como único shell desktop do
> produto. As seções abaixo registram o contexto histórico e não mantêm o
> Electron como alternativa suportada. A pasta, dependências e releases Electron
> foram removidas.

## Contexto

O ADR-005 havia decidido manter o Electron após as medições mostrarem Tauri com +31% de RAM e +93% de startup. O dono do produto reavaliou: o objetivo do 4.0 é uma base desktop mais leve e nativa, e a medição atual reflete um estágio em que o backend ainda roda inteiro como sidecar Node. A expectativa de ganho depende de migrar responsabilidades para Rust e re-medir a cada etapa.

## Decisão

Prosseguir com **Tauri 2 + Rust** como alvo do 4.0, seguindo as Fases 3 (Rust core) e 4 (backend Axum por domínio). *(A decisão posterior de 2026-12-26 removeu o Electron; ver nota de status acima.)*

## Regras históricas (superadas em 2026-12-26)

- Nenhuma remoção do Electron antes da paridade funcional comprovada.
- Cada domínio migrado para Axum mantém os contratos HTTP/JSON/WS/SSE e testes de contrato; rotas não migradas continuam no Express.
- O banco não migra simultaneamente ao backend (SQLite permanece até a fase própria).
- Toda etapa é medida com o harness da Fase 1; sem evidência não se declara ganho.

## Consequências históricas

- O shell Tauri (`src-tauri/`) volta a ser caminho principal, com o Electron como linha de base.
- O custo de RAM/startup atual é um ponto de partida a ser reduzido pela migração gradual, não um veredito.
- À época, reverter era possível porque a árvore Electron permanecia intacta; ela foi removida após a decisão de usar só Tauri.

## Critérios de reavaliação

- Se após as Fases 3–5 as metas (≥15% menos RAM, ≥10% startup) continuarem não atingidas, a decisão volta à mesa com os números finais.
