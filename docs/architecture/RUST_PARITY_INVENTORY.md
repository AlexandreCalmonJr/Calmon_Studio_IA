# Inventário de paridade — runtime Rust nativo

> **Precedência documental (31/12/2026):** a atualização mais recente intitulada “Corte de escopo/prioridade — Fases 3 e 4” prevalece sobre apontamentos históricos de pendências anteriores. O RAG agora tem outbox v3 implementada estaticamente; o preparador Python agora contém runtimes pinados para Windows/Linux x64/ARM64. Nenhuma dessas alterações foi homologada por execução.

## Atualização de Fase 3 e pendências da Fase 2 — 31/12/2026

A auditoria específica está em `docs/architecture/ASSISTANT_NATIVE_PARITY_AUDIT.md`. Estado consolidado: Fase 2 **ABERTA**. O adaptador Live encaminha campos estruturados quando o Maestro os fornece. Air-Gapped agora consulta os modelos instalados no Ollama em loopback e marca a origem local no runtime; o frontend só confirma ações Tauri após `ok=true`. Persistência durável de approvals/audit/undo, ACK Tauri correlacionado ao backend, produção universal do envelope Live e conectores sem executor permanecem pendentes. Não interpretar presença de rota/handler como paridade. Nenhum teste/build/format/Clippy foi executado.

## Fase 3 — Brain, Knowledge, agentes e workspace

Estado: **EM ANDAMENTO — implementação estática parcial; não homologada.**

- RAG: namespace isolado por usuário autenticado; `admin` permanece em `default` para compatibilidade dos índices legados. Consulta e exclusão usam o mesmo namespace autenticado. O snapshot `knowledge_docs` no SQLite principal é a fonte documental canônica; uma outbox Rust em `app_state_snapshots['knowledge_rag_outbox']` registra upload/indexação/exclusão na mesma transação e é drenada antes de consultas. O Worker mantém uma segunda outbox v3 em seu SQLite para reconciliação idempotente com Chroma, com fallback lexical quando o vetor não está disponível. O frontend não faz mais dupla gravação.
- Indexação de pastas: a referência RAG preserva o caminho relativo completo. Colisões entre origens com mesmo nome continuam como risco conhecido e foram estacionadas até haver evidência de colisão que justifique migração de identidade sem perda de dados.
- Workspace: leituras de memórias de projeto, histórico/checkpoints, arquivos IDE e preview agora recorrem aos snapshots SQLite no modo standalone, mantendo headers quando enviados pelo proxy.
- Agentes: versões, rotas por proprietário e memórias por chave composta dono+papel agora têm fallback para snapshots SQLite no standalone.
- Worker: sincronização de arquivos OpenClaw usa confinamento por caminho relativo canônico e recusa symlinks, sem depender de separador POSIX.
- Testes adicionados, não executados: escopo do namespace RAG por proprietário e sincronização OpenClaw com confinamento.

Pendências: remover dependências restantes de headers em rotas standalone (project_file/export e notebooks); adicionar drenagem da outbox Rust no startup/rotina supervisionada (hoje ela retoma em operações e consultas RAG); resolver colisões de origem; fechar ciclo completo de workspace, versões/rollback/auditoria de pacotes, referências e permissões por agente. Ver plano oficial para critérios detalhados.

**Sequenciamento:** Fase 3 avança por autorização expressa enquanto Fase 2 continua ABERTA. Não implica fechamento da Fase 2.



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

## 9. Auditoria detalhada 1 — autenticação e sessão

**Resultado:** após a retirada do endpoint Firebase, o router Rust declara 23 rotas. O runtime nativo ainda não tem paridade de autenticação completa.

### 9.1 Rotas e disponibilidade

| Endpoint | Implementação Rust observada | Situação no modo nativo atual |
|---|---|---|
| `GET /auth/mode` | Handler local, sem sessão | Disponível; depende da configuração de deployment/origem |
| `GET /auth/me` | Consulta sessão no SQLite read-only | Disponível para sessões já persistidas; 503 se storage indisponível |
| `POST /auth/password-login` | Registrada apenas com `auth_writer` | Não registrada, pois runtime nativo força writers desabilitados |
| `POST /auth/login` | Registrada apenas com `auth_writer` | Não registrada |
| `POST /auth/bootstrap/exchange` | Registrada apenas com `auth_writer` | No runtime Rust request-scoped, aceita somente `calmon_BOOTSTRAP_TOKEN` explícito; token efêmero automático foi desabilitado porque não havia canal seguro de entrega/compartilhamento |
| `POST /auth/local` | Registrada apenas com `auth_writer` | Não registrada |
| `GET /auth/profiles` | Consulta `auth_users` + snapshot `user_profiles` pelo SQLite READ-ONLY | Disponível sem headers internos quando storage está configurado |
| `POST /auth/register-personal` | Registrada apenas com `auth_writer` | Não registrada |
| `POST /auth/logout` | Registrada apenas com `auth_writer` | Não registrada |
| `POST /auth/change-password` | Registrada apenas com `auth_writer` | Não registrada |
| `GET /auth/users` | Consulta `auth_users` pelo SQLite READ-ONLY | Disponível sem header interno; exige sessão/admin |
| `POST /auth/users` | Registrada apenas com `auth_writer` | Não registrada |
| `PUT /auth/users/:username/password` | Registrada apenas com `auth_writer` | Não registrada |
| `PATCH /auth/users/:username/status` | Registrada apenas com `auth_writer` | Não registrada |
| `POST /mobile/pair` | Gera token efêmero após sessão | Handler presente; depende de sessão válida |
| `GET /auth/local-security` | Lê snapshot SQLite read-only | Disponível se storage e snapshot existirem |
| `GET /auth/local-security/challenge` | Registrada apenas com `auth_writer`; desafio em memória | Não registrada |
| `POST /auth/local-security/setup` | Registrada apenas com `auth_writer` | Não registrada |
| `POST /auth/local-security/unlock` | Registrada apenas com `auth_writer` | Não registrada |
| `GET /user/profile` | Consulta o snapshot `user_profiles` pelo SQLite READ-ONLY | Disponível sem header interno; usa perfil padrão se não houver entrada |
| `POST /user/profile` | Registrada apenas com `auth_writer` | Não registrada |
| `GET /learning/progress` | Consulta o snapshot `learning_progress` pelo SQLite READ-ONLY | Disponível sem header interno; usa progresso vazio se não houver entrada |
| `POST /learning/progress` | Registrada apenas com `auth_writer` | Não registrada |

A classificação é derivada dos comentários e da montagem condicional em `routes/auth.rs`, não de testes executados nesta etapa.

### 9.2 Progresso desta branch

- `GET /auth/profiles`, `GET /auth/users`, `GET /user/profile` e `GET /learning/progress` consultam agora `auth_users` e os snapshots `user_profiles`/`learning_progress` diretamente pela conexão SQLite READ-ONLY.
- Esses quatro handlers não dependem mais de projeções por headers. Foram adicionados testes com banco temporário, mas ainda não foram executados.
- O filtro legado de usernames com prefixo `fb_` foi removido; o nome de usuário é tratado como dado local, sem semântica de provedor.

### 9.3 Bloqueios confirmados

1. **Login e mutações desligados:** `AppState::from_env` cria `auth_writer` apenas se `CALMON_RUST_WRITES` incluir `auth`. O launcher nativo força essa variável vazia; portanto, login, logout, bootstrap, troca de senha e gravações de perfil não são registrados. Não habilitar o writer até integrar o runner de migrações no startup e validar o schema completo de `auth_users`, `auth_sessions` e `app_state_snapshots` em banco temporário.
2. **Bootstrap explícito no runtime Rust:** o gerenciador é criado por requisição; por isso o token gerado automaticamente foi desabilitado no caminho Axum. A troca permanece disponível somente quando `calmon_BOOTSTRAP_TOKEN` é configurado explicitamente. O primeiro uso local do produto single-user segue por `POST /auth/local` em loopback; a UI oficial não usa o endpoint de bootstrap.
3. **Desafio local efêmero:** o challenge de segurança local fica em memória do processo. Isso é aceitável durante a vida do processo, mas deve ser validado para uso único, expiração e reinício.
4. **Single-user não significa desprotegido:** mesmo sem tela de login obrigatória, a sessão local, CSRF, proteção de origem e operações sensíveis precisam continuar corretas.

### 9.4 Decisão recomendada

Não habilitar `auth` writer como correção rápida. Primeiro separar a autenticação local em três capacidades explícitas:

- **Fonte de verdade de identidade:** SQLite `auth_users`, `auth_sessions` e snapshots relevantes, sem depender de headers do processo anterior.
- **Bootstrap local seguro:** fluxo de primeiro uso com segredo inicial protegido, sem credencial fixa no repositório, e com rotação/consumo único.
- **Sessão e segurança:** login/logout/expiração, mudança obrigatória de senha, cookie/CSRF/origin e segurança local; todas as mutações sob o writer lease.

**Porta de saída:** os fluxos de primeiro uso, sessão existente, login, logout, alteração de senha, perfil, progresso e segurança local precisam ser exercitados em banco temporário e no Tauri empacotado, sem headers internos e sem upstream. Até lá, autenticação é bloqueador de ativação padrão do runtime nativo.


## 10. Auditoria detalhada 2 — SQLite, persistência e writers

**Resultado:** a camada Rust possui repositórios de leitura e escrita e um coordenador de lease, mas o runtime nativo inicializa sem escritores. A migração transacional foi implementada como API de biblioteca, ainda sem integração ao startup. Nenhum banco real foi alterado nesta auditoria.

### 10.1 Mapa dos bancos e proprietários

| Armazenamento | Caminho/configuração observada | Conteúdo confirmado | Proprietário no desenho atual | Situação Rust |
|---|---|---|---|---|
| Banco principal | `CALMON_SQLITE_PATH`; senão `SQLITE_DATA_DIR/brain.db`; fallback `.calmon-brain/brain.db` | Estado central do produto: autenticação/sessões, snapshots de estado, chat, agentes, workflows, integrações, cofre e outros domínios | Banco central do Calmon Studio | `ReadOnlyDb` abre read-only/query_only; repositórios de escrita usam conexões curtas sob lease quando o domínio é ativado |
| Banco de memória por perfil | `<data_dir>/workspaces/<slug>/state.db` | `memory_entries`, `markdown_memory_files`, `memory_chunks`, `memory_embeddings`; FTS5 e vetores | Workspace de cada perfil | `WorkspaceMemoryStore` tem DDL e operações portadas; abertura gravável condicionada à feature `writer`; não foi comprovada integração completa do registry no startup nativo |
| Banco RAG do worker | `PYTHON_WORKER_DATA_DIR/brain_rag.db`; padrão `.calmon-brain/python-worker/brain_rag.db` | Dados próprios do pipeline RAG/SQLAlchemy | Serviço Python | Fora do pool Rust principal; permanece sob responsabilidade do worker |
| Índice vetorial Chroma | `CHROMA_PERSIST_DIR`; padrão `.calmon-brain/python-worker/chroma` | Persistência vetorial do worker | Serviço Python | Não é SQLite nem é gerido pelo `calmon-storage` |
| Arquivos Markdown de memória | Diretório do perfil em `workspaces/<slug>/` | `SOUL.md`, `MEMORY.md`, `USER.md` e arquivos de memória | Workspace/perfil | Operações existem em `WorkspaceMemoryStore`; caminho e ciclo de vida precisam ser ligados ao runtime |

**Limite importante:** o inventário de tabelas do banco principal ainda precisa ser fechado por domínio. A documentação e os nomes dos repositórios indicam áreas, mas não autorizam afirmar uma lista completa de tabelas sem confrontar DDL/migrações e SQL efetivamente usado.

### 10.2 Acesso ao banco principal

- `ReadOnlyDb::connect_from_env()` resolve o caminho por `CALMON_SQLITE_PATH` / `SQLITE_DATA_DIR`, exige arquivo existente e abre com `read_only(true)` + `PRAGMA query_only=true`.
- O pool tem no máximo quatro conexões e `busy_timeout` de cinco segundos.
- `main.rs` tenta conectar esse banco; se falhar, o processo continua, e rotas dependentes de storage precisam responder indisponibilidade.
- `DomainWriter` adquire lease, verifica epoch, abre a conexão gravável dentro da operação e a fecha antes de liberar o lease. O lease é coordenador de posse por domínio/processo; WAL e busy timeout continuam necessários para serialização SQLite entre processos.
- `calmon-api` compila a feature `calmon-storage/writer`, mas isso **não liga** escritores por si só. Cada domínio só recebe writer quando aparece em `CALMON_RUST_WRITES`.
- O launcher do runtime nativo define `CALMON_RUST_WRITES=""`; portanto, nenhum dos escritores abaixo fica ativo nesse modo.

### 10.3 Domínios com writer configurável

O parser de `CALMON_RUST_WRITES` reconhece 21 domínios:

| Domínio | Writer em `AppState` | Observação |
|---|---|---|
| skills | Sim | Repositório dedicado |
| notebooks | Sim | Repositório dedicado |
| workflows | Sim | Repositório dedicado |
| workspace | Sim | Snapshot central; arquivos/projetos têm dependências adicionais |
| knowledge | Sim | Memórias/documentos e snapshots |
| packs | Sim | Estado/catálogo persistido |
| maestro | Sim | Cache/playbooks e dados do domínio |
| remote-control | Sim | Lease de posse; as operações documentadas não gravam no SQLite |
| studios | Sim | Repositório dedicado |
| studio-extensions | Sim | Repositório dedicado |
| agents | Sim | Repositório e gateway/control-plane |
| chat | Sim | Sessões, mensagens e uso |
| security | Sim | Estado e auditoria |
| voice | Sim | Configuração push/dispositivos; nem todo fluxo de voz é SQLite |
| assistant | Sim | Sessões, governança, memórias, filas e notificações |
| brain | Sim | Identidade, perfis e registro MCP |
| integrations | Sim | Conectores/contextos |
| models | Sim | Metadados e referências ao cofre |
| brand-kits | Sim | Kits de marca |
| presentations | Sim | Apresentações |
| auth | Sim | Usuários/sessões e segurança local |

A lista descreve a capacidade de configuração, não paridade comprovada. A flag também não transforma automaticamente todos os endpoints do domínio em operações persistentes; cada handler precisa ser conferido.

### 10.4 Repositórios e tabelas comprovados neste recorte

| Área | Banco/tabelas confirmados | Operações identificadas | Situação |
|---|---|---|---|
| Workspace de projetos | Banco principal; `app_state_snapshots` nos namespaces `workspace_projects`, `ide_files`, `ide_checkpoints`, `project_memories` | Excluir projeto, adicionar memória, rollback, dockerize, gravar arquivo; transação `BEGIN IMMEDIATE` | Repositório Rust presente; handlers dependem do writer `workspace`; algumas rotas IDE continuam com dependências de evento/auditoria fora desse repositório |
| Registro de perfis | Banco principal; `agent_workspaces`, `audit_logs` | Listar/obter perfil; criar/ativar perfil e auditar | `WorkspaceRegistry` implementado; mutações condicionadas à feature `writer`; integração com rotas/startup nativo ainda não demonstrada |
| Memória por perfil | Cada `state.db`; `memory_entries`, `markdown_memory_files`, `memory_chunks`, `memory_embeddings` | Salvar Markdown, CRUD de entradas, substituir chunks, estatísticas | DDL e store presentes; abertura gravável condicionada à feature `writer`; precisa de integração de ciclo de vida e lease por banco de perfil |
| Migrações | Banco em que o chamador abrir a conexão | Ledger `calmon_schema_migrations`, checksum SHA-256, baseline explícito, transação | Runner público implementado; não chamado por `main.rs` nem pelo startup Tauri |
| Recuperação | Banco SQLite informado pelo chamador | quick_check, integrity_check, fingerprint e verificação de backup; operações destrutivas de recuperação ficam condicionadas a feature de teste | Inspeção read-only disponível; não há política automática ligada ao startup |

### 10.5 Migrações: estado real

- `migrations.rs` oferece `run_migrations` e `baseline_existing_schema`, com transação `IMMEDIATE`, ledger, checksum e recusa de baseline implícito.
- `lib.rs` exporta essas funções publicamente.
- A busca no startup confirma que `main.rs` apenas conecta `ReadOnlyDb`; não executa runner nem baseline.
- Não existe neste recorte um catálogo versionado das migrações Rust do schema principal pronto para execução. O runner é infraestrutura, não uma migração completa do banco.
- Nenhuma migração foi executada em banco real. Não criar ledger nem atualizar `user_version` até inventariar o schema legado, gerar fingerprint verificável e preparar backup restaurável.

### 10.6 Riscos e decisões

1. **Não ativar writers globalmente.** O modo nativo permanece read-only até cada domínio possuir matriz de tabelas, handler, lease, transação, rollback e teste de equivalência.
2. **Lease para bancos por perfil.** O coordenador atual deriva o diretório do banco principal. É necessário demonstrar como o mesmo protocolo evita dois escritores simultâneos em cada `workspaces/<slug>/state.db`; não assumir que o lease de `brain.db` protege automaticamente arquivos SQLite separados.
3. **WorkspaceRegistry ainda precisa de integração.** A API de storage existe, mas o caminho de criação/ativação/abertura de perfis não foi comprovado como parte do ciclo de vida nativo.
4. **Separação Python/Rust.** `brain_rag.db` e Chroma pertencem ao worker Python. Não os fundir ao `brain.db` nem permitir que o Rust os migre sem uma decisão arquitetural explícita.
5. **Alinhamento de diretórios.** O launcher injeta `PYTHON_WORKER_DATA_DIR`; verificar em execução futura que o worker e o pacote Tauri resolvem o mesmo diretório persistente em Windows e Linux.
6. **Comentários obsoletos.** `workspace_memory.rs` e `workspace_registry.rs` ainda dizem que os módulos não são reexportados, mas `lib.rs` já os exporta. Corrigir documentação em uma alteração separada.
7. **Firebase retirado do produto nesta branch.** A autenticação e os perfis seguem pelo fluxo local/API + SQLite; o endpoint e os consumidores legados foram removidos. A revisão de referências históricas da documentação continua separada.
8. **Nenhuma alteração de dados.** Não executar migrações, baseline, recuperação, quarentena ou writers em bancos reais nesta etapa.

### 10.7 Próximo passo técnico

Concluir a autonomia de autenticação: integrar o writer auth ao runtime nativo somente após revisar bootstrap, sessão, criação do primeiro usuário e migração de credenciais; depois auditar as rotas de chat, assistant e brain, cruzando repositórios, filas duráveis, snapshots, estado volátil e dependências do worker Python.

**Limites desta entrega:** leitura estática dos arquivos da branch; sem compilação, `cargo fmt`, `cargo test` ou `cargo clippy`; sem banco real; sem alteração de rotas, writers ou dados.


## 11. Auditoria detalhada 3 — chat, assistente e cérebro

**Resultado:** os três domínios possuem repositórios Rust substanciais e rotas Axum. Isso não equivale a autonomia funcional: as mutações dependem dos writers por domínio; a inferência principal depende de configuração/provedor; parte do contexto ainda chega por projeções internas; e o Cérebro combina banco central, bancos por perfil, worker Python, MCP e estado volátil.

### 11.1 Chat — conversas e execuções

**Persistência confirmada no banco principal**

- `chat_sessions`: sessão, dono, título, modo, fixação, pasta, projeto, configurações e timestamps.
- `chat_messages`: mensagens, branch ativo, papel, conteúdo, agente, anexos, telemetria, citações e timestamps.
- `chat_messages_fts`: índice FTS5 usado na busca, com fallback para `LIKE`.
- `app_tasks`: tarefas persistidas, lidas no modo standalone; a projeção legada de `tasksList` ainda pode chegar por header no modo compatibilidade.
- `agent_runs`, `agent_run_steps`, `run_artifacts`, `sandbox_sessions`: repositório separado de execuções duráveis, no mesmo banco principal.

**Rotas e dependências verificadas**

| Operação | Persistência/estado | Disponibilidade no nativo atual |
|---|---|---|
| Listar, detalhar, pesquisar e exportar sessões | Leitura de `chat_sessions` e `chat_messages` | Leitura disponível com SQLite e sessão; detalhe ainda espera `X-Calmon-Chat-Tasks` para reproduzir tarefas da sessão |
| Alterar, excluir, bifurcar e trocar branch | Escrita transacional em sessões/mensagens | Não disponível: exige writer `chat` |
| `GET /tasks` | Header interno se presente; sem header, lê `app_tasks` do SQLite | Leitura standalone disponível, mas não representa automaticamente toda a lista volátil antiga |
| Enviar mensagem / streaming | Loop de inferência + gravação do turno | Só é registrado quando `AppState.assistant_loop` está configurado; gravação exige writer `chat` |
| Consultar runs e estatísticas | `agent_runs`, passos, artefatos e sessões de sandbox | Leituras disponíveis com SQLite; resultados dependem da existência e integridade dessas tabelas |
| Retomar run / executar sandbox | Estado durável + execução de processo e atualização de run | Exige writer `chat` e capacidades do sandbox; não habilitado no runtime nativo atual |

**Bloqueios**

1. `GET /chat/sessions/:id` ainda recebe tarefas da sessão via `X-Calmon-Chat-Tasks`; sem esse header a rota retorna indisponibilidade, embora o detalhe principal esteja no SQLite.
2. O envio/streaming depende de `CALMON_RUST_ASSISTANT_LOOP` e de um provedor OpenAI-compatible. O código do loop usa `OpenAiClient`; não reproduz por si só a seleção multi-provedor Gemini/Ollama nem todas as capacidades do runtime anterior.
3. O loop de ferramentas usa o gateway/control-plane, mas a orquestração, o contexto, a busca web, geração de mídia, quarentena/pausa de agentes e algumas integrações ainda têm diferenças declaradas.
4. As mutações de sessão e a persistência do turno não ficam disponíveis sem `CALMON_RUST_WRITES=chat`; o launcher nativo atual limpa essa flag.
5. O comentário de topo em `calmon-storage/src/chat.rs` ainda marca `POST /chat` e `POST /chat/stream` como adiados, mas o router em `routes/chat.rs` registra ambos quando `assistant_loop` está presente. O status correto é **implementação condicional/parcial**, não ausência total; atualizar o comentário depois de fechar o contrato e os testes.

### 11.2 Assistente — sessões, governança e automações

**Tabelas identificadas pelo repositório e pelos handlers**

- `assistant_sessions` e `assistant_session_messages`: sessões e histórico do assistente.
- `assistant_governance_prefs`: nível de autonomia e modo de privacidade por usuário.
- `offline_semantic_cache`: cache/memórias semânticas do assistente.
- `assistant_privacy_audit`: auditoria de privacidade e mudanças de governança.
- `offline_sync_queue`: fila de ações pendentes de sincronização.
- `assistant_intent_notifications`: notificações e confirmações de intenção.
- `assistant_automations`, `assistant_automation_runs`, `assistant_automation_outbox`: regras, execuções e outbox de automações.
- `assistant_pin_vault`: cofre PIN; usa writer `security`, não o writer geral `assistant`.

**Disponibilidade**

- Leituras de sessões, governança, memórias, auditoria, backup, fila, notificações e automações estão registradas em rotas Rust.
- Mutações de sessões, governança, cache, fila, restauração, notificações e automações são registradas apenas com writer `assistant`.
- PIN e verificação do PIN são registrados juntos apenas com writer `security`.
- Com o runtime nativo atual, esses writers estão desligados; portanto, as rotas de mutação não estão disponíveis.
- O loop de comandos do assistente é uma dependência separada: o repositório SQLite não substitui inferência, ferramentas, aprovações nem streaming.

**Riscos**

1. O estado de métricas e parte da atividade do assistente vivem em memória; reiniciar o processo zera esses snapshots.
2. Automações possuem persistência e outbox, mas efeitos externos (rede, sistema, conectores) precisam de idempotência, retomada e política de falha revisadas individualmente.
3. A fronteira entre writer `assistant` e writer `security` precisa permanecer explícita para evitar que uma flag libere operações do cofre por engano.
4. As rotas adiadas de Excel/binário, conectores de rede, briefing externo e controle de sistema não devem ser consideradas cobertas só porque o router do assistente existe.

### 11.3 Cérebro — perfis, memória, MCP e scheduler

**Persistência identificada**

| Área | Tabelas/arquivos | Operações Rust |
|---|---|---|
| Identidade e perfis | `brain_identity`, `brain_profiles`, `audit_logs` | Ler identidade/perfis; alterar identidade, criar/ativar/remover perfil e registrar saúde |
| MCP | `mcp_servers`, `mcp_tool_logs` | Listar, cadastrar, aprovar, descobrir, invocar e remover servidores; registrar logs |
| Workspaces | `agent_workspaces` no banco principal; diretório `workspaces/<slug>/state.db` | Listar/criar/ativar perfil e abrir store de memória |
| Memória do perfil | `memory_entries`, `markdown_memory_files`, `memory_chunks`, `memory_embeddings` no `state.db` | Markdown, CRUD de memória, indexação, estatísticas e busca |
| Filas por sessão | `session_lane_jobs` + `SessionLaneQueue` em memória | Snapshot de fila e execução serial; persistência/recuperação precisam ser diferenciadas |
| Agendamentos | `scheduled_jobs` e estado do `SchedulerDaemon` em memória | CRUD de jobs, tick e execução |
| Canais | `channel_bindings` | CRUD, teste de resposta e webhook de entrada |
| Execuções | `agent_runs`, `agent_run_steps`, `run_artifacts`, `sandbox_sessions` | Repositório durável compartilhado com o subsistema de runs do chat |
| Backup | Arquivos em diretório derivado do banco | Backup via SQLite e listagem de artefatos |

**Dependências externas e de runtime**

- O worker Python fornece embeddings, vetorização, busca RAG e extração de fatos. O worker mantém o próprio `brain_rag.db` e Chroma; a memória do perfil no produto é gravada no `state.db` do workspace. São stores diferentes e não devem ser confundidos.
- O runtime MCP executa descoberta/invocação por stdio ou HTTP; o cadastro SQLite não prova que cada servidor está disponível nem que o processo filho pode ser iniciado em Windows/Linux.
- O scheduler combina `scheduled_jobs` persistido com daemon, filas e execução em memória. É necessário provar recuperação após encerramento abrupto, não apenas leitura do cadastro.
- Sandbox, artefatos, ZIP, canais e callbacks possuem dependências de filesystem, SO, rede e eventos.

**Bloqueios específicos**

1. `GET /brain/schema` exige explicitamente writer `brain`, pois a coleta também abre o workspace ativo e pode inicializar `state.db`. Logo, nem todas as rotas GET do Cérebro são read-only no efeito total.
2. O acesso ao workspace ativo e à memória depende do lease `brain`; o coordenador atual é derivado do caminho de `brain.db`. Não foi demonstrado que esse lease, sozinho, serializa todos os acessos a bancos `state.db` separados.
3. A criação/ativação do perfil envolve registro central, diretório, banco próprio e arquivos Markdown. A operação precisa de rollback compensatório caso uma etapa de filesystem falhe depois da transação SQLite, e de teste para colisões/encerramento.
4. O daemon do scheduler é iniciado no fluxo de startup do Axum. Antes de assumir posse nativa, confirmar a condição de ownership, evitar dois daemons simultâneos e provar que o shutdown encerra o loop sem perder jobs.
5. O worker pode usar transporte HTTP FastAPI ou ponte stdio; os dois caminhos não são equivalentes em todos os métodos. A busca RAG HTTP e a busca híbrida stdio podem produzir resultados diferentes.
6. O inventário do router marca operações de MCP e scheduler como migradas, mas isso não prova paridade de execução em processo empacotado nem persistência/recuperação dos efeitos.

### 11.4 Estado volátil versus estado durável

| Estado | Local atual | Decisão necessária |
|---|---|---|
| Histórico de chat | SQLite | Manter durável e isolado por usuário local |
| Runs, passos e artefatos | SQLite + arquivos confinados | Persistir estado e validar reconciliação dos arquivos |
| Tarefas da UI (`tasksList`) | SQLite `app_tasks` + projeção antiga em memória | Definir uma única fonte de verdade; remover dependência de header legado |
| Métricas e atividade de chat | Memória do processo | Aceitar como telemetria transitória ou persistir apenas o que for necessário |
| Lane queue | Fila em memória + tabela de jobs | Definir se jobs pendentes sobrevivem a reinício e como são recuperados |
| Scheduler | Cadastro SQLite + daemon em memória | Persistir estado de execução, lease e retomada idempotente |
| Aprovações do gateway | Estado do control plane | Definir validade, expiração e recuperação após reinício |
| Worker Python jobs | Fila em memória do worker | Documentar como transitórios ou criar persistência durável se forem tarefas do usuário |

### 11.5 Decisões para a arquitetura nativa

1. **Fonte de verdade local:** SQLite principal para estado do produto; SQLite separado por workspace para memória/indexação de perfil; stores Python separados apenas para dados internos do worker.
2. **Chat:** remover a dependência de headers internos de tarefas e consolidar a persistência de tarefas no banco. Fechar a persistência do turno, anexos, citações, telemetria e runs antes de habilitar o loop por padrão.
3. **Inferência:** o loop Rust precisa de seleção de provedor/modelo, política local/online, timeouts, streaming, cancelamento e fallback explícitos; não assumir que OpenAI-compatible cobre toda a matriz.
4. **Assistant:** habilitar mutações somente após equivalência dos repositórios e autorização por sessão; manter cofre PIN separado no domínio security.
5. **Brain:** separar a posse do banco central da posse dos bancos de perfil, ou formalizar um coordenador único que cubra todos os arquivos SQLite envolvidos.
6. **Jobs:** classificar cada fila como transitória ou durável e implementar recuperação antes de assumir scheduler e automações no desktop.
7. **Firebase:** não é requisito nem alternativa de autenticação. O fluxo local de identidade/sessão deve ser concluído sem Firebase.

**Limites desta entrega:** leitura estática dos routers e repositórios; não houve compilação, `cargo fmt`, `cargo test`, `cargo clippy`, execução de inferência, inicialização real de worker/MCP/scheduler nem acesso a bancos reais.


## 12. Auditoria detalhada 4 — WebSocket e eventos em tempo real

**Resultado:** existe implementação WebSocket nativa em Rust, incluindo handshake RFC 6455, autenticação por sessão SQLite, heartbeat, hub de clientes e parte dos comandos. Contudo, o modo nativo não ativa essa implementação por padrão; o fluxo depende de `CALMON_RUST_WS=1`. O contrato completo de eventos e a segurança de sessões durante conexões longas ainda precisam de validação.

### 12.1 Topologia observada

- `AppState::native_ws` só fica verdadeiro quando existe `FrontdoorConfig` e `CALMON_RUST_WS=1`.
- O runtime nativo configura `CALMON_AXUM_STANDALONE=1`, o que cria `FrontdoorConfig` sem upstream; porém não define `CALMON_RUST_WS=1` no launcher atual.
- `lib.rs` registra `/ws` apenas quando `frontdoor` está ativo.
- No standalone com a flag WS desligada, `proxy_ws` responde 501: WebSocket não disponível. Com `CALMON_RUST_WS=1`, o Axum tenta atender localmente.
- A ponte `POST /internal/realtime/broadcast` só é registrada como endpoint local quando `native_ws` está ativo e há `CALMON_INTERNAL_EVENT_TOKEN`; caso contrário, o endpoint é bloqueado.
- `RealtimeHub` mantém os clientes no processo e distribui quadros `{type,payload,timestamp}` para todos ou por sessão/usuário.

### 12.2 Handshake e autenticação

Implementação observada em `frontdoor/ws.rs`:

- Exige método GET e valida `Upgrade`, `Connection`, `Sec-WebSocket-Version: 13` e `Sec-WebSocket-Key`.
- Valida `Origin` contra a allowlist quando o header está presente.
- Aceita credencial explícita de sessão, Bearer ou cookie, na precedência definida pelo helper de autenticação; não aceita token na query string.
- Consulta a sessão persistida no SQLite e confirma que o usuário está ativo antes de responder 101.
- Sem credencial responde 401; sem storage local e com credencial, o código tenta o túnel legado, que não existe no standalone.
- O cliente é registrado no hub com username e session_id; é removido no fechamento da conexão.

**Bloqueio ligado à autenticação:** o handshake depende de uma sessão válida já persistida. Como o runtime nativo ainda não tem o fluxo completo de criação/login/logout de sessão, não é possível declarar o WebSocket nativo utilizável de ponta a ponta num primeiro uso limpo.

### 12.3 Protocolo, mensagens e limites

| Capacidade | Situação observada |
|---|---|
| Handshake RFC 6455 | Implementado em Rust, sem dependência de protocolo WebSocket externo |
| Frames texto/binário, fragmentação, controle e close | Codec próprio presente; limites e validação UTF-8 implementados |
| Quadro inicial `connected` | Enviado após conexão |
| Heartbeat | Ping a cada 30 s; encerra após 75 s sem bytes recebidos |
| Eventos de broadcast e direcionados | Hub por sessão/usuário implementado |
| `ping` / `pong` | Tratado no servidor Rust |
| `live.*` | Transporte nativo; depende de worker Python para transcrição e do loop Rust para resposta de texto |
| `remote_input` | Implementado por HostControl, com restrição de papel admin |
| `terminal_exec` | Implementado pelo sandbox com allowlist, sem shell genérico |
| `live.*` com fallback de nuvem | Não reproduz toda a cascata de provedores anterior |
| `permessage-deflate` | Não implementado |
| Subprotocolos WebSocket | Não negociados |
| Mensagens desconhecidas | Ignoradas, como no contrato legado |

O limite máximo de mensagem configurado é 100 MiB. É um teto alto para um desktop local-first e precisa ser revisto por tipo de evento, principalmente para áudio e payloads JSON.

### 12.4 Riscos técnicos

1. **Ativação ausente no launcher:** o modo nativo prepara standalone, mas não liga explicitamente `CALMON_RUST_WS=1`; assim, o caminho WS permanece em 501 por padrão.
2. **Sessão sem revalidação contínua:** o hub declara que não consulta SQLite nem fecha sockets; a revalidação de sessão fica com o chamador. No código inspecionado, a autenticação acontece no handshake. Revogar ou expirar uma sessão durante uma conexão pode não encerrar imediatamente o socket.
3. **Canais sem limite:** o hub e o writer usam canais `mpsc::unbounded_channel`. Um cliente lento pode acumular quadros em memória sem backpressure; precisa de limite por cliente, política de descarte/fechamento e métricas.
4. **Tarefas Live:** mensagens `live.*` são executadas em tarefas separadas para permitir barge-in. É necessário testar cancelamento, encerramento da conexão, limite de tarefas simultâneas e cleanup do worker.
5. **Eventos não persistidos:** o hub é memória do processo; broadcast não é fila durável. Eventos enviados sem cliente conectado são perdidos, por desenho. Confirmar quais eventos são transitórios e quais exigem recuperação.
6. **Integração com o resto da aplicação:** `emit_realtime` usa o hub local quando WS nativo está ativo; caso contrário, usa a ponte HTTP. No standalone, a ponte externa não pode ser pressuposta.
7. **Diferenças de protocolo:** ausência de compressão e subprotocolos pode afetar clientes que negociem essas extensões; confirmar o comportamento do frontend desktop ativo.
8. **Permissões do host:** `remote_input` e `terminal_exec` precisam de teste separado em Windows e Linux, incluindo usuário sem privilégios, sandbox, allowlist e encerramento do processo.

### 12.5 Critérios para ativar WebSocket no runtime nativo

- [ ] O launcher define explicitamente a política de ativação WS, sem depender de variável acidental herdada do shell.
- [ ] Login/bootstrap local emite sessão válida e o handshake funciona no primeiro uso.
- [ ] Origin allowlist, cookies, Bearer, sessão expirada, usuário inativo e revogação foram exercitados.
- [ ] Revogação/logout fecha conexões ativas ou a conexão revalida sessão em intervalo definido.
- [ ] Backpressure limita memória por cliente e fecha consumidores lentos.
- [ ] Broadcast, alvo por sessão/usuário, connected, ping/pong, close e reconexão são verificados.
- [ ] Cada mensagem Live tem cancelamento, limites e cleanup.
- [ ] Comandos de host e sandbox passam por matriz Windows/Linux e autorização.
- [ ] Frontend desktop ativo não depende de compressão/subprotocolos ausentes.
- [ ] O processo encerra todas as conexões, tarefas e canais sem deixar tarefas órfãs.

**Decisão:** não ligar WebSocket automaticamente nesta etapa. Manter a flag desligada até fechar autenticação, backpressure, revogação de sessão e matriz de mensagens. Não há necessidade de remover o hub; ele é uma base útil, mas ainda não uma prova de paridade operacional.

**Limites desta entrega:** leitura estática de `frontdoor/ws.rs`, `ws_protocol.rs`, `control_plane/realtime.rs`, `event_bridge.rs`, `state.rs` e `lib.rs`; sem cliente WebSocket real, sem teste de carga, sem teste de reconexão, sem compilação e sem execução de comandos no host.


**Atualização 31/12/2026:** `SqliteControlPlaneAuditSink` foi ligado ao gateway sob `CALMON_RUST_WRITES=security`; grava `audit_logs` através do `DomainWriter`/lease. Limitação conhecida: o contrato síncrono `AuditSink::append` não devolve erro ao gateway, e o histórico não é hidratado no buffer de auditoria do gateway no startup. Aprovações continuam voláteis. Não considerar persistência integral do Control Plane concluída.

## 13. Auditoria detalhada 5 — agentes e Control Plane

**Resultado:** a camada de agentes e o Control Plane possuem código Rust significativo, mas ainda dependem de projeções de estado e têm persistência incompleta. O gateway central executa capacidades com política, aprovação, undo e auditoria, porém seus principais ledgers permanecem em memória; não existe writer dedicado `control-plane` no runtime atual.

### 13.1 Agentes — catálogo, configuração, memória e histórico

**Persistência observada no banco principal**

- `app_state_snapshots` com namespaces `agents_list`, `skills_list`, `agent_versions`, `agent_routes` e `agent_memories`.
- `agent_references`, `agent_cores` e tabelas de histórico/execução, conforme operações específicas.
- `agent_conversation_history` para histórico consultável por dono.
- Os registros de execução durável ficam em `agent_runs`, `agent_run_steps`, `run_artifacts` e `sandbox_sessions`, via `DurableRunsRepository`.

**Rotas e disponibilidade**

| Grupo | Dependência observada | Situação no modo nativo atual |
|---|---|---|
| Catálogo `GET /agents`, detalhe e versões | Headers internos `X-Calmon-Agents-List`, `X-Calmon-Agent-Versions` | Não independente; sem projeções internas, leitura pode retornar 503 |
| Rotas por agente | Header `X-Calmon-Agent-Routes` nas leituras; snapshot para persistência | Leitura depende de projeção; mutações dependem writer `agents` |
| Memórias de agentes | Header `X-Calmon-Agent-Memories` e namespace `agent_memories` | Leitura ainda depende de projeção; mutações dependem writer `agents` |
| Histórico | `agent_conversation_history` por dono | Leitura SQLite disponível com sessão/storage |
| Referências | `agent_references` | Leituras SQLite disponíveis; escrita avulsa continua adiada por envolver arquivos e auditoria |
| Pacotes/núcleos | `agent_cores`, `agent_references`, arquivos do workspace, blueprint e semeadura | Parte das rotas continua adiada por efeitos combinados em banco e filesystem |
| CRUD de agentes e skills | Snapshots `agents_list`, `skills_list`, `agent_versions` | Mutação registrada sob writer `agents`; indisponível no launcher nativo atual |
| Playground, task e stream | `AssistantRuntime` + histórico + writer `agents` para parte dos fluxos | Dependem do loop de IA; stream/task também dependem do writer |

**Bloqueios**

1. Cinco headers internos mantêm a projeção de estado legado: agentes, versões, rotas, memórias e configuração híbrida. O standalone precisa carregar esses dados diretamente de SQLite e remover o contrato de header.
2. O domínio mistura snapshots JSON com tabelas relacionais e arquivos do workspace. Isso não é necessariamente incorreto, mas precisa de modelo de dados e transações explícitos para evitar atualização parcial.
3. CRUD e rollback alteram mais de um namespace; import de pacote altera núcleos/referências; escrita de referência também altera arquivos e auditoria. O lease de um domínio não torna automaticamente essas operações atômicas entre SQLite e filesystem.
4. A semeadura/provisão de agentes não pode acontecer implicitamente em GET sem política de migração e recuperação. O próprio inventário de rotas adia endpoints que semeiam ou criam arquivos.
5. Playground/stream dependem do mesmo loop OpenAI-compatible descrito na auditoria de chat; não há paridade completa de seleção multi-provedor nem de todas as ferramentas.

### 13.2 Control Plane — gateway e execução de capacidades

**Base existente**

- Manifesto de capacidades embutido por `include_str!` em `control_plane_manifest.json`; carregado uma vez em `CapabilityRegistry`.
- `ToolGateway` centraliza validação de schema, política, kill switch, aprovação humana, execução, undo, auditoria e métricas.
- `GatewayExecutor` é o caminho usado pelo loop de ferramentas; o modelo não chama handlers diretamente.
- `control_plane/domains` registra domínios de navegação, sistema, contexto, memória, Live, proatividade, agentes, criativo, design, conhecimento, mídia, QA, app builder, backend e workflows.
- As rotas REST de capabilities, comandos, aprovações, undo, contexto, memória, proatividade, autonomia e MCP estão registradas no Axum; streaming do assistente é condicional ao loop de IA.

**Persistência real do gateway**

O código de `ToolGateway::new` inicializa em memória:
- `ApprovalStore` — aprovações;
- `UndoLedger` — histórico de reversão;
- `AuditLog` — auditoria;
- buffer de métricas (limite 2.000);
- kill switch;
- overrides de autonomia.

O próprio módulo documenta esses estados como memória do processo. Existe a interface `set_audit_sink`, mas a construção padrão em `state.rs` não liga um sink SQLite; a busca no código da branch encontrou apenas a definição do método. O comentário de arquitetura da rota ainda descreve persistência de aprovações/auditoria/resumos/métricas como trabalho futuro sob lease.

**Writers e domínios**

- Não existe domínio `control-plane` em `KNOWN_WRITE_DOMAINS` nem campo `control_plane_writer` em `AppState`.
- `DomainWriters` injeta apenas `studios` e `workflows` para os domínios de capacidades, enquanto `AgentsDomainState` recebe writer próprio.
- Alguns handlers de capacidades fazem operações persistentes por esses writers; a maioria dos estados de navegação, contexto, memória de sessão, Live, proatividade, criativo, design, conhecimento, mídia e QA vive em memória.
- Isso significa que “rota migrada” não implica “estado durável” nem recuperação após reinício.

### 13.3 Riscos de execução e segurança

1. **Aprovações voláteis:** aprovação pendente desaparece ao reiniciar. Uma ação que aguardava confirmação humana não pode ser retomada com segurança sem persistir estado, hash da entrada, dono, capacidade, expiração e decisão.
2. **Undo volátil:** o ledger de reversão desaparece ao reiniciar; não prometer undo após encerramento do app.
3. **Auditoria volátil:** registros e métricas do gateway podem ser perdidos. A trilha de auditoria precisa ser durável para operações sensíveis do desktop.
4. **Kill switch volátil:** o estado volta ao default no boot. Definir se deve iniciar sempre desligado por segurança ou recuperar o estado persistido; nunca herdar um estado ambíguo.
5. **Autonomia volátil:** overrides podem desaparecer e alterar o nível de autorização efetivo após reinício; persistir e validar por usuário/capability antes de liberar ações.
6. **Domínios mistos:** efeitos em arquivos, SO, banco e rede exigem idempotência e compensação; transação SQLite sozinha não reverte efeitos externos.
7. **Manifesto gerado:** o JSON embutido permite execução sem runtime legado, mas o processo de geração e a validação de capabilities devem se tornar parte explícita do build Rust-first, com revisão de risco e permissões.
8. **Single-user:** mesmo sem multiusuário, cada ação precisa de owner/session local, autorização por papel, aprovação para operações de risco e auditoria persistente; single-user não equivale a execução irrestrita.

### 13.4 Decisões necessárias antes de habilitar o Control Plane nativo

- Persistir aprovações, decisões, undo, auditoria, métricas selecionadas, overrides de autonomia e kill switch em tabelas próprias.
- Definir schema e migrações auditáveis antes de ativar qualquer writer; manter histórico e capacidade de recuperação.
- Adotar uma transação/serviço de execução que registre intenção antes do efeito externo e resultado depois, com idempotency key e estado recuperável.
- Separar capacidades puras, capacidades SQLite e capacidades de filesystem/SO/rede; cada grupo precisa de política, timeout, autorização e estratégia de rollback.
- Eliminar headers internos como fonte de verdade de catálogo/estado dos agentes; ler e gravar diretamente pelos repositórios Rust.
- Ligar o manifesto de capabilities a uma revisão estática de risco, permissões e schemas; nenhuma capacidade pode elevar a própria autonomia.
- Definir comportamento de boot para aprovações pendentes, undo incompleto, runs interrompidos, kill switch e jobs em execução.

**Decisão:** não habilitar o Control Plane como executor autônomo padrão ainda. O gateway é uma boa base de execução, mas primeiro precisa de persistência durável e recuperação segura. Não habilitar writers nem alterar handlers nesta auditoria.

**Limites desta entrega:** leitura estática dos routers de agentes/Control Plane, repositórios, gateway, registry, executor, estado e registro de domínios; sem invocar capabilities reais, sem execução de ferramentas no host, sem teste de aprovação/undo após reinício, sem compilação e sem acesso a banco real.


## 14. Auditoria detalhada 6 — workspace, knowledge, notebooks e arquivos

**Resultado:** notebooks e knowledge têm repositórios SQLite relativamente completos; workspace ainda depende fortemente de headers internos para leituras; e as rotas que processam arquivos/fontes têm diferenças relevantes entre o caminho compatibilidade e o standalone. O armazenamento de artefatos local confinado existe, mas precisa de atomicidade entre arquivo e metadados.

### 14.1 Notebooks

**Tabelas confirmadas**

- `assistant_folders`: pastas de notebook por usuário.
- `assistant_folder_sources`: fontes vinculadas a uma pasta, com tipo, conteúdo e seleção.
- `assistant_folder_deliverables`: entregas geradas para uma pasta.

**Rotas**

- Quatro leituras: listar pastas, fontes, entregas e consultar conteúdo/ranking.
- Sete mutações: criar/excluir pasta, adicionar/upload/alterar/excluir fonte e criar entrega.
- Leituras consultam SQLite read-only e filtram por `username` da sessão.
- Mutações usam `NotebooksRepository`, transação `BEGIN IMMEDIATE` e writer `notebooks`; não estão disponíveis no launcher nativo atual.

**Dependências ainda não portadas integralmente**

1. Adicionar fonte do tipo link depende de fetch HTTP e limpeza de HTML no caminho antigo; o Axum valida URL pública e persiste, mas não reproduz o fetch completo no standalone.
2. Upload completo de XLSX e extração/transcrição de áudio não está coberto pelo subset local do Axum; o caminho compatibilidade ainda preparava conteúdo antes de encaminhar.
3. É necessário definir pipeline local para PDF/DOCX/XLSX/áudio, limites por tipo, MIME real, tamanho, timeout, limpeza de temporários e cancelamento.
4. A consulta de notebook usa ranking híbrido local/puro, mas precisa de prova com conteúdo real e comparação de citações/ordem, não apenas presença da rota.

### 14.2 Knowledge e memórias do Segundo Cérebro

**Persistência confirmada**

- `app_state_snapshots['knowledge_docs']`: lista persistida de documentos.
- `knowledge_documents`: espelho relacional upsert-only dos documentos indexados.
- `app_state_snapshots['brain_memories']`: memórias manuais/destiladas, com corte de 300.
- `app_state_snapshots['security_flags']`: preferências/flags do domínio.
- O repositório `KnowledgeRepository` lê e grava essas estruturas com transações; as escritas dependem do writer `knowledge`.

**Rotas e estado**

- Listagem e busca de documentos e listagem de memórias são leituras diretas read-only.
- Indexação de texto, upload, indexação de pasta, exclusão de documento, CRUD/destilação de memórias e alteração de settings são mutações sob writer `knowledge`.
- A federação de assistentes é diferente: peers, mensagens, assets, perfis e memórias de household continuam sendo estado em memória recebido por headers internos.
- As operações de relay/compartilhamento/aceitação de assets permanecem adiadas por dependerem desse estado e de eventos realtime.

**Bloqueios**

1. O conteúdo e o snapshot de documentos são duplicados entre JSON e tabela relacional. Definir fonte canônica e rotina de reconciliação; não remover o espelho sem migração e comparação.
2. `index-folder` lê arquivos locais: o runtime precisa de raiz de dados/raiz autorizada estável, path guard, symlinks, permissões e limites por SO.
3. Upload multipart e extração precisam ser validados no binário empacotado, não apenas em chamadas de teste.
4. `GET /assistants/federation` depende de headers de estado em memória; não está independente para standalone.
5. O embedding determinístico de fallback tem dimensão fixa de 64; isso não é substituto automático do índice vetorial do worker Python nem do embedding por perfil.

### 14.3 Workspace de projetos e IDE

**Snapshots confirmados no banco principal**

- `app_state_snapshots['workspace_projects']`
- `app_state_snapshots['project_memories']`
- `app_state_snapshots['ide_files']`
- `app_state_snapshots['ide_checkpoints']` (cortado em 60 entradas)

O repositório `WorkspaceRepository` porta exclusão de projeto, memórias, rollback, dockerize e gravação de arquivo, persistindo os quatro namespaces em uma única transação SQLite.

**Bloqueio central para standalone**

As leituras de projetos/IDE ainda esperam os headers internos:
- `X-Calmon-Workspace-Projects`
- `X-Calmon-Project-Memories`
- `X-Calmon-Ide-Files`
- `X-Calmon-Ide-Checkpoints`
- `X-Calmon-Vault-Locked`

Sem esses headers, as leituras podem responder 503, mesmo com os snapshots disponíveis no banco. Portanto, a camada de escrita pode ser Rust, mas a tela de workspace ainda não é independente do estado legado.

**Filesystem e segurança**

- `GET /workspace/projects/:id/file` combina estado recebido por header e arquivo do disco.
- Escritas de arquivo possuem path guard, bloqueio de caminhos sensíveis/bancos, Vault Lock, allowlist de extensões e checkpoints.
- `POST /ide/apply` e restore de checkpoint registram auditoria e emitem evento realtime; sem WS nativo, o evento dependia de ponte externa.
- `POST /workspace/symbols` usa o worker Python e restringe o caminho ao cwd do processo; a raiz precisa ser substituída por um diretório de workspace explícito e persistente, não pelo diretório corrente acidental do processo.

### 14.4 Arquivos e artefatos

**Armazenamento de artefatos de runs**

- `LocalConfinedStorage` grava sob diretório-base confinado, com chave relativa por usuário/run/arquivo, path traversal guard e SHA-256.
- O recibo registra driver, storage key, tamanho, hash e MIME.
- O driver observado é `local_confined`; S3/MinIO/GCS não fazem parte deste caminho local.

**Riscos observados**

1. O arquivo é gravado com `std::fs::write` no destino final. Não há, neste método, escrita em arquivo temporário + rename atômico.
2. O armazenamento do arquivo e a inserção/atualização do registro SQLite são operações separadas; uma falha entre elas pode deixar arquivo órfão ou metadado apontando para arquivo ausente.
3. O hash SHA-256 permite verificar integridade, mas o fluxo de download precisa validar novamente confinamento, existência, tamanho e hash quando apropriado.
4. Limpeza/retention de arquivos e reconciliação de órfãos precisam ser especificadas; não apagar automaticamente sem relatório e backup.
5. Limites de corpo HTTP e de tamanho de artefato precisam ser coerentes com os limites do frontend, do Axum e do filesystem.

### 14.5 Matriz de prontidão standalone

| Domínio | Leituras SQLite independentes | Escritas Rust | Estado/header legado | Arquivos/serviços externos | Prontidão atual |
|---|---|---|---|---|---|
| notebooks | Sim | Sim, sob writer | Não identificado como requisito de leitura principal | Fetch de link e extração completa de upload ainda dependem do caminho antigo | Parcial |
| knowledge | Sim, para documentos/memórias | Sim, sob writer | Federação ainda depende de headers | Upload/index-folder e embeddings exigem pipeline local completo | Parcial |
| workspace | Não para as leituras de projeto/IDE atuais | Sim, sob writer para operações portadas | Cinco headers internos | Disco, Vault, eventos e worker Python | Bloqueado |
| artefatos | Metadados em SQLite | Escrita local de arquivo + metadado | Não é a principal dependência | Filesystem confinado | Parcial; falta atomicidade/reconciliação |

### 14.6 Decisões antes de ativar estes domínios

1. Substituir headers de workspace/agentes/federação por repositórios Rust que leem snapshots diretamente do SQLite.
2. Definir uma raiz de dados e uma raiz de workspace estáveis, independentes de cwd, para Windows e Linux.
3. Implementar extração local de links/arquivos em Rust ou no worker Python empacotado, com contrato único e sem fallback para servidor legado.
4. Fechar política de limites, MIME, temporários, cancelamento e limpeza para upload/download.
5. Tornar gravação de artefato atômica (temporário + flush + rename) e coordenar com registro SQLite por saga/compensação e rotina de reconciliação.
6. Só ativar os writers depois de testes de equivalência em cópias de banco e validação de falhas de disco/permite/rename.
7. Manter snapshots e arquivos atuais; nenhuma tabela, documento, artefato ou diretório deve ser removido nesta fase.

**Limites desta entrega:** leitura estática dos routers/repositórios e do storage de artefatos; sem upload/download real, sem extração de documentos, sem filesystem de usuário, sem comparação de ranking com corpus real, sem compilação e sem acesso a banco real.


## 15. Auditoria detalhada 7 — models, integrações e segurança

**Resultado:** o cofre de provedores já tem criptografia Rust AES-256-GCM e repositório de escrita, mas o modelo de segredo mestre ainda depende de configuração de processo. Modelos e integrações continuam com projeções por headers e estado em memória; OAuth e parte das integrações externas não foram portados. Segurança possui repositórios de snapshots, mas várias leituras ainda dependem do estado recebido internamente.

### 15.1 Models, provedores e cofre

**Persistência confirmada**

- `provider_vault_keys`: credenciais cifradas, provedor, rótulo, chave mascarada, base URL, modelo default, modelos detectados/habilitados, estado ativo/default e último teste.
- `app_state_snapshots['hardware_profile']`: perfil de hardware persistido por `PUT /models/hardware`.
- O repositório `ModelsRepository` faz leituras de metadados sem selecionar a coluna `encrypted_api_key` na listagem pública.
- `VaultRepository` oferece operações para ler registro cifrado, inserir, atualizar, marcar default, apagar e gravar resultado de teste sob writer `models`.

**Criptografia observada**

- AES-256-GCM com IV aleatório de 12 bytes e tag de 16 bytes.
- Envelope versionado `v1:<iv>:<tag>:<ciphertext>`.
- Cookie HttpOnly selado em base64url, com validação do dono.
- A derivação da chave usa `KEYVAULT_MASTER_KEY` ou `JWT_SECRET`, prefixo de domínio e SHA-256.
- O Rust falha fechado quando não há segredo mestre válido; não usa seed efêmero silencioso.

**Bloqueios**

1. **Provisionamento pelo SO implementado na branch (ainda não validado):** Windows Credential Manager via `CredReadW/CredWriteW`; Linux Secret Service via `secret-tool` (`libsecret-tools` em Debian/Ubuntu, `libsecret` em RPM). O JSON legado é migrado e removido somente após leitura de verificação. Se o cofre estiver indisponível, a inicialização falha fechada. AppImage requer `secret-tool` instalado; macOS e outros sistemas ainda não têm backend nativo.
2. Não depender de `JWT_SECRET` como chave mestre permanente do cofre. Separar finalidade, rotação e ciclo de vida dos segredos.
3. `GET /models/hybrid-config`, recomendações, Hugging Face e parte do hardware dependem de headers internos; precisam de estado local persistente ou probes Rust/Python.
4. Cotas diárias e telemetria de tokens ainda saem zeradas ou dependem de estado em memória. A camada de provedores precisa de usage ledger durável.
5. Arena usa runtime OpenAI-compatible; não prova suporte uniforme a todos os provedores configurados.
6. Hugging Face search/install e provisionamento de modelo ainda dependem de rede/download/SSE e não estão fechados no runtime standalone.
7. Testes/probes podem gravar status do cofre; sem writer `models`, o resultado pode não persistir. O launcher atual mantém writer desligado.

### 15.2 Integrações e OAuth

**Persistência confirmada**

- `app_state_snapshots` para `integration_connectors` e `context_sets`.
- `IntegrationsRepository` porta atualização de conector, criação/edição de context set e exclusão, sob writer `integrations`.

**Estado ainda não independente**

- `GET /integrations` usa `X-Calmon-Integration-Connectors` e `X-Calmon-Context-Sets`.
- `GET /github/history` depende de `X-Calmon-GitHub-Inspections`.
- Conectividade Hugging Face usa header de estado.
- `integrationSecrets`, `githubInspectionStore`, `oauthClientCredentials` e `oauthStates` são mapas em memória no caminho atual.
- OAuth GitHub/Google (start/callback e credenciais) permanece adiado; inspeção GitHub/Figma e import de skills exigem rede externa e mutações multi-domínio.

**Decisões**

1. Guardar tokens OAuth e segredos de integração no cofre criptografado, com escopo por provedor/conta e consentimento explícito.
2. Persistir estado de OAuth com `state` aleatório, TTL, PKCE quando aplicável, redirect URI validada e uso único; não manter `oauthStates` só em memória.
3. Implementar conectores por adaptadores Rust com timeout, cancelamento, allowlist de hosts, validação SSRF, redirecionamentos limitados e política de retry.
4. Remover headers internos como fonte de verdade; ler conectores/context sets do SQLite e segredos do cofre.
5. Operações GitHub/Figma que alteram agentes, skills e knowledge precisam de transação/compensação multi-domínio e auditoria, não uma sequência parcial de snapshots.

### 15.3 Security e Sentinel

**Persistência confirmada**

- `app_state_snapshots['security_flags']`
- `app_state_snapshots['permissions_matrix']`
- `app_state_snapshots['sentinel_incidents']`
- `audit_logs` para algumas ações de segurança.
- `SecurityRepository` porta isolamento de rede, aplicação de política e alteração da matriz de permissões sob writer `security`.

**Dependências de estado**

As leituras de status, matriz, Sentinela e permissões ainda podem exigir:
- `X-Calmon-Network-Isolated`
- `X-Calmon-Kill-Switch`
- `X-Calmon-Pending-Approvals`
- `X-Calmon-Vault-Locked`
- `X-Calmon-PII-Shield`
- `X-Calmon-Ide-Files-Count`
- `X-Calmon-Permissions-Matrix`
- `X-Calmon-Quarantined-Agents`
- `X-Calmon-Sentinel-Incidents`
- `X-Calmon-Security-Flags`

**Bloqueios**

1. A matriz de permissões e flags persistidas coexistem com estado volátil de quarentena, incidentes, aprovações e kill switch; definir fonte canônica e recuperação.
2. `POST /security/sentinel/scan` e playbooks de incidente continuam adiados por mutação de estado e eventos realtime.
3. O lockout do cofre Sentinel (5 falhas/15 min) é memória por processo; precisa de persistência ou de política explícita para sobreviver a restart e não ser contornável reiniciando o app.
4. A operação de PIN do assistente usa writer `security`, enquanto outras configurações de segurança usam o mesmo domínio; manter limites e auditoria claros.
5. `POST /security/scan-cves/:projectId` depende de `package.json` resolvido a partir do cwd atual; substituir por caminho de projeto confinado e validado.
6. O cofre Sentinel usa PIN/hash e lockout, mas a proteção de chaves de provedores é outra fronteira criptográfica; não reutilizar segredo, salt ou derivação entre esses domínios.

### 15.4 Segurança de segredos no desktop

- Não registrar tokens, chaves API, cookies selados, PINs, prompts sensíveis ou conteúdo de payloads em logs.
- Usar armazenamento seguro do sistema operacional para a chave mestra; arquivos locais devem guardar apenas ciphertext e metadados.
- Definir rotação e migração de chave mestra com backup verificável, versão de envelope e procedimento de recuperação.
- Manter isolamento por provedor/conta, permissões por capability e owner local; evitar que um agente leia segredo de outro contexto.
- Não enviar chaves ao frontend em texto claro; o backend deve executar probes e chamadas de provedor quando possível.
- O segredo mestre não pode ser gerado novamente silenciosamente se já existem ciphertexts: perda de chave deve produzir estado recuperável por backup ou erro explícito, nunca sobrescrever dados cifrados.

**Decisão:** não ativar writers de models/integrations/security em conjunto. Primeiro fechar o provisionamento do segredo mestre, persistência de estado, remoção de headers e auditoria. O cofre criptográfico é uma boa base, mas não representa por si só um cofre desktop completo.

**Limites desta entrega:** leitura estática dos routers, repositórios, cofre e criptografia; sem chamadas reais a provedores/OAuth, sem provisionamento de segredo mestre, sem teste DPAPI/Keychain/libsecret, sem alteração de credenciais, sem compilação e sem acesso a banco real.


## 16. Auditoria detalhada 8 — voz, mídia, controle remoto e sandbox

**Resultado:** voz local tem integração Rust/Python e persistência de perfis/transcrições; mídia permanece majoritariamente fora do Rust; controle remoto tem handlers locais, mas parte significativa é específica de Windows; e o sandbox possui allowlist/isolamento, porém seu contrato ainda inclui Node como ferramenta e imagem padrão.

### 16.1 Voz e Companion

**Persistência confirmada**

- `app_state_snapshots['push_bridge_config']`: configuração de push.
- `paired_devices`: dispositivos pareados/revogados.
- `voice_profiles` e `voice_transcripts`: dados novos, isolados por `owner_user_id`.
- `CompanionState`: código de pareamento, sessão de pareamento, pushes recentes e estado transitório em memória.

**Capacidades Rust**

- TTS e STT locais pelo worker Python FastAPI (`/tts`, `/voice/transcribe`).
- Perfis de voz e transcrições com CRUD persistente.
- Pairing/heartbeat e parte do companion; confirmação de pareamento grava `paired_devices` sob writer `voice`.
- Preview e empacotamento ZIP de projeto Android.

**Bloqueios**

1. Briefing, push config, companion state, devices e script ainda dependem de headers com projeções de estado.
2. Comandos pendentes do companion continuam adiados; o estado `remoteCommands` não foi incorporado ao `CompanionState`.
3. O fluxo `POST /voice/converse` está adiado por depender de inferência híbrida e estado antigo.
4. A cascata de TTS/STT de nuvem não foi portada; o caminho nativo é worker local/Kokoro. Isso é compatível com local-first, mas precisa de fallback claro quando o worker estiver indisponível.
5. O launcher nativo precisa incluir e resolver corretamente o worker, modelos, executáveis e diretório de dados no Windows e Linux.
6. O heartbeat e o pareamento usam estado transitório; definir expiração, revogação, recuperação e limite de dispositivos após reinício.

### 16.2 Mídia e planilhas

- O router Rust atual registra apenas `GET /spreadsheets` e `GET /media/videos/:jobId`.
- As duas leituras recebem `spreadsheetStore`, presets e video jobs por headers internos.
- Geração/download/exclusão de planilhas, busca YouTube/Deezer, galeria de assets, geração de imagens/vídeos e downloads binários permanecem fora do caminho Rust.
- Os estados `spreadsheetStore`, `videoJobStore`, `imageGallery` e `assetOwners` não possuem repositório durável Rust neste recorte.

**Decisão:** módulo de mídia não está pronto para standalone. Antes de portar, definir persistência de jobs, fila, estado, cancelamento, arquivo final, metadados, cota, storage e retenção. Não simular paridade com respostas vazias nem depender de headers de objetos grandes/base64.

### 16.3 Controle remoto e operações no host

**Capacidades implementadas no código**

- HostControl para mouse, teclado, texto, clipboard e operações de sistema permitidas.
- Upload para diretório de Downloads confinado.
- Screen peek por script fixo com timeout.
- Wake-on-LAN por UDP.
- System actions com allowlist, aprovação persistida em `app_state_snapshots['approvals']`, auditoria e consumo da aprovação antes da execução.
- Rate limit por sessão e exigência de papel admin.

**Limitações de plataforma**

- O código documenta o backend Win32 para mouse/teclado/clipboard e operações nativas; em sistemas não Windows várias operações respondem explicitamente como indisponíveis.
- Screen peek depende de PowerShell fixo.
- O alvo do produto inclui Windows e Linux; portanto, o controle remoto não tem paridade cross-platform. Linux exige backend próprio (X11/Wayland/portals/clipboard) e política de permissões por sessão gráfica.
- O launcher nativo atual não ativa writer `remote-control`; rotas protegidas por lease não estão disponíveis por padrão.
- Notificações, ring e battery são eventos best-effort; se não houver cliente conectado, são perdidos por desenho.

**Aprovações:** o sistema remoto usa snapshot persistido e writer `remote-control`; o gateway geral usa `ApprovalStore` em memória. São caminhos diferentes e devem ser consolidados ou claramente separados para não criar duas fontes de verdade de aprovação.

### 16.4 Sandbox e execução de comandos

**Proteções implementadas**

- Allowlist de binários e subcomandos Git de leitura.
- Limites de argumentos, validação de caminhos, bloqueio de path traversal e caminhos protegidos.
- Timeout e limites de stdout/stderr.
- Driver local confinado e driver Docker efêmero.
- Docker com rede desabilitada, filesystem read-only, cap-drop, no-new-privileges, limite de processos, memória/CPU e usuário sem privilégios.
- A sessão de sandbox pode ser persistida pelo domínio de runs quando chamada pela rota que usa o writer adequado.

**Incompatibilidade com o objetivo de runtime sem Node**

- A allowlist local ainda inclui o executável `node`.
- A imagem Docker padrão é `node:22-alpine`.
- Isso não torna Node o backend, mas preserva Node como ferramenta de execução dentro do sandbox. Se a meta final for que o produto não dependa de Node nem mesmo para tarefas opcionais, remover essa capacidade e trocar a imagem por uma base mínima Rust/Python ou imagem definida pelo usuário.
- O caminho `docker_ephemeral` requer Docker instalado e daemon acessível; não pode ser o único sandbox em instalações leves. O modo local confinado precisa ser a opção de zero setup, com capacidades mais restritas.

**Riscos adicionais**

1. O modo local executa processos no usuário do desktop; allowlist não equivale a isolamento de sistema operacional. Operações com risco maior devem usar Docker ou aprovação humana.
2. Validar symlinks, junctions, hardlinks, cwd, permissões e race conditions em Windows/Linux.
3. Definir limites globais de processos e tarefas simultâneas para não esgotar CPU/RAM.
4. Garantir kill de árvore de processos e filhos no timeout/shutdown.
5. Persistir estado de execução e resultado antes/depois de ações sensíveis; o sandbox por si só não cria trilha de auditoria completa.

### 16.5 Decisões antes de ativar

- Manter voz local como serviço Python especializado, com health/readiness, timeout, restart e fallback documentados.
- Remover headers internos do companion e persistir estado que precisa sobreviver a restart; deixar telemetria efêmera em memória.
- Não ativar mídia até existir storage durável para jobs e artefatos.
- Criar abstração HostControl com implementações Windows e Linux, sem expor API que falhe silenciosamente.
- Separar ações administrativas, comandos de sandbox e capacidades do Control Plane, com aprovação e auditoria unificadas.
- Definir se Node é removido também da allowlist e da imagem Docker do sandbox; o backend do desktop não deve depender dele.
- Preservar modo local confinado para instalação leve; Docker é recurso opcional, não requisito para iniciar o app.

**Limites desta entrega:** leitura estática dos routers, repositórios e abstrações de runtime; sem executar áudio, TTS/STT, upload, captura de tela, input remoto, WOL, sandbox, Docker ou processos reais; sem compilação e sem acesso a banco real.


## 17. Auditoria detalhada 9 — workflows, studios, extensões e apresentações

**Resultado:** CRUD de workflows e apresentações já tem repositórios SQLite; Studio agrega ferramentas de desenvolvimento, SQL, mock server, qualidade, design e scaffolding; extensões cobrem projetos/documentos/prompts/artefatos. Os principais bloqueios são projeções por headers, writers desligados, IA dependente de runtime OpenAI-compatible e diferenças entre snapshots e arquivos.

### 17.1 Workflows e escritório

**Persistência confirmada**

- `app_state_snapshots['saved_workflows']`: lista completa de workflows.
- `app_state_snapshots['workflow_runs']`: execuções persistidas com limite definido pelo repositório.
- `workflows`: espelho relacional upsert-only dos fluxos.
- Vereditos de roundtable gravam em memória do Cérebro sob writer `workflows`.

**Bloqueios**

1. `GET /workflows` depende de `X-Calmon-Workflows` e `X-Calmon-Workflow-Runs`; `GET /office/state` depende de status, roundtable ativa e histórico por headers. Sem eles o standalone não tem a fonte de verdade de leitura.
2. CRUD e execução dependem de writer `workflows`; o launcher nativo atual o desativa.
3. `POST /workflows/:id/run` e roundtable dependem de `AssistantRuntime` OpenAI-compatible. A escolha de provedor/modelo e o contexto de agente não reproduzem toda a arquitetura híbrida.
4. Cancelamento de execução ativa é estado de processo; reinício precisa marcar runs como interrompidos e recuperar com checkpoint, sem repetir efeitos externos.
5. Eventos de progresso e roundtable são best-effort; sem WS local ou mecanismo de eventos local, a UI pode não acompanhar a execução.
6. O parser Flow Architect é determinístico e não equivale a geração com IA; manter essa diferença explícita na UX.

### 17.2 Studios e ferramentas de desenvolvimento

**Capacidades presentes**

- Coding sessions e mensagens com persistência em `coding_session_messages`.
- Aprovações de coding e execução SSE dependentes do loop de IA.
- Mock server e endpoints em memória/snapshot.
- Acesso a bancos de projeto, inspeção SQL, consultas somente leitura e auditoria SQL.
- Aplicação de DDL apenas em cópia draft `draft_*`; o banco de origem é aberto read-only e não recebe DDL.
- Quality Studio (testes, Playwright, chaos edge cases), Design Studio (paleta, WCAG, componentes).
- App Builder com blueprint, arquivos e ZIP armazenados no snapshot `app_projects_rust`.

**Bloqueios**

1. `mockEndpoints` continua estado em memória; os GETs e wildcard dependem de projeção/estado local, sem serviço de mock independente e persistente no runtime nativo.
2. Coding approvals e mensagens são áreas distintas do gateway geral; confirmar uma única fonte de verdade e comportamento de expiração.
3. Coding run SSE depende de `AssistantRuntime`; o streaming, cancelamento e persistência de mensagens precisam de testes de reinício e erro do provedor.
4. O App Builder grava ZIP em base64 no snapshot `app_projects_rust`, enquanto o fluxo antigo usava diretório de arquivos. Definir storage de arquivo como fonte canônica e não manter grandes ZIPs duplicados no JSON SQLite sem avaliar custo.
5. `POST /backend-studio/sql/apply-draft` é uma boa fronteira segura: aplicar DDL somente em cópia. Preservar esta proteção e acrescentar verificação de integridade, backup e confirmação antes de qualquer export/replace.
6. As rotas de quality/design incluem respostas estáticas e geradores de especificação; não são execução real de testes do projeto só por retornarem um payload.
7. A análise de banco e leitura de arquivos deve respeitar diretórios de projeto autorizados, symlinks, arquivos grandes e timeouts.

### 17.3 Studio Extensions

**Tabelas/áreas identificadas**

- `chat_folders` e associação com `chat_sessions`.
- `studio_projects`, `studio_project_documents`, chunks e embeddings.
- `prompt_templates` e `prompt_versions`.
- `artifact_versions`.
- `user_quotas`, `usage_ledger`, `studio_module_usage`.

**Estado**

- Leituras de pastas, projetos, prompts, versões, quotas e preferências são portadas para SQLite.
- Escritas dependem de writer `studio-extensions`.
- Upload de documentos de projeto por PDF/DOCX, diagnósticos de provedor e algumas operações de IA continuam parciais/adiadas.
- Indexação de documento pode usar embeddings locais de fallback e worker Python; quando worker está indisponível, mantém índice local, mas o modelo/dimensão e a semântica de busca precisam ser expostos à UI.
- `GET /prompts` pode responder 503 quando seed ainda está pendente; no standalone é necessário seed idempotente sob migração/primeiro uso, sem escrita incidental em GET.

### 17.4 Apresentações

**Persistência confirmada**

- `app_state_snapshots['presentation_decks']` contém decks e slides em JSON.
- Limites explícitos: até 40 decks e 60 slides por deck, com limites de campos no repositório.
- O repositório `PresentationsRepository` usa a mesma namespace, lê SQLite em cada requisição e grava sob writer `presentations`.
- Exportação de arquivo PPTX/PDF tem implementação Rust própria; export de PNG ainda não gera PNG binário e responde 501 para esse formato.

**Bloqueios**

1. Decks são globais no modelo atual, não têm `owner_user_id`; em single-user local-first isso é aceitável, mas deve ser uma decisão documentada e não uma herança acidental se houver perfis locais.
2. CRUD, edição por IA e geração dependem do writer `presentations`; o launcher atual não o ativa.
3. `ai-edit` e parte da exportação usam o runtime OpenAI-compatible; sem ele, AI-edit falha e export usa template local.
4. Export PPTX/PDF precisa ser validado em leitores reais e com fontes, imagens, Unicode e arquivos grandes. ZIP armazenado sem DEFLATE pode ser maior; isso é uma diferença de performance/tamanho a medir.
5. PNG deve permanecer explicitamente não suportado até existir renderizador real; não apresentar SVG como PNG.

### 17.5 Decisões antes de ativar

- Remover headers internos de workflows/escritório e carregar snapshots direto do SQLite.
- Definir armazenamento de artefatos fora de JSON base64 quando o tamanho justificar, com hash e reconciliação.
- Tornar jobs de workflow/coding retomáveis ou marcar interrompidos sem repetir ações externas.
- Manter SQL de origem read-only; todas as mutações de teste em cópias isoladas.
- Definir uma política única de IA (provedor, local/online, custo, privacidade, timeout e fallback) para workflows, coding, app builder e apresentações.
- Portar seed de prompts para operação explícita de bootstrap/migração, não GET.
- Ativar writers por domínio somente após testes de equivalência em cópias de banco e matriz de falhas.

**Limites desta entrega:** leitura estática dos routers e repositórios; sem executar workflow, coding stream, mock server, SQL draft, geração de ZIP/PPTX/PDF, upload de documento ou IA real; sem compilação e sem banco real.


## 18. Auditoria detalhada 10 — skills, packs, Maestro, sync e system

**Resultado:** skills e packs têm persistência SQLite parcial, Maestro tem um núcleo offline útil, sync mistura SQLite com projeções de estado e system oferece backup/health/sidecar. Os principais bloqueios continuam sendo headers de estado, provisionamento não portado e múltiplas fontes de aprovação.

### 18.1 Skills

**Persistência confirmada**

- Tabela `skills` e relações `agent_skills`.
- Snapshot `app_state_snapshots['skills_list']`.
- Operações Rust para listar, criar, importar ECC, alternar estado, atribuir a agentes e excluir.
- As mutações usam writer `skills`.

**Bloqueios**

1. `GET /skills` e `GET /skills/ponytail` dependem de `X-Calmon-Skills-List` e `X-Calmon-Ponytail-State`; não leem a fonte canônica diretamente no standalone.
2. `ponytail` é estado em memória no `AppState`, não persistente.
3. `assign-agents` modifica skills, agentes e relações `agent_skills` sob um lease `skills`; revisar se o mesmo protocolo protege alterações concorrentes do domínio agents e como a memória/cache de agente é atualizada.
4. A exclusão atual tem sincronização upsert-only que não remove automaticamente linhas espelho em `skills`; validar que filtros e integridade referencial não deixam registros órfãos.
5. O launcher nativo desativa o writer, então nenhuma mutação fica disponível.

### 18.2 Packs

**Persistência confirmada**

- `installed_packs` por owner e `custom_packs`.
- Catálogo oficial embutido via `packs_catalog.json`, gerado por script de contrato.
- CRUD de pacotes personalizados e instalação/desinstalação com writer `packs`.

**Bloqueios**

1. Instalar/remover pack não executa toda a hidratação/provisionamento de agentes, skills e arquivos `SOUL.md`/`MEMORY.md`; o Rust reproduz parte do payload e pode devolver `provisioned_agents: []`.
2. `GET /packs/updates` e registry externo permanecem adiados; version engine e cache de registry não estão completos.
3. Operações administrativas alteram custom packs, installed packs, agentes, snapshots e auditoria; precisam de transação/compensação multi-domínio.
4. O catálogo estático gerado precisa de validação no build Rust-first; não depender de runtime Node para gerar recursos em instalação final.
5. O domínio não está pronto para ativação padrão até o provisionamento completo e idempotente ser portado.

### 18.3 Maestro e cérebro offline

**Persistência confirmada**

- `offline_semantic_cache`: cache de pergunta/resposta por usuário.
- `offline_sync_queue`: fila de ações pendentes.
- O motor de roteamento determinístico está portado e consegue consultar cache offline.
- Dashboard Excel é função pura.

**Limites**

- Cache e fila têm mutações sob writer `maestro`, desligado no runtime nativo.
- Conectores externos BCB/SGS, OpenAlex e Open Food Facts permanecem adiados; não há garantia de resposta atualizada sem rede.
- O Maestro pode retornar cache ou resposta sem resultado externo; a UI deve identificar conteúdo em cache e sua data.
- A fila offline precisa de idempotência, retry/backoff, expiração, status e resolução manual; não assumir que persistir JSON já implementa sincronização segura.

### 18.4 Sync

- `GET /sync/delta` lê sessões/mensagens relacionais em SQLite, mas também espera headers de agentes, skills, mídia, conectividade de provedores, configuração híbrida, dispositivos e sessões sem mensagens relacionais.
- `POST /sync/delta` mescla sessões em `AppState.sync_chat` e emite eventos; não grava o merge no SQLite.
- A implementação reflete um contrato orientado à sincronização móvel/cliente; para a versão desktop single-user, manter apenas o que for necessário para import/export e sincronização futura.
- Não usar a rota como mecanismo de persistência principal do desktop. A fonte de verdade de conversas deve continuar em `chat_sessions`/`chat_messages`.

### 18.5 System — manutenção, diagnóstico e aprovações

**Capacidades presentes**

- Health, update-check estático, discovery, recursos do SO, hardware profile, modo de performance, onboarding, webhooks, sidecar Python, backup SQLite, auditoria, telemetria, approvals e kill switch.
- Backup usa `VACUUM INTO` sob writer `brain`.
- `GET /audit/logs` lê `audit_logs` do SQLite.
- Logs do servidor em buffer, métricas completas de processo e bundle de diagnóstico permanecem parciais/adiados.

**Bloqueios**

1. `GET /system/onboarding` e `GET /system/resources` dependem de headers de estado; standalone precisa de fonte persistente/derivada local.
2. `POST /system/onboarding/complete`, kill switch, webhooks, performance mode, backup e decisões de aprovação dependem de writers `security`, `brain` ou `studios`; todos desligados no launcher nativo.
3. `GET /system/server-logs` e clear dependem de buffer de memória não portado; o stream migrado é keepalive e não um fluxo de logs real.
4. Métricas do processo antigo não são equivalentes a métricas do Axum; criar telemetria própria de CPU/RAM, worker, filas, latência e erros.
5. A aprovação de `/approvals` é persistida em `app_state_snapshots['approvals']` sob writer `studios`; a aprovação do gateway é outro store em memória. O domínio remoto usa outro caminho persistido. Isso precisa ser unificado.
6. `POST /system/backup` precisa verificar arquivo, tamanho, integridade, restauração em cópia e retenção; não basta o `VACUUM INTO` retornar sucesso.
7. `POST /system/sidecar/start|stop` controla o worker Python; o runtime nativo já tem supervisor, mas é preciso impedir processos duplicados e garantir shutdown/restart e readiness.

### 18.6 Mapa de aprovações — fontes duplicadas

Foram identificadas pelo menos quatro trilhas distintas:
- `ToolGateway`: `ApprovalStore` em memória.
- `app_state_snapshots['approvals']`: system approvals e remote-control approvals, com leases diferentes.
- Aprovações de coding no domínio Studios.
- PIN/segurança e decisões da Sentinela: estado/lockout específico do domínio security.

**Decisão:** consolidar num serviço de aprovação único, persistido no SQLite, com `id`, owner/session, capability/action, payload hash, nível de risco, motivo, estado, expiração, decisão, timestamps, consumo único e resultado. O mesmo serviço deve ser usado pelo Control Plane, coding, remote-control e system. Não misturar aprovação humana com PIN/segredo do cofre.

### 18.7 Prioridade para desktop single-user

- **Alta:** leituras standalone de skills/system sem headers; provisionamento de packs; writers e auditoria; backup restaurável; sidecar Python.
- **Média:** Maestro offline e fila durável; webhooks locais; system telemetry/logs.
- **Baixa/condicional:** sync delta orientado a mobile; conectores BCB/OpenAlex/Open Food Facts; atualização de packs pela rede.

**Limites desta entrega:** leitura estática dos routers e repositórios; sem instalação de packs, execução de sync, acionamento de sidecar, backup real, webhooks, alteração de kill switch ou teste de approval flow; sem compilação e sem banco real.


## 19. Auditoria detalhada 11 — inteligência e módulos especializados restantes

**Resultado:** a rota de inteligência está implementada, mas depende de projeções por headers e cwd do processo; quatro módulos registrados no build são stubs ou routers vazios. Um deles expõe endpoint que responde 200 sem executar trabalho, o que é risco de falso sucesso.

### 19.1 Intelligence

As três rotas `productivity-roi`, `tech-debt` e `executive-report` já leem tarefas, telemetria, projetos e arquivos IDE diretamente do SQLite; os quatro headers de projeção de estado foram removidos.

**Dependências restantes:** `X-Calmon-Process-Cwd` e `X-Calmon-Local-Offset-Minutes`. A análise de dívida técnica ainda usa o cwd como raiz histórica para até 60 arquivos e mantém o path guard. Para standalone, a raiz deve vir do projeto selecionado e ser validada pelo workspace registry; o offset deve vir de uma fonte nativa do sistema operacional. Não aceitar esses valores de headers arbitrários no runtime final.

Os valores financeiros/ROI usam estimativas fixas (custo USD/1k tokens, câmbio BRL/USD, horas economizadas por tarefa e tokens estimados). A UI deve identificar estimativas e permitir configuração; não tratar como métricas contábeis reais.

### 19.2 Stubs e routers vazios — bloqueio de paridade

Inspeção direta dos arquivos:

| Módulo | Código atual | Estado real |
|---|---|---|
| `ontology_router.rs` | Registra GET status e POST extract; valida payload/limites e encaminha apenas para sidecar loopback configurado | Contrato HTTP nativo implementado; extração depende do sidecar local e ainda não foi compilada/homologada |
| `personal_channels_router.rs` | Handlers list/register retornam HTTP 200 estático; `router()` vazio | Nenhuma rota registrada; nenhum canal pessoal implementado |
| `assistant_command_handler.rs` | Handler command/intents retorna 200 estático; `router()` vazio | Nenhuma rota registrada; comando unificado não implementado |
| `assistant_intents.rs` | Handlers list/resolve retornam 200 estático; `router()` vazio | Nenhuma rota registrada; intenções não implementadas |
| `assistant_media_command.rs` | Handler retorna 200 estático; `router()` vazio | Nenhuma rota registrada; comando de mídia não implementado |
| `python_artifacts_router.rs` | Registra `POST /python-artifacts`; handler retorna 200 estático | Endpoint falso-positivo: responde sucesso sem gerar/recuperar artefato |

**Decisão imediata:** não contar módulos com respostas estáticas como rotas migradas. Ontology deixou de ser router vazio e agora possui adapter real para o sidecar local, classificado como PARCIAL até validação e disponibilidade do sidecar. Personal Channels continua fora da contagem de paridade. Para `python-artifacts`, substituir o 200 estático por 501 explícito enquanto não houver implementação, ou implementar contrato real antes de expor a rota.

### 19.3 Riscos e próximos passos

1. Conferir o frontend para mapear quais endpoints desses módulos são chamados em telas/ações ativas.
2. Implementar ontologia com schema, persistência e busca somente se houver requisito funcional atual; não criar tabela sem contrato.
3. Definir o modelo de canais pessoais e armazenamento seguro de credenciais antes de portar integração customizada.
4. Unificar comando do assistente e intents com o AssistantRuntime, ToolGateway e aprovação persistente; evitar um segundo executor paralelo.
5. Conectar artefatos Python ao worker por contrato tipado, ownership, hash, path confinado e persistência de metadados; nunca responder 200 antes de confirmar resultado.
6. Refatorar Intelligence para usar repositórios e diretórios de projeto explícitos, com limites de leitura e estimativas identificadas.

**Limites desta entrega:** leitura estática dos módulos; sem chamada do frontend, sem implementação de ontologia/canais/intenções/artefatos, sem análise de projeto real e sem compilação.


## 20. Auditoria detalhada 12 — runtime desktop, empacotamento e remoção de dependências

**Resultado:** a branch já tem um caminho opt-in que inicia somente o processo Rust/Axum, mas o bundle Tauri ainda empacota o runtime Node e o servidor standalone. O pipeline de preparação ainda exige Node para construir/empacotar; isso é diferente de exigir Node instalado no computador final. O caminho nativo também não injeta os segredos locais necessários para o cofre.

### 20.1 O que o runtime nativo já faz

- `CALMON_NATIVE_RUST_RUNTIME=1` desvia do caminho de produção antigo e inicia somente `calmon-api`.
- O caminho nativo não resolve `calmon-node` nem `server.mjs`.
- O processo Axum recebe porta loopback, diretório de dados, raiz de recursos e caminhos do worker Python.
- O ciclo de vida do processo é gerenciado pelo Tauri e o launcher aguarda `/readyz`.
- **Registro histórico supersedido em 30/12/2026:** o launcher nativo atual configura os 21 domínios de escrita reconhecidos; `AppState::from_env` cria os respectivos writers e os compartilha por um único `WriterCoordinator`. A configuração não substitui homologação de cada domínio.
- O caminho de compatibilidade continua como padrão quando a flag não está definida.

### 20.2 O que ainda empacota Node

`src-tauri/tauri.conf.json` ainda declara:
- `externalBin: binaries/calmon-node`;
- `externalBin: binaries/calmon-api`;
- recurso `resources/server.mjs`.

`scripts/desktop/prepare-sidecar.mjs` ainda:
- copia `process.execPath` para `calmon-node-<target-triple>`;
- exige `dist-server/server.standalone.mjs`;
- copia o bundle para `resources/server.mjs`;
- copia também `calmon-api-<target-triple>`;
- prepara e empacota o worker Python.

**Conclusão:** o runtime nativo não inicia Node, mas o bundle de produção ainda inclui o executável Node e o servidor JavaScript. A remoção real exige alterar `tauri.conf.json`, o script de preparação, os scripts de build e os recursos empacotados. Não basta definir a flag.

### 20.3 Build-time versus runtime

| Dependência | Uso atual | Destino recomendado |
|---|---|---|
| Node.js/npm/Bun | Vite, React build, TypeScript, scripts de contrato, lint e testes legados | Pode continuar como ferramenta de desenvolvimento/CI; não deve ser requisito do computador final |
| Node sidecar | Backend legado Express | Remover do bundle depois da paridade |
| `server.mjs` | Servidor standalone antigo | Remover dos recursos finais |
| Express, `tsx`, `ws`, `@google/genai`, `exceljs` e demais libs server | Runtime/contratos do backend antigo e scripts | Classificar por uso; retirar do runtime final quando não houver consumidor. Não apagar antes de migrar o último consumidor |
| Rust `calmon-api` | Backend desktop nativo | Único backend HTTP do desktop |
| Python worker | RAG, embeddings, extração, TTS/STT e tarefas ML | Serviço especializado opcional/gerenciado pelo Rust |
| Docker | Sandbox isolado opcional | Não obrigatório para iniciar o app; fallback local confinado com capacidades limitadas |

O build atual do frontend usa `npm run build` e Vite; portanto, Node pode continuar necessário na máquina de desenvolvimento/CI sem estar instalado no desktop do usuário. O objetivo aqui é remover o **runtime Node do produto**, não trocar imediatamente o ecossistema de build do frontend.

### 20.4 Bloqueador crítico — segredos no modo nativo

- O caminho antigo chama `load_or_create_secrets()` e injeta `JWT_SECRET` e `KEYVAULT_MASTER_KEY` no processo.
- O ramo `initialize_native_production()` não chama esse helper e `start_native_backend()` não injeta essas duas variáveis.
- `vault_crypto.rs` exige segredo mestre válido e falha fechado sem ele.
- Portanto, o runtime nativo atual não tem provisionamento explícito de segredo mestre para abrir/gravar o cofre de provedores. Autenticação/bootstrap que dependam de `JWT_SECRET` também precisam de validação específica.

**Não corrigir copiando cegamente `runtime-secrets.json`:** `load_or_create_secrets()` grava os segredos em JSON no diretório de dados com permissões padrão do usuário. Antes de usar isso como solução definitiva, implementar um serviço de segredos do desktop:
- Windows: DPAPI/Credential Manager;
- Linux: Secret Service/libsecret quando disponível, com fallback local protegido e política explícita;
- chave de dados aleatória, separada de JWT/session secret;
- versionamento, rotação e recuperação de ciphertexts existentes;
- logs sempre redigidos.

Até essa implementação, o modo nativo não deve ser considerado pronto para usar o cofre nem OAuth persistente.

### 20.5 Python empacotado — lacuna Linux

- O script fixa runtime Python standalone 3.12 apenas para Windows x64.
- Em Linux, macOS e Windows ARM64 ele grava placeholder e não empacota o interpretador.
- O código do worker é copiado, mas sem interpretador/dependências core empacotados o supervisor pode depender de Python do sistema/ambiente do usuário.
- O runtime nativo tenta resolver Python do usuário ou do bundle; isso não garante instalação zero-setup em todos os targets.

**Decisão:** definir matriz de runtimes por target (Windows x64/ARM64, Linux x64/ARM64) com versão, origem, tamanho, SHA-256, dependências nativas e testes de startup. Se o runtime não puder ser embutido por licença/tamanho, o instalador deve oferecer provisionamento explícito e diagnóstico claro, nunca alegar que o worker está pronto.

### 20.6 Resolução de binário Tauri

- O script gera nomes com target triple, conforme contrato `externalBin` do Tauri.
- O resolver nativo procura `calmon-api`/ `calmon-api.exe` em diretórios conhecidos.
- A equivalência entre o nome gerado, o nome instalado pelo bundle e os diretórios pesquisados ainda não foi verificada em artefatos instalados Windows/Linux.
- Confirmar a resolução em pacote real antes de remover o sidecar antigo; não inferir que o nome final é igual ao nome de origem.

### 20.7 Firebase — retirado do produto

**Decisão do produto:** Calmon Studio não utilizará Firebase Auth, Firestore, Storage, sincronização familiar em nuvem ou login Google/Firebase.

**Alterações realizadas nesta branch:**
- Removidos o serviço `frontend-antigo/services/security/firebase.ts` e o fluxo Google/Firebase de `AuthLoginScreen`.
- Removida a sincronização Firestore de `AssistantIdentityContext`; identidade continua local e sincronizada com a API/SQLite.
- Removida a chamada Firebase do logout em `AuthGate`.
- Removido o endpoint Rust `POST /auth/firebase-session`, seu handler 501 e o teste de contrato específico.
- Removido o serviço/configuração Firebase, blueprint, regras Firestore e teste estático dessas regras.
- Removida a dependência direta `firebase` do `package.json` e do workspace Bun; os pacotes `firebase` e `@firebase/*` foram retirados do `bun.lock`.
- Removidos domínios Firebase da CSP e divisão de chunks dedicada ao SDK.
- Atualizados os inventários de arquitetura, autenticação e banco para identidade local.

**Limites:** as alterações foram feitas na branch, mas ainda não passaram por typecheck, testes de frontend/Rust nem build. Referências em documentos de arquivo/histórico podem continuar existindo e devem ser tratadas como registros históricos, não como dependências de runtime. As invariantes úteis de isolamento devem ser cobertas pelos testes de autenticação e persistência SQLite, não por regras Firestore.
### 20.8 Ordem de implementação recomendada

1. Serviço seguro de segredos para runtime nativo (sem JSON plaintext).
2. Injeção de `JWT_SECRET`/segredo de sessão e chave mestra no processo Rust, com separação de finalidade.
3. Matriz de startup Python empacotado Windows/Linux.
4. Corrigir resolver e provar o binário Rust em pacotes instalados.
5. Alterar bundle para incluir somente `calmon-api`, frontend estático e recursos Python necessários.
6. Remover `calmon-node` e `server.mjs` de `externalBin`/resources.
7. Separar dependências server legadas das dependências de build e atualizar lockfiles.
8. Fazer smoke test em Windows e Linux, sem Node instalado no sistema, com banco temporário, primeiro uso, sessão, cofre, worker, shutdown e reinstalação.

**Limites desta entrega:** as alterações de retirada do Firebase foram feitas na branch, mas ainda não houve build, typecheck ou testes; o runtime Node e seus artefatos ainda não foram retirados, e os segredos/bancos reais não foram alterados.


## 12. Portabilidade do schema SQLite para Rust

A implementação antiga do servidor e a pasta `server/` foram removidas do código ativo no commit `e507e696376562eaef34efbbfc11fc19701d1249`. A fonte histórica da cadeia SQLite foi recuperada do commit pai `a2a423342112d2df6fa2636143ef8e2092f04cca`, exclusivamente para preservar o contrato dos bancos já existentes; não foi restaurado nenhum backend Node.

### Progresso da portabilidade

- **v1–v5:** SQL copiado para `src-rust/crates/calmon-storage/src/schema_v1_v5.rs`. Comparação estática confirmou igualdade byte a byte com os cinco blocos SQL da fonte histórica.
- **Checksums v1–v5:** o Rust passou a calcular o envelope JSON `calmon-migrations-v1` para migrações SQL simples, compatível com o formato publicado pelo registro anterior.
- **v6–v10:** ainda não portadas. Incluem criação condicional de índices, limpeza de retenção e adição condicional de colunas.
- **Baseline:** o runner Rust atual ainda oferece baseline explícita genérica, mas não reproduz o reconhecimento individual das versões feito pelo registro histórico.
- **Startup:** `main.rs` continua abrindo `ReadOnlyDb`; o runner ainda não está integrado e não executa migrações.
- **Autenticação:** `auth_writer` continua desligado. Não habilitar antes de concluir a cadeia e validar schema completo em banco temporário.

### Restrições de segurança

Não aplicar baseline automática a qualquer banco existente. A baseline precisa reconhecer a estrutura real por versão, registrar checksums compatíveis e criar backup verificável antes de qualquer DDL/DML. Em caso de schema desconhecido, incompleto ou divergente, a inicialização deve falhar sem alterar o banco. Nenhum teste/build Rust foi executado nesta etapa, conforme a ordem definida para a validação final.


## 21. Auditoria detalhada 13 — tarefas do chat sem projeção por header

**Implementação estática adicionada na branch:**

- `GET /tasks` consulta `app_tasks.payload_json` pelo `ChatRepository`; a projeção de compatibilidade `map_tasks_list` foi preservada.
- `GET /chat/sessions/:id` consulta tarefas pelo `session_id` e faz `JOIN chat_sessions` para confirmar que a sessão pertence ao usuário autenticado.
- Os dois handlers deixaram de ler `X-Calmon-Tasks-List` e `X-Calmon-Chat-Tasks`.
- Removidos os parsers e limites de tamanho específicos desses headers.
- Adicionados testes de unidade no storage e testes de rota para leitura SQLite e isolamento de tarefas por dono.

**Limites:**

- Os testes foram escritos, mas não executados; não houve compilação.
- A listagem global mantém o contrato legado de até 250 tarefas, pois `app_tasks` não possui coluna própria de owner. O detalhe de sessão é escopado pelo dono da sessão.
- `DELETE /tasks/:id` e `POST /tasks/purge` continuam adiados; a exclusão/purga exige definir a semântica de estado e contagem sem a antiga lista em memória.
- O domínio `intelligence` lê tarefas, telemetria, projetos e arquivos IDE diretamente do SQLite; o caminho de leitura vem do campo `project.path` validado (com fallback ao cwd do processo) e o offset vem da API nativa de fuso do SO.


## 22. Auditoria detalhada 14 — Intelligence sem projeções de estado

**Implementação estática adicionada na branch:**

- `GET /intelligence/productivity-roi` consulta tarefas em `app_tasks` e telemetria em `app_state_snapshots['telemetry_records']`.
- `GET /intelligence/tech-debt/:projectId` consulta `workspace_projects` e `ide_files` pelos repositórios SQLite.
- `GET /intelligence/executive-report` usa as mesmas fontes persistidas; tarefas e telemetria globais só são carregadas para sessão admin.
- Removido o consumo dos headers `X-Calmon-Tasks-List`, `X-Calmon-Telemetry-Records`, `X-Calmon-Workspace-Projects` e `X-Calmon-Ide-Files`.
- Testes foram adaptados para semear tabelas/snapshots temporários e provar que as rotas funcionam sem os headers de projeção.

**Estado após a etapa seguinte:**

- Removidos também `X-Calmon-Process-Cwd` e `X-Calmon-Local-Offset-Minutes`; nenhuma das três rotas exige headers de projeção ou metadados de ambiente.
- A varredura prioriza `project.path` quando é absoluto e existe como diretório; caso contrário usa o cwd herdado pelo processo Rust/Tauri. O path guard lexical e o limite de 60 arquivos permanecem.
- O offset é obtido diretamente do SO: `localtime_r` em Unix e `GetTimeZoneInformation` no Windows.
- O contrato de integração foi atualizado para comparar Express/Axum sem os headers antigos. O teste ainda não foi executado.
- Os testes foram escritos/ajustados, mas não executados; não houve compilação, formatação ou Clippy.
- Nenhuma gravação foi habilitada e nenhum banco real foi alterado.

## 23. Auditoria detalhada 15 — Assistant/Brain e autonomia standalone

**Escopo:** leitura estática dos handlers de `assistant.rs`, `brain.rs`, `workspace_registry.rs` e `workspace_memory.rs`. Nenhuma rota ou banco foi alterado.

### 23.1 Assistant — lacunas funcionais do loop

- `POST /assistant/command` e `POST /assistant/command/stream` só são registrados quando `AppState::assistant_loop` existe.
- O loop Rust carrega o catálogo SQLite por `load_turn_snapshots`, monta contexto por owner e executa ferramentas via `ToolGateway`; streaming já emite token/tool/final/error.
- O pipeline ainda não reproduz o fluxo determinístico completo do Assistant legado: comandos próprios do Studio, intenções pessoais, disambiguation, cards e parte do controle/aprovação. O próprio comentário de `run_assistant_command` registra que o caminho atual segue direto ao LLM.
- `live_assistant_reply` ainda tenta consultar a intenção pelo upstream do frontdoor quando este existe. No runtime nativo standalone não há upstream; nesse caso usa o loop Rust, mas perde as intenções determinísticas que ainda não foram portadas.
- `GET /assistant/metrics` usa métricas do processo Rust, não uma projeção persistida; isso é adequado para métricas operacionais locais, mas não representa histórico durável.
- As leituras de sessões, governança, memórias, auditoria, backups, fila offline, notificações e automações já usam o repositório SQLite. As escritas continuam protegidas pelos leases `assistant`/`security`.

**Próxima implementação Assistant:** inventariar as intenções realmente chamadas pelo frontend e portar por capacidade para o Control Plane Rust, reaproveitando `AssistantRuntime`, `ToolGateway` e o serviço de aprovação. Não criar um segundo executor paralelo nem manter chamada ao Express como requisito do modo standalone.

### 23.2 Brain — bloqueio de leitura de workspaces sem writer

- `BrainRepository::read_only` já permite consultar o banco principal sem habilitar escrita.
- O helper `run_workspace_registry` exige `brain_writer` e abre `WorkspaceRegistry::open` (conexão gravável). Como o launcher atual configura `brain`, essas leituras não devem mais ser classificadas como bloqueadas por writer ausente; continuam condicionadas à migração, integridade do banco, aquisição do lease e sucesso do repositório. A disponibilidade real não foi executada/homologada.
- A causa estrutural está em `WorkspaceMemoryStore::open`: cria diretório/arquivo e executa DDL antes de abrir o banco. Esse caminho não pode ser usado como leitura pura.
- `WorkspaceRegistry::list_workspaces` e `get_active_workspace` já são consultas sem mutação, mas `get_active_workspace_store` depende da abertura gravável do store.
- Não se deve habilitar o writer apenas para recuperar essas leituras: isso ampliaria a superfície de escrita antes da integração e validação das migrações.

**Próxima implementação Brain:** criar abertura estritamente read-only para stores de workspace existentes (sem `create_dir_all`, criação de arquivo, DDL, seed ou migração), adicionar caminho de leitura no registry e separar os handlers GET dos handlers de mutação. Se o workspace/arquivo não existir, devolver estado ausente/degradado compatível, sem criar nada durante GET.

### 23.3 Limites e ordem

1. Primeiro, implementar e cobrir estaticamente a leitura read-only de workspace e seus metadados.
2. Depois, revisar as rotas Assistant determinísticas consumidas pelo frontend e portar as capacidades ausentes.
3. Manter os writers desligados; não ativar migrações nem alterar bancos reais.
4. Testes, compilação, formatação e Clippy continuam reservados para a validação final.

**Limites desta auditoria:** inspeção estática; nenhuma execução de teste, build ou contrato; nenhuma alteração em banco real.

## 23. Acesso read-only aos workspaces — primeira fatia

Foram adicionadas APIs de armazenamento que permitem abrir um workspace existente sem inicialização ou mutação:

- `WorkspaceMemoryStore::open_read_only` abre somente `state.db` existente com `SQLITE_OPEN_READ_ONLY` e `PRAGMA query_only=ON`.
- Não cria diretórios, banco, tabelas ou arquivos Markdown.
- `WorkspaceRegistry::get_workspace_store_read_only` valida slug e proprietário antes de abrir o banco do perfil.
- `get_active_workspace_store_read_only` resolve o perfil ativo e mantém o isolamento por proprietário.

**Limite atual:** os handlers de `brain.rs` ainda usam o caminho antigo `run_workspace_registry`, que exige `brain_writer`. Portanto, esta fatia prepara a camada de storage, mas ainda não remove o 503 das rotas de leitura. A integração dos handlers é a próxima etapa.

**Segurança:** workspace ausente ou `state.db` ausente retorna erro; não há criação automática nem fallback para outro perfil. Nenhum banco real foi aberto ou alterado.

**Validação:** alterações revisadas estaticamente; sem compilação, `cargo fmt`, `cargo test` ou `cargo clippy`, conforme a ordem definida para a etapa final.
 
### 23.1 Integração read-only nas rotas Brain

- `GET /brain/workspaces` agora consulta o registro e as estatísticas do perfil ativo sem `brain_writer`.
- `GET /brain/memory/markdown` e `GET /brain/memory/entries` usam abertura read-only do banco do perfil.
- `GET /brain/schema` e `GET /brain/info` continuam em revisão; não foram alteradas nesta fatia.
- Os testes de rota foram atualizados para esperar leitura sem escritor e preparar um `state.db` existente. Testes ainda não executados.
- Rotas de criação/ativação e mutações de memória permanecem writer-gated.
 
### 23.2 Schema e informações do Brain sem writer

- `GET /brain/schema` consulta identidade, saúde, contagens core e estatísticas do workspace sem exigir `brain_writer`.
- `GET /brain/info` obtém workspace ativo e estatísticas do índice por conexão read-only.
- Ambas exigem bancos e workspace previamente existentes; não inicializam schema nem perfil.
- Testes foram ajustados para cobrir acesso sem writer e autenticação. Ainda não executados.


### 23.3 Health e diagnóstico sem escrita

- `GET /brain/health` já usa `BrainRepository::read_only` e consulta o workspace ativo apenas pelo registro SQLite; não exige writer nem abre/cria `state.db`.
- `GET /brain/infra/diagnostics` já obtém saúde do banco e servidores MCP por leituras read-only; a sondagem MCP é opcional via `probe=true`.
- Corrigido um efeito colateral: a rota de diagnóstico agora resolve o caminho de `workspaces` sem executar `create_dir_all`.
- `GET /brain/health` continua respondendo 500 quando não há workspace para o owner legado `admin`, preservando o contrato atual.
- A validação continua pendente; nenhum teste/build executado.

### Assistant — pipeline de inferência unificado

- `POST /assistant/command` e SSE agora usam `generate_assistant_reply`; `assistant_loop` permanece como implementação compartilhada do loop/provedor.
- Governança de privacidade é lida do SQLite por owner antes da inferência.
- `hybrid_redacted` redige prompt, histórico e contexto extra; `air_gapped` bloqueia a chamada externa.
- Ferramentas de provedores externos só são oferecidas com `ASSISTANT_EXTERNAL_TOOLS=1`; gateway permanece executor único.
- Callbacks do pipeline unificado preservam eventos SSE de token e início/fim de ferramenta.
- A ponte Express de intenções Live ainda existe e segue como lacuna para a etapa de despacho determinístico nativo.
- Sem testes/build/fmt/clippy executados.


### Despacho determinístico local — primeira fatia

A rota do Assistant agora consulta `route_maestro_command` antes de preparar o runtime do provedor. Quando a ação é `alexa_calculo` e `evaluate_quick_math_or_conversion` consegue resolver a expressão, responde diretamente pelo motor Rust, sem LLM, catálogo de agentes, rede ou gateway.

- Abrange percentuais, raiz quadrada, conversões suportadas e expressões aritméticas simples já cobertas pelo motor.
- A resposta mantém o envelope de comando (`route`, `cascadeTier`, `orchestration`, `reply`, `llm`) e usa `cascadeTier=local_fast`.
- No SSE, envia o resultado como evento `token` e mantém o evento `final` produzido pela rota.
- Se o motor não reconhecer ou não conseguir resolver a expressão, o fluxo segue para o pipeline LLM; não inventa resultado.
- O despacho `alexa_timer` recebeu uma primeira implementação persistente, documentada na seção Assistant Timer deste plano/inventário; a escrita segue bloqueada até a validação do writer.
- Volume, abertura de aplicativos e ações do SO também continuam fora deste despacho; exigem integração nativa, autorização e confirmação.
- Testes de unidade foram adicionados, mas não executados. Sem build/fmt/clippy.


### 24. Assistant Timer — persistência e integração no frontend-server

- A tabela `assistant_intent_notifications` era criada sob demanda pelo notifier Node e pode estar ausente em instalações limpas. A migração de produto v13 foi preparada para provisionar/validar o schema antes de liberar o writer; nenhuma migração foi executada em banco real. Os registros usam prazo UTC, owner, estado e marcador de entrega.
- Operações Rust: criar, listar, cancelar e reclamar timers vencidos; a reclamação usa transação para impedir disparos duplicados.
- Despacho do Maestro disponível por `POST /assistant/timers/dispatch`; comandos do chat no `frontend-server` consultam esse endpoint antes do preflight LLM.
- Painel `AssistantTimersPanel` no AI Studio oferece timers rápidos, contagem regressiva, cancelamento e restauração da lista após reinício.
- Eventos de conclusão são publicados no WebSocket nativo e atualizam o Centro de Notificações.
- `frontend-antigo` foi restaurado ao conteúdo anterior; não integra esta funcionalidade.
- **Estado atualizado em 30/12/2026:** `start_native_backend` injeta 21 domínios em `CALMON_RUST_WRITES`, incluindo `auth`; `AppState::from_env` monta os writers correspondentes. A configuração anterior com flag vazia foi substituída. O writer de auth agora falha fechado em erros de persistência e usa transações para sessão/conta e alteração/revogação de credenciais. Isso ainda requer execução de testes e homologação antes de produção.
- Testes adicionados, ainda não executados; compilação e validação final pendentes.


### Atualização — fundação segura da Fase 1 (30/12/2026)

- O launcher nativo injeta 21 writers; `AppState::from_env` cria todos os domínios reconhecidos com um `WriterCoordinator` compartilhado. A duplicação anterior entre `default_gateway` e writers de rota foi corrigida: ambos recebem o mesmo `Arc` via `AppState::new_with_coordinator`. O inventário antigo que dizia que a flag ficava vazia foi corrigido como registro histórico supersedido.
- A liberação de lease agora propaga erro em vez de ignorá-lo.
- O gerenciador de auth request-scoped não gera token de bootstrap efêmero por requisição. Bootstrap via Axum requer `calmon_BOOTSTRAP_TOKEN` explícito; primeiro uso single-user local usa `/auth/local` em loopback.
- Persistência crítica de auth foi endurecida: sessão+conta em transação; alteração de senha+revogação em transação; reset de senha+revogação em transação; desativação de conta+revogação em transação; logout e hidratação falham em erro de banco.
- Registro pessoal do frontend oficial agora cria conta e sessão na mesma transação; snapshots de perfil/progresso continuam sendo gravados após esse commit.
- Desbloqueio PIN/senha local e password-login por conta persistem contador de falhas e bloqueio de 15 minutos após cinco falhas, inclusive após reinício do processo. O rate limit geral por IP continua adicional e em memória. Snapshot local corrompido ou schema inesperado agora bloqueia status e auto-login com 503.
- O Python Worker inicia com ambiente limpo e allowlist de variáveis operacionais; `JWT_SECRET`, `KEYVAULT_MASTER_KEY` e API keys não são herdados. `PYTHON_WORKER_DATA_DIR` e `INTERNAL_WORKER_TOKEN` são explicitamente fornecidos.
- Biometria/face legada ainda não implementa verificação criptográfica WebAuthn; não considerar essa rota autenticação biométrica segura. O frontend oficial atual oferece PIN/senha.
- Não houve builds/testes/fmt/Clippy ou execução em Windows/Linux. Os testes de rollback transacional, isolamento de ambiente, lockout PIN/password-login e snapshot local corrompido foram adicionados/ajustados, mas não executados.


### Atualização da Fase 2 — pipeline Assistant/Live (30/12/2026)

- IA Studio e Live agora usam o mesmo pipeline de comando Rust.
- A ponte Express `/api/v1/assistant/intent` foi removida de `live_assistant_reply`; o Live chama diretamente `run_assistant_command`.
- O dispatcher local existente cobre cálculo/conversão, timer, lembretes/listas, volume, abertura de aplicativos por allowlist e controles básicos de mídia.
- O resultado de desambiguação do Maestro é propagado no envelope Live.
- O pipeline principal continua aplicando política de privacidade, contexto multiagente, HybridRouter e ToolGateway.
- **Modo air-gapped:** agora só permite runtime identificado como modelo local Ollama (tag com `:` e sem `/`), bloqueia runtime externo e desabilita tool-calling; sem runtime local, falha fechado. Seleção automática e homologação continuam pendentes.
- **Pendências:** persistência/recuperação de aprovações, undo e auditoria; envelope Live completo; conectores de domínio ausentes; confirmação ACK/erro de ações desktop; homologação do caminho air-gapped.
- A Fase 2 permanece **PARCIAL** até o fechamento ou reclassificação autorizada desses itens. Não houve build/teste/format/Clippy ou execução de banco real.


## Atualização complementar — Fases 3, 4 e 6 (31/12/2026)

**Fase 3 — PARCIAL.** Revisão estática confirmou fallback SQLite para leitura de arquivo/export Workspace, leitura standalone de projeções de agentes, exportação de pacote por repositórios e rotas Notebook com sessão/owner e writers condicionais. Permanecem sem prova de fechamento: autorização por owner no ciclo Workspace completo, identidade composta de documentos, reconciliação SQLite↔RAG/Chroma em falhas parciais, restauração/rollback de pacotes e ciclo integrado de reinício.

**Fase 4 — PARCIAL.** FastAPI, token interno fail-closed, supervisor Rust, backoff, monitor de processo e endpoints especializados existem. O supervisor ainda marca o filho como Running imediatamente após spawn, sem aguardar readiness do novo processo; não há prova de probe contínuo de aplicação. O token Python pode ficar efêmero quando o arquivo não pode ser persistido, divergindo do cliente Rust. STT/TTS e embeddings são opcionais e dependem de modelos/recursos locais. Faltam handshake pós-spawn, token provisioning único, diagnóstico por capacidade, empacotamento reproduzível e testes de contrato Windows/Linux.

**Fase 6 — BLOQUEADA PARA DEFAULT RUST-ONLY.** O caminho Tauri→Axum nativo existe, resolve o binário Rust, prepara segredos/dados/log e aguarda readiness. Porém o Tauri ainda empacota `calmon-node` e `server.mjs`, e produção continua escolhendo Node por padrão. O caminho nativo ativa 21 writers e migração automática SQLite; não deve ser tornado padrão antes de homologar schemas, leases, rollback, fases 2–5 e Worker. Node pode permanecer somente como ferramenta de build do frontend, mas o runtime final ainda não foi liberado.

Nenhuma alteração de código, build, teste, formatação, Clippy, migração ou banco real foi executada nesta atualização documental.

### Fase 4 — endurecimento do token interno (31/12/2026)

- O Worker Python não retorna mais um token efêmero quando falha ao ler/gravar `.worker-token`. Symlink é recusado, gravação é relida e comparada, e erro de persistência interrompe startup.
- Testes de falha de leitura e gravação adicionados, não executados.
- Pendências: readiness pós-spawn, health periódico, concorrência de provisionamento, ACL Windows, empacotamento dos recursos Python e validação dos contratos de capacidades opcionais.


## Revisão de implementação — fases 3, 4 e 5 (31/12/2026)

Esta atualização é uma revisão estática do código existente, não homologação. Nenhum teste/build/typecheck/lint/fmt/Clippy ou migração foi executado.

### Fase 3 — PARCIAL
- Confirmados os fallbacks SQLite para leituras de Workspace e projeções de agentes, além do escopo de namespace RAG por sessão.
- Bloqueios: export ZIP ainda percorre o namespace global de arquivos IDE sem filtro demonstrado por projeto/owner; `project_file` mantém caminho híbrido header/filesystem; RAG não tem outbox/reconciliação durável após commit SQLite; documentos ainda podem colidir por nome; federação de assistentes depende de estado Express; ciclo de pacotes/referências não tem evidência completa de rollback/owner/versionamento.
- Não declarar paridade integral até esses pontos serem corrigidos.

### Fase 4 — PARCIAL
- O provisionamento do token Python falha fechado em erro de I/O, rejeita symlink e verifica a gravação.
- O supervisor Rust ainda marca `Running` logo após spawn, sem handshake de readiness; não monitora health HTTP periodicamente; token inicial não é provisionado por criação atômica entre processos concorrentes; permissões ACL/Unix e recursos Python empacotados precisam de fechamento.
- Não declarar Worker previsível em Windows/Linux até completar esses itens.

### Fase 5 — NÃO CONCLUÍDA
- Ainda não há matriz consolidada método+caminho de todos os módulos do frontend oficial contra Axum.
- Chat, modelos/cofre, integrações, notebooks, workflows, studios/extensões/apresentações, voice/media, remote-control e system/diagnostics precisam de reconciliação de contratos, auth, writer, persistência e dependências.
- Proxy/Express não pode ser contado como paridade nativa.

### Fase 6 — BLOQUEADA
- Tauri ainda empacota `calmon-node`, `calmon-api` e `resources/server.mjs`.
- O caminho nativo Axum existe, mas ativa writers e migração automática SQLite; não foi promovido a default.
- Node pode continuar em build-time do Vite, mas não no runtime distribuído.
- Remoção de Node depende de fechar implementações das fases 2–5, readiness/health do Worker e integração de recursos Windows/Linux.


 
### Implementação efetiva — ciclo de vida do Python Worker (31/12/2026)

- `PythonSupervisor::spawn_once` não publica mais `Running` imediatamente após `spawn`. O processo permanece em `Starting` até `GET /health` responder saudável dentro de uma janela de readiness de 20 segundos.
- Durante o handshake, o supervisor verifica se o filho continua vivo e se a geração continua atual. Se o processo encerrar, o fluxo de saída existente é acionado; se o prazo expirar, o processo é encerrado e segue para o caminho de recuperação/backoff.
- Depois do readiness, o monitor acompanha a saída do processo e também faz health check periódico. Se o processo continuar vivo mas a API deixar de responder, o filho é encerrado e o mecanismo existente de restart/backoff é acionado.
- A implementação usa o `HealthProbe` já injetado, sem adicionar dependência de rede ou cliente HTTP novo.
- **Não homologado:** código e testes não foram executados. O comportamento do probe em Windows/Linux, a semântica de shutdown do processo e a recuperação sob falhas reais ainda dependem da Fase 7.
- **Ainda pendente na Fase 4:** provisionamento atômico do token entre instâncias concorrentes, ACLs Windows/permissões POSIX verificadas, resolução de recursos Python empacotados e diagnóstico de capacidades opcionais.

### Exportação Workspace — decisão de segurança (31/12/2026)

A correção da exportação não será feita inferindo propriedade de arquivo a partir de nomes ou incluindo arquivos sem associação verificável. O snapshot legado `IDE_FILES_NAMESPACE` não demonstra, por si só, uma chave de projeto/owner uniforme. A exportação precisa de uma regra explícita e compatível com os registros existentes (project id ou prefixo de raiz validado), acompanhada de migração não destrutiva dos dados legados. Até isso ser implementado, a exportação permanece bloqueada para declaração de paridade; não foi alterada nesta rodada para evitar exportar arquivos de outro projeto.

### Atualização de implementação — Worker e exportação Workspace (31/12/2026)

**Implementado nesta rodada, sem homologação:**
- Token compartilhado Rust/Python criado com operação exclusiva/atômica (create_new no Rust e O_CREAT|O_EXCL no Python), evitando sobrescrita quando duas instâncias inicializam simultaneamente.
- Token POSIX nasce com modo 0600; leitura e criação rejeitam symlink. Falha de entropia criptográfica, gravação ou leitura concorrente bloqueia a inicialização em vez de emitir token efêmero.
- O supervisor injeta PYTHON_WORKER_DATA_DIR com o diretório associado ao token Rust, alinhando token, SQLite, Chroma e dados do Worker no mesmo diretório de dados da aplicação.
- O monitor mantém a observação de término do processo e limita health check HTTP a uma sonda a cada 5 segundos (readiness continua com polling de 250 ms e timeout de 20 s).
- Foram adicionados testes para token privado/symlink no Rust e token vazio/symlink no Python. Nenhum teste foi executado.

**Limitações ainda abertas:**
- Windows: o token herda ACL do diretório de dados; ACL explícita/restrita ainda precisa ser provisionada e verificada no empacotamento.
- A resolução de Python, módulos, modelos e binários auxiliares em instalação empacotada Windows/Linux ainda não foi fechada.
- O Worker ainda não foi validado por execução real, incluindo corrida entre processos, reinício, health e permissões.

**Exportação Workspace — investigação concluída, implementação bloqueada por integridade:**
- O contrato do frontend-server envia apenas folder_path e name na importação.
- O projeto guarda files como lista de caminhos; o snapshot global ide_files guarda objetos com path, content e metadados, sem uma associação uniforme project_id.
- A escrita de arquivo recebe o id do projeto para validar a raiz, mas os objetos persistidos no snapshot não registram esse id; caminhos iguais podem colidir entre projetos.
- Não é seguro filtrar por prefixo/nome nem exportar todo o namespace. A implementação deve primeiro introduzir associação explícita e compatibilidade/migração não destrutiva para dados legados. Até lá, export ZIP continua bloqueado para declaração de paridade; nenhum dado será descartado ou associado por inferência.

### Correção de segurança do Workspace — associação explícita (31/12/2026)

- Novos arquivos gravados por POST /workspace/projects/:id/files/write passam a persistir project_id junto de path/content.
- Atualizações localizam o arquivo pela combinação project_id + path; um arquivo de mesmo caminho pertencente a outro projeto não é sobrescrito.
- GET /workspace/projects/:id/file usa a mesma associação explícita antes de servir conteúdo do snapshot.
- export-zip agora exige que o projeto exista e inclui somente registros com project_id exatamente igual ao projeto solicitado. Registros legados sem vínculo não são incluídos; se não houver arquivos associados, a rota responde 409 (project_files_unscoped) em vez de gerar ZIP global ou vazio.
- Teste de contrato atualizado para provar que um arquivo de outro projeto não entra no ZIP; teste do repositório verifica que a escrita grava project_id. Não executados.
- Limitação preservada: arquivos legados, ide/apply e outras rotas que ainda criam registros sem project_id precisam de migração/contrato próprio antes de serem exportáveis. Nenhum vínculo foi inferido nem dado legado alterado.

## Fase 5 — Matriz de contratos frontend-server × Axum (31/12/2026)

**Escopo:** somente frontend-server/src/lib e módulos de rota em src-rust/crates/calmon-api/src/routes. A presença de um arquivo de rota não comprova cobertura; cada capacidade é classificada pelo método/caminho, middleware, writer, persistência e dependência de estado externo. Esta é uma auditoria estática; nenhum teste foi executado.

| Módulo / contrato consumido pelo frontend oficial | Estado observado no Axum | Classificação |
|---|---|---|
| Chat: POST /chat, POST /chat/stream, sessões, busca, export, runs e tasks | Rotas nativas existem; sessões e operações mutáveis dependem de writer; runtime de IA, streaming e alguns artefatos ainda dependem de configuração/serviços | PARCIAL |
| Modelos/cofre: inventário, hardware, provider keys, vault e hybrid config | Rotas de inventário/cofre existem; escritas dependem de models_writer; hardware e conectividade ainda usam headers/projeções do processo legado em partes | PARCIAL |
| Hugging Face: GET /models/huggingface/search, POST /models/huggingface/install | Busca consulta API pública e filtra GGUF; install exige admin/developer, resolve Ollama do perfil ativo e transmite eventos SSE reais de /api/pull. Sem homologação | PARCIAL |
| Integrações: GET /integrations, PUT /integrations/:id, context sets e GitHub history | Rotas existem; leitura usa headers internos para estado dos conectores; escrita é condicionada a integrations_writer; não prova execução standalone dos conectores | PARCIAL |
| Notebooks: folders, sources, upload, deliverables e query | CRUD e consulta SQLite existem; fetch de links e extração completa de alguns tipos ainda ficam no proxy/Express; escrita depende de notebooks_writer | PARCIAL |
| Workflows/office: list, generate, CRUD, run, cancel e office state | GET /workflows agora lê saved_workflows/workflow_runs diretamente do SQLite; office state ainda usa headers do Express; CRUD e execução dependem de workflows_writer e runtime de execução | PARCIAL |
| Studios/extensões: chat folders, studio projects, prompts, versions, usage e preferences | Várias rotas e persistência existem; escritas dependem de studio_extensions_writer; seeds/estado inicial e capacidades de IA ainda têm dependências declaradas | PARCIAL |
| Apresentações: decks, slides, AI edit e export | CRUD/leituras SQLite e export binário nativo estão registrados; mutações e AI edit dependem de writer/runtime; homologação dos formatos ainda pendente | PARCIAL |
| Voice: engines, local models, profiles, transcripts, TTS/STT | Rotas existem e persistência de perfis/transcrições é nativa; capacidades reais dependem de Worker/modelos/binários e de voice_writer para mutações | PARCIAL |
| Media: assets, image generation, video jobs, video file e delete | O router Rust só expõe listagem de planilhas e leitura de metadados de job de vídeo via headers. Galeria, geração de imagem/vídeo, arquivo binário e exclusão não estão registrados | AUSENTE/PARCIAL |
| Remote control: system-action, WOL, media, input, slides, screen-peek, ring, battery, notifications, upload, clipboard e status | Rotas existem, mas router inteiro depende de remote_control_writer; parte de notification/upload/clipboard/status exige realtime/WS; perfil admin | PARCIAL |
| System/diagnostics: health, sidecar, metrics, resources, onboarding, webhooks, logs, approvals e diagnostics | GET onboarding e resources agora usam security_flags do SQLite quando headers de compatibilidade não chegam; health/update-check são nativos; logs/diagnostics e parte do sidecar ainda dependem do estado Node/supervisor | PARCIAL |
| Ontology: GET /ontology/status, POST /ontology/extract | Ambos registrados; status verifica transporte do sidecar; extract valida JSON, nome, MIME, Base64, limite 8 MiB e resposta até 16 MiB, com timeout e destino loopback sem redirects | PARCIAL (sidecar externo ao processo, sem compilação/homologação) |
| Personal channels: GET /assistant/channels, PUT|DELETE /assistant/channels/:channel, POST /assistant/channels/:channel/test | O frontend oficial chama os contratos; não há rotas correspondentes registradas no Axum. personal_channels_router contém apenas handlers stub e retorna router vazio | AUSENTE |

### Lacunas prioritárias encontradas

1. Ausência real de rotas: personal channels e operações principais de Media. Ontology e Hugging Face search/install têm handlers nativos, mas dependem de sidecar/provedores externos e ainda não foram homologados.
2. Dependência de estado Express: integrations, workflows/office, partes de models/hardware, system diagnostics e media metadata continuam recebendo dados por headers internos.
3. Escritas condicionais: notebooks, workflows, presentations, remote-control, integrations, models, voice e studios/extensions só ficam nativas quando seus writers/leases estão habilitados. Isso precisa ser tratado no perfil final do runtime, não confundido com cobertura automática.
4. Dependências especializadas: Worker Python e modelos locais para voz/artefatos; runtimes/provedores externos para IA e geração; realtime/WS para remote-control.
5. Segurança/contrato: cada endpoint precisa comprovar owner, role, CSRF, limites, envelope de erro, persistência transacional e comportamento sem dependência externa.

### Ordem de implementação aprovada para a continuação da Fase 5

- 5A: eliminar dependências de headers/estado Express dos módulos com dados que já possuem fonte SQLite/repositório.
- 5B: Ontology ganhou adapter nativo para sidecar loopback; falta validar o sidecar empacotado/operacional. Personal Channels continua pendente de schema próprio, criptografia, merge parcial, mascaramento e testes reais dos três provedores.
- 5C: modelos/Hugging Face e media, separando acesso externo, tarefas assíncronas, arquivos binários e persistência durável.
- 5D: fechar dependências restantes de notebooks, workflows, studios, voice, remote-control e system/diagnostics.
- 5E: matriz final de paridade e critérios de runtime standalone.

**Não remover Node nesta etapa.** A retirada só poderá ocorrer depois de todas as rotas consumidas pelo frontend-server estarem implementadas nativamente ou explicitamente removidas do contrato com decisão funcional aprovada.


### Fase 5A — primeira remoção de dependência Express

- GET /workflows foi alterado para ler saved_workflows e workflow_runs diretamente por WorkflowsRepository em SQLite read-only; a paginação/clamp de limit e templates estáticos foram preservados.
- GET /office/state permanece dependente dos headers internos porque officeAgentStatuses, activeRoundtable e recentRoundtables ainda são estado em memória do Express, sem snapshot persistido demonstrado.
- Testes de contrato foram reescritos para semear snapshots SQLite e validar resposta/paginação sem headers de estado. Não executados.
- Não houve alteração de frontend nem de endpoints de escrita; as escritas continuam sob workflows_writer/lease.

### Fase 5A — segundo lote: flags de sistema standalone

- GET /system/onboarding consulta security_flags.onboardingCompleted no SQLite quando o header legado não está presente; mantém prioridade ao header no modo proxy para compatibilidade.
- GET /system/resources resolve networkIsolated do mesmo snapshot SQLite quando o header não está presente; mantém validação do header legado quando enviado.
- POST /system/onboarding/complete e POST /system/kill-switch agora podem carregar flags existentes do SQLite quando executados sem header, preservando o caminho compatível com proxy.
- Testes escritos para estado default, snapshot persistido e header inválido; não executados.
- Persistência continua sob security_writer/lease para mutações. GET permanece read-only.


## Fechamento da auditoria estática da Fase 5 — 31/12/2026

**Escopo desta atualização:** somente leitura e documentação. Por orientação do usuário, não foi autorizada implementação nova nesta etapa. Nenhum arquivo de código/frontend foi alterado.

### Revalidação dos contratos críticos

| Área | Contrato do frontend oficial | Evidência atual no Axum | Estado auditado |
|---|---|---|---|
| Ontology | `GET /ontology/status`, `POST /ontology/extract`; payload inclui `filename`, `mime_type?`, `data_base64`, `options?` | `routes/ontology_router.rs` contém handlers antigos `list_ontologies`/`upsert_ontology` que retornam somente 200 e `router()` retorna `Router::new()`; não há registro dos dois contratos consumidos | **AUSENTE** |
| Personal Channels | `GET /assistant/channels`, `PUT /assistant/channels/:channel`, `DELETE /assistant/channels/:channel`, `POST /assistant/channels/:channel/test`; canais `google`, `whatsapp`, `telegram` | `routes/personal_channels_router.rs` contém stubs desconectados e `router()` vazio. Não há contrato Axum para listar, guardar, remover ou testar credenciais | **AUSENTE** |
| Hugging Face | `GET /models/huggingface/curated`, `GET /models/huggingface/search`, `POST /models/huggingface/install` com SSE | Axum registra `curated`; search/install não aparecem no router. Comentários de `models.rs` classificam rede/download/SSE como adiados | **PARCIAL** |
| Media | galeria, geração de imagem, criação/consulta de job de vídeo, download MP4 e exclusão | `routes/media.rs` registra apenas `GET /spreadsheets` e `GET /media/videos/{jobId}`, ambos alimentados por headers internos do proxy. Não há rotas nativas para os contratos centrais de galeria/geração/arquivo/exclusão | **AUSENTE/PARCIAL** |
| Workflows/Office | hub, CRUD, geração, execução, cancelamento e estado Office | `GET /workflows` usa snapshots SQLite standalone; `GET /office/state` continua recebendo estado por headers. Mutações/execução dependem de writer e runtime | **PARCIAL** |
| System/diagnostics | health, resources, onboarding, métricas, logs, approvals, audit, backup e diagnósticos | health/update-check são nativos; onboarding/resources possuem fallback SQLite para flags. Logs, detalhes do processo, diagnóstico e parte do sidecar continuam com dependências de processo/supervisor/estado legado | **PARCIAL** |
| Models/hardware/cofre | inventário, hardware, provider keys, vault, hybrid config, recomendações e probes | Inventário/cofre e várias operações estão em Axum; hardware/hybrid config/recomendações ainda têm campos alimentados por headers ou projeções legadas; algumas mutações exigem `models_writer`. Hugging Face search/install seguem ausentes | **PARCIAL** |
| Integrations | catálogo, conectores, context sets, GitHub history e operações de conexão | handlers nativos existem, mas a projeção de conectores/conectividade ainda usa headers internos em partes; mutações dependem de `integrations_writer` e integrações externas/credenciais | **PARCIAL** |
| Notebooks | folders, sources, upload, deliverables, query e extração/fetch | CRUD/consulta possuem caminho SQLite/Rust; fetch de links e extração de certos tipos ainda dependem de proxy/serviço especializado; mutações condicionadas a writer | **PARCIAL** |
| Voice | engines, local models, profiles, transcripts, TTS/STT | rotas de perfis/transcrições e endpoints de voz existem; TTS/STT/embeddings dependem do Worker, modelos e binários locais. Escritas de perfis/transcrições dependem de `voice_writer` | **PARCIAL** |
| Remote control | ações do sistema, WOL, mídia, input, slides, screen peek, notificações, clipboard e status | rotas existem, mas o domínio depende de `remote_control_writer`, realtime/WebSocket e capacidades Tauri/SO; não há comprovação de ciclo completo standalone | **PARCIAL** |
| Studios/extensões/apresentações | projetos, prompts, versões, extensões, decks, slides, edição IA e export | rotas e repositórios existem; mutações dependem dos writers de domínio e recursos de IA/runtime; formatos e ciclos de restauração ainda não têm evidência de homologação | **PARCIAL** |
| Chat/Assistant | preflight, chat, SSE, sessões, busca, runs/tasks e Live | caminhos Rust principais existem, mas paridade depende do runtime/provedores, persistência de Control Plane, ACK desktop e capacidades externas ainda pendentes na Fase 2 | **PARCIAL** |

### Reclassificação dos lotes da Fase 5

- **5A — PARCIAL:** dois grupos de dependência foram reduzidos: `GET /workflows` lê snapshots SQLite e flags de onboarding/network isolation possuem fallback SQLite. `/office/state`, logs/diagnostics e outras projeções de estado Express permanecem pendentes.
- **5B — AUSENTE/BLOQUEADO:** Ontology e Personal Channels não possuem rotas Axum compatíveis. Não foram implementados nesta atualização. Personal Channels exige, antes de qualquer futura implementação, desenho de armazenamento cifrado por usuário, integração real com provedores, mascaramento e testes de credenciais; não basta criar handlers.
- **5C — PARCIAL/BLOQUEADO:** Hugging Face search/install e operações centrais de Media não têm rotas nativas. Os contratos exigem rede externa, downloads/SSE, jobs duráveis, persistência de ativos e resposta binária; não podem ser substituídos por stubs.
- **5D — PARCIAL:** os domínios restantes possuem cobertura desigual. A presença de handlers não comprova independência do Express, writer ativo, credenciais, execução externa, autorização por proprietário ou comportamento de falha.
- **5E — BLOQUEADO:** a matriz está consolidada em nível de domínio e contratos críticos, mas não há paridade integral comprovada nem evidência de execução/homologação. Não é correto declarar a Fase 5 funcionalmente concluída.

### Pendências que continuam bloqueando a Fase 5

1. Contratos Ontology e Personal Channels ausentes.
2. Hugging Face search/install ausentes no Axum.
3. Galeria, geração de imagem/vídeo, download binário e exclusão de Media ausentes no Axum.
4. Estado Office, logs/diagnostics e projeções legadas ainda dependem do Express ou de headers internos.
5. Escritas de vários domínios só ficam disponíveis quando o writer/lease correspondente é habilitado e validado no runtime nativo.
6. Dependências de Worker, modelos, provedores, Tauri e realtime precisam de contratos de erro, timeout, autorização e disponibilidade comprovados.
7. A matriz endpoint por endpoint deve ser confrontada com execução de contrato na Fase 7; revisão estática não prova funcionamento.
8. Nenhum teste/build/typecheck/lint/fmt/Clippy foi executado nesta auditoria.

### Decisão de escopo

A auditoria documental da Fase 5 está consolidada para orientar a próxima autorização. **A Fase 5 permanece ABERTA e NÃO CONCLUÍDA funcionalmente.** Não foram alterados código, contratos do frontend, routers, bancos ou empacotamento. Não remover Node nesta condição.

### Fase 5B — Ontology Anything (31/12/2026)

**Implementado na branch, sem compilação ou homologação:**
- `src-rust/crates/calmon-api/src/routes/ontology_router.rs` agora registra `GET /api/v1/ontology/status` e `POST /api/v1/ontology/extract`.
- O status considera disponível qualquer resposta HTTP do sidecar, inclusive 404 na raiz, reproduzindo o contrato de health de transporte consumido pela UI.
- A extração encaminha o payload para `{ONTOLOGY_ANYTHING_URL}/v1/ontology/extract`. A URL vem apenas do ambiente e aceita somente HTTP(S) em loopback (`localhost`, IPv4/IPv6 loopback); credenciais, query, fragmentos e hosts externos são recusados.
- Redirects são desabilitados para impedir que o sidecar redirecione a chamada para destinos externos.
- Sessão, CSRF e password-change guard protegem os dois endpoints.
- O payload valida nome de arquivo sem caminho, MIME, opções, Base64 e limite de 8 MiB decodificados. A resposta é limitada a 16 MiB e 30 segundos de timeout (connect 2 s).
- Testes unitários de tamanho Base64 e restrição loopback foram adicionados; **não executados**.
- Dependência operacional ainda necessária: binário/serviço Ontology Anything em loopback, configurado por `ONTOLOGY_ANYTHING_URL`. O Worker Python não foi usado como substituto, pois não possui esse mecanismo de extração.

**Classificação:** PARCIAL — contrato Axum implementado estaticamente; dependência do sidecar, compilação e homologação continuam abertas.

**Commits desta implementação:** `8f83ee2d`, `4d0d03cb`, `1595dd12`.

**Personal Channels permanece AUSENTE:** inspeção confirmou que o frontend exige GET/PUT/DELETE/test para Google, WhatsApp e Telegram. Não foi identificada tabela/repositório próprio no schema Rust atual; não será reutilizado `provider_vault_keys` para armazenar credenciais de canais com semântica incompatível. A implementação exige schema versionado, cifra autenticada, merge parcial, mascaramento, env fallback e validadores reais por provedor.
### Fase 5C — Hugging Face search (31/12/2026)

**Implementado na branch, sem compilação ou homologação:**
- `GET /api/v1/models/huggingface/search` foi registrado no router `models` com sessão, CSRF e password-change guard herdados do router.
- Consulta fixa `https://huggingface.co/api/models`; o cliente não pode fornecer URL de destino.
- Busca filtra modelos GGUF e ordena por downloads; `q` é obrigatório (até 200 bytes) e `limit` fica entre 1 e 30 (default 10).
- Resultado é normalizado para `id`, `modelId`, `model_tag` (`hf.co/{id}`), `display_name`, `name`, `downloads`, `likes`, `pipeline_tag` e `tags`, conforme `HfModel` do frontend-server.
- Timeout de conexão 3 s, timeout total 8 s, redirects desabilitados e resposta limitada a 2 MiB.
- Não depende de token HF para modelos públicos. Repositórios privados/restritos não são prometidos por esta implementação.
- POST `/models/huggingface/install` agora exige papel admin/developer, valida a referência HF (`owner/repository` ou `hf.co/owner/repository`), resolve a URL do Ollama a partir do perfil ativo/estado persistido e chama `/api/pull` com stream ativado. O Axum converte NDJSON do Ollama em SSE com mensagem/progresso e sinaliza falhas; o frontend agora propaga `status=error` em vez de declarar sucesso.
- Nenhum teste/build foi executado.

**Classificação:** PARCIAL — busca e instalação/SSE implementadas estaticamente; dependência do Ollama local, compatibilidade do modelo e homologação continuam abertas.


## Atualização de evidências — Fases 3 e 4 (31/12/2026)

### Workspace / Knowledge / RAG
- `GET /workspace/projects/:id/export-zip` já filtra por associação explícita `project_id`; registros legados sem associação são recusados com 409 em vez de exportados globalmente. A recuperação dos legados continua pendente.
- `GET /workspace/projects/:id/file` mantém compatibilidade do header, mas filtra a projeção IDE por projeto; sem header, usa o catálogo SQLite e path guard no filesystem.
- Consultas vetoriais agora filtram resultados Chroma contra IDs ainda presentes no SQLite do Worker. Quando nenhum vetor válido permanece, o ranking lexical do SQLite é usado. Isso evita devolver chunks obsoletos, mas não cria outbox/reindexação automática.
- Pendências: outbox durável SQLite↔Chroma; reconciliação após reinício; identidade de origem consistente entre upload/index-text/pastas; migração não destrutiva dos nomes legados; ciclo de pacote/referências/rollback e federação sem estado Express.

### Python Worker / Supervisor
- Readiness pós-spawn: implementado; estado permanece Starting até health 2xx, timeout de 20 s.
- Health periódico: implementado a cada 5 s enquanto processo está Running; falha inicia encerramento e recovery/backoff.
- Token: provisionamento persistente e fail-closed implementado; Rust e Python compartilham diretório de dados/token.
- Pendências: ACL explícita Windows; aguardar/recolher processo morto antes de tentar novo spawn após falha de health/timeout; capability health por recurso; dependências/modelos/binários reproduzíveis no bundle Windows/Linux; testes de contrato e smoke tests ainda não executados.

**Classificação:** Fase 3 e Fase 4 permanecem PARCIAIS. Não houve build, teste, typecheck, lint, cargo fmt, Clippy, migração ou acesso a banco real nesta rodada.

### Evidência adicional da revisão RAG

- Foi extraída a filtragem de hits vetoriais para helper puro `_canonical_vector_hits`.
- Adicionado `services/python-worker/tests/test_vector_store_consistency.py` cobrindo descarte de vetores obsoletos e retorno vazio quando nenhum ID permanece no SQLite.
- Os testes foram adicionados, mas não executados por decisão de manter a homologação para a Fase 7.


## Revisão de evidências — continuação das Fases 3 e 4 (31/12/2026)

- **Agentes/pacotes:** revisão de `calmon-storage/src/agents.rs` confirma transação SQLite, owner+role, limites de referências, staging/rename do workspace, auditoria e rollback do diretório quando o commit falha. Há teste de sincronização/rollback existente, não executado. Reclassificar ciclo de pacote/referências como implementado estaticamente, sujeito a homologação Windows/Linux e revisão de falha na finalização do backup.
- **Workspace export:** continua filtrando apenas `project_id` explícito; arquivos antigos sem vínculo retornam conflito e precisam de estratégia de migração não destrutiva.
- **RAG:** vetores retornados são filtrados pelo catálogo SQLite. Ainda não há fila/outbox de operações pendentes nem rotina durável de reconstrução do Chroma; vetores faltantes podem degradar para busca lexical.
- **Supervisor:** `handle_exit` agora mata e aguarda o filho até STOP_TIMEOUT antes de liberar o slot. Se não encerrar, marca Degraded e não agenda outro processo. Teste de regressão adicionado, não executado.
- **Token Windows:** arquivo tem permissões POSIX restritas no Unix; ACL Windows explícita ainda não implementada/comprovada.
- **Health:** endpoint expõe flags de storage/Chroma/embeddings/voz/STT/artefatos; flags não comprovam que cada operação está funcional.

**Classificação atual:** Fase 3 PARCIAL; Fase 4 PARCIAL. Sem build, teste, typecheck, lint, formatação ou homologação nesta rodada.


## Corte de prioridade das Fases 3 e 4 — 31/12/2026

### Fase 3 — RAG

- Implementado estaticamente: schema RAG v3 com `openclaw_rag_outbox`; backup verificado antes da migração; backfill das origens existentes; evento de upsert/delete gravado junto com a mutação do catálogo SQLite; replay idempotente no Chroma; retry com contador/erro; lote limitado a 10 origens por chamada.
- A consulta continua validando hits Chroma contra IDs canônicos SQLite e usa ranking lexical quando não há hits vetoriais válidos.
- A outbox não prova que o Chroma esteja instalado: sem Chroma, os eventos permanecem pendentes e a consulta lexical continua disponível. A reconstrução vetorial ocorre quando o backend Chroma estiver disponível.
- Testes de migração v1/v2→v3, preservação de conteúdo, backfill e schema inconsistente foram adicionados/atualizados; não executados.
- Arquivos legados sem `project_id` permanecem bloqueados para exportação; isso é proteção intencional, não migração concluída. A identidade composta de fontes e a federação sem estado Express ficam estacionadas, sem alteração de dados.

### Fase 4 — Worker empacotado

- `prepare-sidecar.mjs` passou a declarar CPython 3.12.16 com tamanho/SHA-256 pinados para Windows x64/ARM64 e Linux x64/ARM64, e instala o perfil `requirements-core.txt` no runtime correspondente quando presente.
- O supervisor Rust continua responsável por readiness, monitoramento e encerramento; o provisionamento do token ainda não tem ACL Windows explicitamente verificada.
- **Bloqueio prioritário restante:** revisar a proteção efetiva do diretório/arquivo do token no Windows e homologar instalação, dependências, readiness e shutdown em Windows/Linux. Não declarar o Worker empacotado operacional sem essas evidências.
- Modelos grandes, perfil Python completo e health funcional de capacidades opcionais foram estacionados; não são requisito para fechar o Worker core.

Nenhum build, teste, typecheck, lint, `cargo fmt` ou Clippy foi executado nesta atualização.

## Atualização de continuidade — Fase 4 (31/12/2026)

- **Token do Worker:** read_worker_token agora rejeita symlinks nos diretórios .calmon-brain/python-worker e no arquivo; endurece diretórios e arquivo antes de ler. Windows usa DACL protegida via SetNamedSecurityInfoW, permitindo proprietário, SYSTEM e Administradores locais. POSIX aplica 0700 aos diretórios e 0600 ao arquivo. Falha de ACL/permissão resulta em ausência de token (fail-closed).
- **Provisionamento:** ensure_worker_token protege os diretórios antes de criar o arquivo e aplica a ACL/modo ao token antes de devolvê-lo. O teste existente verifica também 0700 nos diretórios Unix; não executado.
- **Launcher:** removida a suposição resources/python/python.exe no modo frontdoor. Frontdoor e Axum standalone agora compartilham a resolução Python, suportando python.exe em Windows e bin/python3 em Linux e mantendo a precedência de CALMON_PYTHON_HOME/PYTHON_BIN do usuário.
- **Não homologado:** APIs Win32, DACL efetiva, instalação do runtime e wheels, startup/readiness/shutdown/restart Windows/Linux não foram executados. Não classificar a Fase 4 como concluída.

- Complemento: validação prévia dos componentes de diretório antes de create_dir_all; Windows também recusa junction/reparse point por FILE_ATTRIBUTE_REPARSE_POINT. Teste Unix de não-escrita fora da raiz adicionado, não executado.


## Atualização Fase 6 — 31/12/2026: Node removido do runtime Tauri

- O launcher Tauri de produção inicia exclusivamente `calmon-api`; a seleção opt-in `CALMON_NATIVE_RUST_RUNTIME` foi removida do fluxo de inicialização.
- O bundle declara somente `binaries/calmon-api` em `externalBin`; `resources/server.mjs` não é mais incluído.
- O preparador de artefatos não copia Node nem exige `dist-server/server.standalone.mjs`; o script de build não gera o bundle Express.
- Python standalone + Worker continuam sendo recursos do pacote, supervisionados pelo backend Rust.
- Node/npm permanecem apenas como ferramentas de build/dev/CI do frontend e scripts, conforme a decisão single-user local-first.
- Estado: remoção estática do runtime e empacotamento implementada; **não homologada**. Fases 2–5 continuam parciais, logo a paridade de módulos no runtime sem Express não está garantida.
