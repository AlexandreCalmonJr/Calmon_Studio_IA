# 10 · Shell & Entrega

**Camada:** L5 (Entrega) · **Status:** rascunho acordado · **Depende de:** 1–9 pelas APIs públicas · **Ninguém depende dela.**
**Atualizado:** 2026-12-26

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Entregar o sistema desktop com UI consistente e build Tauri reprodutível. |
| **Fronteira** | Zero regra de negócio: não decide permissão, não escreve no banco e não executa agente. Só apresenta e empacota. |
| **API pública** | Nenhuma rota de negócio. Expõe o contrato de UI e o shell Tauri (`src-tauri/`) com pipeline de build/release multiplataforma. |
| **Dados** | Nenhuma das 47 tabelas. Estado local de UI é descartável. |
| **Eventos** | Publica `ui.command`, `theme.changed`. Consome todos os eventos para exibir. |
| **Dependências** | 1–9, exclusivamente pelas APIs públicas. É o único módulo que pode conhecer todos. |
| **Pronto** | Build e release Tauri reproduzíveis; frontend principal em `frontend-server/`; nenhuma regra de negócio no cliente. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras de UI, shell e entrega (RN-SHL-*) | rascunho |
| [`rust.md`](./rust.md) | Shell Tauri (`src-tauri/`) | rascunho |
| [`frontend.md`](./frontend.md) | `frontend-server/`, design system e Tauri | rascunho |
| [`contratos.md`](./contratos.md) | Contratos de UI e build | rascunho |
| [`testes.md`](./testes.md) | Gates de lint, build e E2E | rascunho |

Sem `node.md` e sem `dados.md`: o 10 não tem backend nem tabela própria.

## Decisões

- Tauri 2 é o único shell desktop; Electron foi removido em 2026-12-26 por decisão do dono do produto.
- Somente desktop: `android/`, `capacitor.config.ts` e dependências Capacitor foram removidos em 2026-12-25. O app mobile real será um projeto separado (decisão do dono; ADR-018).
- `frontend-server/` é o frontend principal e empacotado. A UI antiga saiu do build; `src/services/` e `src/shared/` continuam temporariamente por serem importados pelo backend, contratos e testes.

## Aberto

- `src/services/api/*` é do 10 ou cada módulo é dono do seu cliente de API? Hoje está tudo em `src/services/api/`; o alvo é o cliente viver junto da feature.
