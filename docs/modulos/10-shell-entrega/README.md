# 10 · Shell & Entrega

**Camada:** L5 (Entrega) · **Status:** rascunho acordado · **Depende de:** 1–9 pelas APIs públicas · **Ninguém depende dela.**
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Entregar o sistema em todas as plataformas com UI consistente, shell desktop/mobile e build reprodutível. |
| **Fronteira** | Zero regra de negócio: não decide permissão, não escreve no banco e não executa agente. Só apresenta e empacota. |
| **API pública** | Nenhuma rota de negócio. Expõe o contrato de UI: design tokens, primitivas `ds-*` (`src/components/ui`), `appBus`, shells (`electron/`, `src-tauri/`, `android/`) e pipeline (`vite.config.ts`, scripts de build/release). |
| **Dados** | Nenhuma das 47 tabelas. Estado local de UI é descartável. |
| **Eventos** | Publica `ui.command`, `theme.changed`. Consome todos os eventos para exibir. |
| **Dependências** | 1–9, exclusivamente pelas APIs públicas. É o único módulo que pode conhecer todos. |
| **Pronto** | `typecheck`, `lint:css`, `lint:tokens`, `lint:a11y`, build e E2E Electron verdes; frontend 4.0 com paridade rota a rota; nenhuma regra de negócio no cliente; release das 3 plataformas reproduzível. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras de UI, shell e entrega (RN-SHL-*) | rascunho |
| [`rust.md`](./rust.md) | Shell Tauri (`src-tauri/`) | rascunho |
| [`frontend.md`](./frontend.md) | `src/`, `frontend-server/`, design system, Electron, Android | rascunho |
| [`contratos.md`](./contratos.md) | Contratos de UI e build | rascunho |
| [`testes.md`](./testes.md) | Gates de lint, build e E2E | rascunho |

Sem `node.md` e sem `dados.md`: o 10 não tem backend nem tabela própria.

## Decisões

- Electron é o shell oficial hoje; Tauri 2 é o alvo 4.0.
- Capacitor sai do mobile; o app real será Tauri mobile (recomendado) ou nativo — decisão futura registrada no ADR-018.
- O frontend novo (`frontend-server/`) só substitui o antigo (`src/`) com paridade aprovada rota a rota.

## Aberto

- Shell Android (Capacitor → app real): quem herda, 10 ou um futuro módulo Mobile com cadência própria?
- `src/services/api/*` é do 10 ou cada módulo é dono do seu cliente de API? Hoje está tudo em `src/services/api/`; o alvo é o cliente viver junto da feature.
