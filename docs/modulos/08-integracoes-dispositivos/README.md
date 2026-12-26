# 8 · Integrações & Dispositivos

**Camada:** L4 (Borda) · **Status:** rascunho acordado · **Depende de:** 1, 2, 4a, 4b · **É usado por:** 10 Shell.
**Atualizado:** 2026-12-25

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Conectar o sistema ao mundo: canais (Telegram, Discord, Slack, WhatsApp), companion do aplicativo mobile separado, controle remoto, sync e transporte realtime. |
| **Fronteira** | Não tem lógica de conversa nem de execução: entrega mensagem/comando ao 2/4 e devolve resposta. Não audita (9a). |
| **API pública** | `integrationsRouter`, `syncRouter`, `remoteControlRouter`, `voiceCompanionRouter` (pareamento/dispositivos), servidor WS (`/ws`), `remoteDiscovery`; no Rust `integrations.rs`, `sync.rs`, `remote_control.rs`. |
| **Dados** | `paired_devices`, `channel_bindings`. Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `channel.message.received`, `device.paired`, `sync.applied`, `remote.command.received`. Consome `chat.message.appended`, `run.*`, `auth.session.*`. |
| **Dependências** | 1, 2, 4a, 4b. |
| **Pronto** | Pareamento com TTL e revogação coberto; canais com contrato e teste de webhook; sync bidirecional idempotente; WS com validação de origem e teste de reconexão. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-INT-*) | rascunho |
| [`node.md`](./node.md) | Express: integrations, sync, remote, WS | rascunho |
| [`rust.md`](./rust.md) | `integrations.rs`, `sync.rs`, `remote_control.rs` | rascunho |
| [`dados.md`](./dados.md) | 2 tabelas | rascunho |
| [`frontend.md`](./frontend.md) | features companion/remote, com app mobile em projeto separado | rascunho |
| [`contratos.md`](./contratos.md) | `contract:*` de integrations, sync e remote-control | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- **8 é dono do transporte WebSocket; 2 define o vocabulário** dos eventos.
- Pareamento/push/revogação de dispositivo é do 8, mesmo quando a rota mora no `assistantRouter` (2).
- O broadcast interno Axum → Express exige `CALMON_INTERNAL_EVENT_TOKEN`.
- Remover Capacitor deste repositório não remove as APIs de companion: elas atendem o futuro app mobile independente.

## Aberto

- `voiceCompanionRouter` mistura motores de voz (5) e dispositivos (8): o corte não foi feito.
- Canais hoje estão no `brainRouter` (`/channels/*`); devem migrar para o 8.
