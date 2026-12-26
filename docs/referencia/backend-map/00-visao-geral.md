# Mapa do backend — visão geral

Documentação viva dos três runtimes do Calmon Studio IA. O objetivo é responder
"o que existe, onde está e o que faz" em Node, Rust e Python, e como eles se
comunicam durante a migração do ADR-017.

Índice:

- [`01-node.md`](./01-node.md) — runtime Node/Express: rotas, estado em memória, arquivos, funções e variáveis.
- [`02-rust.md`](./02-rust.md) — backend Rust/Axum: crates, rotas, control plane, lease, storage e runtime de IA.
- [`03-python.md`](./03-python.md) — worker Python de ML: endpoints, modelos, dependências e integração.
- [`04-pendencias.md`](./04-pendencias.md) — o que falta para retirar o Express, bloqueios, próximas fatias e dívidas.
- [`05-checklist-migracao.md`](./05-checklist-migracao.md) — checklist vivo: onde estamos, contrato por domínio, o que falta e o que fazer.

## Os três processos

```
                        ┌──────────────────────────────┐
   cliente (React) ───▶ │ Node/Express  :3000  (PORT)  │  estado em memória + WS
                        │  proxy p/ Axum nas migradas  │
                        └───────┬───────────────┬──────┘
                                │ HTTP          │ HTTP (worker)
                                ▼               ▼
                ┌──────────────────────────┐  ┌───────────────────────────┐
                │ Rust/Axum  127.0.0.1:4310 │  │ Python/FastAPI   :8001    │
                │ CALMON_AXUM_PORT         │  │ services/python-worker    │
                └──────────────────────────┘  └───────────────────────────┘
                                │
                                ▼
                     SQLite brain.db + artefatos + sandbox
```

Com `CALMON_AXUM_FRONTDOOR=1` a ordem inverte: o Axum é a porta pública e o
Express fica interno, atrás do proxy. O WebSocket continua no Node nesta fase.

## Responsabilidades por runtime

| Runtime | Papel hoje | Papel alvo |
|---|---|---|
| **Node/Express** | porta pública por padrão, estado em memória, WebSocket, rotas ainda não migradas, persistência de estado | apenas toolchain do frontend (build/dev); nenhum servidor de aplicação |
| **Rust/Axum** | domínios migrados, leitura do SQLite, escritas sob lease, control plane, runtime de IA OpenAI-compatible, desktop Tauri | backend de aplicação completo |
| **Python/FastAPI** | worker de ML/modelos sob demanda (RAG, embeddings, STT/TTS, hardware, memória) | sidecar obrigatório se o produto for IA 100% local; opcional se provedores remotos/Ollama bastarem |

## Dados compartilhados

| Caminho | Conteúdo |
|---|---|
| `SQLITE_DATA_DIR/brain.db` (default `./.calmon-brain/brain.db`) | banco principal; o Node lê só `SQLITE_DATA_DIR`, o `calmon-storage` do Rust também aceita `CALMON_SQLITE_PATH` |
| `SQLITE_DATA_DIR/artifacts` | artefatos de run (storage local confinado, SHA-256) |
| `SQLITE_DATA_DIR/sandbox_workspaces` | diretórios confinados por usuário do sandbox |
| cofre do usuário (`provider_vault_keys` + cookie selado) | credenciais de provedores |

## Estado verificável

Os totais agregados de rotas que apareciam nesta documentação divergiam entre
arquivos e commits. Não usamos mais esses totais como medida de progresso até
existir uma contagem gerada pelos contratos. A referência por domínio fica em
[`05-checklist-migracao.md`](./05-checklist-migracao.md), com os scripts
executáveis em `package.json`.

| Runtime | Evidência vigente |
|---|---|
| **Node** | Continua atendendo rotas não migradas e mantém estado transitório; também pode servir o frontend e WebSocket. |
| **Rust** | Axum já atende domínios migrados e pode ser frontdoor. O modo padrão ainda mantém o Express como backend de aplicação. |
| **Python** | Worker FastAPI permanece como sidecar de ML/voz; a instalação de dependências é necessária para validar seu contrato localmente. |

O produto deste repositório é **somente desktop**. O shell Android/Capacitor foi
removido; APIs de companion continuam no backend para o aplicativo mobile
separado.

## Flags de convivência

| Variável | Efeito |
|---|---|
| `CALMON_USE_AXUM` | Express usa o Axum para as rotas já migradas |
| `CALMON_AXUM_FRONTDOOR` | Axum vira a porta pública e proxia o resto para o Express |
| `CALMON_RUST_WRITES` | domínios com lease de escrita no Rust (`chat,agents,...`); sem ele a rota responde 503 |
| `CALMON_RUST_ASSISTANT_LOOP` | liga as rotas de inferência do Axum |
| `CALMON_ASSISTANT_BASE_URL` / `_API_KEY` / `_MODEL` | provedor OpenAI-compatible do runtime de IA Rust |
| `CALMON_INTERNAL_EVENT_TOKEN` | token da ponte Axum → Express para eventos WS |
| `SANDBOX_DRIVER` | `local_confined` (default) ou `docker_ephemeral` |

## Regras de fronteira

1. **Um escritor por domínio**: lease em arquivo com epoch; ou Node ou Rust
   escreve no SQLite, nunca os dois. O Rust lê em modo read-only.
2. **Sem duplicação Express × Axum**: cada grupo migra inteiro (ADR-017).
3. **Python não escreve no banco da aplicação**: recebe pedidos de modelo e
   devolve resultado; o estado fica no Node/Rust.
4. **Modelos de IA**: o backend orquestra (contexto, ferramentas, política,
   persistência); a execução de modelo é do Python local ou de um provedor
   externo via HTTP.

## Como esta documentação é mantida

Cada arquivo é a fonte da verdade do seu runtime e deve ser atualizado junto
com as migrações de grupo. Contagens e status de rota: ver
`docs/referencia/ADR-017-BACKEND-RUST.md` (a contagem do Node muda a cada grupo
migrado).
