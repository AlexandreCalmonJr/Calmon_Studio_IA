# ADR-017 — Backend de aplicação 100% Rust

**Status:** Aceito · 2026-12-16

## Contexto

A Fase 4 foi encerrada com adiamentos: 213/490 rotas atendidas pelo Axum em algum modo, com os grupos restantes dependendo de runtime de IA/streaming, ponte WebSocket, criptografia de cofre, execução no SO e binários. O dono do produto decidiu que o objetivo final é **todo o backend de aplicação em Rust**.

## Decisão

1. O backend de aplicação (API, estado, orquestração, eventos, ferramentas, execução) converge para **Rust (Axum + Tokio)**.
2. O Express/Node é **retirado** quando os grupos adiados forem migrados; até lá permanece atrás das flags (`CALMON_USE_AXUM`, `CALMON_RUST_WRITES`, `CALMON_AXUM_FRONTDOOR`).
3. **Exceção declarada:** o worker de ML/modelos continua em **Python** (ADR-007), por ecossistema de modelos; ele é opcional e roda sob demanda. Se o dono quiser removê-lo, será outra decisão.
4. Nenhuma funcionalidade nova é desenvolvida no Express; correções urgentes continuam permitidas até a retirada.
5. O Tauri shell (Rust) segue como desktop oficial do 4.0.

## Sequência de migração dos grupos restantes

1. Ponte WebSocket (em andamento).
2. Binários/multipart.
3. Execução no SO (`remote-control`).
4. Criptografia do cofre (`models`, `auth`).
5. Runtime de IA/streaming (agentes, chat, assistant, workflows) — o maior e último.

## Consequências

- Trabalho grande e incremental, por grupo, com contratos de equivalência antes de cada troca.
- O frontend continua sem reescrita; o contrato HTTP/JSON/WS/SSE é preservado.
- Critério de retirada do Node: todos os grupos migrados, contratos verdes, 72 h de monitoramento.

## Riscos

- Runtime de IA em Rust é o item de maior esforço e risco; o Python pode continuar como executor de modelos durante a transição.
- Duplicação temporária de lógica entre Express e Axum é proibida: cada grupo migra inteiro.

## Nota de implementação — runtime de IA, fatia 1

O grupo 5 começa em `src-rust/crates/calmon-services`: `provider::OpenAiClient`
fala OpenAI-compatible (`POST {base}/chat/completions`, `stream: true`) e
devolve `StreamEvent`s tipados (`Started`, `TextDelta`, `ReasoningDelta`,
`ToolCallDelta` agregado por index, `Completed`, `Failed`). O
`provider::SseDecoder` porta o contrato de `consumeOpenAiSseStream`
(`server/providers/providerEngine.ts`): frames partidos, CRLF, `data:`
multi-linha, keep-alive, `[DONE]`, `event: error` e `data: {"error":...}`.
Cancelamento é o `Drop` do stream; inatividade usa `read_timeout` do reqwest.
Os testes sobem um provedor falso em porta efêmera (nada sai da máquina).
Próxima fatia: loop de ferramentas (`tool_calls` → execução → nova rodada).

## Nota de implementação — runtime de IA, fatia 2

O loop de ferramentas vive em `calmon-services`: `provider::run_tool_loop`
consome cada rodada do stream, acumula texto e `tool_calls`, executa as chamadas
por um `ToolExecutor` injetável (contrato: `execute(ToolCall) -> ToolOutcome`,
sem nenhuma ferramenta real) e repete com a mensagem `assistant` (tool_calls) e
as mensagens `role: tool` anexadas à transcrição. `max_steps` limita as rodadas e
a última é enviada sem `tools`, forçando resposta em texto. `ToolLoopOptions`
ainda oferece timeout por rodada, `CancelToken` (interrompe e fecha o stream) e
uma lista opcional de ferramentas conhecidas: nome desconhecido, executor que
falha ou argumentos inválidos viram resultado de erro para o modelo, nunca
panic. O loop não loga conteúdo. Nove testes de integração cobrem o ciclo com 1 e
2 tool calls, ferramenta desconhecida, executor falhando, limite de passos,
cancelamento, timeout, argumentos inválidos e resposta direta, contra um
servidor SSE falso multi-rodada e um executor falso. Próximo passo: registry e
executor reais das ferramentas do Studio.
