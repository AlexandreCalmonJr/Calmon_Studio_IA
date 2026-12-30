# Inventário inicial de paridade — runtime Rust nativo

**Branch:** `fix/sqlite-quarantine-preserve-original`  
**Escopo:** desktop Windows/Linux, single-user, local-first.  
**Estado:** levantamento estático inicial; não representa aprovação de paridade nem validação por execução.  
**Regra:** nenhuma rota, dado, tabela ou funcionalidade será removida para facilitar a migração.

## 1. Resultado executivo

O Axum já registra 33 módulos de rotas em `src-rust/crates/calmon-api/src/routes/mod.rs` e monta esses módulos em `build_app`. Isso comprova presença de handlers por domínio, mas **não comprova paridade de todas as rotas do produto**.

O relatório histórico `docs/arquivo/FASE4_ENCERRAMENTO.md` registra 490 declarações Express:
- 123 leituras migradas;
- 90 escritas migradas sob `CALMON_RUST_WRITES`;
- 251 adiadas;
- 26 rotas de `system` sem classificação individual.

Esses números são a referência histórica de 16/12/2026, não uma contagem reexecutada nesta branch. Não devem ser somados aos números de `FASE4_PROXIMOS_DOMINIOS.md`: esse documento usa outro recorte (334 rotas em 13 domínios) e contém classificações anteriores. A divergência documental precisa ser reconciliada com os routers reais antes de qualquer decisão de remoção.

## 2. Cobertura estrutural do Axum

Módulos registrados em `routes/mod.rs` e montados em `lib.rs`:

| Grupo funcional | Módulos Rust presentes |
|---|---|
| Plataforma e sistema | `system`, `remote_control` |
| Identidade e segurança | `auth`, `security` |
| Agentes e execução | `agents`, `assistant`, `assistant_command_handler`, `assistant_intents`, `assistant_media_command`, `control_plane`, `maestro` |
| Conversação e cérebro | `chat`, `brain`, `intelligence`, `personal_channels_router` |
| Dados e conhecimento | `workspace`, `knowledge`, `notebooks`, `ontology_router`, `packs`, `sync` |
| Modelos e integrações | `models`, `integrations`, `python_artifacts_router` |
| Criação e estúdios | `studios`, `studio_extensions`, `brand_kits`, `presentations`, `workflows`, `skills` |
| Mídia e voz | `media`, `voice` |

**Importante:** módulos especializados como `assistant_command_handler`, `assistant_intents`, `ontology_router` e `python_artifacts_router` são módulos reais adicionais, não necessariamente domínios Express independentes. A matriz final deve mapear cada método + caminho Express para exatamente um handler Rust ou um bloqueio identificado.

## 3. Dependências transversais que ainda impedem declarar paridade

| Dependência | Evidência no código Rust | Consequência no runtime nativo | Próximo trabalho |
|---|---|---|---|
| SQLite principal | `main.rs` conecta `ReadOnlyDb`; `state.rs` injeta escritores somente quando flags/domínios e coordenador permitem | Leitura disponível; várias escritas dependem de writer/lease e configuração. O modo nativo atual desabilita `CALMON_RUST_WRITES` | Inventariar cada escrita, tabelas tocadas, lease e contrato antes de habilitar qualquer domínio |
| Sessões e autenticação | `AppState` contém `storage` read-only e `auth_writer` opcional; a documentação de estado ainda descreve projeções legadas | A existência do router `auth` não garante bootstrap/login/sessões independentes de estado em memória | Mapear endpoints, fonte de sessão, cookies/CSRF, bootstrap e armazenamento |
| Estado volátil | `CompanionState`, `sync_chat`, `ponytail`, métricas, filas, runs e scheduler vivem em memória | Reinício do processo pode perder estado que antes pertencia ao servidor antigo ou que não é persistido | Classificar estado efêmero legítimo versus estado que precisa persistir |
| WebSocket/realtime | `RealtimeHub` e servidor nativo existem; `CALMON_RUST_WS` controla a posse dos clientes | O runtime nativo não deve assumir paridade WS sem flag e validação dos contratos de mensagens, auth e reconexão | Auditar mensagens, eventos, autenticação, streaming e operações do host |
| Python | Supervisor e cliente HTTP/stdio estão presentes; worker depende de paths, runtime e variáveis de ambiente | IA/RAG/ML dependem do worker e de seus recursos instalados; a presença do supervisor não garante todos os endpoints/artefatos | Inventariar rotas Python, dependências, health/readiness, timeout e fallback local |
| SO e processos | `HostControl`, sandbox e handlers de remote-control existem | Recursos variam por Windows/Linux e podem depender de permissões e ferramentas do sistema | Matriz por SO, capacidades disponíveis, autorização e erro esperado |
| Rede e OAuth | `integrations` e probes/providers estão presentes | OAuth, callbacks, credenciais e chamadas externas exigem configuração segura e contratos de falha | Mapear cada integração, segredos, redirect URI e política offline |
| Arquivos/binários | Handlers de upload, export e artefatos estão distribuídos por vários routers | Limites multipart, caminhos, ownership, MIME, streaming e limpeza precisam de paridade | Inventariar limites, path guards, atomicidade e downloads |
| Scheduler e tarefas | `SchedulerDaemon`, `ActiveWorkflowRuns` e filas são parte de `AppState` | A inicialização pode iniciar tarefas em background, mas não garante recuperação durável de jobs | Distinguir tarefas duráveis de tarefas transitórias; definir recuperação no boot |
| Frontdoor | `FrontdoorConfig::from_env` habilita standalone sem upstream; fallback 501 e método 405 | Rotas não implementadas são visíveis, mas a resposta 501 não substitui uma matriz de cobertura | Criar testes/manifesto por endpoint e remover qualquer dependência implícita de proxy |

## 4. Situação por domínio — referência histórica

A tabela abaixo reproduz a classificação publicada no encerramento da Fase 4. Ela é útil para priorizar auditoria, mas **não deve ser interpretada como status atual de cada handler**.

| Domínio | Leituras Axum | Escritas sob flag | Adiadas |
|---|---:|---:|---:|
| system | 4 | 0 | 26 não classificadas |
| intelligence | 3 | 0 | 0 |
| skills | 2 | 6 | 0 |
| notebooks | 4 | 7 | 0 |
| media | 2 | 0 | 9 |
| workflows | 2 | 4 | 3 |
| workspace | 8 | 5 | 8 |
| knowledge | 4 | 7 | 6 |
| packs | 1 | 3 | 6 |
| maestro | 4 | 3 | 4 |
| sync | 1 | 0 | 1 |
| remote-control | 0 | 1 | 12 |
| studios | 15 | 5 | 6 |
| studio-extensions | 9 | 15 | 4 |
| agents | 8 | 5 | 19 |
| chat | 5 | 4 | 12 |
| security | 5 | 3 | 4 |
| models | 4 | 0 | 22 |
| voice | 7 | 2 | 13 |
| assistant | 17 | 10 | 19 |
| brain | 2 | 6 | 43 |
| integrations | 2 | 4 | 9 |
| control-plane | 8 | 0 | 33 |
| auth | 6 | 0 | 18 |
| **Total documentado** | **123** | **90** | **251** |

A coluna de leituras + escritas não informa quantas rotas estão disponíveis sem configuração: várias escritas só são registradas quando o writer correspondente existe. O modo nativo atual desabilita a flag de writers, então a cobertura efetiva de escrita no runtime nativo é menor que o potencial descrito acima.

## 5. Riscos funcionais prioritários

1. **Auth e sessão:** risco máximo. Não ativar o runtime nativo como padrão até provar bootstrap, login local, sessão, logout, expiração e proteção CSRF sem projeções do processo antigo.
2. **Persistência:** nenhuma escrita geral deve ser ligada. Primeiro documentar proprietário por banco e domínio, esquema real, lease, rollback e recuperação.
3. **Chat/assistente/brain:** verificar ciclo completo de conversa, streaming, ferramentas, memória, scheduler e retomada após reinício; não basta a rota responder.
4. **WebSocket:** provar handshake, auth, mensagens, eventos, broadcast, alvo, ping/pong, desconexão e reconexão.
5. **Python:** provar que o worker empacotado inicia no Windows e Linux, recebe configuração e atende os endpoints usados pelo produto sem depender de um ambiente Python externo.
6. **SO/arquivos:** validar capacidades específicas de cada sistema, limites de upload/export, caminhos e permissões.
7. **Build/empacotamento:** manter a remoção dos artefatos Node fora desta fase; primeiro fechar os contratos Rust e os serviços auxiliares.

## 6. Ordem de auditoria detalhada

| Ordem | Área | Saída exigida |
|---:|---|---|
| 1 | Auth, sessão e bootstrap | Matriz endpoint × auth × storage × estado × resposta |
| 2 | SQLite e writers | Matriz domínio × tabelas × operações × lease × rollback |
| 3 | Chat, assistant e brain | Fluxos completos e dependências Python/MCP/scheduler |
| 4 | Realtime/WebSocket | Matriz de eventos e contratos de conexão |
| 5 | Agentes e control-plane | Capacidades, execução, aprovação, undo e persistência |
| 6 | Workspace, knowledge, notebooks e arquivos | Upload/download, indexação, export e isolamento local |
| 7 | Models, integrations e security | Cofre, credenciais, OAuth, probes e auditoria |
| 8 | Voice, media e remote-control | Worker, áudio, SO, arquivos e permissões |
| 9 | Workflows, studios e extensões | CRUD, execução, tarefas, artefatos e streaming |
| 10 | System, startup e shutdown | Readiness, supervisor Python, scheduler e encerramento limpo |

## 7. Critérios para fechar cada endpoint

Cada linha da matriz final deve conter:
- método HTTP e caminho exatos;
- router Express de origem e handler Axum;
- status: `PARIDADE`, `PARCIAL`, `AUSENTE` ou `NÃO APLICÁVEL`;
- autenticação/autorização;
- banco/tabelas e leitura/escrita;
- estado em memória;
- dependência Python, rede, SO, WebSocket, stream ou arquivo;
- contratos de resposta e códigos de erro;
- teste existente e evidência de execução;
- risco de perda de dados ou regressão;
- decisão de migração e rollback.

Nenhum endpoint será marcado como `PARIDADE` apenas por existir uma função/router Rust com nome semelhante.

## 8. Limites desta entrega

- Levantamento feito por leitura estática dos arquivos e documentos da branch.
- Não houve compilação, `cargo fmt`, `cargo test` ou `cargo clippy`.
- Não houve acesso ou alteração de bancos reais.
- Não foi alterado o comportamento de rotas nem ativado writer.
- Não foi removido nenhum artefato do empacotamento.
- Os números históricos precisam ser reconciliados com os routers atuais; a próxima auditoria deve gerar a matriz método + caminho diretamente do código de origem e do Axum.
