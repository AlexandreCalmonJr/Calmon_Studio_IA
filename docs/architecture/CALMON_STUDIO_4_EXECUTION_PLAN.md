# Plano de execução focado — Calmon Studio IA 4.0

> **Precedência documental (31/12/2026):** as atualizações mais recentes das Fases 3 e 4 prevalecem sobre apontamentos históricos. O RAG tem outbox transacional no SQLite canônico do Knowledge e outbox v3 no Worker para reconciliação com Chroma; o Worker tem runtime Python pinado, token protegido, readiness pós-spawn, monitor de saúde e encerramento de descendentes por process group (Unix), parent-death signal (Linux) e Job Object monitorado (Windows). Tudo permanece implementado/revisado estaticamente, sem homologação por execução.


**Data:** 2026-12-30  
**Branch:** `fix/sqlite-quarantine-preserve-original`  
**Escopo:** desktop Windows/Linux, single-user, local-first.  
**Arquitetura-alvo:** `frontend-server → Rust/Axum → Python Worker`; Tauri 2 como shell desktop.  
**Regra central:** concluir a migração e a paridade do que já existe. Não ampliar escopo.

## Restrições obrigatórias

- Trabalhar somente nesta branch; não alterar `main`, não fazer merge/rebase.
- Não usar `frontend-antigo` como frontend oficial.
- Não manter Node/Express como backend ou runtime final. Node pode existir somente como ferramenta de build do frontend, se indispensável.
- Rust é responsável por API, autenticação, coordenação, persistência, segurança, processos e integração com o SO.
- Python Worker fica restrito a IA, RAG, embeddings, voz e processamento especializado.
- Não usar Firebase.
- Não executar builds, testes, `cargo fmt`, `cargo clippy` ou testes Python até autorização explícita.
- Não executar migrações em bancos reais nem alterar dados reais.
- Nenhuma funcionalidade será considerada concluída só pela existência de rota ou handler.

## Critério único de conclusão

Cada capacidade precisa ter: contrato frontend, rota Rust, autenticação/autorização, persistência correta, dependências identificadas, tratamento de erro, comportamento Windows/Linux quando aplicável e evidência de teste. Status possíveis: **PARIDADE**, **PARCIAL**, **AUSENTE**, **BLOQUEADO** ou **NÃO APLICÁVEL**. Revisão estática não será apresentada como homologação.

## Ordem de execução

### Fase 0 — Inventário verificável e baseline
1. Confirmar branch, HEAD e divergência em relação à `main`.
2. Gerar matriz de rotas por método + caminho a partir do frontend oficial e dos routers Rust.
3. Identificar stubs, handlers vazios, respostas 501/503, rotas condicionais, dependências de upstream e contratos divergentes.
4. Reconciliar documentação antiga com o código atual; corrigir afirmações contraditórias.
5. Entregar backlog priorizado por bloqueio e dependência.

**Saída:** inventário único, rastreável, sem contagens históricas tratadas como status atual.

### Fase 1 — Autenticação, sessão e persistência segura
1. Fechar primeiro uso/bootstrap local, login, sessão, logout, expiração e troca de senha.
2. Verificar CSRF, origem, cookies e segredo de sessão no runtime nativo.
3. Auditar os bancos `brain.db`, `state.db` dos workspaces, `brain_rag.db` e ChromaDB.
4. Confirmar migrações, backup, rollback, leases e schema de cada writer.
5. Resolver contradições entre configuração de writers do launcher, `AppState` e documentação.
6. Manter escrita fechada quando a pré-condição de schema/lease não estiver comprovada.

**Saída:** startup local seguro e matriz de persistência por domínio.

### Fase 2 — Maestro, Assistant e IA Studio/Live

**Estado: ABERTA — implementação parcial; não homologada.**

Blocos executados nesta rodada:
1. O adaptador Live encaminha `control`, `disambiguation`, `pendingApproval` e `card` quando existem no resultado estruturado do Maestro; nenhum campo é inventado.
2. O resolvedor Air-Gapped agora consulta `/api/tags` do Ollama, exige URL loopback, escolhe um modelo instalado quando a seleção é automática e respeita a escolha explícita (falha se o modelo não estiver instalado). O runtime recebe marcador `is_local` atribuído pelo resolvedor; a inferência não decide localidade pelo nome do modelo.
3. O frontend Tauri agora interpreta o retorno IPC como `executed`, `unavailable` ou `failed`; só registra confirmação após `ok=true`. A mensagem não afirma execução quando a ação apenas foi solicitada.
4. Plano, auditoria e matriz foram reconciliados com os bloqueios reais.

Bloqueios ainda existentes:
- Aprovações, auditoria e Undo não têm persistência/recuperação durável integrada ao Gateway. O Undo atual usa closures, que não podem ser serializadas com segurança.
- O núcleo comum não produz todos os campos estruturados do Live em todos os fluxos.
- O retorno Tauri ainda não é publicado de volta ao backend com `commandId`, owner/session, deduplicação e timeout.
- Air-Gapped tem seleção automática baseada nos modelos instalados no Ollama local; falta homologação por testes e verificação do ciclo completo de privacidade.
- Intents com conectores sem cliente nativo, credenciais ou política permanecem BLOQUEADAS/PARCIAIS.

Próximos requisitos técnicos obrigatórios:
- Repositório Control Plane versionado, writer/lease, backup e recuperação fail-closed.
- Undo tipado, versionado e serializável; nunca persistir closures.
- Protocolo `commandId → desktop.action.ack` com owner/session, deduplicação, timeout e resultado no backend.
- Validar Air-Gapped em testes: seleção de modelo instalado, modelo explícito ausente, Ollama indisponível, runtime externo e especialistas secundários.
- Executor e contrato completo para cada conector antes de promover intent a PARIDADE.

**Saída da fase:** cada intent existente com executor real ou bloqueio explícito. A fase não pode ser encerrada enquanto os bloqueios transversais acima estiverem abertos.

**Decisão de sequenciamento (31/12/2026):** por autorização expressa do usuário, a Fase 3 pode avançar enquanto a Fase 2 permanece ABERTA. Isso não representa encerramento, homologação ou reclassificação dos bloqueios da Fase 2. Os itens pendentes permanecem neste plano e deverão ser retomados antes da homologação final.

**Validação:** nenhum build, teste, `cargo fmt`, Clippy, migração ou acesso a banco real foi executado.

### Fase 3 — Brain, Knowledge, agentes e workspace

**Estado: EM ANDAMENTO — implementação estática parcial; não homologada.**

**Escopo fechado:** memória Markdown e estruturada, workspaces, Knowledge/RAG, agentes, pacotes/blueprints, referências, versões e permissões. Não ampliar para novos módulos nem alterar o design do frontend.

#### Implementações desta rodada (31/12/2026)
1. **RAG por proprietário:** as rotas Rust de ingestão, exclusão e consulta usam namespace derivado por SHA-256 do usuário autenticado. O usuário legado `admin` mantém o namespace `default`, preservando a visibilidade dos dados RAG já indexados. Exclusão e consulta agora recebem o contexto da sessão, em vez de operar num namespace global sem escopo.
2. **Identidade de origem:** a indexação de pastas mantém o caminho relativo completo como `source_ref` no RAG. O scanner já inclui a pasta de origem no `rel_name`; a referência usa esse valor sem duplicar o prefixo.
3. **Preservação de documentos:** `KnowledgeRepository::replace_documents` faz upsert por nome e mantém documentos de outras origens no snapshot. Não é uma substituição integral do catálogo. Colisões de nomes idênticos ainda exigem tratamento/critério de origem explícito antes de ampliar a semântica.
4. **Workspace standalone:** `project_memory`, `git_history`, `ide_workspace` e `preview` passam a ler os snapshots SQLite quando os headers internos do Express não estão presentes. O comportamento com headers permanece para compatibilidade do proxy.
5. **Projeções de agentes:** `agent_versions`, `agent-routes` e `agent_memories` agora leem seus namespaces SQLite no standalone quando os headers internos não chegam; o filtro por proprietário continua aplicado às rotas e memórias.
6. **Python Worker multiplataforma:** a sincronização OpenClaw deixou de comparar caminhos com separador literal `/`; usa `Path.relative_to` após resolução canônica e recusa symlinks nos arquivos permitidos. Isso corrige o caso Windows documentado e mantém confinamento em Windows/Linux.
7. **Cobertura adicionada:** testes de unidade para o namespace RAG por proprietário e teste Python para sincronização OpenClaw e bloqueio de symlink. Foram adicionados, mas não executados.
8. **Outbox Rust Knowledge → Worker RAG:** uploads, index-text, index-folder e exclusões agora registram a operação vetorial no namespace `knowledge_rag_outbox` dentro da mesma transação que altera o snapshot canônico `knowledge_docs`. O Worker é uma projeção; se estiver indisponível, a tarefa permanece no SQLite principal. A fila coalesce operações pendentes por proprietário/origem, registra tentativas/erros, confirma ACK somente após resposta HTTP bem-sucedida e é drenada antes de consultas RAG. O frontend oficial deixou de fazer uma segunda chamada de ingestão/exclusão após os endpoints principais. O Worker mantém sua própria outbox v3 SQLite → Chroma, em duas etapas idempotentes. Teste de regressão da fila foi adicionado, não executado.

**Atualização de implementação (31/12/2026):** a retomada automática da outbox Rust→Worker foi implementada no entrypoint Axum. O supervisor inicia o Worker antes da rotina; a primeira reconciliação aguarda 3 segundos e depois repete a cada 15 segundos. Cada ciclo processa até 50 eventos. A operação é best-effort, não bloqueia o startup e conserva eventos não confirmados no SQLite. Nenhum teste/build foi executado.

**Atualização de integridade RAG (31/12/2026):** removido o fallback que enviava ingestão/exclusão diretamente ao Worker quando `knowledge_writer` estava desabilitado. Agora ingestão, exclusão e consulta RAG retornam 503 explicativo sem o escritor durável, evitando que o índice vetorial se torne uma fonte paralela sem registro no catálogo SQLite. A consulta também exige verificação da outbox. A retomada automática no startup foi implementada na atualização anterior. Sem build/test/homologação.

#### Pendências para concluir a Fase 3
- Auditar os handlers restantes de memória/workspace que ainda exigem headers internos (incluindo project_file, export e projeções de notebook) e migrar leituras para snapshots/repos sem remover compatibilidade do proxy.
- Revisar as projeções de agentes ainda não cobertas por SQLite (catálogo/core e outros snapshots), além de garantir consistência de versões e rollback.
- Verificar o ciclo completo de criação, ativação, abertura, escrita, indexação, exportação e recuperação de workspace; confirmar owner e slug em todas as consultas.
- [x] Drenagem automática da outbox Rust no startup do Axum, com primeira tentativa após 3 s e ciclos de 15 s, em lotes de até 50 eventos. A fila permanece no SQLite quando o Worker está indisponível; falhas são registradas e reprocessadas no ciclo seguinte. Implementação estática em `routes/knowledge.rs` + inicialização em `main.rs` (31/12/2026); ainda não executada/homologada.
- Resolver identidade de documentos sem colisão entre upload, index-text e pastas diferentes; não excluir entradas antigas sem migração/backup.
- Validar as três camadas Markdown, entradas estruturadas e chunks/embeddings, incluindo consistência após reinício e indisponibilidade do Worker.
- Auditar blueprints e pacotes de agentes: manifest/versionamento, restauração, import/export, referências físicas, rollback, auditoria transacional e proteção de symlink/path traversal.
- Verificar permissões por agente e autorização por proprietário em todas as rotas de memória, referências, tarefas, pacotes e ferramentas.
- Conferir notebooks e artefatos que ainda usam headers/estado legado, classificando-os sem declarar paridade por presença de rota.

#### Critérios de encerramento
- Leituras standalone usam SQLite/repositório e não dependem de headers emitidos pelo Express.
- Escritas continuam sob o writer/lease do domínio e transação; sem writer, falham fechado.
- RAG é escopado, idempotente e reconciliável; falha do Worker não apaga o registro SQLite.
- Indexar uma origem nunca remove ou substitui documentos de outra origem por colisão silenciosa.
- Workspaces e arquivos respeitam owner, path guard, symlink guard e Windows/Linux.
- Pacotes e referências têm integridade, versão, rollback e auditoria.
- Testes de contrato/integração adicionados e executados somente na fase de homologação autorizada.

**Saída:** persistência e contexto consistentes, sem perda de dados. A Fase 3 só será marcada como concluída após evidência de todos os critérios; revisão estática não é homologação.

**Validação desta rodada:** revisão estática e alterações de código/documentação apenas. Nenhum build, teste, `cargo fmt`, Clippy, migração ou acesso a banco real foi executado.
### Fase 4 — Python Worker e capacidades especializadas

**Estado: PARCIAL — ciclo de processo reforçado por revisão estática; homologação pendente.**

#### Correção do ciclo de recuperação (31/12/2026)
- O supervisor distinguia falha de processo já iniciado (com backoff) de falha ao criar o processo. A segunda era marcada imediatamente como `unavailable`, inclusive para erros transitórios do SO, e nunca tentava novamente.
- Agora erros transitórios de `Command::spawn` preservam o estado recuperável e entram na mesma escada de backoff com limite de tentativas. O contador e o último erro permanecem observáveis.
- Erro de executável ausente é identificado separadamente pelo `ErrorKind::NotFound` e continua `unavailable`, sem loop inútil de reinícios. Configuração sem comando, falha de token e dependências Python ausentes também continuam falhas permanentes.
- Adicionados testes para retry após erro transitório e falha permanente de executável ausente. **Não executados.**
- A lógica de readiness, health monitor, geração de processo, bloqueio de spawn duplicado e shutdown permanece preservada.

1. Validar ciclo de vida supervisionado, readiness, shutdown, logs e timeouts.
2. Conferir os contratos Rust → Python para RAG, embeddings, voz e artefatos.
3. Fechar disponibilidade e erros de Faster-Whisper, Kokoro/Piper e recursos empacotados.
4. Garantir que o frontend não contorne Rust para chamar o Worker diretamente.
5. Não adicionar provedores ou serviços fora do inventário existente.

**Saída:** Worker integrado e previsível em Windows/Linux.

### Fase 5 — Paridade dos módulos restantes
Auditar e fechar, pela ordem de dependência: autenticação/segurança; chat; modelos/cofre; integrações; workspace/arquivos/notebooks; workflows; studios/extensões/apresentações; voice/media; remote-control; system/diagnostics. Cada rota deve ser classificada e implementada conforme o contrato existente.

**Saída:** nenhuma rota relevante esquecida ou silenciosamente atendida por compatibilidade antiga.

### Fase 6 — Runtime Rust-only e empacotamento
1. Confirmar Axum como único backend iniciado pelo Tauri.
2. Retirar `calmon-node`, `server.mjs` e dependências server Node do pacote/runtime.
3. Manter Node apenas em build-time, se necessário.
4. Empacotar frontend estático, `calmon-api`, Python Worker e recursos estritamente necessários.
5. Garantir startup, shutdown, atualização e diagnóstico sem Node instalado no sistema.

**Saída:** pacote desktop Rust + Python, sem runtime Node.

### Fase 7 — Homologação final
Somente após autorização explícita:
1. `cargo fmt`, `cargo check`, testes e Clippy.
2. Typecheck/build/testes do frontend oficial.
3. Testes Python Worker.
4. Fixtures de migração e persistência em bancos temporários.
5. Testes integrados Windows e Linux.
6. Smoke tests de instalação, primeiro uso, sessão, IA, voz, arquivos, shutdown e reinstalação.

**Saída:** relatório de homologação com evidências, falhas conhecidas e critérios de liberação.

## Execução imediata

Prosseguir na Fase 3 conforme autorização expressa do usuário, mantendo os bloqueios da Fase 2 registrados e sem reclassificá-la como concluída. Atualizar o inventário e os critérios de paridade a cada rodada. Não executar builds/testes/formatação até autorização explícita.

## Fase 0 — primeira conferência estática (2026-12-30)

**Estado:** em andamento; ainda não é inventário completo endpoint por endpoint.

### Baseline Git
- Comparação com `main`: branch divergente, 722 commits à frente e 1 atrás.
- HEAD após criação deste plano: `bd8ffb1c0c6b8eeb7f6959a19e86700edfbf76c6`.
- Base comum: `e507e696376562eaef34efbbfc11fc19701d1249`.
- Nenhum merge, rebase ou alteração na `main`.

### Evidências confirmadas no código
1. `routes/mod.rs` declara 33 módulos; `build_app` monta 33 routers. Isso é cobertura estrutural, não paridade de 33 domínios.
2. Os módulos `assistant_command_handler.rs`, `assistant_intents.rs` e `assistant_media_command.rs` ainda contêm handlers de resposta estática e `router()` vazio. Não contam como rotas implementadas. O caminho funcional do Assistant está concentrado em `routes/assistant.rs`; evitar duplicar esses executores.
3. `ontology_router.rs` e `personal_channels_router.rs` também precisam ser conferidos contra chamadas reais do frontend antes de receber prioridade ou implementação.
4. `routes/assistant.rs` contém o dispatcher compartilhado, timers, lembretes/listas e a ponte de ações desktop. A auditoria antiga `ASSISTANT_NATIVE_PARITY_AUDIT.md` ainda descreve uma situação anterior em alguns pontos; deve ser atualizada contra o código atual, não seguida literalmente.
5. O launcher `start_native_backend` configura os 21 domínios em `CALMON_RUST_WRITES`, habilita `CALMON_SQLITE_AUTO_MIGRATE=1`, WebSocket nativo e injeta `JWT_SECRET`/ `KEYVAULT_MASTER_KEY`. O texto do inventário que afirma que writers ficam vazios e que os segredos não são injetados está desatualizado. Isso confirma configuração, não prova schema seguro nem runtime funcional.
6. `main.rs` executa o migrador antes de abrir o SQLite read-only e iniciar o supervisor Python. É necessário conferir o que o relatório de migração cobre, quais writers abrem conexões separadas e as pré-condições de cada domínio antes de considerar as escritas seguras.
7. O modo nativo Rust existe como caminho opt-in; entretanto `tauri.conf.json` ainda empacota `calmon-node` e `resources/server.mjs`. A retirada do Node do pacote continua pendente.
8. O script de preparação só instala Python standalone 3.12 para Windows x64; nos demais targets cria placeholder e depende de runtime Python fornecido pelo ambiente. Linux ainda não tem empacotamento autossuficiente do Worker.
9. O inventário antigo lista `python_artifacts_router.rs` como stub 200; o arquivo atual foi alterado e agora possui proxy autenticado para o Worker. A classificação antiga precisa ser corrigida por comparação com o contrato real.
10. O arquivo `src-tauri/src/commands/media.rs` contém o mapeamento MPRIS via `playerctl` para Linux e teclas nativas no Windows. Isso permanece sem homologação em runtime.

### Bloqueios prioritários já confirmados
- **P0:** fechar a matriz real de endpoints frontend ↔ Axum, incluindo métodos, rotas condicionais, routers vazios e respostas estáticas.
- **P1:** revisar a segurança da ativação dos 21 writers: migrações cobertas, schema, lease, owner, rollback e recuperação. Não alterar bancos reais.
- **P1:** fechar bootstrap/auth local e verificar a origem/proteção/rotação dos segredos injetados no modo nativo.
- **P2:** atualizar a matriz Maestro/Assistant com os executores que já foram adicionados e os intents ainda sem executor.
- **P3:** resolver o empacotamento Python Linux e retirar Node/server.mjs do bundle somente depois da paridade.

### Próxima ação dentro da Fase 0
Extrair os endpoints realmente consumidos por `frontend-server` e cruzá-los com as rotas registradas em Axum. Para cada divergência, registrar o arquivo consumidor, método/caminho, handler, condição de disponibilidade e status. Nenhuma implementação de funcionalidade nova antes desse cruzamento.

**Validação:** somente leitura estática. Não houve build, teste, formatação, Clippy, execução de migrações ou acesso a bancos reais.


### Fase 0 — cruzamento inicial de contratos (2026-12-30)

**Estado:** parcial; a extração endpoint por endpoint ainda não terminou.

#### Consumidores do frontend confirmados
A inspeção estática dos módulos `frontend-server/src/lib` confirmou consumidores para:
- Chat: `/chat/stream`, sessões, busca, runs, tarefas.
- Agentes: catálogo, CRUD, configuração, rotas de modelo, referências, memórias, versões, rollback, package/restore/import, playground e delegação.
- Brain/Knowledge: schema/info, memórias, busca, scheduler, sandbox, MCP, upload/indexação, RAG ingest/query/delete.
- Modelos/cofre: inventário, detecção, arena, vault, hybrid config, capabilities e teste de chave.
- Integrações: catálogo, conectores, context sets, OAuth, webhooks e histórico GitHub.
- Workspace/arquivos: projetos, importação, abertura de pastas, leitura/escrita, export ZIP, preview e Git history.
- Mídia/office: assets, imagens, vídeos, apresentações, spreadsheets, roundtable.
- Sistema/segurança: health, resources, sidecar, onboarding, métricas, logs, backup, approvals, audit, Sentinel, permissões e local security.
- Voz/Live: engines, modelos locais, TTS/STT, perfis/transcrições, sessões Live e WebSocket.
- Artefatos Python: status e geração de spreadsheet, slides, PDF, imagem, animação, notebook, gráfico, dashboard, documento e vídeo.

#### Rotas Rust observadas
Os routers de `assistant.rs`, `auth.rs`, `agents.rs`, `brain.rs`, `chat.rs`, `knowledge.rs`, `models.rs`, `integrations.rs`, `media.rs`, `maestro.rs`, `presentations.rs`, `python_artifacts_router.rs`, `remote_control.rs`, `security.rs` e `system.rs` contêm registros Axum para seus domínios. Isso não prova que todos os contratos do frontend estejam cobertos: métodos, flags, autenticação, payloads e semântica ainda precisam ser cruzados.

#### Divergências e riscos a investigar
1. O frontend `media.ts` consome `GET /media/assets`, `POST /media/images`, `POST /media/videos`, consulta job e arquivo de vídeo. O arquivo `routes/media.rs` inspecionado expõe apenas `GET /spreadsheets` e `GET /media/videos/{jobId}`. Pode haver rotas complementares em `studios.rs` ou outro router; não classificar como ausente antes de verificar todos os módulos.
2. O frontend `ontology.ts` consome `/ontology/status` e `/ontology/extract`; `ontology_router.rs` ainda precisa de inspeção completa para verificar se está montado no `build_app`.
3. O frontend `personalChannels.ts` consome `/assistant/channels`; `personal_channels_router.rs` precisa ser cruzado com o registro efetivo do router principal.
4. `live.ts` utiliza WebSocket `/ws`, enquanto `liveSessions.ts` usa `/control-plane/live/*`; validar que ambos estão disponíveis no modo standalone e que o mesmo fluxo não depende do frontdoor legado.
5. O frontend `weather.ts` usa fetch próprio, não o helper autenticado `apiFetch`; confirmar se é um serviço público externo intencional ou dependência residual.
6. Os arquivos frontend contêm contratos que não aparecem em literal simples, pois usam helpers, interpolação e endpoints relativos; a busca textual atual é apenas inventário inicial, não contagem final.

#### Regra de classificação aplicada
Nenhum endpoint foi marcado como **AUSENTE** apenas porque não apareceu no primeiro router inspecionado. A classificação final exige inspeção de todos os routers montados e do método/handler correspondente.

#### Próxima ação
Inspecionar `routes/mod.rs` e a montagem de `build_app`, todos os routers restantes (`studios`, `workflows`, `voice`, `web_search`, `workspace`, `notebooks`, `packs`, `brand_kits`, `studio_extensions`, `sync`, `control_plane`, `intelligence`, `ontology_router`, `personal_channels_router`) e então fechar a matriz por método + caminho + handler + flag + consumidor.

**Validação:** revisão estática apenas. Não houve build, testes, migrações ou acesso a bancos reais.


### Fase 0 — divergências confirmadas no cruzamento dos routers (2026-12-30)

**Estado:** inventário ainda parcial; divergências abaixo confirmadas por leitura estática dos consumidores e do registro Axum.

#### Montagem real do Axum
`calmon-api/src/lib.rs` monta 33 routers no `build_app`. Portanto, os dois routers vazios abaixo são montados, mas não publicam rotas. A existência do módulo no `routes/mod.rs` não representa cobertura funcional.

#### Divergências confirmadas

| Domínio | Consumidor frontend | Estado no Axum | Classificação provisória |
|---|---|---|---|
| Ontology | `GET /ontology/status`, `POST /ontology/extract` | `ontology_router::router()` retorna `Router::new()`; handlers declarados são stubs e não são registrados | **AUSENTE** no Axum |
| Canais pessoais | `GET/PUT/POST /assistant/channels/*` (inclui teste por canal) | `personal_channels_router::router()` retorna `Router::new()`; handlers declarados são stubs e não são registrados | **AUSENTE** no Axum |
| Galeria de mídia | `GET /media/assets`, `POST /media/images`, `DELETE /media/assets/:id` | `media.rs` documenta explicitamente essas operações como adiadas e não as registra | **AUSENTE/ADIADA** no Axum |
| Geração de vídeo | `POST /media/videos`, `GET /media/videos/:id/file` | `media.rs` documenta criação do job e arquivo binário como adiados; apenas `GET /media/videos/:jobId` está registrado | **PARCIAL** |
| OAuth de integrações | `GET/POST/DELETE /integrations/oauth/:provider/*` | `integrations.rs` enumera status/credentials/start/callback como adiados; verificar disponibilidade via upstream legado antes de retirar fallback | **PARCIAL/BLOQUEADO** |
| Sessões Live | `/control-plane/live/*` + WebSocket `/ws` | Rotas REST estão em `control_plane.rs`; `lib.rs` configura WS por proxy ou modo nativo conforme flags | **PARCIAL, condicionado à configuração WS** |

#### Confirmações positivas
- `/apps` e operações de scaffold/download/delete estão em `studios.rs`.
- `/presentations` está em `presentations.rs`.
- `/prompts`, `/usage/quotas` e extensões de studio estão em `studio_extensions.rs`.
- `/workflows` e `/office/*` estão em `workflows.rs`.
- `/workspace/*` e endpoints IDE estão em `workspace.rs`.
- `/voice/*` tem rotas registradas em `voice.rs`.
- `/skills/*` está em `skills.rs`.
- Os endpoints Live REST consultados pelo frontend têm registros correspondentes em `control_plane.rs`.

#### Pontos que permanecem em aberto
1. Cruzar todos os métodos HTTP e payloads dos módulos frontend restantes, especialmente auth, security, integrations, media, workspace e agent editor.
2. Conferir os endpoints de mídia em modo standalone: os comentários Rust indicam adiamento; verificar o comportamento do fallback e confirmar se o frontend recebe 404/501.
3. Fechar contratos de OAuth e determinar se o fallback legado é requisito temporário ou funcionalidade bloqueada.
4. Verificar se `weather.ts` faz chamada externa deliberada ou se deveria passar pelo backend Rust.
5. Extrair endpoints WebSocket e eventos Live completos, incluindo o modo `CALMON_RUST_WS=1`.
6. Verificar rotas de controle-plane que o frontend usa e métodos exatos, além da cobertura já observada para Live.

#### Decisão de escopo
Não implementar ainda Ontology, canais pessoais, galeria/geração de mídia ou OAuth. Primeiro concluir a matriz completa e determinar quais capacidades fazem parte do produto ativo e quais podem ser formalmente retiradas/adiadas. Não criar endpoints vazios apenas para obter status HTTP 200.

**Validação:** inspeção estática dos arquivos no branch; sem build, testes, migrações ou banco real.


### Fase 0 — autenticação, segurança, agentes e dependências do frontend (2026-12-30)

#### Autenticação e perfil
- Frontend `api.ts` usa `/auth/password-login`, `/auth/me`, `/auth/mode`, `/auth/local`, `/auth/local-security/unlock`, `/auth/logout` e `/auth/change-password`.
- `auth.rs` registra essas rotas, mas login/logout/bootstrap/local/challenge/unlock e operações de escrita só são registradas quando `state.auth_writer.is_some()`.
- `GET /auth/me` permanece fora do middleware de sessão, conforme contrato documentado; demais rotas protegidas aplicam sessão, CSRF/Origin e bloqueio de senha pendente.
- Perfil `GET/POST /user/profile` e progresso `GET/POST /learning/progress` estão registrados; operações POST só existem com o escritor auth ativo.
- **Risco de paridade/configuração:** em standalone, se o launcher não configurar o escritor `auth`, as operações de autenticação e gravação podem não existir no Axum. Confirmar no bootstrap do launcher antes de considerar a fase de auth coberta.

#### Segurança e Sentinel
- Rotas de leitura `cyber-shield-status`, `policy-templates`, `red-team/:project_id`, `permissions-matrix` e `sentinel` estão registradas.
- Escritas `network-isolation`, atualização da matriz, `sentinel/vault` e `apply-policy` só são registradas quando `security_writer` está ativo; exigem admin ou admin/developer conforme a rota.
- Frontend consultado usa as rotas correspondentes para matriz, isolamento e cofre. O contrato de status e permissões tem correspondência direta.
- A enumeração de rotas no frontend não deve ser confundida com recursos Sentinel avançados: scan CVE, scan Sentinel e playbooks de incidente aparecem em testes/contratos legados do router, mas não estão registrados no router Rust atual inspecionado. Precisam ser cruzados com telas e chamadas ativas antes de classificar como requisito ausente.

#### Integrações
- Rust registra leitura de integrações e histórico GitHub.
- Escritas de connector/context sets dependem de `integrations_writer`.
- OAuth, inspeção/importação de GitHub e sincronização Figma não têm rotas Rust registradas no router atual; comentários internos indicam estado legado/adiado e dependência de estado em memória ou rede.
- `frontend-server/src/lib/integrations.ts` refere-se a webhooks em `/system/webhooks*`, não ao router de integrações; essas rotas pertencem ao domínio system e devem ser avaliadas separadamente.

#### Agentes
- `agentEditor.ts` usa CRUD, configurações, agent-routes, referências, versões, rollback, memórias, pacotes, skills e playground.
- `agents.rs` registra os endpoints principais correspondentes, incluindo pacote/import/export, referências e playground.
- A cobertura de cada operação continua condicionada aos writers e flags específicos; conferir a inicialização do estado antes de classificar como paridade operacional.

#### Dependências diretas do frontend
- `weather.ts` chama diretamente a API pública Open-Meteo com coordenadas fixas de Coimbra (40.15, -8.2); não passa pelo helper autenticado nem pelo backend Rust. É uma dependência externa explícita do frontend, não uma rota Rust ausente. Confirmar se a localização fixa é intencional no produto single-user.
- `live.ts` usa `/ws`; `lib.rs` registra o endpoint via proxy quando o frontdoor existe e também no caminho standalone. O comportamento real depende de `CALMON_RUST_WS`/configuração do estado e ainda não foi exercitado.
- O helper `apiFetch` centraliza chamadas HTTP e sessão; exceções como Open-Meteo e URL de WebSocket são explícitas.

#### Classificação e ação
- A presença de rotas estáticas não comprova que o launcher habilita os respectivos writers. Na próxima etapa do inventário, cruzar cada `*_writer` e feature flag com o bootstrap Tauri/standalone.
- Não alterar ainda a arquitetura nem remover fallback. Fase 0 deve fechar matriz de rota + método + middleware + writer/flag + consumidor + dependência de processo.
- Nenhum build/teste, formatação, Clippy, migração ou acesso a banco real foi executado.


### Fase 0 — bootstrap Tauri, runtime nativo e writers (2026-12-30)

**Resultado desta rodada:** foi confirmado estaticamente como o runtime nativo é selecionado e quais domínios recebem permissão de escrita.

#### Seleção do runtime
- `src-tauri/src/commands/backend.rs`: em produção, `CALMON_NATIVE_RUST_RUNTIME=1` chama `initialize_native_production` e retorna antes de resolver Node ou `server.mjs`.
- Nesse caminho, o Tauri resolve e inicia o binário `calmon-api`; o `SidecarRuntime` fica com `node: None` e `axum: Some(...)`.
- O caminho padrão de produção continua Node/Express e, opcionalmente, Axum frontdoor. O modo nativo é opt-in e não é o default.
- **Importante:** `initialize_backend` trata `is_dev_mode()` antes de verificar `CALMON_NATIVE_RUST_RUNTIME`. Em desenvolvimento, Tauri reutiliza o Express já iniciado; a flag de runtime Rust nativo não troca o backend nesse modo. Não considerar dev como teste do runtime Rust nativo.
- `scripts/desktop/prepare-sidecar.mjs` e configuração de bundle ainda precisam ser revisados na Fase 6 para garantir que o pacote final não inclua Node/server.mjs quando o runtime nativo for o modo oficial.

#### Writers do runtime nativo
O launcher nativo define explicitamente `CALMON_RUST_WRITES` com os 21 domínios:
`skills, notebooks, workflows, workspace, knowledge, packs, maestro, remote-control, studios, studio-extensions, agents, chat, security, auth, voice, assistant, brain, integrations, models, brand-kits, presentations`.

- `AppState::from_env` cria os writers para os mesmos 21 domínios.
- A correspondência entre lista do launcher e consumidores em `state.rs` foi conferida estaticamente; não foi detectada divergência nominal.
- A lista inclui `auth`, `security` e `integrations`, portanto as rotas condicionadas aos respectivos writers são registradas no caminho nativo, desde que a inicialização do `DomainWriter` tenha sucesso.
- O launcher também define `CALMON_SQLITE_AUTO_MIGRATE=1`, `CALMON_RUST_WS=1`, paths de dados/blueprints/Worker e os segredos locais.
- `AppState::from_env` carrega `AssistantRuntime::from_env()`; o launcher não injeta uma flag própria `CALMON_RUST_ASSISTANT_LOOP` neste caminho.
- `calmon-api/main.rs` instala o supervisor Python e chama `autostart()` quando configurado. O worker Python permanece componente especializado, não backend HTTP principal.
- O bootstrap não comprova que os writers abrem e operam corretamente: isso depende de banco, lease, permissões e execução real. A paridade segue **estática / não homologada**.

#### Matriz consolidada de writers
| Domínio | Launcher nativo | Estado |
|---|---|---|
| skills, notebooks | Incluídos | Configuração correspondente |
| workflows, workspace, knowledge | Incluídos | Configuração correspondente |
| packs, maestro, remote-control | Incluídos | Configuração correspondente |
| studios, studio-extensions, agents | Incluídos | Configuração correspondente |
| chat, security, auth | Incluídos | Configuração correspondente |
| voice, assistant, brain | Incluídos | Configuração correspondente |
| integrations, models, brand-kits | Incluídos | Configuração correspondente |
| presentations | Incluído | Configuração correspondente |

#### Decisão
- Não alterar a lista de writers nesta fase: ela corresponde ao registro do `AppState`.
- O próximo trabalho da Fase 0 é fechar a matriz de dependências/rotas ainda não cruzadas e os fallbacks que continuam pertencendo ao Express.
- A retirada de Node do pacote e a ativação do runtime nativo por padrão ficam reservadas à Fase 6, depois da paridade.
- Nenhum build, teste, formatação, Clippy, migração ou acesso a banco real foi executado.


### Fase 0 — fallback HTTP e dependência Node no bundle (2026-12-30)

#### Comportamento de rotas no Axum standalone
Inspecionados `frontdoor/proxy.rs` e `frontdoor/mod.rs`:
- `CALMON_AXUM_STANDALONE=1` configura `upstream=None`: não existe proxy para Express.
- Caminho sem rota registrada retorna **501** com `code=route_not_implemented` e `runtime=rust`.
- Caminho registrado com método HTTP não suportado retorna **405** com `code=method_not_allowed`.
- Respostas locais 401/403/400/404 são preservadas; não são mascaradas pelo fallback.
- No modo frontdoor de compatibilidade, o Express recebe caminhos sem rota Rust; também pode receber respostas locais 503, exceto erros de coordenação de escrita `writer_busy` e `writer_lease_error`, que não são repetidos. Para métodos com corpo, replay depende de Content-Length conhecido e limite de 24 MiB.
- Logo, **501 no standalone é o marcador explícito de funcionalidade ainda não migrada**. Não tratar endpoint existente com handler stub/retorno vazio como paridade.

#### Node ainda empacotado
A revisão de `scripts/desktop/prepare-sidecar.mjs` e `src-tauri/tauri.conf.json` confirma:
- O script sempre copia `process.execPath` para `binaries/calmon-node-<triple>`.
- Também exige/copia `dist-server/server.standalone.mjs` para `resources/server.mjs`.
- O Tauri declara ambos como artefatos do bundle: `calmon-node` em `externalBin` e `server.mjs` em `resources`.
- O mesmo bundle inclui `calmon-api`, runtime Python, código do Python Worker e blueprints.
- O caminho nativo não inicia Node em execução, mas **o processo de preparação e o bundle ainda incluem Node e o servidor Express**. Portanto, a meta "eliminar Node do produto final" ainda não foi atingida.
- O uso de Node no script de preparação é build-time; não precisa ser eliminado apenas por princípio. A remoção relevante é do runtime/artefato final. O build do frontend pode continuar usando ferramentas Node se isso for necessário.

#### Pendências finais da Fase 0
1. Cruzar o inventário de telas/ações ativas do frontend oficial com os 501/stubs e com os handlers Rust já registrados.
2. Marcar cada capacidade como PARIDADE, PARCIAL, AUSENTE, BLOQUEADO ou NÃO APLICÁVEL, sem inferir paridade pela existência da rota.
3. Identificar os últimos pontos de chamada direta ao Express/Node no frontend e no desktop.
4. Fechar a lista de itens que precisam ser migrados na Fase 1–5 antes de retirar `calmon-node` e `server.mjs` do bundle na Fase 6.

Nenhuma alteração de código de runtime nesta rodada; apenas documentação da auditoria. Nenhum build, teste, formatação, Clippy ou acesso a banco real foi executado.


### Fase 0 — cruzamento frontend oficial × rotas Rust (2026-12-30)

Escopo desta rodada: leitura estática dos contratos ativos em `frontend-server/src/lib` e dos routers Rust correspondentes. Não foi feita execução de UI nem chamada HTTP real. Status abaixo descreve cobertura de código/rota, não homologação funcional.

#### Divergências confirmadas

| Área / contrato do frontend | Estado encontrado no Rust | Classificação |
|---|---|---|
| `ontology.ts`: `GET /ontology/status`, `POST /ontology/extract` | `ontology_router.rs` vazio; router sem handlers | **AUSENTE** |
| `personalChannels.ts`: GET/PUT/POST `/assistant/channels/*` | `personal_channels_router.rs` vazio | **AUSENTE** |
| `media.ts`: galeria, geração de imagem/vídeo, download e exclusão | `media.rs` expõe apenas GET spreadsheets e GET video job; teste de contrato enumera 9 rotas adiadas e espera 404 no router do domínio | **PARCIAL** |
| `integrationsStore.ts`: OAuth status/credentials/start/callback, GitHub inspect/import/incorporate, Figma sync | `integrations.rs` documenta 12 operações adiadas das 18 enumeradas; endpoints OAuth e fluxos externos não registrados no router Rust atual | **PARCIAL** |
| `security.ts` / playbooks: CVE scan, Sentinel scan e execução de playbook por incidente | `security.rs` enumera essas três operações como adiadas; handlers não registrados | **PARCIAL** |
| `weather.ts` | Chamada direta do frontend para Open-Meteo com latitude/longitude fixas de Coimbra | **EXTERNO / CONFIGURAÇÃO PENDENTE** |
| `memoryRag.ts` | Frontend usa `/knowledge/rag/query`; há também busca híbrida Python no fluxo Brain → Worker | **PARCIAL / CONTRATO A UNIFICAR** |

#### Coberturas identificadas nesta amostra
- **Knowledge:** frontend possui upload, indexação de pasta, documentos e operações RAG; Rust registra handlers correspondentes. Permanece a divergência entre `/knowledge/rag/query` e a busca híbrida Brain/Worker, além do risco já registrado de substituição global de documentos em `replace_documents`.
- **Agent Editor:** contratos frontend incluem catálogo, configuração, rotas de modelo, referências, pacote, restore/import e playground; `agents.rs` registra os endpoints principais. Classificação **PARCIAL até confirmar writers, persistência física e fluxo completo por operação**; a existência dos handlers não prova paridade.
- **Live Sessions:** `liveSessions.ts` usa `/control-plane/live/*`, cujas rotas REST estão registradas em `control_plane.rs`. WebSocket `/ws`, áudio, turnos e interrupção continuam sem homologação.
- **Workflows/Office:** frontend consome `/workflows/*`; o router Rust contém as rotas do domínio. Ainda é necessário fechar contratos de execução, cancelamento e operações Office individuais.
- **Webhooks:** `integrations.ts` consome `/system/webhooks*`; essas rotas estão em `system.rs`, com POST de configuração condicionado ao writer `brain`.
- **Security básico:** status, templates, red-team, matriz, vault e políticas têm handlers Rust; escritas dependem do writer e autorização. Os três fluxos avançados adiados permanecem fora da paridade.
- **Autenticação:** contratos frontend estão centralizados em `api.ts`; handlers Rust existem, mas operações de login/setup/logout e escrita dependem de `auth_writer`, habilitado pelo launcher nativo. Falta homologação de sessão, CSRF, troca de senha e recuperação após reinício.

#### Dependências externas e legado
- `weather.ts` consulta Open-Meteo diretamente e fixa Coimbra (40.15, -8.2); confirmar se o produto deve usar localização configurável, não assumir que é a localização atual do usuário.
- O caminho nativo Tauri não inicia Node, mas o bundle ainda empacota `calmon-node` e `server.mjs` (registrado na rodada anterior).
- A chamada direta a Open-Meteo não é dependência de Node/Express; é dependência externa do frontend.
- Não foi encontrada evidência suficiente nesta rodada para declarar que todas as telas/ações do frontend oficial foram cruzadas. Esta matriz é um corte verificável dos domínios de maior risco e **não fecha ainda a Fase 0**.

#### Ordem de fechamento do inventário
1. Resolver contratos ausentes: Ontology e Personal Channels — decidir implementar em Rust ou remover/desativar as ações correspondentes no frontend, sem deixar chamadas quebradas.
2. Fechar escopo de Media, OAuth/integrações externas e Sentinel avançada, separando o que é requisito real do que foi intencionalmente adiado.
3. Unificar a busca RAG do frontend com o fluxo Rust → Python Worker e confirmar a semântica de indexação sem perda de documentos.
4. Percorrer os módulos restantes do frontend oficial e produzir a matriz final por operação, incluindo persistência, writer, autenticação, erro e dependência.
5. Só então declarar Fase 0 concluída e abrir Fase 1.

Nenhum código de runtime foi alterado nesta rodada; apenas este documento de auditoria. Nenhum build, teste, formatação, Clippy, migração ou acesso a banco real foi executado.


### Fase 0 — aprofundamento dos contratos Ontology e Personal Channels (2026-12-30)

Esta revisão corrige e detalha a classificação preliminar anterior. Os dois módulos não são equivalentes entre si: Ontology é uma funcionalidade ativa do Knowledge Studio; Personal Channels é uma funcionalidade ativa dentro da Central Integrações & MCP.

#### Ontology — funcionalidade ativa, adapter Rust ausente

Evidências:
- `KnowledgeStudioPage.tsx` oferece a aba **Ontologia** e monta `OntologyPanel`.
- `ontology.ts` define:
  - `GET /api/v1/ontology/status` → `{available, url, detail}`;
  - `POST /api/v1/ontology/extract` com `filename`, `mime_type?`, `data_base64`, `options?`;
  - limite de 8 MiB decodificados.
- `.env.example` define `ONTOLOGY_ANYTHING_URL=http://127.0.0.1:8080`; protocolo documentado para extração: `POST {ONTOLOGY_ANYTHING_URL}/v1/ontology/extract`.
- O E2E `frontend-server-intelligence-pages.spec.ts` cobre estado offline, sidecar online, upload de arquivo, extração por texto e renderização de entidades/relações.
- `ontology_router.rs` agora registra `GET /api/v1/ontology/status` e `POST /api/v1/ontology/extract`; o Axum é a única superfície pública e encaminha a extração para o sidecar configurado.
- O destino vem de `ONTOLOGY_ANYTHING_URL` e é restrito a HTTP(S) em loopback; credenciais, query, fragmentos, hosts externos e redirects são bloqueados.
- O adapter aplica sessão, CSRF, password-change guard, timeout, limite de 8 MiB decodificados, limite de 16 MiB na resposta e validação de payload/JSON.

Classificação atual: **PARCIAL** — contrato HTTP implementado estaticamente; o sidecar continua uma dependência operacional externa ao processo Axum, e compilação/homologação não foram executadas.

Pendências restantes:
1. Definir e empacotar/resolver o binário do Ontology Anything em Windows/Linux, com lifecycle/health próprio ou serviço local documentado.
2. Cobrir por testes de integração o estado offline, timeout, HTTP inválido, arquivo acima de 8 MiB, redirect, host externo e resposta sem entidades/relações.
3. Revisar a implementação em compilação/homologação autorizada; os testes unitários adicionados não foram executados.

#### Personal Channels — funcionalidade ativa, handlers Rust ausentes

Evidências:
- `IntegrationMcpPage.tsx` monta `PersonalChannelsPanel` na seção **Canais pessoais do assistente**.
- `personalChannels.ts` define os contratos:
  - GET `/api/v1/assistant/channels`;
  - PUT `/api/v1/assistant/channels/{google|whatsapp|telegram}`;
  - DELETE `/api/v1/assistant/channels/{google|whatsapp|telegram}`;
  - POST `/api/v1/assistant/channels/{id}/test`.
- O painel permite salvar, mascarar, testar e remover credenciais de Google, WhatsApp Cloud API e Telegram.
- A UI informa criptografia no cérebro SQLite e fallback de variáveis de ambiente.
- A triagem E2E `TRIAGEM_E2E_2026-12-26.md` registra teste anterior de salvar/mascarar/testar/remover credenciais via UI. Isso não prova que o runtime Rust standalone possua as rotas.
- `personal_channels_router.rs` continua sem rotas registradas; os handlers placeholder não implementam o contrato e não são considerados funcionais.

Classificação: **AUSENTE no runtime Rust standalone** (não classificar como ausente da UI).

Implementação necessária na futura etapa:
1. Definir storage de credenciais no cérebro SQLite, cifrado com o cofre Rust existente; nunca retornar segredo em claro.
2. GET retorna metadados, capacidades, origem, status e valores mascarados no formato exato de `PersonalChannelStatus`.
3. PUT faz merge apenas dos campos enviados, preserva segredos omitidos e atualiza timestamp.
4. DELETE remove apenas credenciais persistidas daquele canal; não altera variáveis de ambiente.
5. POST test executa validação de conexão específica do provedor, com timeout e mensagens sem expor tokens.
6. Manter env fallback, prioridade e semântica coerentes com a UI; definir comportamento se env e credencial persistida divergirem.
7. Proteger operações com sessão, CSRF, password-change guard, rate limit para teste e auditoria sem conteúdo secreto.
8. Testar migração/schema, criptografia, mascaramento, merge parcial, remoção, falha de rede, lock do cofre e isolamento dos arquivos locais.

#### Decisão de escopo
- Não remover nem desativar essas telas: ambas pertencem ao frontend oficial.
- Não criar endpoints duplicados com nomes diferentes; manter os contratos atuais `/ontology/*` e `/assistant/channels/*`.
- A implementação do adapter Ontology foi autorizada e realizada em 31/12/2026. Personal Channels permanece bloqueado até existir schema próprio e estratégia de criptografia/autorização/teste por provedor; não criar sucesso simulado nem reutilizar tabela de credenciais de modelos.
- O E2E histórico é evidência do fluxo frontend/upstream naquele ambiente, não evidência de paridade Axum standalone nem de testes executados nesta auditoria.


### Fase 0 — Media Studio, Worker de artefatos e Apresentações (2026-12-30)

Escopo: cruzamento estático de `MediaStudioPage.tsx`, `VideoStudioPage.tsx`, `media.ts`, `pythonArtifacts.ts`, `PresentationStudioPage.tsx`, `presentations.ts`, routers Rust e rotas FastAPI do Worker. Sem execução de runtime nesta rodada.

#### Media Studio — geração por provedores / galeria de mídia

O frontend oficial consome:
- `GET /api/v1/media/assets`;
- `POST /api/v1/media/images`;
- `POST /api/v1/media/videos`;
- `GET /api/v1/media/videos/:jobId`;
- `GET /api/v1/media/videos/:jobId/file`;
- `DELETE /api/v1/media/assets/:id`.

A página suporta geração/edição de imagem por modelo e chave de provedor, imagem de referência, galeria, variações, jobs de vídeo, polling, preview, download e remoção.

O router Rust `routes/media.rs` registra apenas:
- `GET /api/v1/spreadsheets`;
- `GET /api/v1/media/videos/:jobId`.

As demais operações acima estão explicitamente adiadas no comentário e no teste `dominio_media_adiado_nao_e_exposto_no_axum`. O handler de vídeo existente lê um header interno injetado pelo frontdoor/Express; sem esse header responde 404. A listagem de planilhas também depende de headers transitórios do Express. Portanto, **não constituem persistência nem implementação standalone**.

Classificação:
- Galeria/imagem por provedores e CRUD de assets: **AUSENTE no Axum standalone**.
- Jobs de vídeo por provedores, polling e download MP4: **AUSENTE no Axum standalone**.
- Endpoints de planilhas antigos em `media.rs`: **COMPATIBILIDADE TRANSITÓRIA / BLOQUEADO para standalone**, pois dependem de headers do Node.
- Não considerar o estado em memória documentado em `media.ts` como armazenamento adequado para o objetivo local-first; definir persistência em disco/SQLite e gestão segura dos binários antes da migração.

#### Geração local pelo Python Worker — disponível por proxy Rust

O frontend também oferece dez tipos de artefatos locais:
`spreadsheet`, `slides`, `pdf`, `image`, `animation`, `notebook`, `chart`, `dashboard`, `document`, `video`.

O router `python_artifacts_router.rs` registra `/api/v1/python/artifacts/{*path}`, aplica sessão, CSRF/Origin e password-change guard, restringe os tipos por allowlist e encaminha ao Worker usando o token interno não exposto ao navegador. O Worker FastAPI implementa as rotas correspondentes e `/health` expõe capacidades disponíveis sem segredos.

Classificação: **PARCIAL / CAMINHO DE CÓDIGO IMPLEMENTADO**. A cobertura depende de o Worker estar iniciado, token interno configurado, dependências Python instaladas e capacidade reportada. Vídeo local depende de FFmpeg; imagem/animação/gráfico dependem de Pillow; planilhas de openpyxl; slides de python-pptx; PDF de reportlab; documento de python-docx. Notebook e dashboard têm geradores próprios. O frontend consulta o status, mas nem toda capacidade está garantida em toda instalação.

O E2E `frontend-server-media.spec.ts` verifica a galeria no backend de teste e, quando Worker está online, gera imagem PNG local. Não dispara geração de imagem por provedor nem geração de vídeo por provedor. Isso não homologa Axum standalone, Windows/Linux ou todos os tipos de artefato.

#### Estúdio de Apresentações — domínio separado de Media

O frontend usa `/api/v1/presentations` para listar, criar, atualizar e remover decks; adicionar/editar/remover slides; editar por IA; gerar artefato estruturado e baixar arquivo binário.

O router Rust registra as leituras e exportações; CRUD, edição por IA e mutações de slides só são expostos quando `presentations_writer` está ativo. Os decks são persistidos no namespace SQLite `presentation_decks`. O router aplica sessão, CSRF/Origin e password-change guard. Export binário PPTX/PDF é implementado diretamente em Rust; PNG binário retorna 501, enquanto o export estruturado oferece SVG/artefato.

Classificação:
- CRUD e slides: **PARCIALMENTE MIGRADO / CONDICIONAL AO WRITER**.
- Export estruturado PPTX/PDF/PNG-SVG: **IMPLEMENTADO NO RUST**, sujeito a provider/fallback e homologação.
- Export binário PPTX/PDF: **IMPLEMENTADO NO RUST**.
- Export binário PNG: **AUSENTE (501 explícito)**; manter SVG estruturado ou decidir rasterização posteriormente.
- Fallback de exportação no frontend usa Python para PPTX/PDF quando a rota binária não está disponível. Isso é fallback de compatibilidade, não substitui o contrato principal Rust.

A documentação do router declara decks globais, sem escopo por dono, como no legado. Como o produto 4.0 é single-user local-first, confirmar se essa semântica é intencional e manter os dados no perfil local; não introduzir multi-tenancy.

#### Conclusão e ordem futura
1. Não migrar a galeria e geração por provedor para uma solução em memória. Definir storage persistente de imagens/vídeos, metadados, quotas, cancelamento e limpeza de jobs.
2. Integrar provedores de imagem/vídeo pelo gateway Rust existente, com credenciais no vault e política de capacidade/modelo; evitar lógica de provider duplicada no frontend.
3. Decidir se geração local Python permanece Worker especializado ou se algum gerador determinístico deve ser Rust; manter Worker apenas para capacidades Python/ML conforme arquitetura.
4. Garantir instalação/descoberta das dependências por capacidade, incluindo FFmpeg em Windows/Linux, e retorno fiel de status para cada artefato.
5. Confirmar `presentations_writer` no launcher nativo e a semântica single-user do namespace global.
6. Manter PNG binário como limitação conhecida, sem bloquear PPTX/PDF.
7. Não implementar nesta rodada; seguir inventário dos demais módulos e dependências.

Nenhum código de runtime foi alterado. Nenhum build, teste, formatação, Clippy, migração ou acesso a banco real foi executado.


### Fase 0 — Integrações externas, OAuth, GitHub e Figma (2026-12-30)

Escopo: cruzamento estático da Loja Unificada (StorePage.tsx), Central de Integrações (IntegrationMcpPage.tsx), contratos integrationsStore.ts, catálogo, router Axum routes/integrations.rs, storage e documentação dos conectores. Nenhum fluxo externo foi executado.

#### Frontend oficial — capacidades efetivamente expostas

- A página oficial StoreIntegrationsPage reúne Loja e Integrações & MCP.
- A Loja carrega conectores por GET /api/v1/integrations, conecta/desconecta e configura tokens por PUT /api/v1/integrations/:id.
- Para conectores OAuth, a interface consulta status, permite salvar/remover credenciais do OAuth App e inicia o redirecionamento ao provedor. O retorno ?oauth=... apenas apresenta feedback e limpa a query.
- O mapa frontend declara provedores OAuth para GitHub, Google (incluindo Gmail, Drive e Calendar), Slack, Notion e Microsoft/Outlook. Isso é contrato de UI; não prova que todos os provedores tenham implementação no backend atual.
- Figma usa token pessoal e referência do arquivo; a documentação descreve sincronização para criar um pack/context set. A sincronização dedicada não está registrada no router Axum.
- A loja também oferece Context Sets com criação, atribuição de agentes e remoção.
- Webhooks Discord/Telegram são um domínio separado em /system/webhooks, não devem ser confundidos com OAuth/conectores.

#### Axum — rotas realmente registradas

O router routes/integrations.rs registra GET /api/v1/integrations e GET /api/v1/github/history. PUT /api/v1/integrations/:id, POST /api/v1/integrations/context-sets, PUT /api/v1/integrations/context-sets/:id/agents e DELETE /api/v1/integrations/context-sets/:id só são expostas quando integrations_writer existe.

As leituras exigem headers internos com conectores, estado Hugging Face, context sets e histórico GitHub serializados pelo Express. Header ausente resulta em 503. Portanto, GET de conectores e histórico não são fontes de estado autônomas no runtime Rust standalone.

O router enumera 18 rotas do legado. As 12 não registradas no Axum incluem inspeção/importação GitHub, sincronização Figma, inspeção/incorporação GitHub e OAuth. O teste Rust dominio_integrations_adiado_nao_e_exposto_no_axum verifica 404 para esses caminhos; o teste foi apenas lido, não executado nesta auditoria.

#### Achado crítico — credenciais e estado transitório

- O comentário do router identifica integrationSecrets como mapa em memória do Express. A escrita Axum persiste metadados/token mascarado nos namespaces SQLite, mas o token puro continua sendo mantido/espelhado pelo Express após resposta 2xx.
- oauthClientCredentials e oauthStates também são mapas em memória no legado; não há armazenamento equivalente no Rust.
- Os endpoints de status/credenciais OAuth não estão registrados no router Rust. O frontend os chama ativamente, portanto não são apenas rotas históricas.
- O início/callback OAuth está documentado no legado para GitHub e Google. A UI tem contratos para mais provedores, mas não foi encontrada implementação Rust correspondente.
- A lista de conectores e o histórico GitHub dependem de headers transitórios, não de uma leitura autônoma da fonte persistente Rust.
- O endpoint de sincronização Figma e as operações GitHub inspect/import/incorporate permanecem adiados; exigem rede externa, validação de destino/SSRF, estado seguro e, em alguns casos, escrita coordenada em múltiplos domínios.

Classificação:
- Loja de conectores: PARCIAL / DEPENDENTE DO EXPRESS.
- Context Sets: PARCIAL / ESCRITA CONDICIONAL AO WRITER.
- OAuth efetivamente usado pela UI: AUSENTE NO AXUM STANDALONE.
- Figma sync e GitHub inspect/import/incorporate: AUSENTES NO AXUM STANDALONE.
- Webhooks: DOMÍNIO SEPARADO, com rotas em system.rs; não classificar como OAuth.

#### Direção para a migração futura

1. Substituir headers de estado do Express por leitura direta dos repositórios SQLite no Rust; eliminar dependência de mapas transitórios.
2. Persistir tokens e client secrets cifrados pelo Vault Rust. Nunca armazenar apenas a versão mascarada como substituto do segredo real; nunca devolver segredo em claro.
3. Implementar OAuth com state/PKCE quando aplicável, expiração, uso único, callback local seguro, validação de redirect e proteção contra CSRF; armazenar tokens com escopos e expiração.
4. Priorizar apenas provedores realmente utilizados e documentados; mapear individualmente GitHub, Google, Slack, Notion e Microsoft antes de declarar cobertura.
5. Implementar GitHub inspect/import/incorporate com limites de rede, validação de URL/repositório, timeouts, limites de payload e operações multi-domínio coordenadas.
6. Implementar Figma sync com token no Vault, validação de file key, URLs permitidas e criação idempotente do pack/context set.
7. Definir reconexão, revogação, exclusão de credenciais, falha parcial e migração de segredos do legado sem expor ou perder credenciais.
8. Manter sessão, CSRF/Origin, password-change guard, auditoria sem segredos e erros tipados.
9. Homologar cada provedor em Windows/Linux, com credenciais inválidas/expiradas, cancelamento OAuth, callback repetido, indisponibilidade de rede e reinício do aplicativo.

Não implementar nesta rodada. A migração deve ocorrer após a conclusão do inventário e sem depender de Node como runtime final.

Nenhum código funcional foi alterado. Nenhum build, teste, formatação, Clippy, migração ou acesso a banco real foi executado.


### Fase 0 — Servidores MCP e runtime de ferramentas (2026-12-30)

Escopo: cruzamento da Central de Integrações & MCP, contratos frontend em system.ts, rotas brain.rs, supervisor mcp_supervisor.rs e endpoint MCP JSON-RPC externo. Auditoria estática; nenhum servidor MCP foi iniciado ou chamado.

#### Contratos da interface

A UI oficial permite listar e cadastrar servidores MCP, escolher transporte stdio/HTTP, aprovar/revogar aprovação, descobrir ferramentas, excluir servidores e solicitar recarga. Também exibe runtime, estado, ferramentas e logs/feedback. A listagem read-only McpServersCard consulta servidores e runtime.

Os contratos frontend usam:
- GET /api/v1/brain/mcp/servers;
- GET /api/v1/brain/mcp/runtime;
- POST /api/v1/brain/mcp/servers;
- PATCH /api/v1/brain/mcp/servers/:id/approval;
- POST /api/v1/brain/mcp/servers/:id/discover;
- DELETE /api/v1/brain/mcp/servers/:id;
- POST /api/v1/mcp/reload (contrato chamado por reloadMcpServers em system.ts).

#### Axum e persistência

O router brain.rs registra GET servers/runtime e, quando brain_writer existe, POST create, PATCH approval, POST discover, POST invoke e DELETE. Operações de escrita exigem sessão, CSRF/Origin, password-change guard e papel admin; sem o writer as rotas condicionais não são registradas. Os registros e ferramentas descobertas ficam em SQLite (mcp_servers), com logs em mcp_tool_logs e auditoria nas operações correspondentes.

GET /brain/mcp/runtime constrói o estado do supervisor a partir dos servidores persistidos. O supervisor Rust implementa validação de endpoints, handshake e chamadas JSON-RPC 2.0 para stdio/HTTP, com bloqueio de loopback/rede privada e metadados de cloud por padrão, além de allowlist de binários stdio e shell=false.

#### Achados e limitações

1. **Rota de recarga ausente:** o frontend chama POST /api/v1/mcp/reload, mas não foi encontrada rota correspondente no router brain.rs, control_plane.rs, routes/mod.rs ou lib.rs. A ação de recarga na UI tende a falhar em runtime standalone. Não confundir com GET /brain/mcp/runtime, que existe.
2. **Runtime stdio não persistente:** o comentário técnico do supervisor declara que o processo stdio é iniciado para uso único por chamada; não há processo contínuo, geração ou reinício automático. Portanto, o status de supervisor não equivale a um daemon MCP persistente.
3. **HTTPS sem transporte TLS:** URLs HTTPS passam pela validação de endpoint, mas o cliente HTTP implementado sobre TcpStream não tem TLS e retorna erro ao tentar executar o transporte HTTPS.
4. **Descoberta exige writer:** mesmo uma descoberta que só consulta o servidor precisa persistir ferramentas/status e por isso usa run_write; sem brain_writer não há descoberta funcional.
5. **Aprovação é barreira de execução:** invoke verifica is_approved e registra bloqueio quando não aprovado. O fluxo exige manter a política de aprovação e auditoria na migração.
6. **Endpoint JSON-RPC externo é outra superfície:** control_plane/mcp.rs implementa initialize, ping, tools/list e tools/call via ToolGateway. Não substitui o CRUD/supervisão dos servidores cadastrados e não deve ser confundido com POST /mcp/reload.

Classificação:
- Cadastro, listagem, aprovação, exclusão e descoberta MCP: PARCIAL / ESCRITAS CONDICIONADAS AO WRITER.
- Runtime MCP stdio/HTTP: PARCIAL; execução por chamada e limitações de transporte declaradas.
- POST /mcp/reload chamado pela UI: AUSENTE NO AXUM (rota não encontrada).
- Endpoint JSON-RPC MCP do Calmon Studio: IMPLEMENTADO NO CONTROL PLANE, sujeito às policies/grants do ToolGateway.

#### Direção para a migração futura

1. Corrigir o contrato de recarga: implementar a rota Rust adequada ou retirar/substituir a ação de UI, sem simular sucesso.
2. Decidir explicitamente se MCP stdio será one-shot ou supervisionado persistentemente; se persistente, projetar lifecycle, shutdown, restart/backoff e isolamento por processo.
3. Adicionar transporte HTTPS com TLS validado e limites de timeout/tamanho, ou rejeitar HTTPS na UI com mensagem clara até existir suporte.
4. Manter SSRF guard, allowlist de executáveis, shell=false, política de rede local explícita, aprovação administrativa e auditoria.
5. Verificar no launcher nativo que brain_writer está habilitado e que diretórios de trabalho e executáveis funcionam em Windows/Linux.
6. Testar ciclo completo: cadastrar, descobrir, aprovar, invocar, revogar, excluir, recarregar, reiniciar aplicativo e falhas/timeout/SSRF.

Não implementar nesta rodada. Nenhum build, teste, formatação, Clippy, migração ou acesso a banco real foi executado.


### Fase 0 — Cofre, modelos, provedores, Workspace, segurança, produtividade, voz e sistema (2026-12-30)

Escopo: fechamento conjunto dos quatro blocos finais do inventário. Fontes verificadas na branch oficial: contratos de `frontend-server`, componentes ativos e routers Axum de models, security, workspace, notebooks, workflows, voice, remote_control e system. Revisão estática; não foram executados builds, testes, probes externos, comandos no host ou operações em bancos reais.

#### Bloco 1 — Cofre, modelos e provedores

**Cobertura encontrada**
- A UI oficial possui inventário de modelos locais/online, hardware, recomendações, Hugging Face, instalação de modelos, comparação de modelos e painel de chaves.
- `ProviderKeysPanel` oferece cadastro, listagem mascarada, teste, seleção da chave padrão, remoção e evidências de capacidades por modelo.
- Catálogo de provedores inclui OpenAI, Anthropic, Groq, OpenRouter, DeepSeek, NVIDIA, Gemini, Cloudflare, Cohere, SambaNova, Hetzner experimental, Mistral, xAI, Brave, Tavily, Exa e endpoint customizado OpenAI-compatible.
- `models.rs` contém rotas Rust para inventário, detecção, arena, configuração híbrida, cofre e testes/capacidades. As chaves são cifradas no Vault Rust; metadados são lidos de `provider_vault_keys`, sem ler a coluna cifrada na listagem. A implementação documenta paridade criptográfica com o legado.
- Escritas do cofre, seleção padrão, exclusão, configuração híbrida e perfil de hardware dependem de `models_writer` / `CALMON_RUST_WRITES=models`. Os testes de conexão e evidências são executados pelo processo Rust via cliente HTTP.
- Há política conservadora de roteamento automático para provedores pagos; conexão marcada como padrão representa escolha explícita. Candidatos pagos adicionais dependem de configuração explícita.

**Limitações e divergências**
1. O inventário de modelos, hardware, recomendações e parte da configuração híbrida ainda consome estado transitório encaminhado pelo proxy em headers internos. Header ausente resulta em 503/fallback para Express; portanto, não é paridade autônoma no modo Rust standalone.
2. Detecção real de hardware e probe do Ollama continuam parcialmente dependentes do estado/proxy legado; o Worker Python fornece o scan complementar, não substitui todas as fontes de estado.
3. Hugging Face search, download/instalação SSE e provisionamento do modelo Calmon IA continuam adiados/dependentes de rede e/ou do legado. A rota de busca externa e o fluxo de instalação não devem ser considerados concluídos só porque a UI existe.
4. Cotas diárias e rate limiting por tokens continuam em memória do Node; o contrato Rust retorna cotas zeradas e não reproduz o controle de uso legado.
5. O balanceamento entre várias chaves/modelos e parte da resolução de configuração ainda não reproduz todo o estado dinâmico do Node. O fallback entre provedores não está homologado e precisa respeitar tokens já emitidos e efeitos de tools.
6. Os probes de capacidade podem consumir chamadas/cota do provedor. A UI deixa claro que o teste de busca faz uma consulta; é necessário preservar essa semântica e registrar o custo/efeito.

**Classificação**
- Cofre cifrado, metadados, teste e evidência de capacidades: PARCIALMENTE MIGRADOS; escritas condicionadas ao writer e sem homologação.
- Inventário e roteamento de modelos: PARCIAL / DEPENDENTE DE ESTADO TRANSITÓRIO DO EXPRESS.
- Hugging Face search/download, provisionamento e cotas: PARCIAL ou ADIADO.
- Provedores e pesquisa web: integração estrutural presente, mas sem failover automático homologado.

#### Bloco 2 — Workspace, arquivos, notebooks e Git

**Cobertura encontrada**
- O frontend oficial possui serviços para projetos, arquivos, preview, abertura de diretório, escrita, exportação ZIP, sandbox e histórico Git por projeto.
- `workspace.rs` registra leitura de projetos, memória, preview, arquivo, abertura de raiz, IDE propose, símbolos, análise de arquitetura, abrir código e workspace IDE. Escritas de importação, apply/restore de checkpoints, rollback e dockerize dependem de `workspace_writer`.
- A leitura e escrita de arquivos aplicam validação de caminho e proteções para impedir traversal/segredos; o workspace usa SQLite e arquivos físicos com escopo de projeto.
- `notebooks.rs` contém CRUD de pastas, fontes, entregáveis e consulta; as escritas dependem de `notebooks_writer`, com lease e repositório SQLite.
- O serviço Git do frontend oficial consome `GET /workspace/projects/:id/git-history`; a UI apresenta o histórico como fonte desse endpoint.

**Limitações e divergências**
1. Não foi encontrado módulo/serviço de Notebooks no conjunto de libs do frontend oficial `frontend-server/src/lib`, embora o router Rust exponha o domínio. A presença do backend não comprova que a tela oficial ofereça o fluxo completo de notebooks.
2. O contrato de Git observado na UI oficial está limitado à consulta de histórico. Não foi identificado, neste bloco, um serviço oficial completo para init/clone/branch/commit/push/pull; não importar funcionalidades existentes apenas em `frontend-antigo`.
3. O endpoint de histórico Git está sob `/workspace/projects/:id/git-history`; precisa ser confirmado no runtime standalone e no launcher, inclusive dependência de executável Git, permissões e diretórios Windows/Linux.
4. Algumas operações Workspace/IDE ainda chamam o Python Worker para análise especializada. Isso é compatível com a arquitetura pretendida apenas quando Rust continua sendo a porta de entrada, controla sessão/autorização e valida limites.
5. Operações de escrita podem responder 503 quando o writer/lease não está disponível. O frontend precisa diferenciar indisponibilidade de erro de validação e não indicar sucesso antecipado.

**Classificação**
- Workspace leitura/arquivos/preview: PARCIALMENTE MIGRADO; depende de storage, filesystem e validação em runtime.
- Escritas Workspace/IDE: PARCIAL / CONDICIONADAS AO WRITER.
- Notebooks: BACKEND PARCIALMENTE MIGRADO; integração da UI oficial não comprovada.
- Git: PARCIAL; histórico documentado na UI, operações completas não comprovadas.

#### Bloco 3 — Segurança avançada, Workflows, Studios e Office

**Segurança**
- A UI oficial expõe Cyber Shield, isolamento de rede, estado Sentinel, cofre local, configuração de segurança local e sessão. A matriz de permissões possui contratos Rust.
- `security.rs` registra leitura de status, templates, red-team, matriz de permissões e Sentinel. Escritas de isolamento, aplicação de política, matriz e cofre dependem de `security_writer` e dos gates de papel/sessão.
- Permanecem adiados no router Rust standalone: scan de CVEs por projeto, Sentinel scan e execução de playbooks de incidentes. Esses fluxos dependem de disco/cwd do legado, mutação de estado e/ou eventos WebSocket.
- O lockout do PIN da Sentinela e parte do estado de tentativas são mantidos em memória por instância; precisam ser considerados em reinício e concorrência.

Classificação: status/leituras de segurança PARCIAIS; escritas PARCIAIS/CONDICIONADAS AO WRITER; CVE scan e Sentinel scan/playbooks AUSENTES OU ADIADOS NO AXUM STANDALONE.

**Workflows e Office**
- O frontend oficial possui contratos para CRUD, geração determinística de fluxo, execução, cancelamento e estado/mesa redonda do Office.
- `workflows.rs` registra leitura de workflows/Office e artefatos; CRUD, geração e execução dependem de `workflows_writer`. Execução e mesa redonda usam runtime OpenAI-compatible; o estado transitório do Office e das execuções ainda é recebido do Express por headers.
- A geração atual do Flow Architect é parser determinístico, não uma garantia de geração por IA. A execução dos nós usa runtime de IA, com eventos de progresso pela ponte Axum → Express.
- `OfficePage` consome o estado e inicia mesa redonda; o estado atual do escritório ainda depende de projeção do processo legado.

Classificação: Workflows PARCIAL / DEPENDENTE DE WRITER E ESTADO TRANSITÓRIO; Office PARCIAL / DEPENDENTE DE HEADERS DO EXPRESS; artefatos possuem rota própria e não devem ser confundidos com Media Studio.

**Studios e Office**
- A cobertura de Studios permanece distribuída entre `studios.rs`, `studio_extensions.rs`, `presentations.rs`, `python_artifacts_router.rs` e `workflows.rs`. Não existe um único router que represente todos os Studios.
- Apresentações têm rotas próprias de CRUD/exportação, mas exportação PNG binária ainda retorna 501 conforme auditoria anterior.
- Python Artifacts é proxy autenticado para o Worker e cobre tipos específicos de artefatos; não substitui a galeria/geração de assets do Media Studio, cujas rotas ausentes já foram registradas em seção anterior.
- A paridade de cada tela precisa ser verificada pelo endpoint e pelo efeito real, não pela existência de menu/rota genérica.

Classificação: Studios PARCIAIS, com cobertura por domínio; Media Studio continua com lacunas de geração/galeria já documentadas; Office PARCIAL.

#### Bloco 4 — Voz, controle remoto, sistema e diagnóstico

**Voz**
- O frontend oficial possui Voice Audio Studio e contratos para engines, modelos locais, TTS, TTS por frases, transcrição, perfis e histórico de transcrições.
- `voice.rs` registra rotas de catálogo/estado, TTS e transcrição; persistência de perfis/transcrições e operações de companion/push/dispositivos dependem de `voice_writer`.
- TTS/STT delegam capacidades ao Python Worker/sidecar. A disponibilidade real depende de motores/modelos instalados e configurados (ex.: Faster-Whisper, Kokoro/Piper); a rota existir não garante motor disponível.
- As rotas de companion, push e dispositivos incluem contratos para pareamento/heartbeat, mas várias escritas só existem com writer habilitado.
- O WebSocket de Live e o fluxo de captura/turnos foram auditados anteriormente: não há homologação de microfone, streaming, interrupção de fala, latência ou comportamento offline.

Classificação: Voz PARCIAL / DEPENDENTE DO PYTHON WORKER E DO WRITER; Live não homologado.

**Controle remoto**
- `remote_control.rs` registra ações remotas (Wake-on-LAN, mídia, input, slides, screen peek, ring, bateria e ações do sistema), com operações adicionais de notificação/upload/status.
- O router só é montado quando `remote_control_writer` existe e aplica autenticação, CSRF/Origin, password-change guard e gate administrativo.
- Não foi identificado no frontend oficial um conjunto de serviços/componentes equivalente que comprove uso de todas essas rotas. Não usar telas/serviços de `frontend-antigo` como prova de paridade.
- Ações de host exigem validação por plataforma, allowlist, permissões, limites e confirmação; não foram executadas nesta auditoria.

Classificação: BACKEND PARCIALMENTE DISPONÍVEL SOB WRITER; integração com frontend oficial NÃO COMPROVADA; homologação Windows/Linux AUSENTE.

**Sistema e diagnóstico**
- O frontend oficial consome health, sidecar, onboarding, métricas, recursos, diagnósticos de infraestrutura, Worker Python, filas, telemetria de providers, MCP, webhooks, auditoria, aprovações e update-check.
- `system.rs` registra leituras de status/recursos/métricas, logs, discovery, webhooks, hardware profile, approvals e audit; operações de escrita e controle de sidecar/kill switch/backup/decisões são condicionadas a writers e gates de papel.
- Algumas respostas de diagnóstico ainda refletem serviços externos ou estados de processo (Worker, filas, sandbox, banco); métricas SQLite de leitura permanecem sem valor medido quando não há instrumentação.
- `POST /mcp/reload` chamado pelo frontend segue AUSENTE, conforme bloco MCP anterior.
- Webhooks são um domínio próprio do router System, não substituem OAuth de integrações.
- Update-check e health existem, mas atualização automática/instalação do aplicativo não foi comprovada neste inventário.

Classificação: Sistema/diagnóstico PARCIAL; escritas condicionadas a writers/roles; MCP reload AUSENTE; atualização automática NÃO COMPROVADA.

#### Dependências residuais e critério para remover Node

O inventário confirma que ainda há dependências funcionais do processo Express, mesmo com muitos routers Rust implementados:
1. Headers internos transportam estado transitório para modelos/hardware, segurança, Workflows e Office.
2. OAuth, parte do catálogo de integrações, tokens e fluxos GitHub/Figma permanecem no legado, conforme seção de Integrações.
3. Cotas de provedores e algumas fontes de estado ainda vivem em memória Node.
4. WebSocket/eventos ainda podem depender da ponte Axum → Express, conforme domínio.
5. O script de empacotamento ainda inclui runtime Node/server.mjs, conforme auditoria anterior.

Portanto, remover Node agora seria prematuro. A remoção só pode ocorrer após migrar estado transitório para repositórios Rust, concluir os endpoints usados pelo frontend oficial, substituir a ponte de eventos quando necessário, comprovar o modo standalone e validar o empacotamento nativo Windows/Linux. Node pode permanecer apenas como ferramenta de build do frontend, não como runtime de backend.

#### Backlog consolidado para as fases seguintes

Prioridade bloqueadora:
1. Fase 1: confirmar bootstrap de autenticação, writers ativos, vault master key, sessão/CSRF e persistência; revisar especialmente os 21 domínios de escrita habilitados no launcher.
2. Migrar estado transitório dos domínios models, security, workflows e Office para repositórios Rust; remover dependência de headers do Express.
3. Resolver dependências do Vault/provedores, cotas, OAuth e segredos sem expor chaves; implementar política de fallback segura e auditável.
4. Fechar lacunas de segurança (CVE scan, Sentinel scan/playbooks) e provar autorização/efeitos reais.
5. Fechar paridade de Workspace/IDE/Notebooks/Git com o frontend oficial, incluindo filesystem, Git executável e worker.
6. Fechar Workflows/Office/Studios e persistência de execuções/eventos sem estado transitório do Express.
7. Homologar Voz/Live e Worker Python, e decidir/implementar a integração oficial do controle remoto.
8. Fechar System/diagnóstico, webhooks e update-check; implementar ou remover contratos sem rota, incluindo MCP reload.
9. Só então realizar Fase 6: retirar Node/server.mjs do runtime e empacotamento, mantendo Node apenas no build frontend se ainda necessário.
10. Fase 7: homologação final Windows/Linux, após autorização expressa para builds e testes.

#### Estado desta auditoria

- Os quatro blocos finais foram inspecionados em conjunto, com revisão estática dos contratos frontend oficiais e routers Rust.
- A matriz de rotas ainda precisa ser reconciliada endpoint a endpoint com todas as chamadas ativas do frontend oficial; este registro fecha o inventário temático, mas não declara paridade funcional.
- Nenhum código funcional foi alterado. Foi atualizada somente esta documentação na branch isolada.
- Nenhum build, teste, formatação, Clippy, probe de provedor, comando remoto, migração ou acesso a banco real foi executado.


### Verificação da decisão de retirar Node do runtime (2026-12-30)

Decisão de arquitetura reafirmada: **Node não deve ser requisito de execução da aplicação desktop instalada**. Node pode continuar como ferramenta de desenvolvimento/build do frontend Vite e de scripts de engenharia enquanto esses scripts não forem substituídos. O backend final é Rust/Axum; Python permanece apenas como Worker especializado.

#### Evidências verificadas na branch

1. `src-tauri/src/commands/backend.rs`: `CALMON_NATIVE_RUST_RUNTIME=1` seleciona um caminho que inicia somente o backend Rust e retorna antes de resolver Node/`server.mjs`. Sem essa flag, o caminho padrão ainda resolve e inicia Node/Express.
2. `src-tauri/src/runtime/sidecar.rs`: existe resolução independente do binário `calmon-api` e inicialização Axum standalone, com `CALMON_AXUM_STANDALONE=1` e WebSocket nativo habilitado.
3. O launcher nativo injeta atualmente uma lista de 21 domínios em `CALMON_RUST_WRITES`. Isso é uma configuração ampla e ainda não homologada; não equivale a provar que todas as operações de escrita são seguras ou completas. Deve ser revisada por domínio na Fase 1 antes da liberação.
4. `src-tauri/tauri.conf.json` ainda declara `calmon-node` em `externalBin` e `resources/server.mjs`. Portanto, o instalador ainda empacota artefatos Node.
5. `scripts/desktop/prepare-sidecar.mjs` ainda copia o executável Node, exige `dist-server/server.standalone.mjs` e os prepara para o bundle. O script também prepara Python e copia o binário Axum.
6. `frontend-server/vite.config.ts` usa Vite apenas como servidor de desenvolvimento e proxy para Axum em `127.0.0.1:4310`; o frontend de produção é artefato estático em `dist`. Portanto, manter Node no build do frontend não implica mantê-lo no runtime instalado.
7. O plano `RUST_NATIVE_RUNTIME_PLAN.md` permanece explícito: o modo nativo é opt-in, ainda não validado por compilação/execução, e a remoção de Node depende de paridade e homologação.

#### Conclusão objetiva

- **Direção aprovada:** eliminar Node do runtime e do pacote desktop final.
- **Situação atual:** ainda existe Node no caminho padrão de inicialização e no empacotamento; portanto, a remoção ainda não foi concluída.
- **Não é necessário migrar o frontend para Rust:** Vite/React continua gerando arquivos estáticos; Node pode ser dependência de build, não do usuário final.
- **Não remover agora:** primeiro concluir a matriz endpoint a endpoint, revisar os 21 writers, resolver dependências Express/estado transitório, garantir Worker Python independente e validar o modo Axum standalone.
- **Alterações necessárias na etapa de retirada:** mudar o launcher Tauri para usar Rust como caminho padrão, remover `calmon-node` e `server.mjs` de `externalBin/resources`, simplificar `prepare-sidecar.mjs` para preparar Axum + Python e separar scripts de build frontend dos scripts do backend legado. Remover também scripts/contratos Express que não sejam mais necessários, sem apagar ferramentas úteis do frontend.
- **Critério de aceite:** instalação limpa Windows e Linux funciona sem Node instalado e sem processo Node iniciado; todas as telas/ações exigidas funcionam pelo Axum; Python Worker é iniciado e supervisionado pelo Rust; nenhuma chamada depende de Express, headers transitórios ou mapas em memória do Node.

Nenhum arquivo funcional foi alterado. Esta seção registra a decisão e as evidências para execução na Fase 6, após o fechamento da matriz. Nenhum build, teste ou inicialização real foi executado.


## Encerramento da Fase 0 — inventário e baseline (2026-12-30)

**Status: CONCLUÍDA COMO AUDITORIA ESTÁTICA.** O inventário temático, os riscos transversais, as dependências residuais do Node e o backlog para as fases seguintes estão registrados. Este encerramento não declara paridade funcional nem homologação do runtime: essas são entregas das fases de execução e validação.

### Baseline Git preservada

- Repositório: `AlexandreCalmonJr/Calmon_Studio_IA`.
- Branch de trabalho: `fix/sqlite-quarantine-preserve-original`.
- HEAD no fechamento: `c738697543b8985226f86a7b89d87f44ad550757`.
- Comparação com `main`: branch divergente, 735 commits à frente e 1 atrás segundo GitHub; base comum `e507e696376562eaef34efbbfc11fc19701d1249`.
- Nenhum merge, rebase, commit ou push na `main`. A diferença de 1 commit atrás deve ser reconciliada somente por decisão explícita, nunca automaticamente durante as próximas fases.
- Frontend oficial: somente `frontend-server`. `frontend-antigo` não é fonte de paridade nem alvo de implementação.

### Matriz consolidada de paridade por domínio

| Domínio | Situação do runtime Rust | Bloqueio/ação que passa às fases seguintes |
|---|---|---|
| Autenticação e sessão | PARCIAL | Confirmar bootstrap, master key, sessão/CSRF, persistência e writers; Fase 1. |
| SQLite e persistência | ESTRUTURA MIGRADA, NÃO HOMOLOGADA | Fixtures, backup/rollback, concorrência, WAL e Windows/Linux; Fase 1/7. |
| Chat, Assistant e Brain | PARCIAL | Remover pontes Express residuais, completar intents/contexto e validar contratos; Fases 2–3. |
| WebSocket e eventos | PARCIAL | Validar handshake, sessão, reconexão, eventos e modo standalone; Fases 2/7. |
| Agentes e Control Plane | PARCIAL | Persistência/reconciliação de estado, grants, aprovações, undo e efeitos reais; Fases 3/7. |
| Knowledge e RAG | PARCIAL | Resolver divergência entre busca SQL e RAG híbrido; verificar risco de substituição global de documentos; Fases 3–4. |
| Cofre, modelos e provedores | PARCIAL | Revisar escritores, cotas, estado transitório, OAuth/segredos e fallback; Fases 1–2. |
| Integrações externas | PARCIAL/LEGADO | Migrar OAuth, tokens, GitHub/Figma e estado para Rust; Fase 5. |
| Workspace, arquivos e IDE | PARCIAL | Confirmar contratos, writers, filesystem, worker e comportamento multiplataforma; Fases 3–5. |
| Notebooks | BACKEND PARCIAL; UI OFICIAL NÃO COMPROVADA | Cruzar telas/ações do frontend oficial e fechar integração; Fase 5. |
| Git | PARCIAL | Histórico observado; operações completas não comprovadas no frontend oficial; Fase 5. |
| MCP | PARCIAL | Resolver reload ausente, TLS HTTPS e ciclo de vida stdio; Fases 3–5. |
| Segurança e Sentinel | PARCIAL | CVE/Sentinel scans e playbooks ausentes/adiados; revisar PIN/estado e gates; Fase 5. |
| Workflows e Office | PARCIAL | Remover estado transitório recebido por headers Express e persistir execuções/eventos; Fase 5. |
| Studios e apresentações | PARCIAL | Fechar contratos por tela; PNG binário e Media Studio têm lacunas registradas; Fase 5. |
| Python Worker | PARCIAL/DEPENDÊNCIA INTENCIONAL | Fechar bootstrap, health, timeouts, empacotamento e disponibilidade Windows/Linux; Fase 4/7. |
| Voz e Live | PARCIAL/NÃO HOMOLOGADO | Validar engines, captura, streaming, turnos, barge-in e fallback; Fases 2/4/7. |
| Controle remoto | BACKEND PARCIAL; UI OFICIAL NÃO COMPROVADA | Confirmar integração e autorização antes de expor ações do host; Fase 5/7. |
| System e diagnóstico | PARCIAL | Fechar contratos, métricas reais, MCP reload e update-check; Fase 5. |
| Runtime desktop/empacotamento | MODO RUST NATIVO IMPLEMENTADO, NÃO PADRÃO/NÃO HOMOLOGADO | Tornar Rust o caminho padrão, retirar Node/server.mjs do pacote e validar instalação limpa; Fase 6/7. |

### Reconciliação dos writers — concluída na Fase 1 (30/12/2026)

A divergência documental foi reconciliada por inspeção estática:
- `start_native_backend` injeta 21 domínios em `CALMON_RUST_WRITES`.
- `KNOWN_WRITE_DOMAINS` contém os mesmos 21 domínios; `AppState::from_env` cria os 21 writers, compartilhando um único `WriterCoordinator` por diretório de dados.
- O writer `auth` está incluído e as rotas de escrita só são montadas quando `auth_writer` existe.
- O coordenador compartilhado serializa as escritas Rust entre domínios; o lease é adquirido antes da conexão gravável e liberado após fechar a conexão.
- O fluxo de liberação do lease agora falha fechado: erros ao liberar deixam de ser ignorados e são retornados como erro de escrita.
- A documentação `RUST_PARITY_INVENTORY.md` e `RUST_NATIVE_RUNTIME_PLAN.md` foi corrigida para remover afirmações antigas de lista vazia.

**Limite:** esta reconciliação confirma configuração e encadeamento estático, não execução de todos os 21 domínios, integridade de cada operação, nem homologação de runtime. Cada domínio continua sujeito aos critérios de sua fase e à validação final.

### Decisão definitiva sobre Node

- Node **não fará parte do runtime nem do instalador final**.
- Node pode continuar apenas em ferramentas de desenvolvimento/build do React/Vite, enquanto necessário.
- Rust/Axum será o único backend principal e iniciará/supervisionará o Python Worker.
- A retirada de Node é execução da Fase 6, não motivo para adiar a Fase 1. A Fase 1 começa corrigindo autenticação, persistência e a divergência dos writers no caminho Rust nativo.
- Não migrar o frontend para Rust; manter frontend estático gerado pelo Vite.

### Backlog ordenado aprovado para execução

1. **Fase 1 — fundação segura:** autenticação, bootstrap, master key/Vault, sessão/CSRF, persistência, reconciliação dos writers e proteção SQLite. Resolver primeiro a divergência documental dos 21 writers.
2. **Fase 2 — Assistant, Maestro, IA Studio e Live:** unificar intents, pipeline, contexto, eventos e execução sem pontes Express.
3. **Fase 3 — Brain, Knowledge, agentes e Workspace:** persistência, RAG, memória, agentes, MCP e projetos sem estado transitório.
4. **Fase 4 — Python Worker:** contratos, supervisão, health, timeouts, limites, engines e empacotamento multiplataforma.
5. **Fase 5 — paridade dos demais módulos:** integrações/OAuth, segurança/Sentinel, Notebooks/Git, Workflows/Office/Studios, voz, controle remoto e System.
6. **Fase 6 — runtime Rust-only:** Rust como inicialização padrão; remover Node e `server.mjs` do runtime/instalador; manter Node somente em build-time, se necessário.
7. **Fase 7 — homologação:** builds, testes e validação Windows/Linux, somente mediante autorização expressa do usuário.

### Limites e autorização

- Esta Fase 0 foi encerrada por inspeção estática do código e documentação na branch isolada.
- Não foram executados builds, testes, `cargo fmt`, `cargo clippy`, probes de provedores, inicialização desktop, comandos remotos, migrações em bancos reais ou testes de instalação.
- Nenhuma alteração funcional foi realizada durante o fechamento.
- A próxima etapa autorizada pelo plano é a Fase 1, começando pela reconciliação dos writers e pela fundação de autenticação/persistência.


## Fase 1 — Fundação segura: autenticação, sessão, cofre e persistência (30/12/2026)

### Implementação concluída nesta etapa

**Autenticação e sessão**
- O gerenciador de autenticação continua request-scoped no Axum, hidratado do SQLite sob o lease `auth`; não depende de Maps persistentes em memória do processo.
- A criação de sessão agora persiste conta e sessão na mesma transação. Se a gravação falhar, a rota não devolve token nem cookies de sessão.
- Logout só limpa a sessão em memória/devolve cookies após a exclusão durável; falha SQLite é propagada.
- Troca de senha e revogação das demais sessões passaram a ocorrer na mesma transação.
- Redefinição administrativa de senha e revogação de sessões também são transacionais.
- Desativar uma conta persiste o estado e revoga suas sessões na mesma transação.
- Hidratação e persistência de contas deixaram de ignorar erros de escrita; o fluxo falha fechado em vez de responder sucesso com estado apenas em memória.
- Hash de senha permanece compatível com Node: scrypt N=16384, r=8, p=1, saída de 64 bytes e salt aleatório de 16 bytes.
- Sessões continuam com TTL de 24 horas, cookie de sessão HttpOnly e cookie CSRF separado; operações de escrita passam pelos guards de sessão, CSRF/Origin e troca de senha.

**Primeiro uso e segurança local**
- O primeiro uso local permanece no caminho loopback `POST /auth/local`, utilizado pelo frontend oficial.
- O token de bootstrap gerado automaticamente foi desabilitado no gerenciador request-scoped, pois era efêmero por requisição e não existia canal seguro de entrega. `POST /auth/bootstrap/exchange` aceita apenas `calmon_BOOTSTRAP_TOKEN` configurado explicitamente.
- PIN/senha local permanece armazenado como salt + hash scrypt; nenhum PIN é gravado em claro. Snapshot ausente significa primeiro uso; snapshot corrompido, schema inesperado ou tabela ausente agora bloqueiam status e auto-login com 503, em vez de liberar o acesso.
- O desbloqueio local agora persiste contador de falhas e bloqueio no snapshot SQLite: cinco falhas geram bloqueio de 15 minutos, mantido após reiniciar o processo. A janela de rate limit em memória permanece como camada adicional.
- Configurar, trocar ou desativar a segurança local zera o bloqueio persistido; desbloqueio bem-sucedido também o limpa.

**Cofre e segredos de runtime**
- O runtime Tauri mantém `JWT_SECRET` e `KEYVAULT_MASTER_KEY` no cofre nativo do sistema: Windows Credential Manager e Linux Secret Service (`secret-tool`).
- A migração do arquivo legado `runtime-secrets.json` só remove o arquivo após gravação e verificação do valor no cofre; divergência ou falha preserva os dados e interrompe o startup.
- A derivação de chave do Vault e a cifra AES-GCM permanecem no backend Rust; listagens expõem metadados mascarados, não o segredo cifrado.
- O Python Worker agora inicia com ambiente limpo e recebe somente uma allowlist de variáveis operacionais, `PYTHON_WORKER_DATA_DIR` e `INTERNAL_WORKER_TOKEN`. Não herda `JWT_SECRET`, `KEYVAULT_MASTER_KEY` nem variáveis de API keys do processo Axum.

**Writers e SQLite**
- Os 21 nomes configurados pelo launcher foram comparados com `KNOWN_WRITE_DOMAINS` e com a montagem em `AppState::from_env`; todos possuem correspondência estática.
- Os 21 writers compartilham um único `WriterCoordinator` por diretório de dados. A revisão também encontrou e corrigiu uma duplicação: `default_gateway` criava outro coordenador separado dos writers de rota; `AppState::new_with_coordinator` agora injeta o mesmo `Arc` no gateway e nas rotas. Isso serializa escritas de agents/studios/workflows entre Control Plane e handlers HTTP. Conexão gravável é aberta somente após adquirir lease e encerrada antes da liberação.
- O caminho `DomainWriter::with_lease_domain` deixou de ignorar falhas de liberação do lease; a falha agora é propagada como erro de escrita.
- Bootstrap SQLite permanece antes do Axum: banco principal com migrações de produto até v13, workspaces `state.db` em schema v1, Python `brain_rag.db` em schema v3 e ChromaDB sob gestão da biblioteca.
- Backup verificado, fingerprint, checks de integridade, transações e proteção contra schema futuro permanecem como pré-condições. Nenhuma migração foi executada em banco real nesta etapa.

### Limites que permanecem explícitos

1. **Homologação não executada:** não foram executados `cargo check`, `cargo test`, testes Python/TypeScript, builds, `cargo fmt` ou Clippy. Foram adicionados testes de rollback transacional, lockout persistente de PIN e password-login, snapshot local corrompido e filtragem do ambiente do Worker; a validação de execução continua pendente de autorização.
2. **Biometria legada:** o caminho `biometric/face` ainda compara identificador e challenge, sem validação criptográfica WebAuthn completa. O frontend oficial atual oferece PIN/senha, não biometria. Não considerar esse caminho uma autenticação biométrica segura; permanece identificado como legado/bloqueado para uso de produção.
3. **Rate limiting:** a janela por IP continua em memória como camada adicional; password-login por conta e desbloqueio PIN/senha local agora persistem lockout após cinco falhas por 15 minutos. Tokens de admin/bootstrap continuam protegidos pelo rate limit por IP e pela alta entropia dos segredos configurados.
4. **Cofre Linux:** depende de Secret Service disponível e desbloqueado; se indisponível, o runtime falha fechado em vez de gravar segredos em arquivo simples.
5. **Writers de outros domínios:** a configuração e o encadeamento foram reconciliados, mas cada domínio ainda depende de sua própria revisão funcional e homologação nas fases correspondentes. A habilitação não significa que todas as telas/ações já tenham paridade.

### Critério de saída da Fase 1

- [x] Reconciliação estática dos 21 writers e da divergência documental.
- [x] Erros de persistência de autenticação não são mais ignorados nos fluxos críticos.
- [x] Sessão/conta e alterações de credenciais/revogação usam transações.
- [x] Bloqueio de PIN/senha local e de password-login por conta persiste no SQLite.
- [x] Snapshot local de segurança corrompido falha fechado e não libera auto-login.
- [x] Bootstrap efêmero request-scoped foi removido; primeiro uso local e token de ambiente têm caminhos explícitos.
- [x] Segredos de runtime usam armazenamento nativo do sistema e não são herdados pelo Worker Python.
- [x] Liberação do lease falha fechada.
- [ ] Execução de testes/build e homologação Windows/Linux — reservada para etapa autorizada de validação.

**Status:** IMPLEMENTAÇÃO DA FASE 1 CONCLUÍDA POR REVISÃO ESTÁTICA. A homologação de execução permanece pendente; isso não será apresentado como teste aprovado.

**Estado atual:** Fase 2 em execução; a integração principal foi unificada e a ponte Express do Live removida. A paridade integral permanece bloqueada pelos itens registrados na atualização da Fase 2 abaixo.


**Atualização de implementação (31/12/2026):** `default_gateway` agora conecta `SqliteControlPlaneAuditSink` quando `security` está habilitado em `CALMON_RUST_WRITES`. Cada evento usa `DomainWriter` do domínio `security` (lease + conexão gravável curta) e `SecurityRepository::append_audit_log`. A falha de persistência é registrada em `tracing::error`, mas o trait `AuditSink` ainda não propaga o erro ao gateway; portanto, esta etapa melhora durabilidade sem garantir fail-closed. Aprovações continuam em memória e não são recuperadas no startup. Sem build/test/homologação.

## Fase 2 — Maestro, Assistant, IA Studio e Live (30/12/2026)

### Alterações implementadas nesta etapa

1. **Pipeline único:** IA Studio e Live usam o núcleo Rust de comando. O caminho HTTP/SSE usa `generate_assistant_reply`, com contexto, política de privacidade, seleção de modelo, política de ferramentas, timeout e eventos do loop.
2. **Despacho determinístico compartilhado:** `dispatch_local_maestro_intent` é executado antes da inferência. Os executores locais existentes abrangem cálculo/conversão, timer, lembretes/listas, volume, abertura de aplicativos por allowlist e controles básicos de mídia.
3. **Remoção da ponte Express no Live:** `live_assistant_reply` deixou de fazer POST para `/api/v1/assistant/intent` no upstream Express. Agora chama `run_assistant_command` diretamente, usando o mesmo pipeline do IA Studio.
4. **Contexto multiagente:** o turno mantém catálogo, agente de sessão, memórias, context sets, projetos, skills, rotas e consultas de especialistas secundários.
5. **Fronteira de execução:** ferramentas seguem exclusivamente pelo ToolGateway e pela política de ferramentas do agente. O tool-calling do provedor agora respeita `ASSISTANT_EXTERNAL_TOOLS` em modo fail-closed: ausente/desligada, o modelo não recebe ferramentas; ligada somente por valor explícito `1`, `true`, `yes` ou `on`. O modelo não deve declarar uma ação concluída sem retorno de execução.
6. **Contrato Live:** a desambiguação presente na decisão Maestro agora é encaminhada no envelope do Live. O documento do transporte foi atualizado para refletir o pipeline nativo.

### Matriz de execução de intents

| Grupo | Tratamento atual | Estado |
|---|---|---|
| Cálculo/conversão | Executor determinístico local | PARIDADE local suportada |
| Timer/pomodoro | Writer assistant + notificação persistida | PARCIAL — schema e operação dependem de homologação |
| Lembretes/listas | Writer assistant e registro vinculado ao usuário | PARCIAL — schema e operação dependem de homologação |
| Volume, abertura de apps e mídia básica | Evento realtime estruturado; alvos limitados por allowlist | PARCIAL — confirmação de execução do host ainda não fecha o ciclo |
| Conversa e especialistas | Pipeline LLM + gateway/skills autorizadas | PARCIAL — depende das capacidades disponíveis |
| Economia, ciência, notícias, clima, saúde, IoT, geração de mídia, automações, workspace e TI | Só executáveis quando existe capability/handler nativo elegível; sem handler não há execução livre | BLOQUEADO/PARCIAL por integração, credencial ou handler ausente |

### Pendências que impedem declarar paridade integral

1. **Persistência do Control Plane:** approvals, undo e parte da auditoria do ToolGateway continuam em memória. O `AuditSink` existe, mas o runtime padrão não o conecta a uma escrita SQLite sob lease. Estado pendente e ledger de undo não são recuperáveis após reinício. É necessário integrar esses stores ao domínio de persistência e definir recuperação segura antes de habilitar ações críticas.
2. **Modo air-gapped:** o fluxo agora aceita somente runtime cujo identificador seja um modelo local Ollama (tag com `:` e sem `/`), bloqueia runtime externo e desabilita tool-calling nesse modo. Se não houver runtime local resolvido, retorna erro explícito; não há fallback para nuvem. A seleção automática de modelo local e a homologação ainda precisam ser comprovadas.
3. **Envelope Live:** desambiguação é propagada; `control`, `pendingApproval` e `card` ainda não fazem parte do resultado comum do Assistant.
4. **Conectores de domínio:** serviços externos e capacidades que ainda dependem do Express não estão migrados. Permanecem indisponíveis no runtime nativo até haver cliente Rust/Python Worker, credenciais, timeout, autorização, erros e contrato frontend.
5. **Confirmação desktop:** volume, abertura de apps e mídia são encaminhados por realtime; a resposta atual confirma o encaminhamento, não a execução efetiva pelo host. Falta correlacionar ACK/erro do host ao comando.

### Critérios de saída da Fase 2

- [x] IA Studio e Live compartilham o mesmo executor Rust.
- [x] Ponte HTTP do Live para Express removida.
- [x] Despacho determinístico local acontece antes do LLM para os intents suportados.
- [x] Contexto multiagente e política de ferramentas permanecem no pipeline unificado.
- [x] Desambiguação Maestro é propagada no Live.
- [ ] Aprovações, undo e auditoria persistidos e recuperáveis.
- [x] Guard de privacidade permite somente runtime local reconhecido no modo air-gapped e desabilita ferramentas; sem runtime local, falha fechado.
- [ ] Seleção automática do melhor modelo local e homologação Windows/Linux do modo air-gapped.
- [ ] Envelope estruturado Live completo (control, pendingApproval, card e confirmação de ação).
- [ ] Matriz de conectores e handlers nativos fechada para todas as intents existentes.
- [ ] ACK/erro de ações desktop correlacionado ao comando.
- [ ] Builds, testes e homologação — reservados para a fase de validação autorizada.

**Status:** IMPLEMENTAÇÃO PRINCIPAL INTEGRADA; FASE 2 AINDA NÃO FECHADA COMO PARIDADE INTEGRAL. Os itens pendentes estão explicitamente bloqueados e não devem ser tratados como funcionalidades concluídas. Nenhum build, teste, `cargo fmt`, Clippy, migração ou acesso a banco real foi executado.

**Próxima ação dentro da Fase 2:** integrar persistência segura do Control Plane (aprovações/auditoria e recuperação de undo) sem bypass do WriterCoordinator; em seguida fechar seleção local air-gapped, envelope Live e ACK desktop. A Fase 3 só começa após esses bloqueios da Fase 2 serem resolvidos ou formalmente reclassificados com autorização.


---

## Atualização de execução — Fases 3, 4 e 6 (31/12/2026)

Esta atualização substitui qualquer indicação anterior de que a Fase 3 seria a única frente em execução. Foi feita nova leitura estática dos handlers, supervisor Python, contratos do Worker e configuração Tauri na branch atual. Não foram executados builds, testes, formatação, Clippy, migrações ou acesso a bancos reais.

### Fase 3 — estado após revisão complementar

**Estado: PARCIAL — não encerrada.**

Itens confirmados por leitura estática:
- `GET /workspace/projects/:id/file` já tem fallback standalone: quando os headers internos não chegam, lê o catálogo de projetos do snapshot SQLite e resolve o arquivo pelo caminho do projeto; mantém a preferência pelo snapshot IDE quando o header existe.
- `GET /workspace/projects/:id/export-zip` já usa snapshots SQLite para recuperar arquivos/projetos no caminho standalone.
- As projeções `agents_list`, versões, rotas e memórias têm mecanismos de leitura SQLite; rotas e memórias de agentes usam filtro de proprietário.
- Exportação de pacote de agente lê core, referências e catálogo do SQLite; importação/restauração e referências usam repositórios de storage e validações próprias.
- Notebooks já possuem rotas Rust com leitura SQLite, sessão e filtro por owner; as escritas são expostas apenas quando o writer/lease de notebooks está configurado.
- O caminho físico do projeto e os arquivos IDE têm verificações de caminho no domínio Workspace; a existência desses guards precisa continuar sendo coberta por testes Windows/Linux.

Pendências que impedem fechar:
1. A revisão não comprovou isolamento de proprietário em todo o ciclo Workspace (listagem, file, export, preview, restore e operações IDE). O projeto é single-user local-first, mas a sessão ainda deve ser a autoridade e não se deve confiar em IDs/path vindos do cliente.
2. A identidade de documento no catálogo Knowledge ainda pode colidir por nome entre upload, index-text e pastas diferentes. O RAG Python usa a chave composta workspace_slug + source_ref, mas o catálogo SQLite precisa de identidade de origem consistente e migração não destrutiva.
3. SQLite Knowledge e índices Python/Chroma ainda não têm protocolo transacional de reconciliação. Ingestão grava SQLite antes de atualizar Chroma; se Chroma falhar, uma consulta pode preferir a coleção antiga. Exclusão também precisa de reconciliação de falhas parciais. Não apagar o registro SQLite quando o Worker estiver indisponível.
4. Ainda não foi comprovada a restauração integral de blueprints/pacotes e rollback de todas as referências físicas, nem a auditoria transacional das operações.
5. O ciclo completo Workspace/Knowledge/Agents (criar → alterar → indexar → exportar → restaurar → reiniciar) continua sem evidência de integração executada.

**Decisão:** os itens estruturais já presentes foram reclassificados como implementados estaticamente; os critérios de isolamento, identidade composta, reconciliação e recuperação permanecem abertos. Não marcar Fase 3 como concluída.

### Fase 4 — Python Worker

**Estado: PARCIAL — integração estrutural presente, ciclo operacional não homologado.**

Confirmado:
- FastAPI expõe health e endpoints de RAG, sincronização OpenClaw, embeddings, voz e artefatos.
- Endpoints internos protegidos usam comparação constante de token e falham fechado se o token não estiver configurado.
- O supervisor Rust resolve o Worker completo antes do sidecar legado, inicia o processo com ambiente limpo/allowlist, mantém estado, observa saída, aplica backoff e encerra o processo.
- A configuração Tauri inclui recursos Python e o backend Rust define `CALMON_PYTHON_WORKER_ROOT` e diretório de dados.
- A sincronização OpenClaw usa caminho relativo canônico e recusa symlinks.
- STT e TTS são capacidades opcionais: Faster-Whisper depende de pacote/modelo local; Kokoro/Piper dependem de pacotes, binários e arquivos de modelo. A resposta de capabilities informa disponibilidade sem garantir execução.

Pendências técnicas:
1. O supervisor marca o filho como `Running` logo após spawn; não aguarda um health/readiness bem-sucedido do processo recém-iniciado antes de anunciar estado pronto. O probe inicial só detecta um Worker externo já existente. Implementar handshake pós-spawn, timeout e transição explícita para `Unavailable/Degraded` antes de considerar a capacidade disponível.
2. A monitorização contínua observa encerramento do processo, mas não comprova falha de aplicação com processo ainda vivo; adicionar probe periódico e recuperação controlada sem criar múltiplos Workers.
3. A geração/partilha do token deve ser consistente entre Rust e Python em instalação limpa, permissões restritas no Windows/Linux e falha de escrita. O fallback Python atual pode gerar token efêmero se não conseguir persistir, causando divergência com o cliente Rust; isso deve falhar fechado ou usar um contrato de provisionamento único.
4. O health atual é informativo, mas `kind=full` não deve ser interpretado como prova de que embeddings/STT/TTS/artefatos estão disponíveis. O estado por capacidade precisa ser consumido pelo diagnóstico e pelo frontend sem afirmar disponibilidade falsa.
5. Confirmar timeout, limite de payload, cancelamento e limpeza de arquivos temporários para todos os endpoints pesados; transcrição deve rejeitar áudio fora dos formatos suportados com erro previsível.
6. Confirmar que os recursos de modelos e dependências Python são empacotados de forma reproduzível em Windows/Linux, com perfil core e perfil opcional, sem downloads silenciosos no primeiro uso.
7. Adicionar/fechar testes de contrato Rust↔Python, startup lento, worker morto, health degradado, token ausente/divergente, modelo ausente/offline e shutdown. Os testes existentes não foram executados.

**Decisão:** não declarar Fase 4 concluída. A integração existe, mas readiness pós-spawn, health contínuo, token provisioning e empacotamento dos recursos de IA são bloqueios reais.

### Fase 6 — Runtime Rust-only e empacotamento

**Estado: BLOQUEADA PARA ATIVAÇÃO COMO PADRÃO; preparação parcial.**

Confirmado:
- Tauri já possui caminho de inicialização direta do binário `calmon-api`, sem resolver Node ou `server.mjs`.
- O caminho nativo prepara diretório de dados, segredos no cofre do SO, log, porta loopback, recursos de blueprints e Worker Python, e aguarda readiness do backend Axum.
- O pacote atual ainda declara `calmon-node` e `resources/server.mjs` em `tauri.conf.json`.
- A inicialização Rust nativa continua opt-in por `CALMON_NATIVE_RUST_RUNTIME=1`; o caminho padrão de produção ainda resolve e inicia Node/Express.
- O build do frontend oficial usa Vite/TypeScript e pode continuar usando Node apenas em build-time; isso não implica Node no runtime instalado.

Bloqueios para retirar Node com segurança:
1. O launcher nativo atualmente ativa automaticamente 21 domínios de escrita e `CALMON_SQLITE_AUTO_MIGRATE=1`. Não alterar esse comportamento nem torná-lo default sem executar os testes de migração, leases, rollback, schema e persistência em fixtures temporárias.
2. A Fase 2 continua aberta (Control Plane durável, ACK desktop e conectores); a Fase 3 continua aberta (reconciliação Knowledge/RAG e ciclo Workspace/Agents); a Fase 4 continua aberta (Worker readiness/token/recursos); a Fase 5 ainda não foi homologada. Portanto, não existe evidência suficiente para remover o fallback Node de produção e declarar paridade.
3. O bundle precisa garantir que o binário Axum e o Worker Python sejam resolvidos em Windows/Linux, que o Python incluído tenha dependências necessárias, que o shutdown encerre os dois processos e que não haja dependência de Node instalado no sistema.
4. Atualizador assinado ainda está sem chave pública configurada e não pode ser tratado como pronto para distribuição automática.

**Decisão:** não remover `calmon-node` nem `server.mjs` nesta rodada. Fazer isso agora deixaria o caminho padrão sem backend completo comprovado ou forçaria a ativação de escritores/migrações sem homologação. O caminho Rust nativo permanece disponível para validação controlada, mas não está aprovado como runtime de distribuição.

### Próxima sequência objetiva
1. Implementar readiness pós-spawn e probe contínuo do Python Worker; corrigir provisionamento do token.
2. Implementar reconciliação durável SQLite↔RAG e identidade composta de documentos sem apagar dados legados.
3. Fechar autorização por sessão/owner no ciclo Workspace e pacotes de agentes.
4. Fechar Fase 2 e executar a matriz de paridade da Fase 5 antes de alterar o runtime padrão.
5. Validar Tauri + Axum + Python em fixtures e Windows/Linux; só então remover Node/server.mjs do bundle final.

### Implementação complementar da Fase 4 — token interno (31/12/2026)

- `services/python-worker/app/config.py`: removido o fallback para token efêmero quando a leitura ou gravação do arquivo falha. O Worker agora falha no startup se não puder ler, provisionar e reler o token persistente; symlink no arquivo de token também é recusado.
- O token recém-criado é relido e comparado antes de ser aceito. No Windows, não se exige `chmod(0o600)`; no POSIX, falha ao restringir permissões interrompe o provisionamento.
- Foram adicionados testes para falha de leitura e gravação do token; não executados.
- Isso elimina uma divergência concreta entre Worker e cliente Rust em instalação sem variável de ambiente. Não fecha o contrato completo: provisionamento concorrente, ACL Windows, supervisor readiness pós-spawn e health periódico ainda precisam de validação/ajustes.


## Revisão estática consolidada — escopo sem homologação (31/12/2026)

Esta revisão separa implementação de homologação. Não foram executados testes, builds, typecheck, lint, `cargo fmt`, Clippy, migrações ou acesso a bancos reais.

### Fase 3 — Brain, Knowledge, agentes e Workspace

**Estado: PARCIAL — não encerrar nesta revisão.**

Confirmado no código:
- As leituras principais de Knowledge e Brain usam SQLite read-only.
- As rotas RAG recebem sessão e derivam namespace por usuário; o legado `admin` continua no namespace `default`.
- Workspace possui fallback SQLite para memória, histórico, IDE e preview; export ZIP lê snapshots SQLite.
- Projeções de versões, rotas e memórias de agentes têm fallback SQLite.
- Escritas de Knowledge/Workspace/Agents continuam condicionadas aos writers correspondentes.

Bloqueios técnicos encontrados na revisão:
- `project_file` ainda aceita o snapshot `ideFiles` vindo por header e usa o filesystem como fallback; é necessário consolidar a origem standalone do arquivo e aplicar a mesma regra de owner/projeto nos dois caminhos.
- `export_zip` lê o namespace global de `IDE_FILES` e monta o ZIP sem demonstrar filtro por projeto/owner em cada arquivo. Antes de declarar paridade, a exportação deve selecionar apenas os artefatos do projeto solicitado e recusar entradas sem associação inequívoca.
- A ingestão RAG é chamada depois do commit SQLite, mas não existe ainda uma fila/outbox durável que reconcilie falhas e reenvie documentos pendentes. Não declarar sincronização RAG como confiável só porque o endpoint existe.
- A identidade de Knowledge continua sujeita a colisão por nome em operações de indexação; origem e nome precisam formar uma identidade estável, com migração não destrutiva dos registros legados.
- A federação de assistentes ainda depende de estado em memória/header do Express e suas mutações estão adiadas. Não é paridade standalone.
- O ciclo de pacotes/blueprints e referências de agentes ainda precisa de auditoria completa de owner, versão, caminho físico, rollback e auditoria antes de promover o domínio a PARIDADE.

Trabalho de implementação restante (não é teste): corrigir o escopo do export e da leitura de arquivo; introduzir identidade composta/origem de documentos sem apagar legados; criar reconciliação durável SQLite→RAG; migrar ou bloquear explicitamente as capacidades de federação que dependem do Express; fechar o ciclo de integridade/rollback dos pacotes e referências.

### Fase 4 — Python Worker

**Estado: PARCIAL — token endurecido; ciclo de vida ainda incompleto.**

Confirmado:
- O Worker usa ambiente allowlisted no launcher Rust.
- O token Python não deve mais degradar para valor efêmero: falhas de leitura/gravação e symlink interrompem o startup; o arquivo gravado é relido e comparado.
- FastAPI e contratos especializados para RAG/voz/artefatos existem.

Bloqueios técnicos:
- `PythonSupervisor::spawn_once` marca o processo como `Running` imediatamente após `spawn`, sem aguardar resposta saudável de `GET /health`.
- O monitor observa saída do processo, mas não faz health check periódico quando o processo continua vivo e a aplicação deixa de responder.
- A criação concorrente do arquivo de token precisa de provisionamento atômico (criação exclusiva/lock) para evitar duas instâncias gerarem valores diferentes no primeiro arranque.
- O provisionamento Python usa `Path.is_symlink` e escrita direta; ACLs do Windows e permissões POSIX precisam de tratamento explícito no provisionamento, sem expor o segredo.
- Modelos de embeddings, STT/TTS e binários auxiliares não estão todos garantidos pelo bundle; a aplicação deve informar capacidade indisponível sem tentar downloads silenciosos.

Trabalho de implementação restante (não é teste): handshake de readiness pós-spawn; health periódico com recuperação sem processos duplicados; provisionamento atômico e permissões do token; resolução dos recursos empacotados em Windows/Linux; diagnóstico granular por capacidade.

### Fase 5 — Paridade dos módulos restantes

**Estado: NÃO CONCLUÍDA — inventário ainda precisa ser reconciliado endpoint por endpoint.**

A seção genérica da fase não é evidência de paridade. A revisão não encontrou base suficiente para declarar concluídos todos os módulos chat, modelos/cofre, integrações, notebooks, workflows, studios/extensões/apresentações, voice/media, remote-control e system/diagnostics. Cada rota deve ser confrontada com o contrato de `frontend-server`, middleware, writer/lease, persistência, erro e dependência externa. Rotas ainda atendidas por proxy/Express devem ser classificadas como PARCIAL ou BLOQUEADO, nunca omitidas.

Trabalho de implementação restante (não é teste): produzir matriz método+caminho por módulo; eliminar chamadas diretas frontend→Express/Worker; portar handlers e persistência faltantes para Axum; fechar contratos e erros; documentar dependências opcionais e diferenças Windows/Linux. Não alterar `frontend-antigo`.

### Fase 6 — Runtime Rust-only e empacotamento

**Estado: BLOQUEADA PARA DISTRIBUIÇÃO RUST-ONLY.**

Confirmado:
- Tauri tem caminho de inicialização para Axum nativo.
- `tauri.conf.json` ainda declara `binaries/calmon-node` e `binaries/calmon-api`, e ainda empacota `resources/server.mjs`.
- O build do frontend continua usando Node/npm em build-time, o que é permitido; o bloqueio é o Node como runtime/sidecar do aplicativo distribuído.
- O caminho Axum nativo ativa writers e migração SQLite automática. Não mudar o padrão de inicialização nem remover o Node do pacote antes de fechar os bloqueios de persistência e compatibilidade das fases anteriores.

Trabalho de implementação restante (não é teste): tornar Axum o único backend de produção; remover o sidecar Node/Express e o recurso `server.mjs`; ajustar resolução de recursos e diretórios no Tauri; garantir Python Worker empacotado/resolvido; revisar shutdown, logs, atualização e diagnóstico; manter Node apenas em build-time se necessário.

### Regra de encerramento

As fases 3–6 não serão marcadas como concluídas nesta revisão porque os bloqueios acima exigem implementação, não apenas homologação. Depois que forem corrigidos, a única etapa restante deverá ser a Fase 7 de testes/homologação, além de qualquer defeito revelado por ela. Não converter pendências de implementação em “pendências de teste” para aparentar conclusão.


 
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

### Fase 5 — auditoria concreta de contratos (31/12/2026)

A auditoria endpoint a endpoint começou usando exclusivamente frontend-server/src/lib como contrato oficial e os routers Axum efetivamente registrados. A matriz completa foi anexada a docs/architecture/RUST_PARITY_INVENTORY.md.

**Resultado inicial: Fase 5 permanece PARCIAL/NÃO CONCLUÍDA.** Foram confirmados contratos sem rota nativa:
- Ontology: GET /ontology/status e POST /ontology/extract; adapter nativo agora registrado, com dependência do sidecar loopback e homologação pendente.
- Personal channels: GET /assistant/channels, PUT|DELETE /assistant/channels/:channel e POST /assistant/channels/:channel/test; o router Rust correspondente não registra rotas e seus handlers atuais são stubs não conectados.
- Hugging Face: GET search e POST install estão registrados; a busca usa API pública GGUF e a instalação transmite SSE real do Ollama `/api/pull`, restrita a admin/developer. Ainda não homologados.
- Media: frontend usa galeria, geração de imagem/vídeo, download binário e exclusão; Axum só registra listagem de planilhas e leitura do estado de job de vídeo.

**Outros módulos não podem ser marcados como paridade integral:** integrations, workflows/office, models/hardware, system diagnostics e partes de media continuam dependentes de headers internos/estado Express; notebooks mantém operações de fetch/extração no proxy; diversas escritas dependem de writers/leases habilitados; voice e remote-control dependem de Worker/realtime.

**Próxima implementação:** começar pelas dependências Express que já têm fonte SQLite/repositório, e depois portar rotas ausentes com contratos e armazenamento seguros. Não foram alterados contratos do frontend nem removidos endpoints. Não foram executados builds, testes, typecheck, lint, fmt ou Clippy.


### Fase 5A — primeira dependência Express removida (31/12/2026)

- GET /workflows deixou de depender de X-Calmon-Workflows e X-Calmon-Workflow-Runs; lê os snapshots saved_workflows e workflow_runs diretamente do SQLite através de WorkflowsRepository read-only.
- Preservados o formato de resposta, os templates estáticos e a regra de limit (default 20, clamp 1–60).
- Testes de contrato ajustados para popular SQLite e consultar sem headers internos; não foram executados.
- GET /office/state continua parcial porque os status/agendamento da mesa e sessões recentes são estado em memória do Express sem projeção persistida comprovada. A próxima implementação deve criar persistência transacional desses dados, não copiar headers nem criar defaults que apaguem estado.


### Fase 5A — segundo lote: system/security flags (31/12/2026)

- GET /system/onboarding e GET /system/resources passaram a usar o namespace security_flags no SQLite quando os headers internos legados não são enviados; headers válidos continuam aceitos no proxy para preservar compatibilidade.
- POST /system/onboarding/complete e POST /system/kill-switch também resolvem o estado inicial do SQLite quando não recebem o header completo, evitando exigir o processo Express para ler as flags antes da escrita.
- As mutações continuam sob security_writer/lease e persistência transacional. Testes para fallback, defaults e headers inválidos foram atualizados/adicionados, mas não executados.
- Permanecem pendentes: server-logs/clear, diagnostics-bundle e outros campos de system que ainda só existem em memória; não foram substituídos por valores inventados.


### Fechamento documental da auditoria — Fase 5 (31/12/2026)

**Decisão de escopo:** o usuário determinou que não sejam implementadas funcionalidades novas por enquanto. Esta rodada conclui a consolidação da auditoria estática e da documentação da Fase 5, não a paridade funcional.

- A matriz foi revalidada contra os contratos em `frontend-server/src/lib` e os routers Rust atuais.
- Ontology e Personal Channels permanecem **AUSENTES**: os módulos Rust têm routers vazios e handlers stub que não correspondem aos contratos do frontend.
- Hugging Face search/install permanecem **AUSENTES** no Axum; somente curated está registrado.
- Media permanece **AUSENTE/PARCIAL**: o router nativo registra listagem de planilhas e consulta de metadados de job de vídeo via headers internos, não os contratos centrais de galeria, geração, arquivo binário e exclusão.
- Workflows e System tiveram avanços standalone em leituras SQLite, mas Office state, logs e diagnósticos continuam com dependências legadas.
- Integrations, Models/Hardware, Notebooks, Studios/Extensions, Presentations, Voice, Remote Control e Chat permanecem **PARCIAIS** por dependências de estado, writers/leases, Worker, provedores, Tauri ou realtime.
- A classificação detalhada e os contratos críticos estão em `docs/architecture/RUST_PARITY_INVENTORY.md`.

**Estado oficial:** Fase 5 — **AUDITORIA DOCUMENTAL CONSOLIDADA; PARIDADE FUNCIONAL NÃO CONCLUÍDA**. Os lotes 5B–5D continuam pendentes de implementação, e 5E depende de fechar os contratos e comprovar a cobertura. Não marcar Fase 5 como concluída para fins de liberação do runtime.

**Restrições mantidas:** nenhum código/frontend/router/banco/empacotamento foi alterado nesta rodada; nenhum build, teste, typecheck, lint, `cargo fmt`, Clippy ou homologação foi executado. Não remover Node enquanto houver contratos do frontend oficial sem paridade nativa.

### Fase 5B — adapter nativo Ontology Anything (31/12/2026)

**Implementação efetiva na branch `fix/sqlite-quarantine-preserve-original`:**
- `ontology_router.rs` registra os contratos oficiais GET `/api/v1/ontology/status` e POST `/api/v1/ontology/extract`.
- Status faz probe HTTP ao endereço configurado; qualquer resposta HTTP indica disponibilidade de transporte, inclusive 404 na raiz, conforme o contrato observado no E2E.
- Extração encaminha JSON ao endpoint `/v1/ontology/extract`; o frontend não recebe nem escolhe URL de sidecar.
- Proteções: loopback obrigatório, sem userinfo/query/fragment, redirects desativados, timeout total de 30 s, connect timeout de 2 s, body máximo de 12 MiB, arquivo Base64 máximo de 8 MiB decodificados e resposta máxima de 16 MiB.
- Os dois handlers exigem sessão, CSRF e password-change guard. Erros de sidecar/offline/JSON inválido são explícitos.
- Testes unitários de tamanho Base64 e bloqueio de host externo foram adicionados, mas não executados.
- Commits: `8f83ee2d`, `4d0d03cb`, `1595dd12`.

**Estado:** PARCIAL, não homologado. O sidecar Ontology Anything ainda precisa ser incluído/resolvido no pacote Windows/Linux e ter seu ciclo de vida documentado. Não foi substituído por lógica Python inexistente.

**Personal Channels:** permanece AUSENTE/BLOQUEADO para implementação segura. O contrato pede credenciais Google, WhatsApp e Telegram, mascaramento, merge parcial, remoção e teste real. Não foi encontrada tabela/repositório próprio no schema Rust; reutilizar `provider_vault_keys` seria incompatível e arriscaria misturar segredos de provedores de IA com credenciais de mensageria/OAuth. A próxima implementação precisa de schema versionado, cifra autenticada, env fallback definido, auditoria sem segredos e clientes reais de teste por provedor.

**Validação:** nenhum build, teste, typecheck, lint, `cargo fmt` ou Clippy foi executado.
### Fase 5C — busca nativa Hugging Face (31/12/2026)

- `GET /api/v1/models/huggingface/search` agora consulta `https://huggingface.co/api/models` diretamente pelo cliente HTTP Rust.
- O destino é fixo; a busca exige `q`, limita o termo a 200 bytes e resultados de 1 a 30 (default 10), filtra GGUF e ordena por downloads.
- A resposta é normalizada para o contrato `HfModel` do frontend-server, incluindo `model_tag=hf.co/{id}` para o fluxo de instalação do Ollama.
- Timeout de conexão 3 s, timeout total 8 s, redirects desabilitados e resposta máxima de 2 MiB. Não exige token para modelos públicos.
- A rota herda sessão, CSRF e password-change guard do router de modelos.
- Commit: `8725bfe4`.
- **Pendente:** POST `/models/huggingface/install` com SSE e pull real no Ollama; resolver o host Ollama do perfil ativo/ambiente, validar modelo e role, propagar progresso/erro e tratar cancelamento/desconexão.
- Nenhum teste/build/typecheck foi executado. Classificação do domínio permanece PARCIAL.
### Fase 5C — instalação Hugging Face via Ollama (31/12/2026)

- `POST /api/v1/models/huggingface/install` foi registrado no router `models`.
- Exige sessão com papel `admin` ou `developer`; valida `model_tag` como referência Hugging Face (`owner/repository` ou `hf.co/owner/repository`) e limita `display_name`.
- Resolve a URL do Ollama pelo perfil de hardware ativo, usando header de compatibilidade ou snapshot SQLite; não aceita host fornecido no body.
- Chama `POST /api/pull` com `stream=true`, sem redirects, connect timeout de 3 s e timeout total de 1 hora para downloads longos.
- O NDJSON do Ollama é convertido em eventos SSE com mensagem, status e progresso calculado de `completed/total`. Falhas do Ollama são emitidas como `status=error`.
- `frontend-server/src/lib/models.ts` agora lança erro ao receber `status=error` e falha se o servidor não fornecer body de stream; assim o painel não deve marcar uma instalação falha como concluída.
- Foram adicionados testes unitários de normalização da referência HF e do shape de busca; não executados.
- O harness `scripts/contract/axum-models.mjs` foi atualizado para verificar validação 400 sem iniciar downloads nem consumir a API externa; o script não foi executado.
- Commits: `a4ab5b20`, `a090a34e`, `d24f582e`, `b9d48a57`, `4f05694e`, `986dd9a1`.

**Estado:** PARCIAL, sem homologação. Permanecem pendentes validação de downloads longos, desconexão/cancelamento, compatibilidade entre versões Ollama e modelos/quantizações, além de suporte a repositórios privados/restritos.


## Atualização de implementação — Fases 3 e 4 (31/12/2026, revisão após HEAD e código)

Esta seção prevalece sobre apontamentos anteriores que ainda listavam readiness pós-spawn e health periódico como pendências: ambos já estão implementados em `python_supervisor.rs`.

### Fase 3 — Brain, Knowledge, agentes e Workspace

**Estado: PARCIAL — ainda não encerrada.**

- Exportação ZIP já lê os snapshots SQLite e filtra exclusivamente arquivos com `project_id` igual ao projeto solicitado. Arquivos legados sem associação explícita não são inferidos; quando não há arquivos associados, a rota responde `409 project_files_unscoped`. Isso é comportamento fail-closed e preserva o isolamento, mas a migração/recuperação de arquivos legados ainda precisa de uma estratégia não destrutiva.
- `project_file` mantém compatibilidade com o snapshot do proxy e, sem header, resolve o arquivo dentro da raiz do projeto com path guard. O caminho legado por header só retorna arquivo que contenha `project_id` correspondente.
- RAG Python agora valida os IDs retornados pelo ChromaDB contra o catálogo SQLite canônico antes de devolver hits. Vetores obsoletos após falha parcial de ingestão/exclusão deixam de ser apresentados; se não houver hits vetoriais válidos, a consulta recorre ao ranking lexical do SQLite.
- A validação acima reduz inconsistência visível, mas **não substitui uma outbox durável**: ainda falta reconciliar/reprocessar automaticamente operações SQLite↔Chroma após falhas ou reinício.
- A identidade de Knowledge continua dependendo da qualidade do `source_ref` recebido. Upload, texto e pastas precisam compartilhar um identificador de origem estável; registros antigos não podem ser renomeados nem excluídos sem migração/backup.
- Continuam pendentes a auditoria integral de owner/sessão no ciclo de pacotes e referências de agentes, rollback físico e auditoria transacional, além da recuperação de federação de assistentes sem estado Express.

### Fase 4 — Python Worker

**Estado: PARCIAL — ciclo de processo implementado estaticamente; distribuição ainda incompleta e não homologada.**

- O supervisor mantém o filho em `Starting` após spawn e só publica `Running` depois de `GET /health` saudável, com prazo máximo de 20 segundos e polling de 250 ms.
- Se o processo morrer durante readiness, a saída é encaminhada ao fluxo de recuperação; se não responder no prazo, o supervisor mata o processo e aciona o backoff existente.
- Enquanto `Running`, o monitor observa saída a cada 25 ms e executa health probe periódico a cada 5 segundos; falha de health encerra o processo e aciona recuperação/backoff.
- O provisionamento Rust do token usa criação exclusiva, entropia criptográfica, rejeição de symlink e permissões POSIX restritas. O Worker Python não aceita token efêmero quando o provisionamento persistente falha.
- Permanecem pendentes: ACL explícita e verificação de permissões no Windows; garantir que timeout/restart não deixe processo anterior ainda ocupando a porta antes da nova tentativa; health por capacidade (RAG, embeddings, voz e artefatos); dependências/modelos/binários opcionais reproduzíveis no pacote; política de cancelamento/limpeza dos jobs e arquivos temporários; testes de contrato Rust↔Python e validação real Windows/Linux.
- O estado `health` do processo não equivale a disponibilidade de todas as capacidades. A aplicação deve continuar consultando as capabilities específicas antes de habilitar cada recurso.

**Critério de encerramento das duas fases:** implementar os itens restantes que não dependem de homologação; depois executar os testes e validações autorizados. Não declarar as fases operacionalmente concluídas antes disso.


## Continuação da implementação — Fases 3 e 4 (31/12/2026)

### Fase 3 — revisão dos itens de agentes e Workspace

A revisão do código atualiza a classificação de alguns itens antes descritos como pendências:

- Pacotes de agentes e referências já possuem operações SQLite sob transação imediata, escopo por proprietário/papel, validação de caminhos e limites de tamanho/quantidade.
- A importação sincronizada de pacote prepara diretório em staging, preserva arquivos desconhecidos, ativa por rename, grava auditoria na mesma transação e restaura o diretório anterior se o commit SQLite falhar. Há teste de rollback/sincronização no repositório, ainda não executado.
- Portanto, o ciclo de pacote/referências não deve continuar classificado como ausente. Resta validar contratos de rota, recuperação de falha entre commit e finalização do backup, e comportamento real Windows/Linux.
- Export ZIP do Workspace continua fail-closed para registros legados sem `project_id`; não foi implementada migração automática porque a origem desses arquivos não pode ser inferida com segurança.
- RAG continua sem outbox explícita. A filtragem Chroma↔SQLite evita resultados obsoletos, mas não garante reindexação automática de chunks ausentes nem recuperação de vetores após reinício.

### Fase 4 — recuperação de processo

- `handle_exit` agora verifica se o processo ainda está ativo, envia kill e aguarda até `STOP_TIMEOUT` em polling assíncrono antes de liberar a referência do filho e agendar novo spawn.
- Se o processo não encerrar dentro do prazo, o supervisor permanece em `Degraded`, registra erro e bloqueia novo spawn para evitar dois Workers disputando a porta.
- Foi adicionado teste unitário para o caminho de encerramento antes do restart. Não executado.
- ACL explícita do arquivo/diretório de token no Windows continua pendente; no Unix a criação do arquivo aplica modo 0600. Não declarar proteção equivalente no Windows sem ACL explícita ou evidência do diretório de dados privado.
- O health endpoint já expõe diagnósticos de storage, Chroma, embeddings, sidecar de voz, STT e artefatos. Isso é inventário de disponibilidade/configuração, não teste funcional de cada capacidade; a validação real permanece na homologação.

**Estado:** Fase 3 PARCIAL; Fase 4 PARCIAL. A implementação não pode ser considerada encerrada enquanto outbox/reconciliação RAG, migração segura dos arquivos legados e ACL Windows permanecerem pendentes. Não houve execução de testes/builds.


## Corte de escopo por prioridade — Fases 3 e 4 (31/12/2026)

**Decisão do usuário:** implementar somente o que protege dados, evita falhas reais ou é requisito para o desktop Windows/Linux funcionar. Caprichos, otimizações marginais e capacidades opcionais ficam estacionados. Nenhum build ou teste deve ser executado sem autorização explícita.

### Fase 3 — prioridade implementada: consistência durável do RAG

- O schema do banco RAG evoluiu de v1/v2 para v3 com a tabela `openclaw_rag_outbox`.
- Ingestão e exclusão agora gravam a alteração do catálogo SQLite e o evento de sincronização na mesma transação SQL.
- A reconciliação aplica operações idempotentes ao Chroma: limpa os vetores antigos da origem, lê o estado canônico atual do SQLite, reindexa os chunks existentes e só remove o evento da outbox depois da escrita vetorial.
- Falhas mantêm o evento pendente, incrementam tentativas e registram erro limitado; o processamento é limitado a 10 origens por chamada para evitar um lote de reindexação sem limite.
- A migração v1/v2→v3 exige backup SQLite verificado antes de criar a outbox e enfileira as origens já existentes para reconstrução do índice. O catálogo SQLite permanece a fonte canônica e a busca lexical continua como fallback.
- Testes de migração, preservação dos documentos, backfill da outbox e rejeição de schema inconsistente foram adicionados/atualizados, mas **não foram executados**.

**Estacionados, sem bloquear a prioridade atual:** identidade composta de `source_ref` entre origens distintas (risco a reavaliar com evidência de colisão); migração automática de arquivos Workspace legados sem `project_id` (continua fail-closed para não associar/exportar arquivos errados); recuperação da federação de assistentes sem estado Express. Não inferir vínculos nem reescrever dados antigos automaticamente.

### Fase 4 — prioridade implementada: runtime Python empacotável em Windows/Linux

- `scripts/desktop/prepare-sidecar.mjs` agora possui pins de CPython 3.12.16 para Windows x64/ARM64 e Linux x64/ARM64, com tamanho e SHA-256 obtidos dos assets da release oficial `20261215`.
- O executável Python é resolvido por plataforma; o perfil `requirements-core.txt` é instalado no runtime empacotado quando o artefato existe.
- O código do Worker continua sendo copiado para os recursos do instalador; o supervisor Rust já recebe `CALMON_PYTHON_BIN` quando o runtime Python é resolvido pelo launcher nativo.
- Essa alteração remove a limitação de preparação que antes só provisionava Python em Windows x64. **Ainda não comprova** que o pacote inicia ou que as dependências têm wheels/ABI compatíveis em cada plataforma: isso exige build e smoke test autorizados.

**Prioridade ainda aberta:** verificar e, se necessário, restringir a ACL Windows do diretório/arquivo do token do Worker; confirmar o caminho real de recursos e permissões no instalador; validar readiness e shutdown do Worker em Windows e Linux. Não afirmar equivalência de ACL nem funcionamento operacional antes dessa homologação.

**Estacionados:** modelos grandes de embeddings/STT/TTS, perfil Python completo, health checks profundos de cada capacidade opcional e limpeza avançada de artefatos temporários. Só voltam ao escopo se forem requisito de uma funcionalidade central escolhida.

### Critério de encerramento ajustado

- Fase 3 só precisa fechar, nesta rodada de prioridade, consistência SQLite↔Chroma, preservação/isolamento do Workspace e operações centrais de agentes. Pendências legadas sem migração segura ficam documentadas e protegidas por fail-closed.
- Fase 4 precisa fechar runtime empacotado Windows/Linux, token protegido, readiness, recuperação e encerramento. Modelos e capacidades opcionais não bloqueiam o Worker core.
- A implementação estática não equivale a homologação. Testes, builds e validação real Windows/Linux continuam separados e dependem de autorização.

## Atualização de continuidade — Fases 3 e 4 (31/12/2026)

### Fase 4 — proteção do token e resolução Python no frontdoor

- O cliente Rust agora endurece o caminho existente antes de ler o token: rejeita symlinks nos diretórios .calmon-brain/python-worker e no arquivo .worker-token; se a proteção não puder ser aplicada, não lê o segredo.
- Windows: DACL explícita e protegida no diretório e no arquivo, com acesso completo limitado ao proprietário, SYSTEM e Administradores locais. A política do diretório propaga ACL privada para novos filhos. O uso de SetNamedSecurityInfoW e conversão SDDL fica isolado em módulo Windows; qualquer erro falha fechado.
- POSIX: .calmon-brain e python-worker recebem modo 0700; o arquivo recebe 0600. O provisionamento aplica a proteção antes de aceitar o token recém-criado.
- O teste de provisionamento existente agora também verifica os modos 0700 dos diretórios em Unix; o teste não foi executado. Em Windows, o mesmo fluxo passa pela API de ACL e precisa de execução em CI/Windows para comprovação.
- Foi corrigido um bug real no launcher frontdoor: o caminho anterior procurava apenas resources/python/python.exe, o que deixava Linux sem Python empacotado. A resolução agora é compartilhada com o modo Axum standalone, respeita a configuração Python do usuário e encontra python.exe no Windows ou bin/python3 no Linux.
- Os dois caminhos de inicialização Axum (frontdoor e standalone) agora usam a mesma função para construir CALMON_PYTHON_BIN/CALMON_PYTHON_HOME.

**O que ainda bloqueia a conclusão da Fase 4:** execução de build/smoke test em Windows e Linux; comprovação da extração dos quatro assets e instalação de requirements-core.txt; readiness, health periódico, encerramento e restart do Worker em cada SO. ACL está implementada estaticamente, não homologada operacionalmente.

### Escopo atual

- Fase 3: outbox RAG v3 e reconciliação durável permanecem implementadas estaticamente; migração de arquivos Workspace sem project_id e identidade composta de fontes continuam estacionadas por risco de associação incorreta/perda de dados.
- Fase 4: proteção explícita do token e seleção do Python Linux no frontdoor foram implementadas nesta atualização. Modelos opcionais, STT/TTS e health profundo de capacidades não bloqueiam o Worker core.
- Nenhum build, teste, lint, typecheck, cargo fmt ou Clippy foi executado. A homologação continua dependente de autorização expressa.

- Complemento de segurança: o provisionamento agora valida os diretórios existentes antes de criar qualquer subdiretório, evitando seguir um caminho .calmon-brain redirecionado e produzir escrita fora da raiz. Em Windows também rejeita reparse points/junctions por FILE_ATTRIBUTE_REPARSE_POINT, além de symlinks. Foi adicionado teste Unix para garantir que um diretório .calmon-brain symlink não crie python-worker no destino externo; não executado.

### Fase 4 — encerramento do processo Worker sem órfãos (31/12/2026)

- A revisão estática confirmou que o launcher nativo injeta o runtime Python empacotado e a raiz do Worker; o supervisor provisiona o token, inicia o módulo ASGI no diretório de recursos e só marca Running após /health responder.
- requirements-core.txt cobre as importações obrigatórias do Worker. LangGraph, ChromaDB, SentenceTransformers, STT e TTS permanecem opcionais/lazy e não impedem o boot básico; isso não comprova disponibilidade funcional desses extras.
- O encerramento foi reforçado: antes, Tauri matava apenas o processo líder (Node/Axum), podendo deixar descendentes vivos. Agora cada processo gerenciado inicia em grupo próprio no Unix; no Windows é associado a um Job Object com KILL_ON_JOB_CLOSE. O encerramento termina o grupo/Job Object, aguarda o líder e aplica hard-stop aos membros remanescentes.
- Se não for possível associar o processo ao Job Object no Windows, o spawn falha fechado. No Linux, Tauri e o Worker usam parent-death signal com verificação de corrida; os descendentes também herdam o grupo de processos do backend. No Windows, um monitor acompanha a saída do processo líder e termina o Job Object se ele cair inesperadamente.
- **Não homologado:** builds e smoke tests Windows/Linux, incluindo confirmar que o Python Worker desaparece ao fechar o app e após falha do backend, continuam pendentes de autorização.


## Fase 6 — retirada efetiva do Node do runtime desktop (31/12/2026)

**Implementação estática aplicada nesta rodada; homologação ainda pendente.** Por autorização expressa do usuário, o caminho Tauri de produção foi promovido para iniciar exclusivamente o backend Rust/Axum, sem flag opt-in.

- `src-tauri/src/commands/backend.rs`: produção agora resolve e inicia somente `calmon-api`; não resolve `calmon-node`, não procura `server.mjs` e não chama `start_sidecar`.
- `src-tauri/tauri.conf.json`: `externalBin` contém somente `binaries/calmon-api`; o recurso `server.mjs` foi removido. Python e blueprints continuam empacotados.
- `scripts/desktop/prepare-sidecar.mjs`: prepara somente Axum + Python Worker/runtime; não copia Node nem exige bundle Express.
- `scripts/desktop/build-tauri.mjs`: não gera `server.standalone.mjs`; prepara o binário Rust e o Python.
- Desenvolvimento: Tauri continua servindo o frontend Vite; o backend de desenvolvimento é Axum em `127.0.0.1:4310`, iniciado separadamente com `npm run axum:dev` (ou configurado via `CALMON_TAURI_DEV_URL`).
- Node/npm continuam necessários na máquina de desenvolvimento/CI para Vite e scripts; não são empacotados nem necessários na máquina final.

**Limite importante:** esta alteração remove Node do caminho de execução e do bundle Tauri, mas não conclui a paridade funcional das Fases 2–5. Módulos ainda parciais podem não funcionar no runtime Rust-only. Não declarar o produto pronto para produção sem smoke test Windows/Linux, verificação do banco existente, login, chamadas frontend-server, Worker e shutdown. Nenhum build/test foi executado nesta rodada.


## Registro de compilação Windows — correções do lote calmon-api (31/12/2026)

O log `erros-build-desktop.txt` enviado durante a geração desktop apontou erros de integração no crate `calmon-api` (46 diagnósticos do compilador, incluindo ocorrências repetidas) após o `calmon-storage` compilar. Foram aplicadas correções estáticas na branch de trabalho:

- Win32 timezone: constantes `TIME_ZONE_ID_STANDARD` e `TIME_ZONE_ID_DAYLIGHT` definidas com os valores da API Win32, sem imports inexistentes.
- Assistant/Maestro: import do roteador movido para `control_plane::maestro_engine`; `AssistantError` recebeu implementação de `Display`.
- Brain: dependência direta `rusqlite` declarada no `calmon-api`; erros de `WorkspaceRegistryError` convertidos para erro HTTP interno sem chamar método inexistente.
- Agents: erros dos métodos de repositório convertidos para `StorageError` dentro das closures de leitura; normalização CRLF/LF corrigida.
- Chat/Models: chamadas de `resolve_chat_runtime` atualizadas para a assinatura de cinco argumentos; fallback clients restaurados no loop; runtime local envolvido em `Arc`.
- Knowledge/RAG: identificadores usados pelas closures preservados por clones explícitos.
- Python Supervisor: agendamento de restart tornou-se síncrono (não há operação assíncrona dentro dele), evitando a cadeia de futures recursivas não-`Send`.
- Web Search: middleware de sessão agora recebe `AppState` via `from_fn_with_state`.
- Provider probe: validação passou a inspecionar os valores JSON dentro de `is_some_and`, sem devolver referências para temporários.

**Estado:** correções gravadas na branch e verificadas estaticamente por leitura dos arquivos remotos. Não houve nova compilação, testes ou homologação após essas alterações. Os avisos não fatais do log original permanecem para revisão posterior; a próxima evidência necessária é um novo build Windows.
