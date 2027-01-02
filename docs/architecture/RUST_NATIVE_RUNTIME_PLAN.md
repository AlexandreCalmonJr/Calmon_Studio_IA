# Plano de runtime nativo Rust — Calmon Studio 4.0

> **Precedência documental (31/12/2026):** a atualização mais recente intitulada “Corte de escopo/prioridade — Fases 3 e 4” prevalece sobre apontamentos históricos de pendências anteriores. O RAG agora tem outbox v3 implementada estaticamente; o preparador Python agora contém runtimes pinados para Windows/Linux x64/ARM64. Nenhuma dessas alterações foi homologada por execução.


**Estado:** planejamento técnico baseado no código da branch `fix/sqlite-quarantine-preserve-original`.
**Escopo:** desktop Windows/Linux, single-user, local-first.
**Regra:** não remover componentes nem ativar o runtime nativo por padrão até que os critérios de prontidão sejam cumpridos.

## 1. Objetivo arquitetural

O executável desktop Tauri deve iniciar e supervisionar o backend principal Rust (Axum) diretamente. O pacote final não deve precisar de runtime Node nem de um servidor Node/Express em execução.

Python permanece como serviço especializado para IA, RAG, embeddings, inferência e tarefas de ML. Não deve ser usado como substituto do backend HTTP principal.

O frontend continua sendo uma aplicação estática empacotada no Tauri. Node, se ainda necessário no ambiente de desenvolvimento, fica restrito às ferramentas de build e não é requisito de runtime da aplicação instalada.

## 2. Estado encontrado no código

### Inicialização desktop

- `src-tauri/src/commands/backend.rs` reutiliza um endpoint já iniciado em desenvolvimento.
- Em produção, resolve o binário Node e `server.mjs`, prepara segredos e inicia o sidecar.
- `src-tauri/src/runtime/sidecar.rs` inicia primeiro Node/Express e, quando o frontdoor está habilitado, inicia Axum depois.
- A readiness pública é verificada em `/readyz`.
- `src-tauri/src/state.rs` mantém um handle de runtime que atualmente guarda os processos Node e Axum.
- `src-tauri/tauri.conf.json` empacota `calmon-node`, `calmon-api` e `server.mjs`.

### Backend Axum

- `src-rust/crates/calmon-api/src/main.rs` já pode iniciar um listener loopback e montar o roteador Axum.
- O estado é construído por `AppState::from_env()`.
- `ReadOnlyDb::connect_from_env()` abre o SQLite em modo somente leitura.
- Os escritores de domínio são habilitados por configuração e dependem de coordenação/lease.
- `FrontdoorConfig::from_env()` só é criado com upstream interno configurado.
- Quando o frontdoor está ativo, rotas não migradas e algumas respostas 503 são encaminhadas ao upstream. Sem frontdoor, o fallback atual responde 404.
- O worker Python possui supervisor no processo Axum, mas a resolução do runtime e do diretório do worker ainda recebe variáveis e caminhos que hoje são montados no fluxo desktop antigo.

### Consequência

Iniciar somente `calmon-api` hoje não garante paridade funcional. O processo consegue servir rotas Rust já implementadas, mas:
1. não dispõe de fallback para rotas ainda não migradas;
2. não possui um caminho geral de escrita SQLite independente para todos os domínios;
3. ainda há funcionalidades cujo estado/execução depende do processo legado;
4. o empacotamento Tauri ainda exige artefatos Node.

## 3. Topologia de destino

```text
CalmonStudio.exe / CalmonStudio (Tauri)
  ├── WebView + frontend estático
  └── Backend Rust (calmon-api / Axum)
        ├── API local loopback
        ├── autenticação e sessão locais
        ├── serviços e domínios Rust
        ├── SQLite (leitura + escrita coordenada)
        ├── arquivos locais / filesystem
        └── Supervisor Python
              ├── IA / RAG
              ├── embeddings / busca semântica
              └── inferência / ML
```

Não haverá proxy obrigatório para um servidor Node. Rotas ainda não migradas devem ser identificadas explicitamente e não podem falhar silenciosamente.

## 4. Plano de execução

### Etapa B — primeiro desacoplamento do upstream

Implementada na branch de trabalho, ainda sem ativação como padrão:

- `CALMON_AXUM_STANDALONE=1` permite criar `FrontdoorConfig` sem destino upstream.
- O fallback global não encaminha requisições nesse modo: caminho sem handler responde `501` com `code=route_not_implemented` e `runtime=rust`.
- O fallback de método foi separado: um caminho registrado com verbo não suportado responde `405` com `code=method_not_allowed`, sem ser classificado como rota ausente.
- Respostas locais `503` permanecem locais; não são repetidas contra um serviço externo.
- O caminho de WebSocket não tenta abrir túnel externo quando não existe upstream. A implementação nativa só é usada quando habilitada explicitamente; no runtime nativo atual, `/ws` permanece em `501` até a ativação e validação da implementação WS nativa.
- O modo de compatibilidade com upstream permanece disponível para transição e regressão.
- O processo Axum nativo recebe `CALMON_AXUM_STANDALONE=1`; `CALMON_AXUM_FRONTDOOR=0` não desativa o modo standalone, pois a configuração standalone é independente.

Limite atual: `501` identifica rotas não implementadas, mas não representa um inventário completo de rotas ainda ausentes. A matriz de paridade por domínio e método precisa ser reconciliada antes de remover o caminho legado ou ativar standalone por padrão. O runtime também ainda não está liberado para produção: escritores, autenticação/estado e serviços auxiliares precisam passar pelas etapas seguintes.

## Etapa A — Contrato de runtime independente

1. Definir configuração explícita de runtime Rust nativo, separada do modo de compatibilidade.
2. Tornar o estado Tauri capaz de guardar e encerrar um único processo backend, sem pressupor dois processos.
3. Preparar resolução multiplataforma do binário `calmon-api` ao lado do executável Tauri.
4. Garantir que o backend receba diretório de dados, porta loopback, diretório de recursos Python e caminhos de logs por variáveis explícitas.
5. Manter o fluxo atual inalterado até o modo nativo estar pronto.

**Critério de saída:** o Tauri consegue resolver, iniciar, observar readiness e encerrar o backend Rust sem procurar o executável Node nem o bundle `server.mjs`.

### Etapa B — API sem upstream

1. Introduzir um modo Axum sem upstream obrigatório.
2. Fazer o roteador servir localmente todos os domínios já migrados.
3. Responder com erro explícito e observável para rotas ainda não implementadas, sem tentar proxy.
4. Não mascarar 401/403/400 com fallback.
5. Preservar streaming, WebSocket, CORS e contratos de erro.

**Critério de saída:** o backend inicia sem endereço de upstream e nenhuma requisição tenta conectar a um servidor externo local legado.

### Etapa C — Persistência e coordenação

Inventário e implementação da cadeia SQLite registrados em [SQLITE_REAL_SCHEMA_INVENTORY.md](./SQLITE_REAL_SCHEMA_INVENTORY.md).

1. Inventário dos caminhos e schemas: concluído estaticamente.
2. Baseline do banco principal: reconhecimento v1–v13, checksums históricos e baseline múltipla após backup verificado implementados.
3. Runner principal: compatibilidade com ledger TypeScript e reconciliação de `user_version` implementadas; bootstrap com backup e lease global integrado ao startup nativo via `CALMON_SQLITE_AUTO_MIGRATE=1`.
4. Workspaces: migrador v1 com backup verificado e versão por `PRAGMA user_version` integrado ao bootstrap.
5. Python RAG: schema v3 com outbox durável, backup pela SQLite Online Backup API e validação no startup do Worker implementados estaticamente; migração não executada em banco real.
6. Chroma: permanece sob migrações internas da biblioteca; backup exige worker parado.
7. Escritores de domínio: continuam desligados; serão ativados separadamente após paridade funcional.

**Ainda não validado:** compilação/testes Rust e testes Python; nenhuma migração foi executada contra bancos reais nesta sessão. O caminho nativo foi configurado para executar o bootstrap ao iniciar, mas não deve ser considerado liberado até a validação final.

### Etapa D — Paridade funcional

Para cada rota e serviço:
- identificar contrato HTTP e comportamento atual;
- apontar implementação Rust existente ou pendente;
- registrar dependências de filesystem, banco, processo, stream e Python;
- implementar o equivalente;
- definir comportamento de erro e autorização;
- atualizar matriz de cobertura.

**Critério de saída:** todas as funcionalidades desktop exigidas estão atendidas pelo backend Rust ou explicitamente removidas por decisão do produto. Não pode haver fallback oculto.

### Etapa E — Empacotamento e retirada do runtime antigo

1. Remover `calmon-node` e `server.mjs` de `externalBin/resources` apenas quando a matriz de paridade estiver aprovada.
2. Manter Python e seus recursos empacotados de forma independente.
3. Garantir builds Windows e Linux.
4. Confirmar que a instalação limpa funciona sem Node instalado no computador final.
5. Atualizar scripts de build e documentação para separar ferramentas de desenvolvimento dos requisitos de runtime.

**Critério de saída:** pacote desktop executa o frontend, backend Rust e serviços Python sem instalar ou iniciar Node.

## 5. Riscos que bloqueiam a remoção imediata

| Risco | Evidência no código | Tratamento |
|---|---|---|
| Rotas ainda dependentes de upstream | fallback do frontdoor | concluir matriz de paridade |
| SQLite principal somente leitura no runtime Axum | `ReadOnlyDb::connect_from_env()` após bootstrap de migrações | manter writers de domínio desligados até paridade |
| Estado legado injetado no Axum | headers internos e projeções de estado | migrar propriedade do estado |
| Python ainda configurado pelo runtime atual | montagem de paths no sidecar | contrato de paths independente |
| Empacotamento ainda exige Node | `tauri.conf.json` e `prepare-sidecar.mjs` | remover após paridade |
| Compatibilidade dev/prod misturada | `is_dev_mode()` e `initialize_backend()` | separar claramente build tools e runtime |

## 6. Segurança de dados e limites

- Não executar migrações automaticamente em bancos existentes sem inventário, backup verificado e baseline.
- Não alterar nem abrir bancos reais em modo de escrita durante esta fase de arquitetura.
- Não remover dados, tabelas, arquivos ou rotas como atalho para reduzir dependências.
- Não habilitar todos os escritores Rust de uma só vez.
- Não alterar a branch principal nem fazer merge automático.
- Manter o backend preso a loopback e evitar exposição de portas na rede local sem requisito explícito.

## 7. Validação final (adiada)

A execução local dos testes Rust fica para a etapa final, conforme decisão de trabalho. Antes da liberação, executar:
- `cargo fmt --check`;
- `cargo test` por crate e workspace;
- `cargo clippy`;
- testes de inicialização e encerramento Tauri;
- testes de readiness, falha de spawn e encerramento de processo;
- testes de persistência, rollback, concorrência e integridade SQLite;
- smoke tests dos módulos desktop em Windows e Linux;
- verificação do pacote instalado em máquina sem Node.

Até essa etapa, mudanças de código não devem ser descritas como compiladas ou testadas.

## 8. Progresso da implementação

A primeira fatia da Etapa A foi adicionada à branch:

- `CALMON_NATIVE_RUST_RUNTIME=1` seleciona o caminho opt-in no Tauri em builds de produção.
- O Tauri resolve `calmon-api` sem procurar `calmon-node` ou `server.mjs`.
- O Tauri inicia somente o processo Axum, injeta porta loopback, diretórios de dados e recursos Python, e aguarda `/readyz`.
- O processo é guardado pelo mesmo ciclo de vida gerenciado e encerrado quando o desktop fecha.
- O caminho antigo continua sendo o padrão; o modo nativo não foi ativado por default.
- **Nota histórica supersedida em 30/12/2026:** o launcher nativo atual configura os 21 domínios reconhecidos em `CALMON_RUST_WRITES`. A habilitação foi seguida por revisão estática do fluxo de auth e do isolamento do Worker; ainda não representa homologação de todos os domínios.
- O empacotamento ainda inclui Node e `server.mjs`; esta fatia evita iniciá-los, mas ainda não os remove do instalador.

**Não validado:** compilação, testes Rust, inicialização real e resolução do binário em Windows/Linux. Esses itens permanecem na validação final.

### Etapa A.1 — Segredos estáveis e compatibilidade legada

Implementação inicial que introduziu geração CSPRNG, persistência estável e injeção explícita de `JWT_SECRET` e `KEYVAULT_MASTER_KEY` no Axum. O arquivo JSON foi usado como ponte de compatibilidade e não deve mais ser criado em instalações novas.

### Etapa A.2 — Cofre nativo do sistema operacional

Implementada na branch, ainda sem validação de compilação ou execução:

- **Windows:** usa Windows Credential Manager por meio das APIs `CredReadW` e `CredWriteW`, com uma credencial genérica persistente para o usuário.
- **Linux:** usa Secret Service via `secret-tool` (pacote `libsecret-tools` em Debian/Ubuntu e `libsecret` em Fedora/RPM). A sessão DBus e um cofre de senhas desbloqueado são necessários.
- Os dois segredos são serializados juntos em uma única credencial, evitando migração parcial de JWT e chave do cofre.
- Na primeira inicialização após a atualização, o arquivo legado `runtime-secrets.json` é lido e validado, migrado ao cofre nativo, lido novamente para verificar igualdade e removido somente depois da confirmação.
- Em instalações novas, os segredos são gerados com CSPRNG e gravados diretamente no cofre do sistema; não é criado arquivo JSON em texto claro.
- Arquivo legado inválido, link simbólico, conteúdo divergente ou falha do cofre causa erro de inicialização sem sobrescrever, apagar ou regenerar silenciosamente os segredos.
- O acesso ao cofre é executado em `spawn_blocking` para não bloquear workers assíncronos enquanto o usuário desbloqueia o Secret Service.
- Os pacotes Debian e RPM declaram as dependências do comando `secret-tool`. AppImage e distribuições fora desses formatos ainda precisam ter `secret-tool` instalado e um Secret Service configurado.
- Testes unitários agora usam um cofre em memória para cobrir criação/reuso, migração verificada, corrupção preservada e divergência entre cofre e arquivo legado. Não foram executados, conforme a validação Rust adiada.

**Limites restantes:** a integração Linux depende do executável `secret-tool` e do serviço Secret Service da sessão gráfica; não há fallback em arquivo claro se esses recursos estiverem ausentes. O fallback legado de `vault_crypto` para `JWT_SECRET` foi preservado para não tornar ilegíveis cofres antigos que possam ter sido cifrados antes de `KEYVAULT_MASTER_KEY` existir; o Tauri injeta a chave do cofre explicitamente. Remover esse fallback exige inventariar e recriptografar os registros legados. Outros sistemas operacionais além de Windows/Linux ainda não têm backend de segredos implementado. A remoção do arquivo legado não garante apagamento forense de blocos antigos em SSD, snapshots ou backups. A chave do cofre SQLite não é rotacionada.
## 9. Próxima implementação recomendada

A Etapa B já tem o primeiro corte de código na branch: o Axum sobe sem upstream, separa 501 (caminho não implementado) de 405 (verbo não permitido) e não tenta proxy. O próximo trabalho é construir a matriz de paridade por rota e serviço, começando pelos domínios ainda dependentes de estado em memória, autenticação/projeções internas, escrita SQLite, WebSocket e integrações Python. A retirada dos artefatos de runtime antigos e a ativação padrão continuam bloqueadas até essa matriz e os testes finais.


## Atualização — backend Rust-only e portabilidade do schema SQLite (30/12/2026)

O commit `e507e696376562eaef34efbbfc11fc19701d1249` removeu `server.ts` e a árvore `server/` do código ativo e adicionou módulos Rust para os pontos de entrada ainda não implementados. Isso eliminou a antiga implementação Express da árvore atual. No fechamento do P0, o launcher Tauri passou a iniciar exclusivamente o binário Rust/Axum nativo (o caminho legado de sidecar Node, `server.mjs` e o externalBin `calmon-node` foram removidos), com empacotamento Tauri validado para Windows (NSIS/MSI); builds Linux/macOS seguem dependentes desses ambientes.

A cadeia histórica de migrações foi recuperada somente como fonte de compatibilidade do commit pai `a2a423342112d2df6fa2636143ef8e2092f04cca`; nenhum código Node foi restaurado ao runtime. As migrações SQL v1–v5 foram portadas sem alteração para `src-rust/crates/calmon-storage/src/schema_v1_v5.rs`. O checksum das migrações SQL simples foi ajustado para o envelope `calmon-migrations-v1` usado pelo registro histórico.

**Ainda pendente:** portar as operações condicionais v6–v10, o reconhecimento de schema por versão, a baseline por migração, o backup verificável e a integração controlada no startup Rust. Nenhuma migração foi executada e nenhum banco real foi aberto para escrita. O writer `auth` permanece desabilitado.


### Etapa B.1 — WebSocket nativo no modo standalone

O modo Rust standalone não deve depender do frontdoor para possuir o canal WebSocket. Foi corrigido:

- `CALMON_RUST_WS=1` agora habilita o hub nativo independentemente de `CALMON_AXUM_FRONTDOOR`; o launcher Tauri define essa flag automaticamente no modo Rust standalone.
- `build_app` registra `/ws` no modo standalone quando a flag está ligada.
- Sem SQLite para validar uma credencial, o modo standalone responde `503 storage_unavailable`; não tenta encaminhar a conexão a outro backend.
- Com a flag desligada, `/ws` continua não registrado no standalone.
- Foram adicionados dois testes de roteamento: endpoint nativo registrado (401 sem credencial) e endpoint ausente quando desabilitado (404).

Os testes foram escritos, mas não executados. O handshake autenticado, mensagens Live, reconexão e ciclo de vida ainda fazem parte da validação final.


### Etapa B.2 — tarefas do chat diretamente no SQLite

O Axum deixou de depender das projeções internas de tarefas:

- `GET /tasks` lê `app_tasks` através de `ChatRepository` e preserva a projeção JSON existente.
- `GET /chat/sessions/:id` lê tarefas por sessão e confirma o owner via `chat_sessions`.
- Os headers `X-Calmon-Tasks-List` e `X-Calmon-Chat-Tasks` não são mais consumidos por `routes/chat.rs`.
- A leitura permanece somente leitura; nenhuma flag de writer foi habilitada.

Os testes de repositório e de rota foram adicionados, mas não executados. Exclusão e purga de tarefas permanecem pendentes porque a antiga semântica combinava estado em memória com SQLite.


### Etapa B.3 — Intelligence com estado persistido

As três rotas do domínio Intelligence passaram a obter dados de negócio diretamente do SQLite:

- ROI: tarefas de `app_tasks` e telemetria de `app_state_snapshots`.
- Dívida técnica e relatório executivo: projetos e arquivos IDE dos namespaces `workspace_projects` e `ide_files`.
- Os dados globais de ROI só são carregados quando a sessão é admin.
- Os quatro headers de projeção de estado foram removidos do caminho de leitura.

**Etapa B.4 — metadados locais sem headers HTTP:**

- Removidos os dois headers restantes (`X-Calmon-Process-Cwd` e `X-Calmon-Local-Offset-Minutes`).
- A raiz de varredura é o `project.path` persistido quando absoluto e existente; caso contrário, usa o diretório de trabalho herdado pelo processo Rust/Tauri. O path guard lexical, bloqueio de `.git` e limite de 60 arquivos foram preservados.
- O offset do relatório é consultado diretamente no SO: `localtime_r` em Unix e `GetTimeZoneInformation` no Windows.
- O contrato de integração foi ajustado para comparar as rotas sem headers de estado. Os projetos de contrato apontam para a raiz do repositório, para que o teste de varredura use a mesma pasta nos dois runtimes.

**Resultado estático:** as rotas Intelligence não dependem mais de headers internos de estado ou de metadados do processo. Ainda falta executar a validação de compilação/contrato na etapa final. Nenhuma escrita ou migração foi ativada. 
### Etapa B.5 — leituras Brain sem writer

As rotas `GET /brain/workspaces`, `GET /brain/memory/markdown` e `GET /brain/memory/entries` foram conectadas à abertura SQLite read-only. O acesso verifica o dono do workspace e exige que o `state.db` já exista; não cria diretórios, schema ou Markdown. As mutações permanecem protegidas pelo writer. Validação Rust continua reservada à etapa final. 
### Etapa B.6 — Brain schema/info read-only

`GET /brain/schema` e `GET /brain/info` agora consultam o workspace com conexão SQLite read-only e não exigem `brain_writer`. A leitura não inicializa workspaces. Os testes correspondentes foram ajustados; permanecem pendentes de execução na validação final.
 
### Etapa B.7 — Health e diagnósticos sem escrita

A auditoria confirmou que `GET /brain/health` e `GET /brain/infra/diagnostics` já usam leituras SQLite sem writer. Foi removido da rota de diagnóstico o `create_dir_all` indireto do diretório de workspaces; a rota apenas calcula o caminho. A sondagem MCP permanece opcional. Testes e builds continuam reservados para a validação final.

### Etapa Assistant A — pipeline de inferência unificado

As rotas de comando JSON e SSE foram ligadas a `generate_assistant_reply`, centralizando política de privacidade, timeout, histórico/contexto, tool-calling e callbacks. O modo `air_gapped` bloqueia chamadas externas; a flag `ASSISTANT_EXTERNAL_TOOLS` controla ferramentas de provedores externos. A ponte Express de intenções Live ainda não foi removida e será tratada no despacho determinístico nativo. Validação final permanece pendente.


### Despacho determinístico local — primeira fatia

A rota do Assistant agora consulta `route_maestro_command` antes de preparar o runtime do provedor. Quando a ação é `alexa_calculo` e `evaluate_quick_math_or_conversion` consegue resolver a expressão, responde diretamente pelo motor Rust, sem LLM, catálogo de agentes, rede ou gateway.

- Abrange percentuais, raiz quadrada, conversões suportadas e expressões aritméticas simples já cobertas pelo motor.
- A resposta mantém o envelope de comando (`route`, `cascadeTier`, `orchestration`, `reply`, `llm`) e usa `cascadeTier=local_fast`.
- No SSE, envia o resultado como evento `token` e mantém o evento `final` produzido pela rota.
- Se o motor não reconhecer ou não conseguir resolver a expressão, o fluxo segue para o pipeline LLM; não inventa resultado.
- O despacho `alexa_timer` recebeu uma primeira implementação persistente, documentada na seção Assistant Timer deste plano/inventário; a escrita segue bloqueada até a validação do writer.
- Volume, abertura de aplicativos e ações do SO também continuam fora deste despacho; exigem integração nativa, autorização e confirmação.
- Testes de unidade foram adicionados, mas não executados. Sem build/fmt/clippy.


### Etapa Assistant Timer — primeira implementação integrada ao frontend oficial

- A tabela `assistant_intent_notifications` era criada sob demanda pelo notifier Node e pode não existir em instalações limpas. Foi preparada a migração de produto v13 para provisioná-la e validar as 12 colunas esperadas; nenhuma migração foi executada em banco real.
- O Rust expõe listagem, criação, cancelamento e despacho de intenção pelo Maestro. O despacho é chamado pelo `frontend-server` antes do preflight de IA, permitindo que um comando de timer não dependa de provedor LLM.
- O daemon verifica prazos persistidos a cada segundo, marca a entrega de forma transacional/idempotente e publica `assistant_notification` pelo WebSocket nativo.
- O `frontend-server` recebeu cliente de API, painel de timers no AI Studio e atualização do Centro de Notificações por eventos em tempo real. O cliente WebSocket agora usa a origem do backend configurada pelo Tauri.
- O `frontend-antigo` não faz parte da implementação; a alteração acidental feita nele foi revertida.
- **Nota histórica supersedida em 30/12/2026:** o launcher nativo já habilita os 21 writers; as operações continuam condicionadas à aquisição do lease, schema válido, transações e tratamento de erros. A Fase 1 revisa a fundação de auth/persistência; os demais domínios seguem com critérios de paridade e homologação próprios.
- As notificações aparecem no painel e no Centro de Notificações do app; notificação nativa do Windows/Linux ainda não foi implementada.
- Testes de storage e rotas foram adicionados, mas não executados. Sem build, fmt ou clippy.


### Etapa C.1 — revisão da migração SQLite v13 (2026-12-30)

- Confirmado: v13 já estava conectada ao executor `run_product_migrations`; a afirmação anterior de que estava fora da cadeia estava incorreta.
- A migração cria `assistant_intent_notifications` com as 12 colunas e a restrição `UNIQUE(user_id, dedupe_key)`, alinhada ao DDL usado pelo contrato de escrita Assistant.
- Corrigida uma lacuna: um banco registrado diretamente como baseline v13 podia ser aceito sem validar a estrutura da tabela.
- O executor agora rejeita versões acima da suportada (v13) e valida o schema v13 após qualquer caminho de execução, inclusive quando a versão 13 já consta no ledger.
- A verificação confere as 12 colunas e um índice único exatamente sobre `user_id, dedupe_key`; baseline incompleta ou sem essa restrição é recusada.
- Foram adicionados testes para baseline v13 incompleta e ausência da restrição de unicidade, além dos testes de aplicação e rollback já existentes.
- O DDL foi comparado com o contrato Rust de escrita Assistant e coincide quanto às colunas e à restrição de unicidade.
- Nenhum banco real foi aberto ou alterado; nenhuma migração foi executada fora de fixtures.
- Testes, build, `cargo fmt` e `clippy` continuam adiados para a validação final.
- **Bloqueio restante:** a cadeia v1–v13 ainda não está ligada ao startup desktop. É necessário inventariar o schema real, gerar backup verificado, escolher baseline por banco e só então planejar a execução controlada. A revisão desta etapa não autoriza writers nem migração automática.


### Atualização — ativação dos escritores Rust no runtime nativo (30/12/2026)

Por solicitação explícita do usuário, o launcher Tauri do modo `CALMON_NATIVE_RUST_RUNTIME=1` agora define `CALMON_RUST_WRITES` com todos os 21 domínios reconhecidos pelo crate `calmon-api`: `skills`, `notebooks`, `workflows`, `workspace`, `knowledge`, `packs`, `maestro`, `remote-control`, `studios`, `studio-extensions`, `agents`, `chat`, `security`, `auth`, `voice`, `assistant`, `brain`, `integrations`, `models`, `brand-kits` e `presentations`.

A alteração vale somente para o runtime Rust nativo. O modo legado/frontdoor continua sem escritores Rust, evitando dois runtimes gravando os mesmos domínios. O startup nativo mantém `CALMON_SQLITE_AUTO_MIGRATE=1`: o bootstrap de migração/backup precisa terminar com sucesso antes de o Axum começar a aceitar requisições. Os domínios usam o coordenador/lease compartilhado configurado no diretório de dados.

**Atenção:** habilitar os writers registra as rotas de mutação; isso não comprova paridade funcional nem integridade operacional de todos os domínios. Compilação, testes Rust/Python, execução em Windows/Linux e validação com cópia dos dados continuam pendentes e serão feitos pelo usuário. A primeira execução deve ser feita com backup independente dos dados existentes. Se qualquer rota produzir erro de schema ou persistência, interromper o uso e preservar os logs e o banco para diagnóstico.


### Etapa C.2 — alinhamento de contratos do frontend-server (2026-12-30)

Revisão estática dos consumidores em `frontend-server/src/lib` contra os routers Axum e os endpoints do Worker Python. O frontend oficial continua sendo exclusivamente `frontend-server`; `frontend-antigo` não foi alterado.

**Correções implementadas nesta etapa:**

- `/python/artifacts/*`: substituído o stub `POST /python-artifacts` (que respondia 200 vazio) por proxy autenticado do Axum para o Worker Python. O proxy permite somente os tipos de artefato suportados, mantém o token interno no backend, aplica sessão/CSRF/proteção de troca de senha e converte `GET /python/artifacts/status` em leitura de `/health` do Worker.
- `DELETE /tasks/:id`: rota agora registrada somente com o writer `chat`; remove em SQLite apenas a tarefa ligada a uma sessão cujo `user_id` corresponde ao usuário autenticado. Tarefas órfãs ou de outro dono não são removidas. Resposta segue `{deleted: boolean}` do contrato frontend.
- `POST /knowledge/index-folder`: além de persistir no índice principal SQLite/Rust, espelha cada arquivo aceito no RAG Python. A resposta informa contagem de sucesso/falha e a interface exibe indexação parcial quando o Worker está indisponível.

**Contratos ainda sem paridade confirmada:**

- `GET /system/metrics`: implementado nas Etapas C.5/C.6 com uptime Axum, métricas HTTP por rota, métricas do cliente HTTP Rust para o Worker e consulta da fila real `/jobs/stats`. O p95 SQLite permanece `null` até existir instrumentação real de leituras.
- Editor avançado de agentes: os handlers de configuração, referências e pacote estão implementados. A sincronização física e a auditoria foram concluídas na Etapa C.4 abaixo.
- `POST /agents/:role/package/restore` foi implementado na Etapa C.4 usando os diretórios reais de `agent-blueprints/`; não há conteúdo de blueprint inventado.
- `POST /tasks/purge` permanece fora do router; não há consumidor ativo correspondente no módulo atual do frontend.

**Validação:** alterações feitas por revisão estática e comparação de contratos. Não foram executados build, testes, fmt ou clippy. A validação runtime e os cenários de persistência continuam pendentes por decisão do usuário.



### Etapa C.3 — Editor de Agentes (2026-12-30)

- Implementado `PUT /agents/:role/config`: valida os campos aceitos pelo frontend, faz merge parcial do registro `agents_list`, atualiza `updated_at`/versão e registra snapshot no namespace `agent_versions`, sob lease do domínio `agents`.
- Implementado `GET /agents/:role/package`: leitura read-only de `agent_cores` e `agent_references`, sem semear blueprints nem escrever incidentalmente.
- Implementado `PUT /agents/:role/package`: valida os limites SOUL/MEMORY/SKILL e persiste as seções numa transação SQLite, preservando as referências existentes.
- Implementados `PUT/DELETE /agents/:role/references/:path`: referências Markdown limitadas a 256 KB, até 20 por agente, caminho normalizado, hash SHA-256 e isolamento por usuário/papel.
- O router combina GET/PUT/DELETE no mesmo path Axum para evitar registro duplicado de rota.
- Na Etapa C.3, a sincronização física, a auditoria dedicada e a restauração ainda estavam pendentes; foram concluídas na Etapa C.4.
- Revisão estática apenas. Não foram executados build, testes, fmt ou clippy.


### Etapa C.4 — Blueprints, espelho do workspace e auditoria do Editor de Agentes (2026-12-30)

- Confirmada a existência da biblioteca versionada agent-blueprints/ no repositório: 44 diretórios de agentes mais _TEMPLATE, com os arquivos SOUL/MEMORY/SKILL e referências Markdown já existentes.
- Implementado o resolvedor nativo de blueprints: CALMON_AGENT_BLUEPRINTS_DIR tem precedência; em desenvolvimento procura agent-blueprints no diretório de trabalho e, no pacote desktop, ao lado do executável. O Tauri agora empacota a biblioteca e injeta o caminho no processo Axum nativo.
- Implementado POST /agents/:role/package/restore: valida confirm, aceita apenas soul, memory e skill conforme o contrato TypeScript do frontend, aplica a versão 1 do blueprint existente e respeita force; sem force, pacote customizado retorna 409 com customized_sections.
- O campo blueprint de GET /package agora diferencia blueprint disponível (appliedVersion: 0) de blueprint aplicado; após restauração registra blueprint_id, blueprint_version, package_hash e estado de customização no SQLite.
- Escritas de pacote, import ZIP, restauração e criação/edição/exclusão de referências passam por import_agent_package_synced: uma transação SQLite sob lease, sincronização do espelho em workspaces/u_<sha256(owner)[0..12]>/agent_<role>/, e inserção de auditoria em audit_logs.
- A sincronização usa diretório staging e rename no mesmo volume; preserva arquivos desconhecidos do workspace, remove somente referências antigas conhecidas que deixaram de existir no SQLite, rejeita links simbólicos e restaura o diretório anterior se a sincronização ou o commit falhar.
- A auditoria registra agent_package.updated, agent_package.imported, agent_package.restored e agent_reference.created/updated/deleted. O detalhe contém apenas metadados (papel, seções, caminho, hash e bytes), nunca o conteúdo Markdown.
- A camada de storage também valida limite de 20 referências, 256 KB por referência, 4 MB no total e caminhos normalizados; updates não convertem referências existentes de origem blueprint para user.
- Adicionado teste de storage para staging, preservação de arquivos não gerenciados e rollback do espelho. Testes/build/fmt/clippy não foram executados nesta etapa.
- Limitação operacional: SQLite e filesystem não oferecem uma transação distribuída contra queda abrupta do processo/energia. A operação compensa falhas detectadas em runtime; a reconciliação após crash e validação em Windows/Linux permanecem parte da homologação, sem declarar atomicidade distribuída.

### Etapa C.5 — métricas nativas do runtime Axum (2026-12-30)

- Registrado GET /api/v1/system/metrics sob a mesma cadeia de sessão, CSRF/Origin e troca de senha das demais leituras de sistema.
- O relógio de uptime é inicializado no bootstrap do router Axum.
- Um middleware no router mede requisições /api/v1 por padrão de rota, agregando total, respostas 4xx/5xx, latência média, latência máxima e último status HTTP. O endpoint de métricas não mede a própria chamada.
- O estado do Python sidecar é incluído quando existe supervisor nativo injetado; sem supervisor, o campo permanece null.
- python_worker_metrics, python_worker_queue e sqlite_read_latency permanecem null. Não foram reaproveitados contadores do processo Node, nem confundida a fila serial de sessões do Axum com a fila interna do Worker Python.
- O contrato TypeScript do frontend-server passou a aceitar python_worker_metrics null; a interface identifica o runtime Axum e apresenta campos não medidos como indisponíveis.
- Não houve alteração em frontend-antigo.
- Revisão estática apenas. Build, testes Rust/TypeScript, fmt e clippy não foram executados. O painel deve ser homologado pelo usuário no runtime nativo e no modo compatibilidade.


### Etapa C.6 — métricas do Worker Python (2026-12-30)

- O cliente HTTP Rust em `calmon-services::python_worker` agrega chamadas, falhas, latência média/máxima e última falha genérica.
- O snapshot não expõe URL, token, payload ou corpo de resposta.
- `GET /system/metrics` consulta o endpoint autenticado real `GET /jobs/stats` do FastAPI e publica workers máximos, fila, execução, concluídos e falhas.
- Se o Worker estiver indisponível ou a resposta não respeitar o contrato, `python_worker_queue` permanece `null`; não há valores simulados.
- A consulta de fila também é uma chamada do cliente e entra nos contadores de chamadas/latência.
- No transporte stdio, a fila HTTP não existe e permanece `null`; o endpoint não tenta consultar uma porta HTTP paralela.
- O p95 de leitura SQLite permanece `null`: ainda não há instrumentação de leituras que permita calcular essa distribuição sem inventar uma estimativa.
- Não foram executados builds, testes, fmt ou clippy nesta etapa.

### Etapa C.8 — orquestração multiagente compartilhada entre Chat e Live (2026-12-30)

- Criado `run_secondary_agent_consultation` em `control_plane/assistant_loop.rs`: um único executor para consultas aos agentes secundários, com modelo selecionado, contexto de segurança do usuário, limite de um passo e ferramentas desabilitadas nos pareceres.
- `POST /chat/stream` do IA Studio passou a usar esse executor compartilhado, preservando orçamento de delegação, status SSE e registro dos pareceres.
- `run_assistant_command`, usado por `POST /assistant/command` e pelo `live.text`, agora executa os mesmos especialistas selecionados pelo plano multiagente antes da síntese principal.
- Os pareceres são adicionados ao contexto da resposta principal e registrados em `orchestration.agent_outputs`; o Modo Live também devolve esse plano no evento `live.reply`.
- O frontend Live registra quais especialistas foram selecionados e quais falharam; não declara indisponível como se tivesse sido executado.
- A seleção continua orientada ao pedido e ao catálogo carregado do SQLite; não dispara todos os agentes em toda mensagem. O agente principal continua sendo o único com ferramentas de execução, sujeitas às políticas e aprovações do Control Plane.
- A unificação cobre o caminho nativo Rust/OpenAI-compatible. Intenções determinísticas e conectores ainda não portados continuam fora desta etapa; não equivale à paridade completa de todos os intents do Maestro.
- Não foram executados builds, testes, fmt ou clippy nesta etapa.

### Etapa C.7 — arquivos do Workspace no runtime standalone (2026-12-30)

- `GET /workspace/projects` agora usa o snapshot SQLite `workspace_projects` quando o header transitório do Express não existe.
- `GET /workspace/projects/:id/file` mantém a precedência do mapa transitório quando recebido; no runtime nativo, usa os projetos persistidos e lê o arquivo físico com as mesmas validações de caminho e bloqueios de segredos.
- O caminho frontdoor continua compatível com os headers internos existentes.
- `POST /workspace/projects/:id/files/write` já usa `WorkspaceRepository` e permanece condicionado ao writer `workspace`.
- Não foram executados builds, testes, fmt ou clippy nesta etapa.

### Etapa C.9 — NVIDIA NIM e credenciais de endpoints personalizados (2026-12-30)

- O cofre Rust já reconhece o provedor `nvidia` e possui metadados para NVIDIA NIM: endpoint padrão `https://integrate.api.nvidia.com/v1`, protocolo OpenAI-compatible e modelos sugeridos.
- O painel oficial `frontend-server` agora oferece NVIDIA NIM na lista de provedores; o frontend antigo não foi alterado.
- O formulário de credenciais agora aceita `key_id` e `label` opcionais, permitindo identificar conexões diferentes e enviar os identificadores já aceitos pelo handler Rust do cofre.
- O provedor `custom` continua sendo o adaptador genérico para endpoints HTTPS OpenAI-compatible. A URL é validada pelo backend (HTTPS obrigatório; bloqueio de IPs privados, localhost e endpoints de metadata).
- O catálogo de integrações do frontend oficial lista NVIDIA NIM e endpoints personalizados. Isso não implica que todos os provedores de busca, voz, imagem ou vídeo já tenham adaptadores próprios.
- NVIDIA NIM hosted API Catalog é gratuito para prototipagem e avaliação pelo NVIDIA Developer Program, sujeito a limites por modelo/conta; os termos oficiais não permitem tratar esse acesso de avaliação como serviço de produção. Para produção, é necessária subscrição/licença aplicável. Fontes: https://docs.api.nvidia.com/nim/docs/product e https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf.
- NIM hosted chat API usa compatibilidade OpenAI em `/v1/chat/completions`; não assumir suporte automático a Responses API, embeddings ou multimodalidade sem verificar o endpoint/modelo selecionado.
- A API key permanece no cofre criptografado; a interface só recebe metadados e chave mascarada. Nunca registrar credenciais em logs.
- Pendências: descobrir e sincronizar catálogo de modelos por conexão; permitir selecionar modelo por agente/capacidade; adaptar APIs não OpenAI-compatible (Brave/Tavily/Exa, ElevenLabs, Cloud Speech, provedores de imagem/vídeo); health checks específicos por modalidade; política de cotas, custos e fallback.
- Nenhuma chave real foi solicitada ou armazenada nesta etapa. Nenhum build, teste, Clippy ou formatação foi executado.

### Etapa C.10 — catálogo de inferência gratuita/local (2026-12-30)

- Expandido o catálogo Rust de provedores OpenAI-compatible: Google Gemini API, Cloudflare Workers AI, Cohere, SambaNova Cloud, Hetzner Inference API e Mistral API, mantendo OpenAI, DeepSeek, NVIDIA NIM, Groq, OpenRouter, xAI e endpoint customizado.
- O endpoint genérico de chat completions do `OpenAiClient` é reutilizado; as sondas de conexão consultam `/models` e retornam modelos detectados quando o provedor implementa esse contrato.
- O painel `frontend-server` permite cadastrar esses provedores e, após testar a conexão, apresenta os modelos detectados. Cloudflare exige informar a URL completa com Account ID.
- Ollama permanece como adaptador local existente (`/api/tags` para inventário e endpoint local de inferência). Nenhum modelo local precisa de API Key.
- Opções iniciais para uso sem custo recorrente: Ollama local; Gemini API Free (cotas por projeto/modelo); Groq Free (limites por modelo/conta); OpenRouter somente modelos com sufixo `:free`; Cloudflare Workers AI (10.000 Neurons/dia conforme plano vigente); NVIDIA NIM apenas para prototipagem/avaliação; Cohere Trial quando elegível; Hetzner Inference enquanto permanecer experimental.
- Mistral foi mantido como adaptador configurável, mas não deve ser contabilizado como gratuito garantido: as condições de API/free mode mudam por conta e plano. Anthropic/OpenAI permanecem preparados para uso pago. Não existe garantia de cota, disponibilidade ou SLA para os tiers gratuitos.
- Atenção à privacidade: antes de enviar dados reais, revisar termos de retenção/uso para treinamento e residência dos dados de cada plano. Usar dados sintéticos durante homologação.
- A validação atual do endpoint é uma sonda de conectividade/model listing, não prova compatibilidade integral de ferramentas, JSON schema, visão, áudio, embeddings ou streaming. Esses recursos exigem matriz de capacidades por modelo e testes específicos.
- Limite conhecido: a seleção dinâmica por agente ainda não foi ligada ao novo catálogo; o loop de IA ainda pode estar configurado por runtime/env. O inventário/probe e o cadastro no cofre não equivalem a execução end-to-end no Maestro.
- Próximas fases pela ordem: (1) ligar o catálogo e credenciais ao HybridRouter/seleção por agente, corrigindo seleção de múltiplas conexões do mesmo provedor; (2) adaptadores de busca web Brave/Tavily/Exa; (3) voz local e provedores online; (4) imagem local ComfyUI e APIs opcionais; (5) vídeo com jobs assíncronos e provedores pagos configuráveis; (6) homologação por capacidade e agente.
- Nenhuma chave real foi armazenada. Nenhum build, teste, Clippy ou formatação foi executado.
- Referências para elegibilidade e limites gratuitos devem ser confirmadas no painel e documentação oficial de cada conta; limites podem mudar sem alteração de código.

### Etapa C.11 — consumo do cofre pelo chat Rust (2026-12-30)

- O chat Rust deixou de depender exclusivamente de `CALMON_ASSISTANT_BASE_URL`, `CALMON_ASSISTANT_API_KEY` e `CALMON_ASSISTANT_MODEL` para resolver o runtime principal.
- `POST /api/v1/chat`, `POST /api/v1/chat/stream` e retomada de runs passaram a resolver credenciais do cofre SQLite por turno, decifrando a chave apenas no backend. A Etapa C.13 ampliou essa resolução para todas as conexões ativas.
- A conexão padrão continua sendo uma preferência explícita configurada em `/models/vault/{keyId}/default`; a Etapa C.13 passou a permitir que conexões ativas não-default também concorram no modo automático. Credenciais de ambiente seguem como fallback.
- O chat usa o modelo padrão da conexão, aceitando um modelo solicitado quando ele é um ID remoto compatível. Em modo automático (`auto`/sem modelo explícito), escolhe entre `enabled_models` (preferencial) ou `detected_models` do registro padrão, com heurísticas por papel: coding prioriza famílias coder; security/research priorizam raciocínio; design prioriza multimodal/vision; geral equilibra raciocínio e velocidade. Se não há inventário detectado, usa o modelo padrão do provedor. A escolha é heurística por ID, não benchmark nem garantia de capacidade. IDs Gemini não são enviados indevidamente ao endpoint remoto. Tags locais Ollama (ex.: `qwen3:4b`) agora são roteadas para a API OpenAI-compatible local (`/v1`), sem exigir API Key; URL configurável por `OLLAMA_OPENAI_BASE_URL` ou `OLLAMA_BASE_URL`, com fallback `http://127.0.0.1:11434/v1`.
- As rotas de chat são registradas mesmo sem runtime global, para permitir que uma credencial adicionada no cofre durante a execução habilite o chat sem reiniciar o servidor. Sem credencial válida, o endpoint responde 503 explicando como configurar.
- Segurança: a API key permanece cifrada no SQLite; o helper só a decifra no backend, não a devolve ao frontend e não a registra em logs. A resolução é limitada ao `owner_user_id` autenticado.
- Limitações registradas nesta etapa inicial: o Live ainda usava caminho próprio, e a seleção não comparava custos, latência ou capacidades certificadas. A seleção de conexões não-default foi implementada na Etapa C.13; a integração integral do Live e o fallback após falhas continuam pendentes.
- A compatibilidade de tools/function calling, streaming, JSON estruturado, visão e limites por modelo ainda precisa ser homologada individualmente; uma sonda `/models` bem-sucedida não certifica essas capacidades.
- Nenhum build, teste, Clippy, formatação ou chamada real a provedores foi executado.


### Etapa C.13 — seleção entre conexões ativas do cofre (2026-12-30)

- O repositório de modelos agora oferece leitura dos registros cifrados de todas as conexões ativas pertencentes ao usuário autenticado, ordenadas com a conexão padrão primeiro. A consulta não retorna dados de outros proprietários.
- O resolver do chat considera todas as conexões ativas cujo protocolo é OpenAI-compatible; cada credencial é decifrada apenas no backend. Conexões não padrão e múltiplas chaves do mesmo provedor passam a participar da seleção.
- Em modo automático, cada conexão elegível propõe um modelo habilitado (preferencial) ou detectado; sem inventário, usa o modelo padrão daquela conexão. A pontuação por papel compara os modelos e usa a conexão padrão como desempate, além de favorecer ligeiramente modelos explicitamente habilitados. A política de custo da Etapa C.14 restringe conexões não-default.
- Quando o usuário escolhe um modelo explicitamente, o router prioriza a conexão que o anunciou ou o tem como modelo padrão; se não houver correspondência, pode usar a conexão padrão ativa. Não há tentativa cega de enviar um ID arbitrário a todos os provedores.
- Se nenhuma conexão utilizável do cofre for encontrada, permanece o fallback para credenciais de ambiente OpenAI-compatible.
- A seleção atual ainda é heurística. Não compara preços, cotas restantes, latência histórica, disponibilidade em tempo real nem capacidades certificadas (tools, JSON schema, visão, áudio e contexto). Também não implementa retry/failover após erro de inferência; essa é a próxima etapa.
- O Live/Maestro ainda precisa consumir o mesmo resolver em todos os caminhos de inferência, inclusive intents determinísticos e tarefas de mídia.
- Adicionado teste de storage para a leitura de conexões ativas e isolamento por proprietário. O teste foi escrito, mas não executado.
- Nenhum build, teste, Clippy, fmt ou chamada real a provedores foi executado.


### Etapa C.14 — política conservadora de custo e evidência de capacidades (2026-12-30)

- O roteamento automático não deve presumir que toda chave cadastrada autoriza consumo pago em qualquer conexão. Uma conexão marcada como padrão é tratada como escolha explícita do usuário; conexões não-default só entram no automático quando o ID do modelo termina em `:free` (convenção do OpenRouter) ou quando o operador define `CALMON_ALLOW_PAID_AUTO_ROUTING=1`.
- A escolha manual de um modelo continua sendo explícita e pode usar uma conexão ativa que o anunciou, independentemente da política do modo automático.
- O fallback por credenciais de ambiente permanece disponível para configurações explícitas do operador. A variável de opt-in permite habilitar conexões não-default no automático, mas não é uma cotação de preço nem garantia de limite/cota.
- A classificação por nome do modelo continua sendo somente heurística. Tokens como `vision`, `reason` ou `coder` não são prova de visão, raciocínio ou qualidade; o router não deve apresentar esses indícios como capacidades certificadas.
- O cliente Rust já sabe serializar pedidos de streaming, tools/function calling e `response_format` no protocolo OpenAI-compatible. Isso comprova apenas a capacidade do adaptador de enviar esses campos; não comprova que cada provedor/modelo os aceite ou implemente corretamente.
- Context window, preço por token, modalidades, JSON schema, tool calling e limites específicos do modelo permanecem desconhecidos até haver metadados oficiais por modelo ou probes funcionais controlados. Valores ausentes devem continuar `unknown`, nunca ser preenchidos por suposição.
- A matriz runtime evolui por probes explícitos no botão Testar conexão. Não há benchmark comparativo de custo/contexto nem prova universal de áudio: a voz do Calmon Studio é servida pelo frontend/Rust/Python Worker, com provedores próprios de STT/TTS, e não deve ser inferida do endpoint de chat.
- Adicionado teste unitário para a regra de seleção de conexões não-default e modelos explicitamente gratuitos. O teste foi escrito, mas não executado.
- Nenhum build, teste, Clippy, fmt ou chamada real a provedores foi executado.

### Etapa C.15 — evidência persistida de capacidade por modelo (2026-12-30)

- O smoke test de geração mínima já executado ao salvar um novo modelo padrão agora gera evidência persistida quando o resultado é explicitamente `supported`.
- A evidência registra apenas: conexão, provedor, ID exato do modelo, protocolo, host do endpoint, data da verificação, tipo de probe, status HTTP e latência. Nenhuma chave, prompt ou conteúdo de resposta é persistido.
- A capacidade confirmada inicialmente é `text_generation: supported`, obtida por uma chamada mínima de chat. A Etapa C.18 confirmou streaming SSE por headers e primeiro chunk. A Etapa C.19 acrescentou probes funcionais de tools, JSON Schema estrito e visão com imagem PNG sintética, cada um exigindo a estrutura/conteúdo esperado na resposta.
- Os registros ficam em `app_state_snapshots`, em namespace derivado por SHA-256 do proprietário, com limite de 250 modelos por usuário e 512 KB por payload. A gravação usa transação SQLite e registra `models.capability.evidence.recorded` em `audit_logs`.
- A leitura é limitada ao proprietário autenticado. O HybridRouter passa a priorizar, entre candidatos habilitados/anunciados, modelos cuja geração de texto foi comprovada para aquela conexão exata; a heurística por nome permanece apenas como desempate. Se não existir evidência, o comportamento anterior é preservado.
- A evidência também é atualizada ao usar `POST /models/vault/:keyId/test`: depois de validar a conexão, o backend executa a completion mínima do modelo padrão e persiste o resultado `supported`, `unsupported` ou `unknown`. A chamada adicional ocorre somente por ação explícita do usuário, não em background.
- A rota autenticada `GET /models/vault/:keyId/capabilities` devolve somente os registros da conexão do proprietário autenticado. O painel de provedores apresenta o modelo, capacidades conhecidas, tipo de probe, status HTTP e latência. Campos sem teste aparecem como não testados.
- Limitações: a evidência ainda não expira automaticamente. Áudio e contexto continuam desconhecidos; não existe um protocolo único que permita afirmar que o modelo de chat suporta STT/TTS. Probes de tools e visão usam adaptadores OpenAI-compatible e Anthropic; JSON Schema usa somente OpenAI-compatible. Protocolos sem adaptador ficam unknown, nunca unsupported por inferência.
- Adicionado teste de storage para persistência, auditoria e isolamento por proprietário. O teste foi escrito, mas não executado.
- Nenhum build, teste, Clippy, fmt ou chamada real a provedores foi executado nesta etapa.

### Etapa C.16 — failover conservador entre provedores elegíveis (2026-12-30)

- O resolver preserva até dois clientes alternativos, ordenados pela pontuação do HybridRouter, somente entre conexões ativas do mesmo proprietário e já aprovadas pela política de custo: conexão padrão, modelo OpenRouter `:free` ou opt-in `CALMON_ALLOW_PAID_AUTO_ROUTING=1`.
- Escolha manual de modelo não recebe alternativas automáticas. O runtime local Ollama e o fallback por variáveis de ambiente também não recebem alternativas de nuvem implicitamente.
- O loop tenta a próxima conexão somente se a abertura HTTP do primeiro stream falhar antes de receber headers, e somente para falhas de rede, timeout, HTTP 429 ou 5xx. HTTP 400/401/403, configuração inválida e erros depois de o stream começar não são repetidos. A política foi ligada aos caminhos comuns de chat síncrono/stream, execução de agentes, Control Plane, núcleo de Live/assistente e consultas secundárias multiagente.
- A regra `step == 0` impede failover após uma rodada anterior ter executado ferramentas. Como a execução de ferramentas só ocorre depois que uma rodada completa é recebida, a tentativa alternativa não duplica ferramentas. O callback de tokens também não é acionado antes da abertura do stream; depois de iniciado, qualquer falha é terminal para evitar duplicar texto.
- Quando um provedor alternativo é escolhido, o ID do modelo alternativo passa a ser usado nas rodadas seguintes do mesmo loop.
- Limite atual: a política não tenta trocar de provedor depois de erro no corpo SSE/stream, mesmo se nenhum token tiver sido entregue. Essa restrição é intencional e conservadora. Falhas de rede/timeout durante o envio podem ter resultado ambíguo no provedor remoto; não há garantia de idempotência universal entre APIs OpenAI-compatible. A execução agora devolve `model_used` e `fallback_occurred`; a telemetria por modelo é agregada em memória nas últimas 500 execuções e não persiste conteúdo de prompts/respostas.
- Adicionados teste unitário da classificação de erros transitórios versus erros de autenticação/solicitação e teste de integração com servidor falso, confirmando o uso do modelo alternativo antes do primeiro token. Os testes foram escritos, mas não executados.
- Nenhum build, teste, Clippy, fmt ou chamada real a provedores foi executado nesta etapa.
### Etapa C.17 — matriz visível e telemetria de execução por modelo (2026-12-30)

- O teste explícito da conexão no cofre agora também testa o modelo padrão com uma completion mínima. O resultado exato (`supported`, `unsupported` ou `unknown`), status HTTP, latência, protocolo, host e horário são gravados como evidência; nenhum prompt de usuário, resposta, chave ou header de autenticação é persistido.
- A matriz fica disponível por conexão em `GET /api/v1/models/vault/:keyId/capabilities`, com filtro pelo proprietário autenticado. O painel `ProviderKeysPanel` ganhou a visualização de evidências por modelo. Capacidades não verificadas continuam como `null` e são exibidas como “Não testado”.
- O loop de ferramentas e o turno do assistente agora retornam o modelo efetivamente utilizado, a ocorrência de failover e o índice exato da conexão alternativa escolhida. O evento final `Done` inclui `modelUsed` e `fallbackOccurred`; chat, agentes, comandos do assistente e consultas secundárias multiagente registram o resultado. O gerador de artefatos estruturados reutiliza a mesma conexão alternativa que respondeu ao chat, evitando voltar acidentalmente ao provedor primário.
- `AssistantMetrics` agora agrega as últimas 500 execuções por modelo: quantidade de pedidos, falhas, failovers e latência p50/p95. O endpoint administrativo `GET /api/v1/assistant/metrics` expõe isso em `providerTelemetry`, sem conteúdo de prompt/resposta ou credenciais. O cartão `RuntimeMetricsCard` mostra a tabela quando a sessão tem permissão administrativa. A telemetria é em memória e reinicia com o processo; ainda não é um histórico persistente por provedor.
- Limites deliberados nesta etapa: geração de texto e streaming SSE têm probes funcionais persistidos. Tools/function calling, JSON estruturado e visão são adicionados na Etapa C.19. Áudio, contexto, custo e quotas permanecem desconhecidos. O adaptador aceitar um campo no request não é tratado como prova.
- Adicionado teste unitário para agregação de telemetria por modelo e atualização do teste de contrato do endpoint de métricas. Os testes não foram executados.
- Nenhum build, teste, Clippy, fmt ou chamada real a provedores foi executado nesta etapa.
### Etapa C.18 — probe de streaming SSE por modelo (2026-12-30)

- O teste explícito da conexão agora executa um segundo pedido sintético de streaming para o modelo padrão, somente quando a geração mínima de texto foi confirmada.
- `streaming: supported` exige resposta 2xx, `Content-Type: text/event-stream` e recebimento de pelo menos um chunk dentro do timeout. Resposta JSON que ignora `stream: true`, SSE sem primeiro chunk ou timeout permanecem `unknown`; não são falsamente marcados como incompatíveis.
- O probe atende endpoints OpenAI-compatible e Anthropic, usa apenas a mensagem fixa `Responda apenas OK.`, não grava o conteúdo e não redireciona requests com credenciais para outro host.
- A evidência guarda status HTTP e latência separadamente para o probe de streaming. O painel de provedores exibe o resultado ao lado da geração de texto.
- Tools, JSON estruturado, visão e áudio ainda não têm probes confiáveis nesta etapa e continuam `unknown`.
- O probe foi implementado, mas não executado contra provedores reais. Nenhum build, teste, Clippy ou fmt foi executado.

### Etapa C.19 — probes funcionais de tools, JSON Schema e visão (2026-12-30)

- O botão explícito **Testar** executa probes sintéticos adicionais para o modelo padrão, somente depois de confirmar geração de texto. Não há sondagem periódica/background.
- **Tools/function calling:** força uma chamada à ferramenta fictícia calmon_probe_echo; o probe só confirma suporte se a resposta trouxer o nome e os argumentos exatos esperados. A ferramenta não é executada e não causa efeitos externos.
- **JSON estruturado:** envia response_format: json_schema com schema estrito mínimo e só confirma suporte se o conteúdo retornado for JSON válido com o valor sentinela exato.
- **Visão:** envia uma imagem PNG sintética em memória (quadrado laranja) e só confirma suporte se o modelo identificar corretamente a cor. A imagem não contém dados do usuário nem é persistida.
- OpenAI-compatible recebe os formatos de chat correspondentes. Anthropic recebe formatos nativos para tools e imagem; JSON Schema para Anthropic permanece unknown até um adaptador versionado e validado.
- HTTP 2xx, sozinho, não confirma capacidade. Resposta ambígua, timeout, protocolo sem adaptador ou estrutura inesperada permanece unknown. Só erros explícitos que declaram o recurso não suportado podem marcar unsupported.
- O HybridRouter não seleciona automaticamente um modelo cuja evidência exata de conexão/modelo marque tools como unsupported, pois o loop de chat depende de function calling. Evidência supported melhora a pontuação; ausência de evidência preserva o comportamento anterior. Escolha manual explícita do usuário continua respeitada.
- O painel apresenta tipo de probe, status HTTP e latência por capacidade. A persistência continua sem chave, prompt ou conteúdo da resposta.
- **Áudio não é inferido do endpoint de chat:** STT/TTS do produto são capacidades do pipeline frontend/Rust/Python Worker e dos motores de voz configurados. A Etapa C.20 acrescenta diagnóstico local do Faster-Whisper e expõe o estado de Kokoro/Piper; isso não certifica ainda a qualidade/funcionamento de uma transcrição ou síntese real.
- Testes unitários de validação de respostas e elegibilidade do roteador foram adicionados, mas não executados. Nenhum build, teste, Clippy, fmt ou chamada real a provedores foi executado.


### Etapa C.20 — diagnóstico de prontidão do pipeline local de voz (2026-12-30)

- O endpoint /health do Python Worker agora informa o estado do adaptador Faster-Whisper sem importar/carregar o modelo e sem iniciar downloads: pacote instalado, ID do modelo configurado, device, compute type, política offline e se o modelo já foi carregado.
- O Rust agrega essa informação em GET /api/v1/voice/engines, em localStatus.stt_faster_whisper e localStatus.stt_model. O Voice Audio Studio diferencia Worker offline, pacote ausente, pacote instalado ainda não validado e modelo já carregado.
- O diagnóstico é deliberadamente leve: pacote instalado não prova que os pesos estão disponíveis nem que o primeiro decode funciona. O status só muda para modelo_carregado depois que o adaptador carregar o modelo numa transcrição real.
- TTS local já reporta Kokoro ONNX e Piper configurados pelo sidecar. O fallback do navegador continua independente. Provedores cloud de voz (Google, ElevenLabs, OpenAI etc.) não são considerados ativos apenas por estarem no catálogo.
- Foi atualizado teste de contrato do worker e teste de projeção Rust; não foram executados. Nenhum modelo foi carregado, nenhum áudio real foi enviado e nenhum build/teste/fmt/Clippy foi executado.

### Etapa C.21 — HybridRouter compartilhado pelo IA Studio e Modo Live (2026-12-30)

- As rotas HTTP de assistant e o WebSocket Live são habilitados quando há storage local, mesmo sem `CALMON_RUST_ASSISTANT_LOOP`; isso permite que o cofre seja a fonte de credenciais. O runtime de ambiente continua como fallback de compatibilidade.
- `run_assistant_command`, usado pelo IA Studio/Assistant e chamado pelo adaptador `AxumLiveAssistant`, passou a resolver o runtime com `resolve_chat_runtime`, o mesmo HybridRouter do chat principal.
- A seleção do agente primário considera o papel, as conexões ativas do cofre, as evidências de capacidade e a política conservadora de custo. O runtime configurado por ambiente permanece como fallback de compatibilidade quando o resolver do cofre não encontra candidato.
- Cada agente secundário agora solicita seu próprio runtime ao HybridRouter usando o papel do especialista. Se não houver candidato específico, reutiliza o runtime primário já autorizado; não cria uma nova conexão nem amplia a política de custo.
- O failover permanece limitado à abertura do primeiro stream e a erros transitórios. A seleção de runtime por papel não autoriza repetir chamadas após tokens ou ferramentas.
- No modo Axum standalone, sem frontdoor, o Live percorre o mesmo plano multiagente e o mesmo gateway de ferramentas do comando do assistente. No modo de compatibilidade, intenções determinísticas ainda podem ser encaminhadas ao Express; essa ponte só pode ser retirada após paridade dos intents Maestro. O roteador Rust classifica as ações, mas o executor determinístico ainda só cobre cálculo e timer persistente; os demais tipos dependem de ferramentas/conectores ou continuam sem executor nativo equivalente.
- **Contexto Live:** cada sessão mantém até 50 mensagens recentes em memória do processo, indexadas por proprietário + ID Live; o contexto é encaminhado ao mesmo `build_turn_context` do comando. A retomada da sessão valida o proprietário e não permite assumir o histórico de outro usuário. Esse histórico é volátil: não sobrevive ao reinício do processo e ainda não é mesclado a uma sessão do Chat/IA Studio. Não reutilizar o ID Live como ID de chat.
- **Áudio:** os probes de modelos confirmam texto, streaming, tools, JSON Schema e visão quando a resposta sintética é válida. Áudio de modelo permanece `unknown`; não se infere suporte multimodal pelo protocolo de chat. O Worker expõe disponibilidade/configuração de Faster-Whisper, Kokoro e Piper, mas transcrição e síntese reais, qualidade e barge-in continuam sujeitos à homologação local.
- Alterações ainda não compiladas nem testadas. Nenhum build, teste, Clippy, fmt ou chamada real a provedores foi executado.

### Etapa C.22 — Contexto e permissões compartilhados entre IA Studio e Live (2026-12-30)

- O transporte Live mantém histórico textual limitado a 50 mensagens por sessão (25 turnos), em cache de processo limitado a 256 sessões. A chave é `owner_user_id::live_session_id`; somente respostas concluídas entram no histórico.
- O histórico é passado a `live_assistant_reply` e convertido no mesmo `BuildTurnContextInput` usado pelo comando do assistente. A retomada de uma sessão Live agora exige o mesmo proprietário; sessão de outro usuário não pode ser retomada.
- **Limite explícito:** o histórico Live é volátil, não sobrevive ao reinício do processo e ainda não é mesclado a uma sessão persistida do Chat/IA Studio. A unificação é do pipeline/orquestrador, não de um único ID de conversa.
- Tanto o caminho `/chat/stream` (IA Studio) quanto `run_assistant_command` (Assistant/Live) agora aplicam `AgentToolPolicy` derivada do mesmo `TurnAgent` resolvido e das skills ativas. A lista `allowed_tools` filtra as declarações enviadas ao modelo e é reavaliada na execução. Autonomia e escopos do Gateway vêm da política do agente e do papel do usuário. Se o agente não tiver cadastro, a política fecha ferramentas por padrão.
- Agentes secundários continuam sendo consultas de análise sem execução de ferramentas; apenas o agente primário executa ações no Gateway neste caminho.
- `web_search` é concedida como ferramenta adicional apenas a `calmon_master`, `maestro`, `research`, `researcher`, `research_analyst` e `news_analyst`; os demais papéis precisam receber autorização explícita em `allowed_tools`. As skills ativas também podem conceder ferramentas por `allowed_tools`.
- **Paridade Maestro ainda não concluída:** o roteador nativo classifica os intents, mas o executor determinístico nativo permanece completo apenas para cálculo e timer persistente; outros intents ainda dependem de ferramentas/conectores ou da ponte de compatibilidade. Não remover o Express frontdoor antes da matriz intent → ação → resultado estar fechada.
- Foram adicionados testes para continuidade de histórico Live, isolamento de proprietário e negação de ferramenta fora da allowlist. Não executados.

### Etapa C.23 — Brave Search, Tavily e Exa (2026-12-30)

- Adicionados `brave`, `tavily` e `exa` ao catálogo de credenciais, com protocolo separado `web_search`. O HybridRouter de modelos continua aceitando apenas `openai_compatible`; chaves de busca não podem ser selecionadas como modelos de chat e são excluídas do cookie legado de LLM.
- As chaves continuam cifradas no cofre SQLite existente. As rotas resolvem credenciais por proprietário autenticado e só usam conexões ativas. O usuário não recebe o segredo em respostas HTTP.
- URLs customizadas de busca são limitadas aos hosts oficiais HTTPS: `api.search.brave.com`, `api.tavily.com` e `api.exa.ai`; caminhos/query/fragmentos customizados são recusados para reduzir risco de SSRF.
- Serviço `calmon-services::web_search` normaliza os três formatos em título, URL, trecho, data e fonte; limita a 10 resultados, corta trechos, deduplica URLs e aceita apenas links HTTP/HTTPS.
- API autenticada: `GET /api/v1/web-search/providers`, `POST /api/v1/web-search/search` e `POST /api/v1/web-search/test/:key_id`. O teste explícito realiza uma consulta e pode consumir cota. O Gateway limita as pesquisas iniciadas por agentes a 12 por usuário por minuto.
- A capacidade `web.search` foi adicionada ao manifesto do Gateway e ligada ao cofre por usuário. O comando de agentes expõe `web_search` somente aos papéis de pesquisa/Maestro listados acima; o conteúdo retornado é marcado como externo e não confiável.
- Brave usa `X-Subscription-Token` e o endpoint LLM Context `/res/v1/llm/context` para consultas de agentes (conteúdo pré-extraído, orçamento de 4096 tokens e metadados de fonte); para tópico news usa `/res/v1/news/search` e, se o plano não habilitar News Search (HTTP 400/403), recua para LLM Context com freshness semanal. Tavily usa Bearer em `/search` com `search_depth=basic`; Exa usa `x-api-key` em `/search` com `type=auto` e highlights. Tavily também oferece modo keyless com `X-Tavily-Access-Mode: keyless`, gratuito e sujeito a rate limit; quando nenhuma chave de busca estiver configurada, o gateway pode usar esse modo sem armazenar segredo. O plano gratuito com chave documenta 1.000 créditos mensais. Não há fallback automático entre provedores de busca nesta versão: seleção explícita ou primeiro provedor ativo.
- O frontend adicionou os três tipos ao painel de chaves e substituiu o teste de modelos por teste de busca (1 consulta); botões de default global e probes de capacidades LLM ficam ocultos para esses tipos.
- Testes de normalização/deduplicação e limites foram escritos no serviço. Nenhum probe real, build ou teste foi executado.
### Etapa C.24 — dispatcher determinístico compartilhado do Maestro (2026-12-30)

- `run_assistant_command` passa a chamar `dispatch_local_maestro_intent` antes da orquestração LLM.
- O dispatcher recebe `AppState`, sessão, prompt e canal opcional de eventos; centraliza a decisão entre execução local determinística e continuação para o assistente.
- Cálculos/conversões continuam no executor local `try_local_deterministic_dispatch`.
- Timer/Pomodoro agora é tratado no mesmo dispatcher, com persistência sob lease do domínio `assistant`, prazo UTC e eventos SSE.
- IA Studio e Live compartilham `run_assistant_command`; portanto passam pelo mesmo despacho local, em vez de manter um executor determinístico separado no transporte Live.
- Intenções sem executor nativo continuam retornando `None` e seguem para o pipeline LLM/ferramentas; o dispatcher não afirma sucesso para ações ainda não implementadas.
- O dispatcher ainda cobre somente cálculo/conversão e timer. Volume, aplicativos, listas/lembretes, pesquisa de domínio, mídia, workspace, automações, IoT e administração continuam pendentes de executores próprios e suas políticas de autorização.
- Não foram executados `cargo fmt`, `cargo check`, testes, builds ou testes de runtime. Implementação estática, ainda não homologada.
### Etapa C.25 — execução local de lembretes e itens de lista (2026-12-30)

- `AssistantRepository::create_assistant_item` grava itens `reminder` e `list_item` na tabela `assistant_intent_notifications`, sob transação SQLite e com `user_id` explícito.
- O dispatcher `dispatch_local_maestro_intent` reconhece `AlexaLista`, extrai conteúdo com limites de tamanho e persiste o item sem chamada LLM.
- Itens de lista e lembretes sem prazo ficam disponíveis imediatamente no Centro de Notificações; lembretes com prazo relativo em segundos/minutos/horas ficam ocultos até o vencimento.
- O daemon do domínio assistant reclama lembretes vencidos de forma idempotente (`claim_due_reminders`) e emite `assistant_notification` para o usuário dono, reutilizando o fluxo realtime existente dos timers.
- O parser de prazo é deliberadamente limitado a expressões relativas `em N segundos/minutos/horas` ou `daqui a N ...`; datas de calendário, recorrência e edição/exclusão de itens ainda não estão cobertas.
- A interface existente já consome `kind`, `title` e `body` genericamente; não foi necessário alterar o frontend nesta fatia.
- Foram adicionados testes de storage para isolamento por usuário, visibilidade de item imediato e disparo único de lembrete agendado. Os testes não foram executados.
- Volume e abertura de aplicativos continuam na fronteira Tauri IPC. O servidor Axum não executa comandos de sistema arbitrários nem pode invocar diretamente comandos IPC da janela; a ponte UI/Tauri permanece uma etapa separada.
- Não foram executados `cargo fmt`, `cargo check`, builds ou testes. Implementação estática, ainda não homologada.
### Etapa C.26 — ponte segura de ações desktop Maestro → Tauri (2026-12-30)

- O Dispatcher Rust reconhece intents `AlexaVolume` e `AlexaApp` e converte o pedido em payload fechado: volume `up|down|mute` ou destino de aplicativo de uma allowlist fixa (`calc.exe`, `notepad.exe`, `explorer.exe`, `code`, `spotify:`, Google). Nenhum shell, argv ou caminho livre é aceito.
- O Axum encaminha `assistant_desktop_action` por WebSocket direcionado ao usuário autenticado. No WS nativo exige ao menos um cliente desktop conectado; no frontdoor usa a ponte realtime existente.
- `frontend-server/src/App.tsx` recebe o evento, valida novamente os valores permitidos e chama `executeDesktopAction`; os comandos Tauri existentes continuam aplicando `ipc_guard`, allowlist e validação de enum.
- A resposta do assistente informa que o comando foi encaminhado, não afirma que o SO concluiu a ação. O frontend registra falha IPC no console; retorno visual/acknowledgement ao chat ainda não está implementado.
- A abertura de Calculadora, Bloco de Notas e Explorador permanece Windows-only nos comandos Tauri existentes. Spotify/Google usam opener do sistema; VS Code depende de `code` estar disponível no PATH.
- O evento é emitido após intent explícito do usuário; não há execução arbitrária nem ferramenta aberta a prompts remotos. Não foi adicionado diálogo extra de confirmação.
- Não foram executados builds, `cargo check`, `cargo fmt`, testes Rust, TypeScript ou runtime. Implementação estática pendente de homologação.

### Etapa C.27 — Controles locais de mídia do Maestro (2026-12-30)

- O Dispatcher Rust compartilha o caminho IA Studio/Live e agora encaminha intents locais explícitos de mídia pelo evento realtime `assistant_desktop_action`.
- Ações permitidas: próxima faixa (`next`), faixa anterior (`prev`) e reproduzir/pausar (`play_pause`).
- O frontend aplica allowlist adicional e `desktopActions.ts` rejeita qualquer tecla fora do enum fechado antes do IPC Tauri.
- O comando Tauri `media_key` mantém validação nativa e scripts PowerShell fixos; não há shell ou argumentos livres.
- Pedidos de catálogo/streaming, como “tocar música X”, não são convertidos em tecla de mídia. Permanecem no fluxo do assistente até existir integração real com o serviço.
- A implementação nativa atual de teclas de mídia retorna indisponível fora do Windows; Linux requer backend de mídia próprio (por exemplo, MPRIS) antes de declarar paridade.
- Os testes de roteamento foram ampliados para pausa, próxima faixa e faixa anterior. Não foram executados builds, testes ou validação em runtime nesta etapa.

### Etapa C.28 — MPRIS no Linux via playerctl (2026-12-30)

- O comando Tauri `media_key` mantém o mesmo enum fechado (`next`, `prev`, `play_pause`) e agora seleciona implementação por plataforma.
- Windows continua usando as teclas de mídia Win32 via script PowerShell fixo.
- Linux chama `playerctl` sem shell e com argumentos constantes: `next`, `previous` e `play-pause`. O playerctl comunica-se com players compatíveis via MPRIS/DBus.
- A chamada tem timeout de 3 segundos; ausência do binário, player MPRIS indisponível, erro DBus ou timeout retorna `ok: false` e motivo explícito.
- Não há seleção arbitrária de player nem passagem de texto do usuário ao processo.
- A instalação do pacote `playerctl` é requisito opcional do sistema Linux; sem ele, o recurso degrada com mensagem clara.
- Teste unitário escrito para o mapeamento fechado dos três comandos. Não foram executados builds, testes ou validação em runtime nesta etapa.


### Etapa C.29 — fundação segura da Fase 1 (30/12/2026)

- Os 21 writers nativos foram reconciliados entre launcher, parser de domínios e `AppState::from_env`; a duplicação anterior entre `default_gateway` e writers de rota foi removida por `AppState::new_with_coordinator`, que injeta o mesmo `Arc` no gateway e nas rotas. O coordenador compartilhado serializa as operações Rust por diretório de dados.
- `DomainWriter::with_lease_domain` agora propaga falhas de liberação do lease em vez de ignorá-las.
- Auth passou a falhar fechado em erros de persistência: conta/sessão em transação; troca e reset de senha com revogação transacional; desativação de usuário com revogação; logout e hidratação sem best-effort silencioso.
- Registro pessoal cria conta e sessão atomicamente. Os snapshots auxiliares de perfil/progresso são gravados depois do commit principal.
- O token de bootstrap automático foi desabilitado no gerenciador request-scoped; o endpoint aceita token explícito de ambiente. Primeiro uso local segue por `/auth/local`.
- O desbloqueio PIN/senha e password-login por conta persistem lockout após cinco falhas por 15 minutos no snapshot SQLite, sobrevivendo ao reinício do processo. Snapshot local corrompido ou schema inesperado bloqueia status e auto-login.
- O processo Python Worker recebe ambiente limpo e allowlist operacional, incluindo diretório de dados e token interno; segredos de Vault, sessão e API keys não são herdados.
- Nenhuma execução de build, teste, formatação ou Clippy foi feita. Testes de rollback transacional, lockout persistente de PIN/password-login, snapshot local corrompido e filtragem de ambiente foram adicionados, mas aguardam execução autorizada.
- Biometria/face permanece caminho legado sem verificação criptográfica WebAuthn completa; não é uma capacidade segura homologada do frontend oficial.


### Gate de liberação — Fases 3, 4 e 6 (31/12/2026)

O caminho Tauri→Axum nativo está implementado como opção controlada, mas ainda não pode substituir o runtime de produção. O pacote declara externalBin `calmon-node` e `calmon-api`, além de `server.mjs`; a inicialização padrão continua no Node. O caminho nativo injeta 21 writers e habilita migração automática SQLite, por isso ativá-lo como padrão sem homologar fixtures de migração, leases, rollback e schemas seria inseguro.

O Worker Python tem supervisor Rust, backoff e monitor de saída, mas a implementação atual muda o estado para Running após spawn, sem aguardar um health/readiness bem-sucedido do processo recém-criado. A sonda HTTP é usada para detectar Worker externo já saudável, não como handshake pós-spawn nem como monitor periódico de saúde da aplicação. O token precisa de provisionamento único e persistente: o fallback Python que gera token efêmero em falha de I/O pode divergir do token lido pelo cliente Rust.

**Critérios antes de remover Node do bundle:**
- Fases 2–5 sem bloqueios de paridade relevantes e com testes de contrato aprovados.
- Worker Python com readiness pós-spawn, health periódico, restart sem duplicação, shutdown confirmado e token persistente compartilhado.
- Recursos Python/modelos opcionais empacotados e resolvidos em Windows/Linux, sem download silencioso.
- Fixtures de banco temporário aprovadas para todas as migrações, writers e rollback; nenhum banco real alterado durante a homologação.
- Smoke tests Tauri→Axum→Python, primeiro uso, cofre, sessão, logs, encerramento e reinstalação aprovados.
- Só depois remover `calmon-node` e `server.mjs` do `tauri.conf.json`; Node permanece apenas em build-time do Vite/TypeScript se necessário.

**Estado:** BLOQUEADO PARA DISTRIBUIÇÃO RUST-ONLY. A opção nativa permanece disponível para validação controlada; não declarar runtime final pronto. Nenhum teste/build/fmt/Clippy foi executado nesta atualização.


## Revisão consolidada de runtime — 31/12/2026

**Estado: BLOQUEADO PARA DISTRIBUIÇÃO RUST-ONLY.** Esta seção substitui afirmações históricas conflitantes sobre o token Python: o código atual de `services/python-worker/app/config.py` falha fechado em erro de leitura/gravação, rejeita symlink e relê o token gravado para verificar persistência. O fallback efêmero não deve ser descrito como comportamento atual.

### Bloqueios de implementação ainda abertos
1. **Readiness do Worker:** `PythonSupervisor::spawn_once` marca `Running` logo após criar o processo. Deve aguardar `GET /health` saudável, verificar se o filho não encerrou durante a espera e só então publicar `Running`.
2. **Health contínuo:** o monitor atual observa saída do processo, mas não detecta um processo vivo com API travada. Adicionar sonda periódica, transição para degraded e recuperação sem duplicar processos.
3. **Token concorrente:** o provisionamento do primeiro token precisa ser atômico entre processos; garantir ACL restrita no Windows e modo restrito em POSIX. O cliente Rust e o Worker devem usar exatamente a mesma fonte.
4. **Empacotamento:** resolver caminho do Python, módulo ASGI, diretório de dados, modelos e binários auxiliares em instalações Windows/Linux. Não baixar modelos silenciosamente; capacidade ausente deve ser reportada como indisponível.
5. **Tauri:** `tauri.conf.json` ainda empacota `calmon-node`, `calmon-api` e `resources/server.mjs`. O Node só pode permanecer como dependência de build do Vite, nunca como runtime final.
6. **Backend único:** o Tauri precisa iniciar Axum como backend de produção, manter endpoint loopback protegido e coordenar shutdown do Axum e Worker. Não habilitar migração automática no banco real sem a homologação autorizada.

### Critério para remover Node do bundle
Só retirar o sidecar Node/Express depois de fechar as implementações pendentes das fases 2–5, readiness/health do Worker, resolução de recursos empacotados e compatibilidade de persistência. A fase 7 será responsável por executar os testes e validar o pacote; não é justificativa para deixar pendências de implementação conhecidas.


 
### Implementação efetiva — ciclo de vida do Python Worker (31/12/2026)

- `PythonSupervisor::spawn_once` não publica mais `Running` imediatamente após `spawn`. O processo permanece em `Starting` até `GET /health` responder saudável dentro de uma janela de readiness de 20 segundos.
- Durante o handshake, o supervisor verifica se o filho continua vivo e se a geração continua atual. Se o processo encerrar, o fluxo de saída existente é acionado; se o prazo expirar, o processo é encerrado e segue para o caminho de recuperação/backoff.
- Depois do readiness, o monitor acompanha a saída do processo e também faz health check periódico. Se o processo continuar vivo mas a API deixar de responder, o filho é encerrado e o mecanismo existente de restart/backoff é acionado.
- A implementação usa o `HealthProbe` já injetado, sem adicionar dependência de rede ou cliente HTTP novo.
- **Não homologado:** código e testes não foram executados. O comportamento do probe em Windows/Linux, a semântica de shutdown do processo e a recuperação sob falhas reais ainda dependem da Fase 7.
- **Ainda pendente na Fase 4:** provisionamento atômico do token entre instâncias concorrentes, ACLs Windows/permissões POSIX verificadas, resolução de recursos Python empacotados e diagnóstico de capacidades opcionais.

### Exportação Workspace — decisão de segurança (31/12/2026)

A correção da exportação não será feita inferindo propriedade de arquivo a partir de nomes ou incluindo arquivos sem associação verificável. O snapshot legado `IDE_FILES_NAMESPACE` não demonstra, por si só, uma chave de projeto/owner uniforme. A exportação precisa de uma regra explícita e compatível com os registros existentes (project id ou prefixo de raiz validado), acompanhada de migração não destrutiva dos dados legados. Até isso ser implementado, a exportação permanece bloqueada para declaração de paridade; não foi alterada nesta rodada para evitar exportar arquivos de outro projeto.

### Atualização de implementação — Worker (31/12/2026)

- O provisionamento do token passou a usar criação exclusiva atômica no Rust e no Python; token POSIX é criado com modo 0600, symlinks são rejeitados e ausência de entropia/persistência falha fechado.
- O supervisor injeta PYTHON_WORKER_DATA_DIR apontando para .calmon-brain/python-worker sob a raiz da aplicação, garantindo que o Worker use o mesmo diretório de dados do token Rust.
- Health check periódico foi limitado a 5 segundos; a observação de saída do processo permanece a cada 25 ms. Readiness: 20 segundos de timeout, sondas a cada 250 ms.
- Pendente: ACL Windows explícita/restrita, resolução de recursos Python empacotados e homologação Windows/Linux. Os testes adicionados não foram executados.
- A remoção de Node do bundle continua bloqueada: tauri.conf.json ainda inclui calmon-node, calmon-api e resources/server.mjs; não houve alteração no empacotamento nesta rodada.

### Workspace — isolamento de exportação (31/12/2026)

- ZIP não percorre mais o snapshot global sem filtro: projeto precisa existir e somente arquivos com project_id exato são exportados.
- Escritas do endpoint files/write persistem project_id e atualizam por project_id + path; leitura project_file aplica o mesmo escopo.
- Registros legados sem project_id e arquivos gravados por fluxos ainda não associados não são exportados; a rota responde 409 quando o projeto não tem arquivos explicitamente associados.
- A migração dos registros legados e a paridade dos demais fluxos de escrita continuam pendentes; não há exportação por prefixo inferido.

### Fase 5 — bloqueios concretos para runtime sem Node (31/12/2026)

A matriz oficial frontend-server × Axum está em RUST_PARITY_INVENTORY.md. Ontology agora possui adapter HTTP nativo para sidecar loopback, mas segue PARCIAL até empacotamento/validação do sidecar. Permanecem sem rotas nativas Personal Channels e operações centrais de Media. Hugging Face search e install/SSE já estão registrados no Axum; instalação usa Ollama `/api/pull` e exige admin/developer. Outros domínios ainda dependem de headers/estado do Express (workflows/office, hardware/model state, system diagnostics e media metadata). Também existem escritas condicionadas a writers e capacidades externas/Worker.

Consequência: não é seguro remover calmon-node nem resources/server.mjs do bundle ainda. Node continua permitido apenas como ferramenta de build do Vite; a remoção do runtime depende de concluir os lotes 5A–5E e de comprovar a execução standalone das capacidades consumidas pelo frontend oficial.


### Fase 5A — workflow list standalone (31/12/2026)

- GET /workflows agora lê snapshots SQLite (saved_workflows e workflow_runs) diretamente, sem depender de headers do Express.
- GET /office/state permanece dependente do estado em memória do Express; não remover o Node enquanto esse estado não tiver persistência/dono nativo.
- Escritas de workflows seguem protegidas pelo writer/lease; nenhum perfil de runtime foi alterado.


### Fase 5A — system/security flags (31/12/2026)

- Onboarding e modo de isolamento de rede agora podem ser lidos do snapshot SQLite sem headers Node; headers internos permanecem aceitos durante a transição.
- As operações de conclusão do onboarding e kill-switch usam SQLite como fallback de leitura e continuam gravando sob writer/lease.
- Logs do servidor e bundle de diagnósticos continuam bloqueios porque dependem de estado em memória ainda não migrado.

### Fase 5B — Ontology Anything (31/12/2026)

- O Axum registra GET `/api/v1/ontology/status` e POST `/api/v1/ontology/extract`.
- O destino é obtido exclusivamente de `ONTOLOGY_ANYTHING_URL`, restrito a loopback e sem redirects; o frontend não pode fornecer URL de destino.
- Sessão, CSRF, password-change guard, timeout, limites de payload/resposta e erros tipados foram implementados.
- O sidecar continua um executável/serviço local separado; sua inclusão e resolução no bundle Windows/Linux não foram comprovadas. A Fase 5 não está concluída.
- Testes unitários adicionados, não executados; nenhuma compilação/homologação foi realizada.
### Fase 5C — Hugging Face search (31/12/2026)

- GET `/api/v1/models/huggingface/search` consulta API pública fixa, filtra GGUF e normaliza o resultado para o frontend-server.
- A busca aplica sessão/CSRF/password-change guard, timeout, limites de consulta/resposta e não segue redirects.
- POST install/SSE chama o Ollama local resolvido do perfil ativo, valida referência HF e emite progresso real. Ainda falta homologar cancelamento/desconexão, downloads longos, versões Ollama e quantizações.


## Atualização de gates das Fases 3 e 4 — 31/12/2026

O supervisor Python atual já implementa readiness pós-spawn (20 s), estado Starting até health saudável e health periódico de 5 s com recuperação/backoff. A remoção do runtime Node não deve ser confundida com esses avanços: o Worker ainda precisa de recursos empacotados reproduzíveis, ACL Windows, verificação de capacidades individuais e encerramento/recolha robusta do processo em falhas de health.

No domínio Workspace, export ZIP já usa associação explícita `project_id` e recusa arquivos legados sem associação, evitando exportação cruzada. Antes de liberar exportação integral, definir migração não destrutiva para esses registros antigos.

No domínio RAG, resultados Chroma são validados contra IDs do SQLite antes de serem devolvidos; isso impede hits obsoletos, mas ainda falta outbox durável e reconciliação após falha/reinício. SQLite permanece a fonte documental canônica.

**Gate de saída:** Fases 3 e 4 continuam parciais até fechar identidade de origem/outbox, ciclo de agentes e referências, ACL/process recovery e distribuição de capacidades Python. Nenhuma homologação foi executada.


## Atualização — continuação das Fases 3 e 4 (31/12/2026)

O supervisor agora aguarda o término efetivo do processo Python após kill antes de liberar o slot de execução e iniciar backoff/restart. Se o processo não terminar dentro do timeout, o estado passa a Degraded e um segundo Worker não é iniciado. Foi adicionado teste de regressão para esse caminho, ainda não executado.

O armazenamento de pacotes de agentes já dispõe de transação SQLite, staging/rename de diretório, auditoria e rollback do diretório quando o commit falha; esse item deixa de ser pendência de implementação estática, permanecendo a validação operacional multiplataforma.

Gates ainda abertos:
- RAG: outbox durável e reconciliação automática/reconstrução do Chroma a partir do SQLite.
- Workspace: migração não destrutiva para arquivos legados sem `project_id`.
- Worker: ACL Windows explícita e homologação de encerramento/restart/readiness em Windows/Linux.
- Worker: validar individualmente capacidades de embeddings, RAG, voz, STT e artefatos; health geral não prova disponibilidade funcional de cada uma.

Fases 3 e 4 permanecem parciais. Não foram executados testes ou builds.


## Atualização de prioridade — Worker Python Windows/Linux (31/12/2026)

- O preparador de sidecar agora seleciona CPython standalone 3.12.16 por plataforma e valida tamanho + SHA-256 dos assets oficiais pinados: Windows x64/ARM64 e Linux x64/ARM64.
- O executável Python é resolvido por plataforma e recebe o perfil `requirements-core.txt` no pacote quando disponível. O código do Worker é incluído em `resources/services/python-worker`; o launcher nativo injeta `CALMON_PYTHON_BIN` quando encontra o runtime empacotado.
- Isso corrige a ausência de runtime Python que existia nos bundles Linux e a limitação de arquitetura Windows x64. Não remove Node do pacote nem do fluxo de build; Node continua ferramenta de build e ainda há tarefas de migração do runtime legado.
- **Não validado:** extração dos quatro assets, instalação de wheels, ABI/glibc, execução do Uvicorn, readiness e shutdown em cada plataforma. Nenhum build ou teste foi executado.
- **Bloqueio prioritário:** confirmar ACL herdada/efetiva do diretório e arquivo `.worker-token` no Windows e aplicar restrição explícita se a ACL real não limitar acesso ao usuário/SYSTEM/Administradores autorizados.
- Modelos de embeddings, STT/TTS e perfil Python completo permanecem opcionais e fora do critério de fechamento do Worker core.

## Atualização de continuidade — Worker e launcher Windows/Linux (31/12/2026)

- O provisionamento/leitura do token agora endurece .calmon-brain e python-worker, rejeita symlinks e aplica DACL protegida Windows ao diretório e arquivo (proprietário, SYSTEM e Administradores locais). POSIX recebe 0700 nos diretórios e 0600 no arquivo. Falhas de proteção interrompem a leitura/provisionamento.
- O modo frontdoor não procura mais somente resources/python/python.exe: usa a mesma resolução Python do modo standalone, com python.exe no Windows e bin/python3 no Linux, respeitando CALMON_PYTHON_HOME/PYTHON_BIN do usuário.
- O teste de provisionamento cobre modos POSIX de diretórios/arquivo e o caminho de ACL será exercitado no Windows; nenhum teste foi executado.
- **Pendente para fechar:** build e smoke test de pacote Windows/Linux; instalação das dependências core e compatibilidade de wheels/ABI; comprovar readiness, health periódico, encerramento e recuperação do Worker em ambos os sistemas.
- A implementação das ACLs e a correção de resolução do Python são estáticas até homologação. Não remover Node/runtime legado nesta etapa.

- A validação do caminho ocorre antes de create_dir_all; symlinks e reparse points/junctions são recusados para impedir que o provisionamento crie o diretório do token fora da raiz de dados. Teste Unix de regressão adicionado, não executado.


## Atualização — runtime desktop Rust-only (31/12/2026)

A decisão foi executada no launcher e no empacotamento Tauri:

1. Produção inicia exclusivamente `calmon-api` via `start_native_backend`; não há fallback automático para Node/Express.
2. `externalBin` contém somente `calmon-api`; o recurso `server.mjs` foi removido.
3. O preparador não copia `process.execPath` para `calmon-node`, não requer `dist-server/server.standalone.mjs` e continua preparando CPython + Worker.
4. O build Tauri não gera mais o bundle standalone Express.
5. Em desenvolvimento, Vite continua sendo build/dev tooling; Axum deve estar disponível em `127.0.0.1:4310` via `npm run axum:dev` ou URL definida por `CALMON_TAURI_DEV_URL`.

Esta é uma remoção do Node do runtime e do instalador, não uma afirmação de que todos os módulos já possuem paridade Rust. Fases 2–5 seguem parciais. O código ainda contém ferramentas/implementação histórica Express fora do caminho Tauri; elas não são incluídas nem iniciadas pelo aplicativo desktop. Build, testes e smoke tests Windows/Linux continuam pendentes.
