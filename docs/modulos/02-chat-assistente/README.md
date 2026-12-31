# 2 · Chat & Assistente

**Camada:** L2 (Interação) · **Status:** implementação Rust parcial; paridade integral bloqueada · **Depende de:** 1 Núcleo, 3 Cérebro, 5 Modelos & Voz · **É usado por:** 8 Integrações, 10 Shell.
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Transformar entrada do usuário em conversa e ação do assistente: sessões, histórico, streaming, Modo Live e roteamento de comandos (Maestro). |
| **Fronteira** | Não executa workflow, não indexa memória, não guarda chave de provedor, não gera artefato de estúdio. Mostra, conduz e pede. |
| **API pública** | `chatRouter` (`/chat/*`), `assistantRouter` (`/assistant/*`), `maestroRouter` (`/maestro/*`), `liveTransport`; no Rust `chat.rs`, `assistant.rs`, `maestro.rs`. |
| **Dados** | `chat_sessions`, `chat_messages`, `chat_folders`, `prompt_templates`, `prompt_versions`, `agent_conversation_history` + FTS5 `chat_messages_fts`. Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `chat.session.created`, `chat.message.appended`, `chat.stream.delta`, `assistant.notification.created`. Consome `run.*`, `memory.indexed`, `provider.health.changed`. |
| **Dependências** | 1, 3, 5. |
| **Pronto** | Contrato do `/chat/stream` Node × Rust fechado (inclusive diferenças declaradas); Modo Live com voz real; intents com golden tests; sessão/checkpoint/retomada cobertos; WebSocket nativo no transporte do 8. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras de negócio (RN-CHA-*) | rascunho |
| [`node.md`](./node.md) | Express: chat, assistant, maestro, live | rascunho |
| [`rust.md`](./rust.md) | `chat.rs`, `assistant.rs`, `maestro.rs` | rascunho |
| [`dados.md`](./dados.md) | 6 tabelas + FTS5 de mensagens | rascunho |
| [`frontend.md`](./frontend.md) | features chat/assistant, HUD, Live | rascunho |
| [`contratos.md`](./contratos.md) | `contract:*` de chat, assistant e maestro | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- **2 é dono da mensagem; 4b é dono da execução.** A ligação é por `run_id`, sem tabela compartilhada.
- **8 é dono do transporte WebSocket; 2 define o vocabulário** dos eventos do Live.
- Maestro fica aqui por enquanto (roteia comando para playbook); se virar planejamento multiagente, muda para 4b.
- `agent_conversation_history` é histórico de conversa → 2 (confirmado contra 4b).

## Aberto

- Rotas de outros módulos dentro dos routers do 2: `/tasks/*` (9c), `/assistant/mobile/*` (8), `/assistant/system/*` (11/7).
- Voz: motores TTS/STT no 5; pareamento e push do companion no 8. O HUD (Live) é do 2.
- `prompt_templates`/`prompt_versions` são do 2; 4a consome por API.


## Atualização da Fase 2 — 30/12/2026

- IA Studio e Live usam o mesmo pipeline Rust para comando, contexto, privacidade, seleção de modelo e gateway.
- O Live não consulta mais `/api/v1/assistant/intent` no Express; a ponte foi removida do caminho nativo.
- Despacho local existente: cálculo/conversão, timer, lembretes/listas, volume, abertura de aplicativos por allowlist e controles básicos de mídia.
- O modo air-gapped agora aceita somente runtime local Ollama explicitamente resolvido, bloqueia runtime externo e desabilita tool-calling; sem runtime local, falha fechado. Seleção automática e homologação continuam pendentes.
- Paridade integral permanece bloqueada pela persistência de aprovações/undo/auditoria do Control Plane, envelope estruturado completo do Live e conectores de domínio ainda não integrados ao Axum.
- Testes, builds e homologação não foram executados.
