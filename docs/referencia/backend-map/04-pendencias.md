# Pendências consolidadas

Consolidação do que falta para retirar o Express, cruzando o mapa dos runtimes
(`01-node.md`, `02-rust.md`, `03-python.md`) com o estado atual do Axum.
Contagens de rotas são aproximadas: mudam a cada grupo migrado.

## Evidências e limites da contagem

Os totais antigos de rotas e testes divergem entre os arquivos de referência;
por isso, as pendências abaixo são descritas por grupo e comprovadas pelos
scripts `contract:*`. A suíte Node passou 999/999 em 2026-12-26. O contrato do
worker Python precisa das dependências de `services/python-worker/requirements-dev.txt`
(`python-docx` incluído para o gerador de documentos).

## O que falta por grupo

| Área | Estado verificado | Próximo bloqueio |
|---|---|---|
| **6 · Estúdios** | Contratos de studios, extensões, apresentações e brand kits existem; a migração de binários ainda não está fechada. | Upload/download e artefatos XLSX/PDF/PPTX/imagem. |
| **5 · Modelos & Voz** | Último relatório mediu models 21/26 e voice 17/22. | Estado de provedores, credenciais e engines de áudio. |
| **1 · Núcleo** | Contrato de auth reconciliado para 24 rotas. | Persistência/escrita de estado e divisão do domínio `system`. |
| **9a/9b/9c · Operações** | Scheduler daemon portado; segurança e observabilidade seguem parciais. | Sentinela, métricas/logs do processo e estados ainda mantidos no Node. |
| **8 · Integrações** | Contratos de integrations, sync, remote-control e voice estão disponíveis. | Cauda de companion e produtores de eventos ainda vinculados ao Node/WS. |
| **11 · Runtime do SO** | Fronteira já prevista na visão modular. | Execução nativa segura, com aprovação e auditoria do 9a. |

Borda: WebSocket nativo e a retirada de `/internal/realtime/broadcast`.
Worker Python: continua como exceção declarada (ADR-007) e deve virar sidecar
obrigatório se o produto for IA local.

## O que já existe no Rust (não reimplementar)

- **Provider IA**: `OpenAiClient`, `SseDecoder`, `run_tool_loop`; runtime do assistente sob flag.
- **Turno**: `turn_context` (contexto, skills, memórias, orçamento), `assistant_loop`.
- **Orquestração**: `orchestration` (plano multiagente, agente invocado, orçamento, recitação, intenções).
- **Runs/artefatos**: `durable_runs`, `artifact_storage`, `artifact_engine`, `sandbox`, `redaction`.
- **Cérebro**: `calmon-services::python_worker` (HTTP), `python_bridge` (stdio JSON-RPC), `WorkspaceMemoryStore`, `WorkspaceRegistry`, `SessionLaneQueue`, `lane_queue`.
- **Control plane**: registry, policy, gateway, executor, aprovações, undo, auditoria, MCP JSON-RPC.
- **Storage**: cofre (`vault_crypto`), lease de escritor, repositórios por domínio.

## Próximas fatias recomendadas (ordem)

1. **6 · Estúdios:** fechar binários e multipart (planilhas, uploads e downloads); os contratos de studios, extensões, apresentações e brand kits já existem.
2. **5 · Modelos & Voz:** terminar as rotas que ainda dependem do estado Node, credenciais e engines de áudio; acompanhar `contract:axum:models` e `contract:axum:voice`.
3. **1 · Núcleo:** a superfície auth foi reconciliada; migrar o estado de sistema e as últimas escritas que ainda pertencem ao Node.
4. **9a/9b/9c:** separar o que resta em segurança, observabilidade e manutenção; o daemon de scheduler já está no Rust.
5. **8 · Integrações:** concluir os produtores de eventos e a cauda de companion/controle remoto; validar integrations, sync, remote-control e voice.
6. **11 · Runtime do SO:** ampliar execução nativa com as regras e auditoria do módulo 9a.
7. Fechar WebSocket/eventos sem a ponte `/internal/realtime/broadcast` e cumprir as 72 h de monitoramento antes de retirar o Express.

## Dívidas encontradas na documentação

- Worker Python: Dockerfile/main.py em **3.11** enquanto o ADR-007 registra 3.12/3.13.
- Fallbacks de embedding com dimensões diferentes: **128d** (`vector_store`) × **384d** (`voice_sidecar`).
- `/openclaw/sync` não sincroniza no Windows; `settings.port` não é usado no bind;
  reingestão não remove vetores antigos; limite de corpo só por `Content-Length`;
  fila de jobs volátil (sem persistência/cancelamento).
- Os totais agregados de rotas ainda divergem entre documentos; não publique percentual global até a contagem virar saída automatizada dos contratos.
- `CALMON_SQLITE_PATH` não é lido pelo Node (só pelo `calmon-storage` do Rust e contratos).
- Diferenças declaradas do `/chat/stream`: busca web (grounding do Gemini) e mídia
  (imagem/vídeo/planilha) sem provedor no runtime Rust; renderização binária de
  artefatos no grupo de binários; quarentena/pausa por agente no Node.
