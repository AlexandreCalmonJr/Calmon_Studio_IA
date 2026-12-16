# Fase 5 — SQLite, SQLx e camada de persistência (plano)

**Regra da fase:** um escritor por banco a cada instante (ADR-008). Nenhuma etapa avança sem passar pela porta de aprovação anterior.
**Estado de partida:** Node (`node:sqlite`) é o único escritor; Rust (`calmon-storage`) lê em modo read-only. Linha de base: `bench-results/sqlite-baseline-2026-12-15.txt` (p95 geral 0,849 ms).

---

## Visão geral das etapas

```
0. Preparação e inventário
1. Contratos de repositório            → Porta G1
2. Testes de equivalência              → Porta G2
3. SQLx em ambiente temporário         → Porta G3
4. Comparação Node × Rust              → Porta G4
5. Concorrência (lease/epoch)          → Porta G5
6. Recuperação (corrupção/falha)       → Porta G6
7. Backup e verificação               → Porta G7
8. Migração controlada (piloto)        → Porta G8
9. Validação de integridade           → Porta G9
10. Remoção da implementação antiga    → Porta G10
```

Cada porta exige evidência anexada (relatório, números, diff) e aprovação explícita antes da etapa seguinte.

---

## Etapa 0 — Preparação e inventário

**Objetivo:** congelar o estado atual como referência.

- Gerar banco de referência a partir do código atual (schema + dados sintéticos do benchmark + dados reais anonimizados, se houver).
- Registrar `PRAGMA user_version`, versão da `schema_migrations`, lista de tabelas/índices/triggers e `quick_check`.
- Fotografar as quatro fontes de schema (DDL, `schema_migrations`, `user_version`, ALTERs ad-hoc) em um documento único.
- Reexecutar `npm run bench:sqlite` 3× e registrar mediana do p95.

**Saída:** `docs/referencia/FASE5_INVENTARIO_SCHEMA.md` (a criar) + 3 execuções do benchmark.

---

## Etapa 1 — Contratos de repositório

**Objetivo:** definir a interface que todo domínio implementa, independente do motor.

Contrato mínimo por domínio:

```
interface <Dominio>Repository {
  // leitura
  getById(id): T | null
  list(filtro, paginação): T[]
  // escrita
  insert(input): T
  update(id, patch): T
  delete(id): boolean
  // transação
  transact<T>(fn: (tx) => T): T
  // diagnóstico
  explain(query): plano
}
```

Regras do contrato:
- Tipos de retorno idênticos entre implementação Node e Rust (mesmos campos, mesma ordem de serialização, mesmos `null`).
- Erros mapeados por categoria (`not_found`, `conflict`, `validation`, `busy`, `corrupt`, `io`), nunca por mensagem livre.
- Nenhum contrato expõe handle de banco, SQL cru ou `PRAGMA`.
- Toda escrita passa por `transact` quando toca mais de uma tabela.

**Porta G1:** contratos revisados e aprovados; nenhum repositório de produção alterado ainda.

---

## Etapa 2 — Testes de equivalência

**Objetivo:** provar que Node e Rust produzem o mesmo estado observável.

- Suite rodando as duas implementações contra bancos cópia idênticos (seed determinístico).
- Comparação camada por camada: linhas retornadas, ordem, tipos, `updated_at`, `changes()`, estado final de `quick_check`, `user_version` e tamanho lógico.
- Casos obrigatórios: vazio, 1 registro, volume do benchmark, acentos/pt-BR, strings longas, JSON inválido, FK em cascata, conflito de PK (inclui a colisão de id de `audit_logs`), transação abortada no meio, concorrência leitura×escrita.
- Normalização apenas de campos voláteis (timestamp gerado, id aleatório) com regra explícita.

**Porta G2:** 100% dos casos verdes; divergências documentadas com decisão (corrigir ou manter quirk).

---

## Etapa 3 — SQLx em ambiente temporário

**Objetivo:** provar a camada SQLx sem tocar o banco real.

- Implementar o repositório Rust do domínio piloto com `sqlx::SqlitePool` (write pool `max_connections=1` por processo escritor; read pool separado).
- Banco temporário em `%TEMP%` criado a partir do schema de referência.
- Aplicar os mesmos PRAGMAs de conexão do Node (WAL, `synchronous=NORMAL`, `busy_timeout`, `foreign_keys`, `cache_size`, `mmap_size`).
- Nenhuma DDL própria: Rust lê o schema como está (a consolidação de migrations é pré-requisito da Etapa 8).
- Testar `BEGIN IMMEDIATE`, rollback, `busy_timeout`, `SQLITE_BUSY` e `query_only` no pool de leitura.

**Porta G3:** testes Rust verdes em banco temporário; nenhuma conexão de escrita aberta no banco real.

---

## Etapa 4 — Comparação

**Objetivo:** comparar Node × Rust em dados reais (cópia).

- Cópia consistente do banco real (`VACUUM INTO`) por execução.
- Rodar a suite da Etapa 2 contra a cópia.
- Comparar performance: mesma carga de leitura/escrita do benchmark + operações do domínio piloto; registrar p50/p95/p99.
- Critério de aceite: p95 do domínio piloto ≤ linha de base + 10% (ou justificativa aprovada).

**Porta G4:** relatório de comparação aprovado (equivalência 100% + performance dentro do orçamento).

---

## Etapa 5 — Concorrência

**Objetivo:** validar o protocolo de propriedade do ADR-008.

- Implementar lease de escritor (arquivo `<dataDir>/writer.lock`: `epoch`, PID, heartbeat, checksum) e recusa de escrita com epoch antigo.
- Testes: dois escritores tentando ao mesmo tempo (um deve falhar), handoff limpo, dono morto sem liberar lease (expiração por heartbeat), leitor durante escrita (WAL), checkpoint durante handoff.
- Teste de estresse: N ciclos de alternância com escrita contínua e verificação de integridade entre ciclos.
- Medir `SQLITE_BUSY` e tempo de handoff.

**Porta G5:** 0 corrupções em N ciclos (N ≥ 50), 0 escritas duplicadas, handoff ≤ 1 s com banco do benchmark.

---

## Etapa 6 — Recuperação

**Objetivo:** garantir que falhas não destroem dados.

Cenários obrigatórios:
- Kill -9 do escritor no meio de transação (recuperação WAL).
- WAL/SHM desalinhado (quarentena como hoje).
- Arquivo truncado/corrompido (detecção por `quick_check`, quarentena, recriação).
- Disco cheio durante escrita e durante backup.
- Lease órfão (dono morto) e epoch regredido.

Critério: nenhuma perda além da transação em andamento; banco sempre abre íntegro ou é quarentenado com evidência.

**Porta G6:** todos os cenários reproduzidos e documentados com o resultado esperado/obtido.

---

## Etapa 7 — Backup e verificação

**Objetivo:** backup confiável antes de qualquer migração.

- Backup online (`VACUUM INTO` ou API de backup do SQLite) com `quick_check` obrigatório no arquivo gerado (hoje o erro é engolido em `sqliteBrainSchema.ts:199-210`).
- Retenção de N backups + checksum + manifesto (`user_version`, tamanho, timestamp, epoch do escritor).
- Restauração testada em ambiente temporário (backup → abrir → `quick_check` → comparar contagens).
- Backup antes e depois de cada alternância de escritor na Etapa 8.

**Porta G7:** restauração completa validada a partir de um backup gerado em produção (cópia).

---

## Etapa 8 — Migração controlada (piloto `skills`)

**Objetivo:** alternar a escrita do domínio piloto para o Rust com rollback pronto.

Pré-requisitos: G1–G7 aprovadas; schema consolidado (uma única cadeia versionada; remover ALTERs silenciosos do caminho crítico).

Sequência:
1. Feature flag `CALMON_SQLITE_WRITER=node|rust` por domínio (default `node`).
2. Quiesce do domínio no Node → checkpoint PASSIVE → epoch++ → Rust assume a escrita.
3. Rodar smoke tests de produção em sombra (Rust escreve, Node lê e valida).
4. Monitorar 24–72 h: erros, `busy`, latência, integridade.
5. Rollback: epoch++ devolvendo ao Node; nunca os dois escrevendo.

**Porta G8:** 72 h sem incidente e com integridade OK; ou rollback executado e documentado.

---

## Etapa 9 — Validação de integridade

**Objetivo:** fechar a migração do domínio com prova de estado.

- `PRAGMA integrity_check` completo + `foreign_key_check` no banco final.
- Comparação de contagens/checksums por tabela contra o backup pré-migração.
- Reconciliação de qualquer diferença (documentada e aprovada).
- Reexecutar o benchmark e comparar com a linha de base.

**Porta G9:** integridade OK, zero diferenças não explicadas, benchmark dentro do orçamento.

---

## Etapa 10 — Remoção da implementação antiga

**Objetivo:** apagar o caminho Node do domínio migrado.

- Remover repositório/queries antigas do domínio, testes duplicados e flags.
- Atualizar documentação e o mapa de domínios (`docs/referencia/FASE4_FATIAMENTO_DOMINIOS.md`).
- Verificar que nenhum import/rota ainda usa o caminho antigo.

**Porta G10:** build + suite completa verdes; nenhuma referência morta.

Depois de G10, repetir as Etapas 1–10 para o próximo domínio (ordem sugerida em `PLANO_FASE4_AXUM.md`).

---

## Domínio piloto: `skills`

**Por que:** baixo acoplamento, tabelas simples (`skills`, `agent_skills`, `agent_references`), já há rota própria (`server/routes/skillsRouter.ts`) e caminho de escrita claramente delimitado (`syncWorkspaceSnapshot` em `server/brain/repos/brainTransferRepo.ts:60-105,124-140`).

### Operações de repositório a implementar

| Operação | Origem Node hoje | Tabelas |
|---|---|---|
| `getSkill(id)` | SELECT em `brainTransferRepo`/snapshot | skills |
| `listSkills(limit, offset)` | `brainTransferRepo.ts:281-284` (`ORDER BY updated_at DESC LIMIT 500`) | skills |
| `upsertSkill(skill)` | `brainTransferRepo.ts:124-136` (`ON CONFLICT(id) DO UPDATE`) | skills |
| `linkSkillToAgent(agentRole, skillId)` | `brainTransferRepo.ts:138-140` (`INSERT OR IGNORE`) | agent_skills |
| `listSkillLinks(limit)` | `brainTransferRepo.ts:284` (`LIMIT 2000`) | agent_skills |
| `toggleApproval(id, approved)` | `skillsRouter.ts:33-43` | skills |
| `assignAgents(id, roles)` | `skillsRouter.ts:45-67` (+ atualiza `agents.installed_skills_json`) | skills, agents |
| `createSkill(input)` | `skillsRouter.ts:78-99` | skills |
| `saveSkillsSnapshot(payload)` / `loadSkillsSnapshot()` | `skillsRouter.ts:18-26` via `app_state_snapshots` namespace `skills_list` | app_state_snapshots |
| `syncSkillsTx(snapshot)` | transação de `brainTransferRepo.ts:169` | skills, agent_skills, agents |

### Casos de equivalência (mínimo)

1. Banco vazio → seed → mesmas linhas, mesmos campos, mesma ordem.
2. `upsertSkill` duas vezes com o mesmo id → segundo vence; `updated_at` e `is_approved` idênticos ao Node.
3. `linkSkillToAgent` repetido → idempotente (sem linha duplicada).
4. Skill removida do snapshot: comportamento atual **não apaga** (upsert-only) → Rust deve reproduzir o quirk ou a mudança precisa ser aprovada e testada nos dois lados.
5. FK em cascata: `DELETE FROM skills` → `agent_skills` some.
6. `is_approved` booleano ↔ `INTEGER 0/1`.
7. `assigned_agents` ↔ `agent_skills` + `agents.installed_skills_json` consistentes após `assignAgents`.
8. Snapshot `skills_list` round-trip: salvar → carregar → JSON idêntico (incluindo chaves e ordem).
9. Texto pt-BR com acentos, emojis e instruções longas (> 100 KB).
10. `ORDER BY updated_at DESC LIMIT 500` com empates de timestamp → mesma ordem (ou tie-break explícito aprovado).
11. Transação abortada no meio de `syncSkillsTx` → nenhuma linha parcial em skills/agent_skills/agents.
12. Duas conexões: Rust escrevendo enquanto Node lê → leitor vê estado consistente (WAL).
13. Colisão de id (mesmo defeito do `audit_logs`) → Rust não pode piorar; correção, se houver, vale para os dois lados.
14. Banco com schema antigo (colunas ausentes que os ALTERs adicionariam) → Rust falha de forma clara, nunca silenciosa.

---

## Riscos

| Risco | Mitigação |
|---|---|
| Dois escritores por bug de lease | Epoch monotônico + `BEGIN IMMEDIATE` + teste de estresse (G5) |
| Schema divergente entre Node/Rust | Contrato único + consolidação de migrations antes de G8 |
| Perda de dados na migração | Backup verificado + restauração testada (G7) + rollback por epoch |
| Regressão de performance | Benchmark como porteira em G4/G9 |
| Corrupção já observada no passado | `quick_check` obrigatório em abertura/backup + quarentena com evidência |
| Escopo crescer além do piloto | Portas G1–G10 por domínio; um domínio por vez |

---

## Progresso G1/G2 do piloto `skills` (2026-12-15)

**Regra preservada:** o pool de runtime do `calmon-storage` continua READ-ONLY
(`ReadOnlyDb`). O pool gravável existe só em
`calmon-storage/src/test_support.rs`, compilado com `cfg(test)` ou com a feature
`test-writable`; o example `skills-equivalence` declara
`required-features = ["test-writable"]` e o `calmon-api` nunca habilita a feature.
Nenhum caminho da API abre escrita.

### Implementação Rust (`calmon-storage/src/skills.rs`)

- Leituras: `listSkills` (`ORDER BY updated_at DESC LIMIT 500`, 5 campos),
  `getSkill`, `listSkillLinks` (`LIMIT ?`, sem ORDER BY) e
  `loadSkillsSnapshot` (namespace `skills_list`).
- Escritas: `upsertSkill` (`ON CONFLICT(id) DO UPDATE`), `linkSkillToAgent`
  (`INSERT OR IGNORE`), `saveSkillsSnapshot` (`ON CONFLICT(namespace)`),
  `createSkill`, `toggleApproval` e `assignAgents` (transação
  `skills` + `agents` + `agent_skills`, com `installed_skills_json`
  recalculado).
- `syncSkillsTx`: transação de `syncWorkspaceSnapshot` com upsert de agentes e
  skills + vínculos só para papéis válidos; variante sem filtro (feature de
  teste) usada para provar rollback por FK.
- Semântica preservada: defaults da rota (`origin=user`, `domain=general`,
  `is_approved=true`), booleanos↔INTEGER 0/1, `updated_at` do alvo, upsert-only
  (nunca apaga), dedupe de papéis, cascata de FK `skills/agents → agent_skills`.

### Equivalência (`scripts/contract/sqlite-skills-equivalence.mjs`, npm `contract:sqlite:skills`)

Cria o banco com o schema real do Node (`SQLITE_SCHEMA_DDL`) e semeia o estado
com o store Node; copia o banco; roda a mesma lista de operações no Node
(store/repos + lógica de `skillsRouter`) e no Rust (example); compara os
resultados das operações e o dump canônico de `skills`, `agents`,
`agent_skills` e `app_state_snapshots` (+ `quick_check`/`foreign_key_check`).

Normalização declarada: relógio e ids são injetados nos cenários (nada é
normalizado); só o cenário de geração real de id normaliza timestamps/ids
(`<ts>`/`<gen-id>`). `agent_skills.linked_at` e `app_state_snapshots.updated_at`
gerados pelo `persist` do Node usam o relógio do processo Node e são mascarados
no dump (conteúdo continua comparado). `payload_json` é comparado como JSON
(semântica, não ordem de chaves).

### Casos cobertos (13 cenários + WAL)

vazio; seed/ordenação; upsert repetido; link idempotente; quirk de não apagar;
cascata de FK; booleano 0/1 + toggle/404; acentos/emoji/instruções > 100 KB;
empate de `updated_at`; rollback transacional por FK; colisão de id no create
(segundo create sobrescreve o primeiro no banco — quirk reproduzido nos dois
lados); id gerado (Node legado colide com relógio congelado, Rust
`skill_<ms>_<8 hex>` não); leitura Node em WAL durante escrita Rust (estados
observados sempre antes ou depois, `quick_check` ok). O teste unitário
`leitura_concorrente_wal_ve_estado_anterior_ate_commit` prova de forma
determinística a leitura durante transação aberta.

### Resultados

- `cargo test` em `src-rust`: verde (26 testes no `calmon-storage`, 14 novos do
  domínio skills; demais crates verdes).
- `node scripts/contract/sqlite-skills-equivalence.mjs`: 13 cenários PASS +
  WAL PASS.
- `npm.cmd run typecheck`: verde.

### Pendências

- Lease/epoch de propriedade do escritor e handoff (Etapa 5 / G5) — etapa
  posterior; nenhuma troca de propriedade em runtime foi feita.
- `POST /skills/create` do Node ainda usa `skill_${Date.now()}`; o Rust usa o
  padrão anticolisão (`skill_<ms>_<8 hex>`). Unificar quando o domínio migrar.
- `assignAgents` persiste vínculos sem apagá-los (mesmo quirk do Node); decisão
  de corrigir exige aprovação e teste nos dois lados.
- Comparação de performance do domínio piloto (G4) e consolidação das quatro
  fontes de schema antes de G8 continuam abertas.

---

## Progresso G5 do coordenador de escrita (2026-12-15)

**Regra preservada:** o runtime do `calmon-api` continua READ-ONLY e o Node
segue o único escritor. O coordenador (`calmon-storage/src/writer_lease.rs`)
só manipula arquivos de controle no diretório de dados; ele nunca abre o
banco para escrita e não é usado pela API.

### Mecanismo escolhido

- **Exclusão mútua:** lock de arquivo do SO em `<dataDir>/writer.lock` via
  `std::fs::File::try_lock` (no Windows `LockFileEx`, no Unix `flock`). O SO
  libera o lock quando o processo morre, então não sobra lease fantasma após
  crash. Sem dependência nova (`fs2`/`fd-lock` desnecessários no Rust atual).
- **Estado:** `<dataDir>/writer.json`, escrito de forma atômica (temporário +
  rename), com `schema`, `epoch` monotônico, `owner` (`mode`, `pid`,
  `started_at_ms`, `heartbeat_at_ms`), `released`, `next_mode` e
  `updated_at_ms`.
- **Auditoria:** `<dataDir>/writer-audit.jsonl`, uma linha JSON por
  `acquire`/`release`/`handoff` (epoch, pid, modo, timestamp). É evidência,
  não fonte de verdade: falha de log não derruba o lease.
- **Justificativa:** o coordenador precisa funcionar antes de qualquer
  escritor abrir o banco (inclusive em quarentena/corrupção) e não pode
  depender de uma conexão gravável que o runtime read-only não tem. O
  metadado fica em arquivo separado do lock porque no Windows locks de
  arquivo são mandatórios (um leitor não conseguiria ler o JSON enquanto o
  dono mantém o lock).

### API (`calmon_storage::writer_lease`)

- `WriterCoordinator::new(dataDir)` / `.with_stale_after(...)`.
- `acquire(mode) -> WriterLease` (`Busy` quando o lock está ocupado ou o
  heartbeat do dono anterior ainda é fresco).
- `lease.release()`, `lease.heartbeat()`, `lease.epoch()`, `lease.mode()`.
- `lease.handoff(next, |quiesce, checkpoint| ...) -> HandoffReport`.
- `lease.write_guard() -> WriteGuard` com `check()` e `run(op)`: recusa com
  `Quiesced` quando o lease foi encerrado e com `StaleEpoch { guard_epoch,
  current_epoch }` quando outro escritor publicou epoch maior.
- `coordinator.current_epoch()` / `current_metadata()`.

### Protocolo de handoff

1. `quiesce`: o dono para de aceitar escrita; todas as guardas do lease
   passam a recusar (flag compartilhada).
2. `checkpoint`: o chamador executa o checkpoint WAL real
   (`PRAGMA wal_checkpoint(PASSIVE)`) pela conexão do escritor atual.
3. `epoch++`: o coordenador publica `writer.json` (`released: true`,
   `next_mode`) e solta o lock.
4. Novo escritor chama `acquire` e recebe um epoch sempre maior.
5. Guarda com epoch antigo falha (`StaleEpoch`) em vez de escrever.

Handoff sem quiesce ou sem checkpoint falha com `HandoffIncomplete` e **não**
incrementa o epoch. Crash sem release: o lock cai com o processo, mas o
heartbeat fresco adia a reaquisição até `stale_after` (padrão 10 s).

### Testes (11 novos; 37 no `calmon-storage`)

- Dois coordenadores concorrentes (threads + `Barrier`): exatamente um
  adquire; o outro recebe `Busy`; após release o próximo epoch é maior.
- Epoch monotônico entre aquisições e handoff; guarda recusa epoch antigo
  após novo dono e recusa após release mesmo sem novo dono.
- Handoff completo (epoch, metadados publicados, auditoria) e handoff sem
  quiesce/checkpoint falhando sem incrementar epoch.
- Crash do dono: processo filho adquire e é morto sem release; `Busy`
  enquanto o heartbeat é fresco; reaquisição com epoch maior após o timeout.
- Estresse: 50 handoffs alternando modos, escrita por epoch, checkpoint WAL
  real, `quick_check` entre ciclos, 0 escritas duplicadas e handoff < 1 s.
- Metadado corrompido retorna erro claro (`Metadata`).

### Resultados

- `cargo test --workspace` em `src-rust`: verde, exit 0 (`calmon-api` 69,
  `calmon-contracts` 13, `calmon-storage` 37; 0 falhas).

### Pendências

- Troca do escritor em runtime (Node → Rust) não feita; o Node continua o
  único escritor e não usa o coordenador ainda.
- Heartbeat automático (thread de fundo) para leases longos; hoje é explícito.
- Checksum do banco no arquivo de controle (ADR-008, invariante 7) fica para
  a etapa de backup/manifesto (G7).
- Medição formal de `SQLITE_BUSY` e do tempo de handoff com o banco do
  benchmark (G5 mediu 1 s no banco mínimo do estresse).

---

## Progresso G4 do domínio piloto `skills` (2026-12-15)

> **Atualizado:** a seção "Progresso G4 (otimização do caminho Rust)", no fim
> do documento, registra a otimização que levou a porta a **PASS**. O texto
> abaixo fica como histórico do primeiro veredito.

**Veredito: FAIL no critério do plano** (Rust p95 ≤ baseline + 10%). O
benchmark está versionado e reproduzível; o número é o resultado, não um
acidente de medição.

### Desenho (`scripts/bench/skills-node-vs-rust.mjs` + `src-rust/.../examples/skills-bench.rs`)

- Workload determinístico gerado UMA vez em `ops.json` e executado igual nos
  dois lados, sobre cópias separadas do mesmo banco semeado (10 skills, 5
  agentes, schema real via `SQLITE_SCHEMA_DDL`).
- Por iteração: `listSkills`, `getSkill`, `listSkillLinks`, `upsertSkill`,
  `linkSkillToAgent`, `toggleApproval`, `assignAgents` (+ `syncSkillsTx` a
  cada 5). 500 iterações medidas + 50 de warmup → 3.600 operações medidas.
- Node: store/repos (`sqliteBrainStore` + SQL de `brainTransferRepo`) e lógica
  do `skillsRouter`; Rust: `SkillsRepository` (example `skills-bench`, feature
  `test-writable`, perfil **release**).
- 3 execuções independentes por lado (ordem Node/Rust alternada); o script foi
  rodado 3 vezes → 9 execuções por lado. Abertura do pool/processo medida à
  parte (`openMs`), fora das amostras por operação. Estado final conferido
  igual (`skills=10`, `agents=5`, `links=36`) em todas as execuções.
- Ambiente: Windows, Node 26.15.0, rustc 1.100.1, i5-8265U (4/8), WAL +
  `synchronous=NORMAL` + cache 64 MiB + mmap 256 MiB, commit `eb29ea0`.

### Números (mediana das 3 execuções do script; cada uma = mediana de 3 runs)

| Lado | p50 | p95 | p99 | throughput |
|---|---|---|---|---|
| Node | 0,035 ms | **0,1574 ms** | 0,2222 ms | 15.969 ops/s |
| Rust | 0,0841 ms | **0,4779 ms** | 0,6422 ms | 5.736 ops/s |

p95 por execução do script: Node `0,154 / 0,1574 / 0,1604` ms; Rust
`0,4669 / 0,4779 / 0,4882` ms. Δp50 ≈ +141%, Δp95 ≈ +204%, Δp99 ≈ +184%,
throughput −64%.

Por operação (p50/p95, Node × Rust, última execução): `getSkill`
0,011/0,017 × 0,044/0,067; `listSkills` 0,035/0,053 × 0,094/0,149;
`upsertSkill` 0,022/0,038 × 0,047/0,084; `linkSkillToAgent`
0,011/0,015 × 0,049/0,079; `syncSkillsTx` 0,050/0,070 × 0,107/0,189;
`toggleApproval` 0,151/0,239 × 0,449/0,638; `assignAgents`
0,119/0,180 × 0,406/0,569.

### Baseline usada

A baseline da G4 é o **p95 do Node no mesmo workload**: 0,1574 ms → limite
0,1731 ms. Rust p95 0,4779 ms ⇒ **FAIL**. O p95 oficial de 0,849 ms
(`bench-results/sqlite-baseline-2026-12-15.txt`, `sqlite-read-bench`) é outro
workload (só leitura, outros domínios) e NÃO é a baseline da G4; hoje
`npm run bench:sqlite` deu p95 geral 1,06 ms (orçamento 20 ms), só contexto.

### Causa provável e limitações

- O SQLx prepara/decodifica cada statement a cada chamada, enquanto o Node usa
  cache de prepared statements do store/repo; a diferença aparece até em
  `getSkill` (uma linha), não só nas transações.
- Node é síncrono (uma conexão `DatabaseSync`); Rust é assíncrono
  (SQLx/tokio, pool de 1 conexão) e paga scheduling por operação.
- `openMs` (não entra nas amostras): Node ≈ 24 ms (inclui `quick_check` + DDL),
  Rust ≈ 4 ms (só conectar o pool); o spawn do processo Rust também fica fora.
- Banco sintético que cabe no cache, uma máquina, single-thread: não mede I/O
  frio, concorrência nem contenção. Com 3 execuções, p95/p99 são indicativos
  (IQR/MAD no JSON).

### Pendências

- Otimizar o caminho Rust (statements preparados/cacheados por operação,
  reduzir round-trips de `persist`) antes de reaprovar a G4; hoje o orçamento
  de +10% não é atendido.
- Reavaliar o critério com o coordenador: se a G4 exigir paridade de p95 no
  mesmo workload, o Rust precisa de otimização; se o ganho esperado for não
  bloquear o event loop, o critério deve ser reescrito e aprovado.

---

## Progresso G4 (otimização do caminho Rust) (2026-12-15)

**Veredito: PASS.** Rust p95 **0,1720 ms** ≤ limite **0,1779 ms** (Node
0,1617 ms + 10%). Antes da otimização: Rust p95 0,4779 ms (FAIL, ~3× o Node).

### Gargalo medido

O SQLx assíncrono paga, por statement, semáforo do pool + ida/volta pela worker
thread da conexão. Até `getSkill` (um statement) custava ~3,5× o Node, e
`toggleApproval`/`assignAgents` (persist = snapshot + sync com ~20 statements)
dominavam o p95. Re-preparar cada escrita (`conn.execute`) somava mais ~40 µs
por statement.

### Mudanças (sem mudar semântica)

1. `skills.rs`: conexão local síncrona `rusqlite` no domínio (o SQLite é do
   mesmo processo). `SkillsRepository::read_only(path)` mantém o runtime
   READ-ONLY (`SQLITE_OPEN_READ_ONLY` + `PRAGMA query_only`) e
   `writable(path)` (só `cfg(test)`/`test-writable`) aplica os mesmos PRAGMAs
   do escritor Node: WAL, `synchronous=NORMAL`, `foreign_keys`, `busy_timeout`
   5 s, cache 64 MiB, mmap 256 MiB, `temp_store=MEMORY`.
2. `prepare_cached` em todos os statements (equivalente ao `this.stmt()` do
   Node); antes cada escrita re-preparava o SQL.
3. `persist` sem clones: serialização única do snapshot e sync por fatias
   emprestadas (`sync_parts`), em vez de clonar `skills`/`agents` e re-clonar
   cada skill (`to_upsert`) a cada toggle/assign.
4. Transação `BEGIN IMMEDIATE` com guarda RAII (`ImmediateTx`, ROLLBACK no
   Drop), alinhada ao protocolo de escritor único (ADR-008).
5. `getSkill` lê colunas por índice (sem busca linear por nome).
6. Harness Rust do bench não serializa mais o retorno de cada operação
   (`serde_json::to_value`); o Node devolve referências e não paga JSON. O
   trabalho de banco continua dentro da amostra e o estado final segue
   conferido igual (`skills=10`, `agents=5`, `links=36`).

### Antes → depois (p50 por operação, ms)

| Operação | Antes | Depois |
|---|---|---|
| `getSkill` | 0,0394 | 0,0096 |
| `listSkills` | 0,0873 | 0,0294 |
| `listSkillLinks` | 0,0877 | 0,0163 |
| `upsertSkill` | 0,0437 | 0,0216 |
| `linkSkillToAgent` | 0,0459 | 0,0114 |
| `toggleApproval` | 0,4139 | 0,1631 |
| `assignAgents` | 0,3689 | 0,1308 |
| `syncSkillsTx` | 0,0981 | 0,0500 |

### Números finais (mediana das 3 execuções do script)

| Lado | p50 | p95 | p99 | throughput |
|---|---|---|---|---|
| Node | 0,0354 ms | **0,1617 ms** | 0,2382 ms | 15.474 ops/s |
| Rust | 0,0224 ms | **0,1720 ms** | 0,2338 ms | 15.944 ops/s |

Δp95 +6,37% (limite +10%), Δp50 −36,7%, Δp99 −1,85%, throughput +3,0%.
Três execuções consecutivas: Rust p95 `0,1720 / 0,1715 / 0,1749`; Node
`0,1617 / 0,1595 / 0,1697` → **PASS nas três**. Relatórios em
`bench-results/final-run{1,2,3}`.

### Validação

- `cargo test --workspace`: verde (`calmon-api` 69, `calmon-contracts` 13,
  `calmon-storage` 38; 0 falhas).
- `npm run contract:sqlite:skills`: 13 cenários PASS + WAL PASS.
- Runtime segue read-only: o teste `read_only_recusa_escrita` prova que a
  conexão `read_only` recusa INSERT; a variante gravável só compila com
  `test-writable`.

### Pendências

- `toggleApproval`/`assignAgents` ainda ficam ~5–10% acima do Node em p50
  (persist da lista inteira, como o router); ganho maior exigiria mudar o
  desenho do persist, fora da semântica atual.
- Benchmark single-thread e banco sintético: não mede concorrência nem I/O
  frio; o p95 do Node varia entre sessões (0,149–0,191 ms), então a margem do
  critério deve ser lida junto dos relatórios.

---

## Progresso G6/G7 do `calmon-storage` (2026-12-15)

**Regra preservada:** o runtime do `calmon-api` continua READ-ONLY. Em
`calmon-storage/src/recovery.rs`, inspeção de integridade, fingerprint e
verificação de backup são leitura pura; abrir para escrita, gerar backup,
quarentenar e recriar banco só compilam em `cfg(test)` ou com a feature
`test-writable` (mesma regra do `test_support`). Nenhum caminho da API abre
escrita no banco.

### API de recuperação/backup

- `inspect_integrity(path)`: abre READ-ONLY, roda `quick_check` +
  `integrity_check` e lê `user_version`.
- `fingerprint(path)`: contagem e digest FNV-1a 64 por tabela (comparação de
  conteúdo entre origem e backup).
- `verify_backup(path)`: integridade + manifesto (`user_version`, tamanho,
  checksum FNV-1a 64, timestamp, contagem por tabela).
- `backup_verified(conn, dest)` (teste): `VACUUM INTO` e verificação do
  arquivo gerado; recusa destino existente.
- `open_with_quarantine(db, backups)` (teste): política equivalente à do Node
  (`sqliteBrainSchema.ts:116-186`) — `quick_check`; se corrompido, quarentena
  de `-wal`/`-shm` (`corrupted-wal-<stamp>-...`), nova tentativa; se continuar,
  quarentena de banco + sidecars (`corrupted-db-<stamp>-...`) e recriação.
  Diferença declarada: o stamp é em milissegundos (o Node usa ISO).
- Erros tipados novos: `StorageError::Corrupt { path, detail }` (nunca panic)
  e `StorageError::Backup { path, detail }`.

### Testes (9 novos; 47 no `calmon-storage`)

| Teste | O que prova |
|---|---|
| `escritor_morto_deixa_wal_e_recuperacao_le_dados_commitados` | Processo filho (o próprio binário de teste via `current_exe`) grava 25 linhas commitadas e é morto sem close; o WAL fica não vazio; a reabertura recupera, `quick_check`/`integrity_check` = ok, as 25 linhas existem e o checkpoint TRUNCATE zera o WAL. |
| `arquivo_corrompido_retorna_erro_tipado_sem_panic` | Arquivo que não é SQLite → `StorageError::Corrupt` (sem panic). |
| `banco_ausente_retorna_erro_claro` | Caminho inexistente → `DatabaseMissing` com mensagem acionável. |
| `quarentena_move_corrompido_e_recria_banco_limpo` | Banco corrompido é movido para `backups/` como evidência e um banco vazio íntegro é recriado. |
| `quarentena_de_sidecars_usa_nomeacao_equivalente_ao_node` | `-wal`/`-shm` são movidos com prefixo `corrupted-wal-` (mesma nomenclatura por label do Node). |
| `abertura_read_only_nao_altera_arquivo` | Bytes do banco idênticos antes/depois de abrir e ler; nenhum frame novo no WAL. |
| `backup_verificado_contem_mesmos_dados_e_nao_depende_de_wal` | Backup com WAL pendente contém os 10 registros, passa integridade, abre isolado (sem sidecars), fingerprint igual à origem após checkpoint, manifesto consistente e destino existente recusado. |
| `backup_apos_checkpoint_e_igual_ao_banco` | Com WAL zerado por checkpoint, o backup tem o mesmo fingerprint e `user_version` da origem. |
| `backup_sob_escrita_concorrente_no_wal_e_consistente` | 200 transações de 2 linhas em paralelo com 3 backups: todos íntegros, sem grupo parcial, e ao menos um backup capturou estado intermediário (< 400 linhas), provando sobreposição real. |

### Resultados

- `cargo test --workspace` em `src-rust`: **exit 0** em 3 execuções
  consecutivas (`calmon-api` 69, `calmon-contracts` 13, `calmon-storage` 47;
  0 falhas).
- `cargo check --workspace`: sem warnings.

### Limitações

- Checksum do backup é FNV-1a 64 (detecta corrupção acidental, não
  adulteração intencional); SHA-256 fica para o manifesto persistido.
- O manifesto existe só em memória (`BackupReport`); retenção de N backups,
  arquivo de manifesto e epoch do escritor (ADR-008, invariante 7) não foram
  implementados.
- `VACUUM INTO` exige destino inexistente e espaço livre equivalente ao banco;
  disco cheio durante escrita/backup não foi simulado.
- Fingerprint usa `SELECT *` na ordem natural de armazenamento; não normaliza
  tabelas `WITHOUT ROWID`.
- Um `-wal` com lixo é ignorado pelo próprio SQLite; o teste de sidecars cobre
  a movimentação/quarentena, não um desalinhamento real de WAL/SHM na abertura.
- Abrir em WAL READ-ONLY faz o SQLite criar/anexar `-shm` (e um `-wal` vazio);
  é estado auxiliar de leitura, e o arquivo do banco permanece byte a byte
  idêntico (coberto pelo teste).

### Pendências

- Porta G7: restaurar um backup gerado a partir de cópia de produção e
  comparar contagens/checksums por tabela (hoje só bancos sintéticos em
  `%TEMP%`).
- Persistir manifesto + retenção + checksum forte; medir tempo de backup com o
  banco do benchmark.
- Cenários de disco cheio, I/O interrompido e lease órfão/epoch regredido
  durante recuperação continuam abertos (Etapa 6 do plano).
- Troca do escritor em runtime não foi feita; o Node continua o único
  escritor e a quarentena em produção segue no Node.

---

## Progresso G8 (consolidação das fontes de schema) (2026-12-15)

**Objetivo da porta:** uma única cadeia de migrações versionada, segura para
bancos existentes e sem perda de dados. O desenho completo está em
`server/brain/migrations/` (`types.ts`, `inspect.ts`, `registry.ts`, `runner.ts`).

### Inventário das 4 fontes (antes)

| Fonte | Onde | Estado |
|---|---|---|
| DDL idempotente | `SQLITE_SCHEMA_DDL` (`models.ts`) | executado em toda abertura; 26 tabelas + FTS + 3 triggers + 16 índices |
| `schema_migrations` | `sqliteBrainSchema.ts` | v1 (3 índices compostos) e v2 (retenção 90d) |
| `PRAGMA user_version` | `SCHEMA_MIGRATIONS` v1–v5 (`models.ts`) | v2 auth, v3 execução durável, v4 estúdio/prompts, v5 vetores/cotas |
| ALTERs ad-hoc | `sqliteBrainSchema.ts` | até 25 colunas em 4 tabelas, em `try/catch` que engole erro |

### Estado real de um banco existente (cópia de `.jarvis-brain/brain.db` em `%TEMP%`, nunca o original)

- `user_version = 5`; `schema_migrations` = v1, v2; `quick_check = ok`; WAL.
- 62 tabelas de usuário, 39 índices, 3 triggers, 1 FTS5 (`chat_messages_fts`).
- Além das tabelas do DDL/migrações, o banco real tem tabelas de outros
  módulos (`assistant_*`, `offline_*`) que a cadeia não gerencia nem altera.
- `skills` sem as 7 colunas aditivas, `agent_cores` sem as 5 colunas de pacote,
  `agent_references` ausente — exatamente o que os ALTERs criavam a cada boot.

### Sistema único (depois)

- Ledger `calmon_schema_migrations` (`version`, `name`, `checksum` SHA-256,
  `mode` = `applied` | `baseline`, `applied_at`); a cadeia tem 10 migrações
  imutáveis e congeladas (`001_initial_schema` … `010_agent_package_columns`).
- Banco novo: aplica 1→10 em transações `BEGIN IMMEDIATE … COMMIT`.
- Banco existente (adoção, ledger vazio): inspeção do schema real com
  `sqlite_master`/`PRAGMA table_info`/`index_list`; o que já existe vira
  `baseline` (sem reexecutar DDL destrutivo) e só o que falta é aplicado.
- Backup obrigatório antes de qualquer escrita em banco existente:
  `VACUUM INTO` em `backups/pre-migration-v<de>-to-v<para>-<stamp>.db` +
  `quick_check` do arquivo gerado; falha de backup aborta a migração.
- Checksum divergente ou versão desconhecida no ledger → erro tipado e claro
  (`MigrationChecksumError`/`MigrationLedgerError`), sem panic e sem escrita.

### Validação

- Cópia do banco real: `baseline` [2–9], aplicadas [1, 10], backup verificado,
  `quick_check = ok`; comparação de contagem em todas as 62 tabelas antigas:
  **zero diferenças**; segunda execução = no-op. Tabelas novas: apenas
  `calmon_schema_migrations` e `agent_references`.
- `npx tsx --test server/brain/*.test.ts`: 55 testes verdes (10 novos em
  `sqliteBrainMigrations.test.ts`: banco novo, legado parcial, idempotência,
  checksum divergente, sentinelas preservadas, `user_version`/`schema_migrations`
  antigos reconhecidos, rollback no meio da migração, falha de backup, versão
  futura e imutabilidade do registro).
- `npm.cmd run typecheck`: verde.

### Removido × compatibilizado

- Removido: `applyVersionedMigrations` (execução da tabela legada) e os corpos
  dos ALTERs ad-hoc.
- Compatibilizado (não pode ser removido nesta fatia): `runSchemaMigrations` e
  `ensure*Columns` continuam exportados como shims no-op porque
  `sqliteBrainStore.ts` ainda os chama; `SQLITE_SCHEMA_DDL`, `SCHEMA_MIGRATIONS`
  e `SCHEMA_USER_VERSION` continuam em `models.ts` (scripts de contrato/bench
  importam o DDL). `user_version` e `schema_migrations` legados ficam
  intocados como registro histórico e são apenas reconhecidos no baseline.

### Riscos e pendências

- `SQLITE_SCHEMA_TABLES_DDL` agora é congelado: qualquer mudança de schema
  deve ser uma nova migração (editar o DDL muda o checksum e bloqueia abertura).
- Migração v1 executa o DDL completo em bancos legados na primeira adoção; é
  idempotente e não destrutiva, mas custa uma varredura de schema.
- Retenção v7 usa o relógio na primeira execução (igual ao v2 antigo) e não é
  reexecutada quando o `schema_migrations` legado já tinha v2.
- Tabelas de outros módulos (`assistant_*`, `offline_*`) seguem fora da cadeia.
- Porta G8 do piloto `skills` (72 h sem incidente / rollback) continua aberta;
  esta entrega cobre apenas o pré-requisito de schema consolidado.

---

## Progresso G9 (migração controlada do piloto `skills`) (2026-12-15)

**Veredito:** PASS no teste de migração controlada. O domínio `skills` passa a
poder ser servido pelo Axum em modo de escrita atrás de flag, com lease
exclusivo por operação e rollback imediato.

### Flag e roteamento

- `CALMON_RUST_WRITES` (default desligada; lista separada por vírgula).
  `=skills` liga as 6 rotas de escrita do domínio no Axum.
- Desligada: nenhuma rota de escrita é registrada no proxy e o Axum não expõe
  as rotas (404/405 como na Fase 4) — comportamento de hoje, byte a byte.
- Ligada: `server.ts` registra o proxy das 6 rotas ANTES do `skillsRouter`.
  Diferente do proxy de leitura, **não há fallback para o Express**: erro/timeout
  do Axum responde 503 (`writer_unavailable`), porque duas vias escrevendo o
  mesmo domínio violariam o ADR-008. Só uma via atende.
- Após 2xx, o Express recarrega `skills_list` do SQLite (ou o objeto do
  `ponytail` da resposta), então `GET /skills` enxerga a escrita do Axum.

### Lease por operação (`calmon-api/src/skills_writer.rs`)

Cada escrita: adquire o lease (`WriterCoordinator::acquire`, espera de até
`CALMON_WRITER_LEASE_TIMEOUT_MS`, default 5 s) → `WriteGuard::check` (epoch) →
abre a conexão gravável (`SkillsRepository::writable`, feature
`calmon-storage/writer`) → executa a operação (`BEGIN IMMEDIATE`) → fecha a
conexão → libera o lease. A conexão gravável nunca sobrevive ao lease (escopo +
RAII). O trabalho roda em `spawn_blocking` (rusqlite é síncrono).

Erros no envelope do Express: lease ocupado → **503 `writer_busy`**; epoch
antigo → **409 `stale_epoch`** (mecanismo coberto pelo teste
`guarda_recusa_epoch_antigo_apos_novo_dono` do `calmon-storage`); falha do
SQLite → 500.

### Modelo de propriedade (o lease NÃO é global do app)

O Node continua escrevendo os demais domínios com a própria conexão. O lease
protege o domínio `skills` entre instâncias/sessões: impede dois escritores de
skills ao mesmo tempo e recusa epoch antigo. Entre processos, o WAL +
`busy_timeout` (5 s nos dois lados) serializam as escritas no SQLite; o lease é
a exclusão lógica por domínio, não um lock global do banco. Nenhuma rota do
Node passou a exigir o lease.

### Teste controlado (`scripts/contract/rust-writes-skills.mjs`, npm `contract:rust-writes:skills`)

Banco temporário, Express + Axum reais, flag ligada:

1. `POST /skills/create` via proxy → 201 no Axum; `GET /skills` no Express
   confirma a skill (snapshot relido do SQLite).
2. `POST /skills/:id/toggle` via Axum → 200; leitura Express confirma
   `is_approved=false`.
3. Segundo escritor: `writer-lease-hold` (outro processo) mantém o lease → o
   Axum espera o timeout e responde **503 `writer_busy`**, sem alterar estado;
   após a liberação, o retry passa (epoch 3 → 4).
4. Crash do Axum no meio da transação (hook `CALMON_TEST_CRASH_IN_TX`, só em
   build debug): skill + snapshot parciais abortados → reabertura com
   `quick_check=ok`, **nenhum estado parcial** (rollback do WAL) e escrita
   normal volta a funcionar depois.
5. Flag desligada: Express volta a escrever (toggle 200 via Node) e um Axum
   iniciado sem a flag responde 404 na rota de escrita.

### Resultados

- `npm run contract:rust-writes:skills`: PASS nos 5 blocos + `quick_check` final.
- `npm run contract:axum:skills` e `npm run contract:sqlite:skills`: PASS com a
  flag desligada (nenhuma regressão).
- `cargo test --workspace`: verde (`calmon-api` 99, `calmon-contracts` 18,
  `calmon-storage` 47; 0 falhas).
- `npm.cmd run typecheck`: verde.

### Rollback

Desligar `CALMON_RUST_WRITES` (ou remover `skills` da lista) e reiniciar
Express e Axum. O Node volta a ser o único escritor; o Axum deixa de registrar
as rotas. Nenhum dado precisa ser reconciliado: o Axum usa o mesmo schema e o
mesmo snapshot do Node, e o lease é liberado a cada operação.

### Riscos e pendências

- `ponytail` é estado em memória (o Node também não persiste); reiniciar o
  Axum perde o nível definido. Os 5 demais caminhos escrevem SQLite.
- Após escrita do Axum, `serverState.agentsList` no Express pode ficar
  defasado em `installed_skills` até reiniciar (só `skills_list` é recarregado).
- O crash test mata o processo escritor Rust no meio de uma transação real do
  mesmo caminho do Axum; o processo Axum é morto pelo hook de debug, não há
  hook em release.
- Remoção do caminho Node para `skills` (porta G10) não foi feita; a flag e os
  dois caminhos coexistem de propósito.
- Monitoramento de 72 h com a flag ligada (porta G8) continua pendente.

---

## Progresso G9 do domínio `notebooks` (2026-12-15)

**Veredito:** PASS. `CALMON_RUST_WRITES=notebooks` (ou `skills,notebooks`) faz
as 7 rotas de escrita de `notebooksRouter.ts` serem atendidas pelo Axum sob o
mesmo lease exclusivo por operação da G9 de skills.

### Flag

- Lista separada por vírgula, validada nos dois lados; desconhecidos ignorados
  com log e duplicatas removidas. Vazia = Node único escritor.
- `server.ts` registra o proxy das 7 rotas ANTES do `notebooksRouter` e **sem
  fallback**: Axum indisponível → 503 `writer_unavailable` (o Express não
  escreve). Flag desligada → nenhuma rota registrada; Axum responde 405 onde o
  caminho existe só para leitura e 404 nos demais.

### Operações migradas (`calmon-storage/src/notebooks.rs`)

| Operação Rust | Node (`NotebookEngine`) | Tabelas |
|---|---|---|
| `create_folder` | `createFolder` | assistant_folders |
| `delete_folder` | `deleteFolder` | assistant_folders (+ cascata) |
| `add_source` | `addSource` | assistant_folder_sources + assistant_folders |
| `toggle_source_selected` | `toggleSourceSelected` | assistant_folder_sources |
| `delete_source` | `deleteSource` | assistant_folder_sources |
| `create_deliverable` | `generateDeliverable` | assistant_folder_deliverables |

Upload reusa `add_source` com `selected=true` após a extração. Cada operação
roda em `BEGIN IMMEDIATE`; `add_source` e `create_deliverable` são
transacionais (checagem/leitura + escrita). Defaults, truncamentos e validação
de cor são os do Node (`slice` em unidades UTF-16, com a divergência declarada
de par substituto partido).

### Equivalência (`scripts/contract/sqlite-notebooks-equivalence.mjs`, npm `contract:sqlite:notebooks`)

Cria o banco com `ensureNotebookSchema` (schema real do Node), semeia, copia,
roda a mesma lista de operações no Node (`NotebookEngine`) e no Rust (example
`notebooks-equivalence`, feature `test-writable`) e compara resultados + dump
canônico de `assistant_folders`, `assistant_folder_sources`,
`assistant_folder_deliverables` (+ `quick_check`/`foreign_key_check`).

Normalização declarada: apenas timestamps ISO gerados pelo relógio (`<ts>`).
Ids são comparados exatos: o lado Node recebe UUIDs determinísticos e o Rust
recebe o mesmo id explícito em cada create. A ordem de `ORDER BY created_at
DESC` é determinística porque o Node avança 2 ms entre operações e o Rust
recebe `now` crescentes. 8 cenários: vazio; defaults/cor inválida/truncamentos;
cascata no delete; addSource (defaults, 120k, pasta ausente); toggle/delete
(repetido e de outro usuário); entregas por kind/custom/seleção; FK inválida no
deliverable; acentos/emoji/conteúdo longo.

### Contrato de escrita (`scripts/contract/rust-writes-notebooks.mjs`, npm `contract:rust-writes:notebooks`)

Express + Axum reais no mesmo banco temporário, flag ligada: cada uma das 7
escritas via proxy Axum é confirmada por leitura Express; segundo escritor com
o lease ocupado → 503 `writer_busy` sem alterar estado (epoch avança no retry);
Axum morto → 503 `writer_unavailable` sem fallback; flag desligada (com
`notebooks_typo` na lista) → o Node escreve, o Axum responde 405/404 e o
domínio desconhecido é ignorado com log; `quick_check` final ok.

### Resultados

- `cargo test --workspace`: verde (173: 102 da API + 18 de contratos + 53 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:sqlite:notebooks`: PASS (8 cenários).
- `contract:rust-writes:notebooks`: PASS.
- Sem a flag: `contract:axum:notebooks`, `contract:axum:skills`,
  `contract:sqlite:skills` e `contract:rust-writes:skills` PASS.

### Rollback

Remover `notebooks` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar
Express e Axum. O Node volta a ser o único escritor do domínio; o Axum deixa de
registrar as rotas. Nada precisa ser reconciliado: mesmo schema, mesmas
transações e o lease é liberado por operação.

### Riscos e pendências

- Extração de upload (exceljs, transcrição de áudio) e fetch de link continuam
  no Node, no proxy; só a escrita SQLite migrou. `.xlsx` direto no Axum
  responde 400; via proxy funciona.
- O schema do domínio é criado no boot pelo Node (`ensureNotebookSchema`,
  idempotente) quando a flag liga; sem isso a primeira escrita proxied falharia
  em banco novo.
- G10 (remoção do caminho Node) e 72 h de monitoramento seguem abertos.
- O teste de crash não foi repetido (já provado na G9 de skills com o mesmo
  lease/WAL).

---

## Progresso G9 do domínio `workflows` (2026-12-15)

**Veredito:** PASS. `CALMON_RUST_WRITES=workflows` (ou `skills,notebooks,workflows`)
faz as 4 rotas de CRUD de `workflowsRouter.ts` serem atendidas pelo Axum sob o
mesmo lease exclusivo por operação da G9 de skills/notebooks.

### Flag

- Lista separada por vírgula, validada nos dois lados (`server.ts` e
  `calmon-api/src/writer.rs::parse_write_domains`); desconhecidos ignorados com
  log e duplicatas removidas. Vazia = Node único escritor.
- `server.ts` registra o proxy das 4 rotas ANTES do `workflowsRouter` e **sem
  fallback**: Axum indisponível → 503 `writer_unavailable` (o Express não
  escreve). Flag desligada → nenhuma rota registrada; Axum responde 405 em
  `POST /workflows` (caminho existe só para GET) e 404 nos demais.
- No boot com a flag ligada, se `saved_workflows`/`workflow_runs` ainda não
  existem em `app_state_snapshots`, o Node grava o estado em memória uma vez
  (o Axum não tem memória para semear). Depois de cada 2xx, o proxy recarrega
  `serverState.savedWorkflows`/`workflowRuns` do snapshot.

### Operações migradas (`calmon-storage/src/workflows.rs`)

| Operação Rust | Rota Node | Persistência |
|---|---|---|
| `create_workflow` | `POST /workflows` | snapshot + espelho |
| `generate_workflow` | `POST /workflows/generate` | snapshot + espelho |
| `update_workflow` | `PUT /workflows/:id` | snapshot + espelho |
| `delete_workflow` | `DELETE /workflows/:id` | snapshot + espelho |

Cada operação roda em `BEGIN IMMEDIATE`, lê `saved_workflows`/`workflow_runs`,
aplica a mutação e grava: snapshot completo de `saved_workflows`; `workflow_runs`
cortado em 60; espelho `workflows` (upsert-only, `nodes_json` de `nodes`,
`edges_json` de `edges`). O espelho nunca apaga linhas (mesmo quirk do
`syncWorkspaceSnapshot`). Defaults, coerções (`String`/`Boolean` do JS),
validação de cron e truncamentos UTF-16 são os do Node.

**Fronteira declarada:** `persistWorkflows` no Node também re-sincroniza
`agents`, `skills` e `knowledge_documents` a partir da memória. O Axum não tem
esse estado; essa parte fica no Node e é no-op quando a memória foi hidratada
do banco.

### Equivalência (`scripts/contract/sqlite-workflows-equivalence.mjs`, npm `contract:sqlite:workflows`)

Cria o banco com o schema real (`SQLITE_SCHEMA_DDL`), semeia pelos métodos do
store Node, copia e roda a MESMA lista de operações no Node (lógica das 4 rotas
+ `persistWorkflows` com o store real) e no Rust (example
`workflows-equivalence`, feature `test-writable`). Compara resultados e o dump
canônico de `app_state_snapshots`, `workflows` e `workflow_runs` +
`quick_check`/`foreign_key_check`.

Normalização declarada: apenas `app_state_snapshots.updated_at` (relógio real
do processo Node) e ids gerados (`wf_<10 hex>` → `<wf-id>`). `now` e ids das
operações são injetados e comparados exatos, inclusive a ordem das chaves do
`payload_json`. 8 cenários: vazio; create (defaults/coerções/cron inválido);
generate (parser do prompt); update (campos tipados, cron, 404); delete
(existente, repetido, inexistente); runs cortadas em 60; espelho upsert-only
(linha órfã permanece); acentos/emoji/conteúdo longo.

### Contrato de escrita (`scripts/contract/rust-writes-workflows.mjs`, npm `contract:rust-writes:workflows`)

Express + Axum reais no mesmo banco temporário, flag ligada:

1. `POST /workflows` via proxy → 201 no Axum; `GET /workflows` no Express
   confirma (snapshot relido).
2. `PUT /workflows/:id` → 200; leitura Express confirma título/descrição.
3. `POST /workflows/generate` → 201 (`0 8 * * *`, agendado); leitura confirma.
4. `DELETE /workflows/:id` → 200 `{deleted:true}`; leitura Express e snapshot
   SQLite confirmam a remoção.
5. `POST /workflows/:id/run` (404 do Express) e `POST /office/roundtable` (400
   do Express) provam que as rotas de IA/WS não são interceptadas.
6. Segundo escritor (`writer-lease-hold`) mantém o lease → **503
   `writer_busy`** sem alterar estado; após liberar, o retry passa (epoch 5 → 6).
7. Axum morto → **503 `writer_unavailable`**, sem fallback para o Express.
8. Flag desligada (com `workflows_typo` na lista) → o Node escreve, o Axum
   responde 405/404 e o domínio desconhecido é ignorado com log.
9. `quick_check` final ok.

### Resultados

- `cargo test --workspace`: verde (189: 105 da API + 18 de contratos + 66 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:sqlite:workflows`: PASS (8 cenários).
- `contract:rust-writes:workflows`: PASS.
- Sem a flag: `contract:axum:workflows` e `contract:rust-writes:notebooks` PASS.

### Rollback

Remover `workflows` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar
Express e Axum. O Node volta a ser o único escritor do domínio; o Axum deixa de
registrar as rotas. Nada precisa ser reconciliado: mesmo schema, mesmo
snapshot e o lease é liberado por operação.

### Riscos e pendências

- `POST /workflows/:id/run`, `POST /office/roundtable` e
  `POST /artifacts/generate` continuam no Express (IA/streaming/WS) e precisam
  de contrato próprio quando migrarem.
- O espelho `workflows` é upsert-only: fluxos removidos do snapshot continuam
  na tabela (comportamento herdado do Node).
- O `syncWorkspaceSnapshot` de agents/skills/knowledge segue exclusivo do Node.
- G10 (remoção do caminho Node) e 72 h de monitoramento seguem abertos.
- O teste de crash não foi repetido (já provado na G9 de skills com o mesmo
  lease/WAL).

## Progresso G9 do domínio `workspace` (2026-12-15)

### Flag

`CALMON_RUST_WRITES` passa a aceitar `workspace` (lista
`skills,notebooks,workflows,workspace`, validada nos dois lados). Vazio
(default) = Node único escritor; o Axum nem registra as 5 rotas.

### Operações migradas (`calmon-storage/src/workspace.rs`)

| Rota | Operação Rust |
|---|---|
| `DELETE /workspace/projects/:id` | `delete_project` |
| `POST /workspace/projects/:id/memory` | `add_memory` |
| `POST /workspace/projects/:id/rollback` | `rollback` |
| `POST /workspace/projects/:id/dockerize` | `dockerize` |
| `POST /workspace/projects/:id/files/write` | `write_project_file` |

`persistWorkspace` regrava quatro namespaces a cada mutação
(`workspace_projects`, `ide_files`, `ide_checkpoints` cortado em 60 e
`project_memories` como entradas de `Map`). Cada operação lê os quatro
snapshots dentro de `BEGIN IMMEDIATE`, aplica a mesma mutação do Express e
regrava tudo na mesma transação. O path guard, o hard-block de segredos/bancos
e o Vault Lock foram portados do Node e comparados cenário a cenário.

### Equivalência (`scripts/contract/sqlite-workspace-equivalence.mjs`, npm `contract:sqlite:workspace`)

Banco temporário com o schema real, cópia para o lado Rust, mesmas operações
nas duas implementações e comparação de resultados + dump de
`app_state_snapshots` (+ `quick_check`). Normalização declarada: só o
`updated_at` real dos snapshots e ids gerados não injetados (`pm_<ms>`,
`chk_<hex>`). 10 cenários: vazio/integridade, delete 404, memória com override
de id, rollback (arquivo presente/ausente/sem checkpoint), dockerize
cria/atualiza, files/write cria/atualiza/markdown, hard-block + path guard +
Vault Lock, checkpoints em 60, unicode/emoji/conteúdo longo. **PASS**.

### Contrato de escrita (`scripts/contract/rust-writes-workspace.mjs`, npm `contract:rust-writes:workspace`)

Express + Axum reais: 5 escritas via proxy confirmadas por leitura Express e
snapshot; segunda instância recusada (503 `writer_busy`, epoch avança 6→7);
Axum morto → 503 `writer_unavailable` sem fallback; flag desligada → Node
escreve e Axum responde 404/405; `quick_check` final ok. **PASS**.

### Leituras e contrato do domínio (`scripts/contract/axum-workspace.mjs`)

8 leituras migradas (projetos, memória, git-history, preview HTML, open-root,
open-folder, open-code, ide/workspace) comparadas Express off × on × Axum, 401
nas 8 e validação de headers; as 5 escritas ausentes sem flag; as 8 adiadas
(import, file, export-zip, architecture/analyze, ide/propose, ide/apply,
ide/checkpoints/:id/restore, workspace/symbols) provadas fora do proxy e
404 no Axum. **PASS**.

### Resultados

- `cargo test --workspace`: verde (205: 113 da API + 18 de contratos + 74 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:axum:workspace`, `contract:sqlite:workspace` e
  `contract:rust-writes:workspace`: PASS.
- Sem a flag: `contract:axum:workflows`, `contract:axum:skills`,
  `contract:rust-writes:skills` e `contract:sqlite:skills` PASS.

### Rollback

Remover `workspace` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar
Express e Axum. O Node volta a ser o único escritor do domínio; o Axum deixa de
registrar as rotas. Nada precisa ser reconciliado: mesmo schema, mesmos quatro
snapshots e o lease é liberado por operação.

### Riscos e pendências

- `import`, `file`, `export-zip`, `architecture/analyze`, `ide/propose`,
  `ide/apply`, `ide/checkpoints/:id/restore` e `workspace/symbols` continuam no
  Express (disco/binário/IA/WS/worker Python) e precisam de contrato próprio.
- `GET /ide/workspace` carrega o conteúdo inteiro de `ideFiles`; acima do teto
  do header o proxy cai no Express (nunca trunca).
- O `hash` do git-history é `checkpoint.id.slice(-7)`: volátil por natureza e
  normalizado no contrato.
- G10 (remoção do caminho Node) e 72 h de monitoramento seguem abertos.

## Progresso G9 do domínio `knowledge` (2026-12-15)

### Flag

`CALMON_RUST_WRITES` passa a aceitar `knowledge` (lista
`skills,notebooks,workflows,workspace,knowledge`, validada nos dois lados).
Vazio (default) = Node único escritor; sem a flag o Axum nem registra as 7
rotas de escrita do domínio.

### Operações migradas (`calmon-storage/src/knowledge.rs`)

| Rota | Operação Rust |
|---|---|
| `POST /knowledge/index-text` | `build_indexed_document` + `index_document` |
| `DELETE /knowledge/documents/:name` | `delete_document` |
| `POST /brain/memories` | `build_manual_memory` + `create_memory` |
| `POST /brain/distill` | `build_distilled_memory` + `create_memory` |
| `PUT /brain/memories/:id` | `update_memory` |
| `DELETE /brain/memories/:id` | `delete_memory` |
| `PUT /brain/settings` | `save_settings` |

`persistKnowledge` grava o snapshot `knowledge_docs` e o espelho upsert-only de
`knowledge_documents` (o `syncWorkspaceSnapshot` também re-sincroniza
`agents`/`skills`/`workflows`, mas isso continua no Node, dono desse estado).
`persistMemories` grava `brain_memories.slice(0, 300)`; `PUT /brain/settings`
grava `security_flags`. Cada operação roda em `BEGIN IMMEDIATE` sob o lease do
domínio.

### Equivalência (`scripts/contract/sqlite-knowledge-equivalence.mjs`, npm `contract:sqlite:knowledge`)

Banco temporário com o schema real, cópia para o lado Rust, mesmas operações nas
duas implementações e comparação de resultados + dump de `app_state_snapshots`
e `knowledge_documents` (+ `quick_check`/`foreign_key_check`). Normalização
declarada: só o `updated_at` real dos snapshots e nomes gerados
`nota-<ms>.md`. 5 cenários: vazio/integridade, indexação (default, acentos,
substituição, remoção, buscas), memórias (criar, destilar com/sem fonte web,
editar/apagar com dono, buscas com filtros), settings e corte de 300 memórias.
**PASS** (valida também a busca semântica e o embedding byte a byte contra o
`secondBrain.ts`).

### Contrato de escrita (`scripts/contract/rust-writes-knowledge.mjs`, npm `contract:rust-writes:knowledge`)

Express + Axum reais: 7 escritas via proxy confirmadas por leitura Express
e/ou snapshot; segunda instância recusada (503 `writer_busy`, epoch avança);
Axum morto → 503 `writer_unavailable` sem fallback; flag desligada → Node
escreve e Axum responde 404/405; `quick_check` final ok. **PASS**.

### Leituras e contrato do domínio (`scripts/contract/axum-knowledge.mjs`, npm `contract:axum:knowledge`)

4 leituras migradas (`knowledge/documents`, `knowledge/search` × 3 queries,
`brain/memories` × 4 filtros, `assistants/federation`) comparadas
Express off × on × Axum; 401 nas 4; validação de header (400) e ausência (503)
na federation; as 6 adiadas provadas fora do proxy (401 on/off idênticos, 403
cookie-only sem CSRF) e 404 no Axum. **PASS**.

### Resultados

- `cargo test --workspace`: verde (229: 122 da API + 21 de contratos + 86 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:axum:knowledge`, `contract:sqlite:knowledge` e
  `contract:rust-writes:knowledge`: PASS.
- Sem a flag: `contract:axum:skills`, `contract:axum:notebooks`,
  `contract:axum:workflows`, `contract:axum:workspace`,
  `contract:axum:intelligence` e `contract:rust-writes:skills` PASS.

### Rollback

Remover `knowledge` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar
Express e Axum. O Node volta a ser o único escritor do domínio; o Axum deixa de
registrar as rotas. Nada precisa ser reconciliado: mesmo schema, mesmos
snapshots e o lease é liberado por operação.

### Riscos e pendências

- `GET /brain/memories` lê o snapshot persistido (máximo 300 memórias); a
  memória do Node pode conter mais itens.
- O replay do evento WS `brain_memory_updated` no proxy é best-effort: a
  escrita é confirmada mesmo se o evento falhar.
- `POST /knowledge/upload` (multipart, 5 MB), `POST /knowledge/index-folder`
  (disco + path guard) e as 4 rotas de assistentes (estado em memória + WS)
  continuam no Express e precisam de contrato próprio.
- G10 (remoção do caminho Node) e 72 h de monitoramento seguem abertos.

---

## Progresso G9 do domínio `packs` (2026-12-15, Lote H)

**Veredito:** PASS. `CALMON_RUST_WRITES=packs` liga as 3 escritas de CRUD do
Estúdio de Pacotes no Axum; `GET /admin/packs` é leitura migrada por padrão.

### Fronteira declarada

As 6 rotas adiadas (`GET /packs`, `GET /packs/updates`, `GET /packs/registry`,
`POST /packs/:packId/install`, `DELETE /packs/:packId` e
`POST /admin/packs/updates/apply`) compartilham o mesmo motivo: o payload do
Express chama `hydrateInstalledPackResourcesForUser`, que PROVISIONA agentes,
skills e trilhas em `serverState`, em `agent_cores`, nos snapshots e em arquivos
do workspace dos agentes, a partir de `MODULE_PACK_CATALOG` e do
`packageVersionEngine`. É estado insubstituível do Node; o registry ainda faz
fetch externo e grava cache. As rotas migradas reproduzem o corpo JSON do
payload, mas não o provisionamento incidental: a próxima leitura `GET /packs`
no Express reexecuta a hidratação idempotente.

### Operações migradas (`calmon-storage/src/packs.rs`)

| Rota | Operação Rust |
|---|---|
| `GET /admin/packs` | `list_custom_packs` + catálogo estático |
| `POST /admin/packs` | `save_custom_pack` + `build_packs_response_payload` |
| `PUT /admin/packs/:packId` | idem (id forçado pelo path) |
| `DELETE /admin/packs/:packId` | `delete_custom_pack` + filtro de `agents_list` + payload |

`sanitize_custom_pack_input` foi portado de `modulePackEngine.ts` (slug NFD,
`slice` UTF-16, limites de tabs/agentes/skills/trilhas, validação de id oficial)
e o catálogo estático foi embutido em `packs_catalog.json`, gerado de
`modulePackEngine.ts` por `scripts/contract/packs-catalog.ts`; o contrato falha
se divergir. Toda mutação roda em `BEGIN IMMEDIATE` sob o lease do domínio.

### Equivalência (`scripts/contract/sqlite-packs-equivalence.mjs`, npm `contract:sqlite:packs`)

Banco temporário com o schema real, cópia para o lado Rust, mesmas operações nas
duas implementações e comparação de resultados + dump de `installed_packs`,
`custom_packs`, `audit_logs` e `app_state_snapshots` (+ `quick_check`/
`foreign_key_check`). Normalização declarada: timestamps ISO, ids de auditoria
`aud_<ms>_<hex>` e ordem de listas que dependem de `updated_at`/`installed_at`
(empates no mesmo milissegundo). 3 cenários / 16 operações: payload com
semeadura de defaults, CRUD completo com remoção de instalados e validações (id
oficial, nome curto). PASS.

### Contrato (`scripts/contract/axum-packs.mjs`, npm `contract:axum:packs`)

Express sem proxy × Express com proxy × Axum, 10 rotas: catálogo em sincronia;
401 nas 10 (off/on idênticos; Axum 401 nas 4 migradas e 404 nas 6 adiadas); 403
cookie-only sem CSRF nos 3; sequência admin 201/200/200/409/409/400/200/404/200
idêntica off/on/Axum direto; as 6 adiadas seguem no Express
(200/200/200/200/200/400) com Axum 404. Nenhum aviso de fallback. Normalização:
só timestamps ISO.

### Contrato de escrita (`scripts/contract/rust-writes-packs.mjs`, npm `contract:rust-writes:packs`)

Express + Axum reais: create via Axum confirmado por leitura; segunda instância
recusada (503 `writer_busy`); Axum morto → 503 `writer_unavailable` sem fallback
e sem gravação; flag desligada → Node escreve e o Axum responde 405/404 nas
escritas (leitura 200); `quick_check` final ok. PASS.

---

## Progresso G9 do domínio `studio-extensions` (2026-12-15, Lote M)

**Veredito:** PASS. `CALMON_RUST_WRITES=studio-extensions` liga as 15 escritas
do domínio no Axum; as 9 leituras são migradas por padrão.

### Flag

`studio-extensions` entrou em `KNOWN_WRITE_DOMAINS` (`calmon-api/src/writer.rs`)
e em `RUST_WRITE_DOMAINS` (`server.ts`). Sem a flag, nenhuma rota de escrita é
registrada no Axum e o Express atende como hoje.

### Operações migradas (`calmon-storage/src/studio_extensions.rs`)

| Grupo | Operações Rust |
|---|---|
| Pastas | `list_folders`, `create_folder`, `update_folder`, `delete_folder` |
| Projetos | `list_projects`, `get_project`, `create_project`, `update_project`, `delete_project`, `delete_project_document` |
| Prompts | `list_prompts`/`count_prompts`, `create_prompt`, `update_prompt`, `delete_prompt`, `increment_prompt_usage`, `list_prompt_versions` |
| Artefatos | `list_artifact_versions`, `save_artifact_version` |
| Cotas | `get_user_quota`, `get_user_quota_usage_snapshot`, `check_user_quota`, `list_all_user_quotas`, `upsert_user_quota`, `evaluate_user_quota_status`, `sanitize_quota_patch` |
| Preferências | `list_studio_preferences`, `record_studio_module_visit`, `toggle_studio_module_favorite` |

Toda mutação roda em `BEGIN IMMEDIATE` sob o lease do domínio. `nowIso()` vem
do `strftime` do próprio SQLite e os ids aleatórios de `randomblob`, como nos
outros domínios.

### Fronteira declarada

`POST /studio-projects/:id/documents` (reindex semântico por IA),
`.../documents/upload` (base64 + extração + IA), `POST /artifacts/inline-edit`
(IA) e `POST /system/provider-diagnostics` (probes de rede + cofre) seguem no
Express. `GET /prompts` é leitura com seed incidental: com zero prompts o Axum
responde 503 e o proxy cai no Express, que cria os 3 modelos.

### Equivalência (`scripts/contract/sqlite-studio-extensions-equivalence.mjs`, npm `contract:sqlite:studio-extensions`)

Banco temporário com o schema real, cópia para o lado Rust, mesmas operações nas
duas implementações (métodos reais do `store.studioExtRepo`) e comparação de
resultados + dump de `chat_folders`, `chat_sessions`, `studio_projects`,
`studio_project_documents`, `studio_project_chunks`, `prompt_templates`,
`prompt_versions`, `artifact_versions`, `user_quotas`, `usage_ledger` e
`studio_module_usage` (+ `quick_check`). Normalização declarada: timestamps ISO
e ids `fld_/prj_/prm_/prmv_/pchk_/artv_/usg_` + 12 hex. 7 cenários / 69
operações (pastas, projetos, prompts/versionamento, artefatos, cotas/ledger,
preferências). PASS.

### Contrato (`scripts/contract/axum-studio-extensions.mjs`, npm `contract:axum:studio-extensions`)

Express sem proxy × Express com proxy × Axum: 401 nos 3 backends para as 9
leituras; sucesso autenticado idêntico nos 3 (Axum lê o SQLite do proxy) para as
9 (incluindo 404 de projeto inexistente); as 15 escritas e as 4 adiadas seguem
no Express (off × on normalizado) com Axum 404/405; `provider-diagnostics`
compara só status/forma estável. Único fallback declarado e verificado:
`GET /prompts` antes do seed (503 → Express). Nenhum outro aviso
`[axum-proxy]`/`[axum-writer]`.

### Contrato de escrita (`scripts/contract/rust-writes-studio-extensions.mjs`, npm `contract:rust-writes:studio-extensions`)

Express + Axum reais: pastas (POST/PATCH/DELETE), projetos (POST/PATCH/DELETE +
documento), prompts (POST/PATCH/use/DELETE com versões), artefatos (2 versões),
cotas (PUT) e preferências (visit/favorite) via Axum, confirmados por leitura
Express e SQLite direto; segunda instância recusada (503 `writer_busy`) e retry
201; Axum morto → 503 `writer_unavailable` sem fallback e sem gravação; flag
desligada → Node escreve e o Axum responde 405/404 nas escritas (leitura 200);
`quick_check` final ok. PASS.

### Rollback

Remover `studio-extensions` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e
reiniciar Express e Axum. O Node volta a ser o único escritor do domínio; o Axum
deixa de registrar as 15 rotas. Nada precisa ser reconciliado: mesmo schema,
mesmas transações e o lease é liberado por operação.

### Riscos e pendências

- O seed dos 3 prompts-modelo continua sendo escrita do Express no primeiro
  `GET /prompts`; o Axum só lê depois do seed.
- `documents`, `upload`, `inline-edit` e `provider-diagnostics` exigem contrato
  próprio de IA/binário/probes antes de migrar.
- G10 (remoção do caminho Node) e 72 h de monitoramento seguem abertos.

### Resultados

- `cargo test --workspace`: verde (244: 129 da API + 21 de contratos + 94 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:axum:packs`, `contract:sqlite:packs` e
  `contract:rust-writes:packs`: PASS.
- Sem a flag: `contract:axum:skills`, `contract:rust-writes:skills` e
  `contract:axum:knowledge` PASS.

### Rollback

Remover `packs` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express
e Axum. O Node volta a atender as 3 escritas e o Axum deixa de registrá-las.
Nada precisa de reconciliação (mesmo schema, mesmas linhas, lease liberado por
operação).

### Riscos e pendências

- O provisionamento incidental das respostas admin não roda no Axum; a próxima
  `GET /packs` no Node o reexecuta (idempotente).
- `GET /admin/packs` não semeia `installed_packs` (leitura não escreve); o
  payload das escritas semeia dentro do lease, como o Node.
- O filtro de `agents_list` no DELETE atua sobre o snapshot persistido; memória
  ainda não persistida não é vista.
- G10 (remoção do caminho Node) e 72 h de monitoramento seguem abertos.

## Progresso G9 do domínio `maestro` (2026-12-15, Lote I)

**Veredito:** PASS. `CALMON_RUST_WRITES=maestro` liga as 3 escritas do Cérebro
Offline no Axum; as 4 leituras (playbooks, dashboard, cache query e fila) são
migradas por padrão.

### Fronteira declarada

4 rotas seguem no Express: `POST /maestro/route` (motor de roteamento do
Maestro + escrita na cache + conectores externos) e os 3 conectores
`GET /domains/economy/selic`, `/domains/science/search` e
`/domains/health/product/:barcode` (BCB, OpenAlex e Open Food Facts: rede de
terceiros, sem contrato reproduzível offline; o Node já é dono dos conectores).
Isso não é estado em memória: é a camada de integração/IA do Maestro.

### Operações migradas (`calmon-storage/src/maestro.rs`)

| Rota | Operação Rust |
|---|---|
| `GET /maestro/playbooks` | `maestro_playbooks()` (JSON gerado do TS) |
| `POST /maestro/excel-dashboard` | `build_excel_gen_ui_dashboard` |
| `POST /offline-brain/query` | `MaestroRepository::query_semantic_cache` |
| `GET /offline-brain/queue` | `MaestroRepository::list_pending_sync` |
| `POST /offline-brain/cache` | `MaestroRepository::store_semantic_cache` |
| `POST /offline-brain/queue` | `MaestroRepository::enqueue_offline_action` |
| `POST /offline-brain/sync` | `MaestroRepository::mark_synced` |

O casamento da cache é o porte fiel de `querySemanticCache`: normalização
lowercase → sem marcas → espaços colapsados, stopwords, trigramas, cosseno,
sobreposição de tokens, limiar 0.42 e `toFixed(4)`. A soma do cosseno percorre
os trigramas na ordem de inserção do `Map` do JS para o f64 bater bit a bit.
`js_to_fixed` reproduz o arredondamento do `Number.prototype.toFixed` (empate
para o maior inteiro). Ids: `sc_<sha256(user:question)[..16]>` determinístico e
`oq_<hex>-<hex>` aleatório via `randomblob` do próprio SQLite.

### Equivalência (`scripts/contract/sqlite-maestro-equivalence.mjs`, npm `contract:sqlite:maestro`)

Banco temporário com o schema real + `OfflineBrainEngine` (cria as tabelas),
cópia para o lado Rust, mesmas operações nas duas implementações e comparação
de resultados + dump de `offline_semantic_cache` e `offline_sync_queue`
(+ `quick_check`). Normalização: timestamps ISO e ids `oq_` aleatórios;
`sc_`/`payload_sha256` exatos. 4 cenários / 27 operações: cache exata,
aproximada, upsert e miss; fila (enqueue, limites 0/999/negativos, sync);
limiares; playbooks e dashboards (inclusive valores negativos e
`toFixed(2)`). PASS.

### Contrato (`scripts/contract/axum-maestro.mjs`, npm `contract:axum:maestro`)

Express sem proxy × com proxy × Axum, 11 rotas: 401 nas 11 (off/on
idênticos; Axum 401 nas 4 migradas e 404/405 nas adiadas); 403 cookie-only sem
CSRF nos POST migrados; 400 de cache vazia, prompt vazio, ciência sem `q` e
código de barras inválido; sucesso das 4 migradas idêntico nos 3 backends com
cache/fila semeadas pelo Express; as 7 adiadas seguem no Express (incluindo os 3
conectores externos) com Axum 404/405. Nenhum aviso de fallback. Normalização:
timestamps, ids da fila e, nos conectores externos, só status/fonte/formas.
PASS.

### Contrato de escrita (`scripts/contract/rust-writes-maestro.mjs`, npm `contract:rust-writes:maestro`)

Express + Axum reais: cache e fila escritas pelo Axum confirmadas pelas
leituras do proxy; `POST /maestro/route` continua no Express; segunda
instância recusada (503 `writer_busy`); Axum morto → 503
`writer_unavailable` sem fallback e sem gravação; flag desligada → Node
escreve e o Axum responde 404/405/404 nas escritas (leitura 200);
`quick_check` final ok. PASS.

### Resultados

- `cargo test --workspace`: verde (259: 136 da API + 21 de contratos + 102 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:axum:maestro`, `contract:sqlite:maestro` e
  `contract:rust-writes:maestro`: PASS.
- Com a flag desligada: `contract:axum:packs` e `contract:axum:skills` PASS.

### Rollback

Remover `maestro` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar
Express e Axum. O Node volta a atender as 3 escritas e o Axum deixa de
registrá-las. Nada precisa de reconciliação (mesmo schema, mesmas tabelas,
lease liberado por operação).

### Riscos e pendências

- Com a flag ligada, `POST /maestro/route` (Express) ainda pode escrever em
  `offline_semantic_cache` fora do lease; WAL + `busy_timeout` serializam as
  escritas e não há corrupção, mas a posse exclusiva do domínio só fecha
  quando a rota 2 migrar.
- `payload_json` usa a serialização do `serde_json`: números não inteiros
  podem divergir do `JSON.stringify` do JS (ex.: `1.0` vira `1` no Node);
  documentado e coberto por payloads com strings/inteiros.
- G10 (remoção do caminho Node) e 72 h de monitoramento seguem abertos.

## Progresso do domínio `sync` (2026-12-15, Lote J)

**Veredito:** leitura migrada, sem porta G9. As 2 rotas de
`server/routes/syncRouter.ts`: `GET /sync/delta` foi para o Axum;
`POST /sync/delta` continua no Express.

### Fronteira declarada

O POST só muta `serverState.chatSessions` em memória e emite eventos WebSocket
(`sync_delta_applied`, `voice_calibration_synced`); ele não grava no SQLite.
Não há escrita de banco para assumir sob lease, e mover o merge para o Axum
deixaria a memória do Node desatualizada (segunda fonte da verdade) sem
clientes WS no lado Rust. A rota permanece no Node até a Fase 5.

### Operações migradas (`calmon-storage/src/sync.rs`)

| Rota | Operação Rust |
|---|---|
| `GET /sync/delta` | `SyncRepository::list_chat_sessions_for_user` |
| `GET /sync/delta` | `SyncRepository::get_chat_session_messages_relational` |
| `GET /sync/delta` | `SyncRepository::now_iso` (cursor) |

O repositório abre o banco em READ-ONLY (`SQLITE_OPEN_READ_ONLY` +
`PRAGMA query_only`) e porta as duas consultas do `chatRepo.ts`: filtro por
`chat_sessions.user_id`, `ORDER BY pinned DESC, updated_at DESC LIMIT 60`,
contagem/última mensagem do branch ativo, preview cortado em 140 unidades
UTF-16, mensagens `is_active_branch = 1` em ordem cronológica com limite 40 e
os clamps de limite do JS.

### Equivalência (`scripts/contract/sqlite-sync-equivalence.mjs`, npm `contract:sqlite:sync`)

Banco temporário com o schema real (`SQLITE_SCHEMA_DDL`), sessões/mensagens
semeadas pelo store Node, cópia para o lado Rust e as mesmas consultas nas duas
implementações (example `sync-equivalence`, conexão READ-ONLY). Comparação de
resultados (inclusive ordem das chaves) + `quick_check`. Normalização: nenhuma
nos resultados; o corte de par substituto partido é a aproximação declarada e
os cenários o evitam. 5 cenários: vazio; owner/ordenação/limite; mensagens do
branch ativo com limites 40/2/0/negativo/1000; preview de 140 com acento e
emoji; defaults e clamps. PASS.

### Contrato (`scripts/contract/axum-sync.mjs`, npm `contract:axum:sync`)

Express sem proxy × com proxy × Axum direto com 3 sessões semeadas: 200 nos 3
backends (normalizando `sync_cursor` e `updated_at` de agentes/skills, gerados
no boot de cada processo), `?since` nos 3, 401 nos 3, 400 de header inválido e
503 de header ausente no Axum. POST (adiada): 401 e 200 idênticos off/on,
Axum 405; o merge em memória aparece no fallback do GET seguinte via proxy.
Nenhum aviso de fallback. PASS.

### Resultados

- `cargo test --workspace`: verde (273: 146 da API + 22 de contratos + 105 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:axum:sync` e `contract:sqlite:sync`: PASS.
- Regressão: `contract:axum:skills` e `contract:axum:maestro` PASS.

### Rollback

`CALMON_USE_AXUM=0` (ou remover a variável) e reiniciar o Express: o GET volta
ao handler Express e o Axum deixa de ser chamado. Não há flag/lease nem dado a
reconciliar (somente leitura).

### Riscos e pendências

- O fallback de `chatSessions` depende de a memória do Node caber no teto de
  8.192 B; acima disso o Axum responde 503 só quando precisaria dele e o
  Express atende.
- O corte UTF-16 do Rust descarta par substituto partido (o JS manteria o high
  surrogate isolado); `?since` não-escalar é normalizado.
- G10 e a migração do POST/da memória de `chatSessions` seguem abertos.

## Progresso do domínio `remote-control` (2026-12-15, Lote K)

**Veredito:** uma escrita migrada sob lease, sem estado no SQLite. Das 13 rotas
de `server/routes/remoteControlRouter.ts` (todas admin), `POST /remote/wol` foi
para o Axum com `CALMON_RUST_WRITES=remote-control`; as outras 12 continuam no
Express.

### Fronteira declarada

As 12 restantes dependem de execução no SO (PowerShell, entrada de mouse/teclado,
captura de tela), WebSocket (`clipboard_sync`, `mobile_notification`,
`ring_phone`, `mobile_battery_updated`, `approval_requested`), upload/binário
(arquivo em `~/Downloads/CalmonReceive`, tela em base64) ou estado
insubstituível do Node (cache de clipboard em variável privada do router,
`serverState.approvals`). `GET /remote/status` não migra porque o cache de
clipboard não é exportado pelo router e o proxy não o obtém sem duplicar o
estado. Nada disso grava estado do domínio no SQLite de forma que o Rust possa
assumir como dono nesta fase.

### Operações migradas

| Rota | Operação Rust |
|---|---|
| `POST /remote/wol` | `routes/remote_control.rs::wake_on_lan` (`magic_packet` + `std::net::UdpSocket`) sob `DomainWriter::with_lease` |

Nenhum repositório novo em `calmon-storage`: a rota não lê nem grava o banco. O
lease usa só os arquivos de controle do `WriterCoordinator`
(`writer.lock`/`writer.json`/`writer-audit.jsonl`); a conexão gravável não é
aberta porque não há transação. O MAC é sanitizado como no Express
(`[^a-fA-F0-9]` removidos), o pacote é 6×`0xff` + 16×MAC e o envio é broadcast
UDP para `255.255.255.255:9`.

### Equivalência

Não aplicável ao que migrou: o WOL não lê nem grava o banco, então não há
resultado de consulta a comparar em cópias do banco. A prova equivalente é feita
no contrato de escrita: snapshot de `quick_check` + contagem de linhas por
tabela antes/depois das chamadas ao Axum (idênticos).

### Contrato

- `scripts/contract/axum-remote-control.mjs` (`npm run contract:axum:remote-control`):
  401 das 13 rotas idêntico off/on, 403 de papel idêntico off/on, 200 de status
  (normalizando só `uptime_seconds`), 200/400 de WOL, 400/403 das validações
  seguras e eventos WS sem estado; Axum 404 nas 13 sem a flag; nenhum aviso de
  proxy. As rotas com efeito real no host não são exercitadas autenticadas.
- `scripts/contract/rust-writes-remote-control.mjs`
  (`npm run contract:rust-writes:remote-control`): flag ligada com WOL
  atendido pelo Axum via proxy (200/400 iguais ao Axum direto), 403 de papel
  Axum × Express, 403 de CSRF cookie-only, segundo escritor recusado (503
  `writer_busy`) e retry 200, Axum morto → 503 `writer_unavailable` sem
  fallback, banco intacto, flag desligada → Node 200 e Axum 404.

### Resultados

- `cargo test --workspace`: verde (281: 154 da API + 22 de contratos + 105 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:axum:remote-control` e `contract:rust-writes:remote-control`: PASS.
- Regressão com a flag desligada: `contract:axum:maestro`,
  `contract:rust-writes:maestro`, `contract:axum:sync` e `contract:axum:skills`
  PASS.

### Rollback

Remover `remote-control` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e
reiniciar Express e Axum: o Express volta a atender `POST /remote/wol` e o Axum
deixa de registrá-la. Nada precisa de reconciliação (nenhum estado persistido;
o lease é liberado a cada operação).

### Riscos e pendências

- O lease para uma ação sem estado no banco serializa a posse do domínio; sob
  concorrência a espera é de até 5 s antes do 503.
- O WOL depende de broadcast permitido pelo SO/rede; a falha do socket vira 500
  `{detail, code}` como no Express.
- As 12 adiadas exigem ponte de execução no SO, dono de WebSocket no Axum e a
  Fase 5 para clipboard/aprovações. G10 segue aberto.




## Progresso do domínio `studios` (2026-12-15, Lote L)

**Veredito:** 15 leituras/funções puras migradas, 5 escritas migradas sob lease e 6 rotas
adiadas. O domínio de `server/routes/studiosRouter.ts` (26 rotas registradas) fecha com
`CALMON_RUST_WRITES=studios` para as escritas que têm dono no SQLite.

### Fronteira declarada

Continuam no Express: `ALL /mock(/*)?` (a resposta é arbitrária em status/corpo e tem
`setTimeout` de até 2 s, maior que o timeout de 2 s do proxy de leitura), `GET /apps`,
`POST /apps/scaffold`, `GET /apps/:id/download` e `DELETE /apps/:id` (dependem do
`appProjectStore`, memória do processo com buffers ZIP, sem snapshot no SQLite) e
`POST /coding/run/stream` (SSE alimentado por IA que grava mensagens no meio do stream).
As decisões de adiamento estão enumeradas no doc de `routes/studios.rs`.

### Operações migradas (`calmon-storage/src/studios.rs`)

| Rota | Operação Rust |
|---|---|
| `GET /coding/tools`, `POST /mcp/reload` | `StudiosRepository::list_mcp_servers` (mesma query/ordem de `workspaceMcpRepo.listMcpServers`) |
| `GET /coding/sessions/:id/messages` | `list_coding_messages` (LIMIT 200, `id ASC`, mesma projeção) |
| `POST /coding/sessions/:id/messages` | `append_coding_message` (`BEGIN IMMEDIATE`, slices UTF-16 de 128/32/32000) |
| `DELETE /coding/sessions/:id/messages` | `clear_coding_messages` |
| `POST /mock-server/endpoints` | `create_mock_endpoint` (normaliza path, clamps 100..599 e 0..5000, defaults, substitui mesmo método+caminho) |
| `DELETE /mock-server/endpoints/:id` | `delete_mock_endpoint` |
| `POST /coding/approvals/:id/decide` | `decide_approval` (igualdade estrita de string; persiste só se encontrou) |

Configuração de escrita: `DomainWriter::with_lease` (lease ≤ 5 s) → `WriteGuard::check`
(epoch) → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Lease ocupado
→ **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503
`writer_lease_error`**, SQLite → 500.

### Equivalência (`scripts/contract/sqlite-studios-equivalence.mjs`, npm `contract:sqlite:studios`)

4 cenários / 22 operações em cópias do schema real: mensagens (append/list/ordem/slices/
clear), mock endpoints (criar/substituir/apagar/defaults), approvals (`decide` encontrado/
inexistente/id numérico) e projeção de `mcp_servers`. O harness replica o corpo dos
handlers de mock/approvals porque o router não os exporta (declarado no script); as demais
operações usam os métodos reais do store. Normalização só de timestamps ISO e ids
`mock_<hex8>`; dump de `coding_session_messages`, snapshots e `quick_check` comparados.

### Contrato

- `scripts/contract/axum-studios.mjs` (`npm run contract:axum:studios`): 2 Express
  (proxy off/on, SQLite separados) + Axum lendo o do proxy. 401 × 20 chamadas nos 3
  backends, 403 cookie-only sem CSRF nos POST, sucesso autenticado × 3 (normalizando só
  timestamps e ids de mock) e as 6 adiadas com Express atendendo e Axum 404. Nenhum
  aviso de fallback.
- `scripts/contract/rust-writes-studios.mjs` (`npm run contract:rust-writes:studios`):
  flag ligada com as 5 escritas via Axum (confirmadas por GET do proxy e snapshot),
  segundo escritor recusado (503 `writer_busy`) e retry 201, Axum morto → 503
  `writer_unavailable` sem fallback e sem gravação, flag desligada → Node 201 e Axum
  405/405/404 nas escritas (leitura 200), `quick_check` final.

### Resultados

- `cargo test --workspace`: verde (292: 161 da API + 22 de contratos + 109 de storage).
- `npm.cmd run typecheck`: verde.
- `contract:axum:studios`, `contract:sqlite:studios` e `contract:rust-writes:studios`: PASS.
- Regressão com a flag desligada: `contract:axum:skills` e `contract:rust-writes:skills` PASS.

### Rollback

Remover `studios` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum:
o Express volta a atender as 5 escritas e o Axum deixa de registrá-las. Nada precisa de
reconciliação (mesmo schema, mesmos snapshots `mock_endpoints`/`approvals`, lease liberado
por operação).

### Riscos e pendências

- Com a flag ligada, o Express ainda escreve `mock_endpoints`/`approvals`/mensagens em
  caminhos não interceptados (`ALL /mock` só lê; `POST /coding/run/stream` grava mensagens).
  O WAL + `busy_timeout` serializam, mas não há coordenação lógica entre Node e Axum para o
  mesmo namespace: uma atualização concorrente pode perder escrita. Declarado; o produto é
  single-user (ADR-015).
- `GET /mock-server/endpoints` depende do header interno (teto 12.288 B); acima do teto o
  proxy omite e o Express atende (503 do Axum).
- As 6 adiadas exigem dono de ZIP/binário, memória de apps e SSE/IA no Axum; G10 e o
  monitoramento de 72 h com a flag ligada seguem abertos.

## Lote N da Fase 4: escritas do domínio `agents` sob flag

### Escopo

Cinco escritas do `agentsRouter` passaram ao Axum com `CALMON_RUST_WRITES=agents`:
`POST/DELETE /agents/:role/memories(/:memoryId)`, `PUT/DELETE /agent-routes/:role` e
`POST /agents/apply-model-recommendations`. Todas persistem um único namespace de
`app_state_snapshots` (`agent_memories`, `agent_routes` ou `agents_list`), o que as torna
seguras sob o protocolo do ADR-008. As demais escritas do domínio (CRUD do catálogo,
pacote/núcleo, referências e import/export) continuam no Node: elas mutam três ou mais
namespaces, gravam arquivos do workspace e `audit_logs`, ou dependem de IA/SSE/ZIP.

### Protocolo por operação

`DomainWriter::with_lease` (um `WriterCoordinator` por processo): lease (≤5 s) →
`WriteGuard::check` (epoch) → `AgentsRepository::writable` → `BEGIN IMMEDIATE` → leitura do
namespace, mutação e UPSERT → fecha a conexão → libera o lease. Lease ocupado → 503
`writer_busy`; epoch antigo → 409 `stale_epoch`; falha do coordenador → 503
`writer_lease_error`; SQLite → 500. O proxy do Express não tem fallback duplo para essas
rotas: com o Axum morto a resposta é 503 `writer_unavailable`.

### Contratos

- `scripts/contract/axum-agents.mjs` (`npm run contract:axum:agents`): 32 rotas. 8 leituras
  migradas comparadas Express off × on × Axum (normalizando só timestamps ISO e ids
  `mem_<ms>`), 401 nas 8, 400 do path guard, 404 de agente/referência, headers internos
  inválido (400) e ausente (503), 4 leituras adiadas (Express 200 off/on, Axum 404), ZIP de
  export (status), 14 rotas adiadas de escrita/IA (401 off/on, Axum 404/405) e as 5
  escritas com a flag desligada (Express atende, Axum 404/405) + 403 do guard CSRF.
- `scripts/contract/sqlite-agents-equivalence.mjs` (`npm run contract:sqlite:agents`):
  4 cenários em cópias do banco comparando `listAgentReferences`, `getAgentReference` e
  `listAgentHistoryMessages` do Node com o example Rust read-only (resultados e ordem de
  chaves idênticos, `quick_check` ok).
- `scripts/contract/rust-writes-agents.mjs` (`npm run contract:rust-writes:agents`):
  5 escritas via Axum confirmadas por leitura Express (memória recarregada), segundo
  escritor recusado pelo lease (503 `writer_busy`) e retry 201, Axum morto → 503
  `writer_unavailable` sem fallback, flag desligada → Node 201 e Axum 404/405,
  `quick_check` final ok.

### Resultados

- `cargo test --workspace`: verde (319: 178 da API + 22 de contratos + 119 de storage).
- `npm.cmd run typecheck`: verde.
- `contract:axum:agents`, `contract:sqlite:agents` e `contract:rust-writes:agents`: PASS.
- Regressão com a flag desligada: `contract:axum:skills` e `contract:axum:sync` PASS.

### Rollback

Remover `agents` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum: o
Express volta a atender as 5 escritas e o Axum deixa de registrá-las. Nenhum dado precisa de
reconciliação (mesmos namespaces, mesmas transações, lease liberado por operação).

### Riscos e pendências

- Estado acima do teto do header interno é omitido (nunca truncado): o Axum responde 503 e
  o Express atende. `agent_memories`/`agent_versions` grandes dependem desse fallback.
- O CRUD do catálogo continua escrevendo os mesmos namespaces pelo Node fora do lease
  quando a flag está ligada (ex.: `PUT /agents/:role/config` também grava `agents_list`).
  WAL + `busy_timeout` serializam, mas não há coordenação lógica: uma atualização
  concorrente pode perder escrita. Declarado; produto single-user (ADR-015).
- G10 (remoção do caminho Node) e 72 h de monitoramento com a flag ligada seguem abertos.

## Lote O da Fase 4: escritas do domínio `chat` sob flag

### Escopo

Quatro escritas do `chatRouter` passaram ao Axum com `CALMON_RUST_WRITES=chat`:
`PATCH/DELETE /chat/sessions/:id` e `POST /chat/sessions/:id/fork|branch`. Todas operam
somente em `chat_sessions`/`chat_messages`, com transação `BEGIN IMMEDIATE`, o que as torna
seguras sob o protocolo do ADR-008. Continuam no Node: as rotas de IA/SSE (`/chat`, `/chat/stream`,
`/chat/compare`, `/chat/runs/:runId/resume`), sandbox, download binário de artefato, o motor de
runs duráveis, `preflight` (cofre/conectividade) e as mutações de `tasks` (a memória do Node é a
fonte de `deleted`/`purged_count`).

### Protocolo por operação

`DomainWriter::with_lease` (um `WriterCoordinator` por processo): lease (≤5 s) →
`WriteGuard::check` (epoch) → `ChatRepository::writable` → `BEGIN IMMEDIATE` → operação →
fecha a conexão → libera o lease. Lease ocupado → 503 `writer_busy`; epoch antigo → 409
`stale_epoch`; falha do coordenador → 503 `writer_lease_error`; SQLite → 500. O proxy do
Express não tem fallback duplo: com o Axum morto a resposta é 503 `writer_unavailable`.

### Equivalência

`scripts/contract/sqlite-chat-equivalence.mjs` (`npm run contract:sqlite:chat`): 7 cenários em
cópias do banco comparando listagem, detalhe com ramos, busca, export, patch, delete, fork e
branch do Node com o example Rust `chat-equivalence` (feature `test-writable`). Normalização
declarada: só valores do relógio (`<now>`) e ids gerados pelo fork (`<fork-session>`/
`<fork-message-N>`); o estado final das tabelas também é comparado.

### Contratos

- `scripts/contract/axum-chat.mjs` (`npm run contract:axum:chat`): 21 rotas. 5 leituras
  migradas comparadas Express off × on × Axum, 401 nas 21 (Express off/on), 404 de sessão de
  outro dono, export Markdown/404 texto puro, 403 do guard CSRF e Axum 404/405 nas adiadas.
- `scripts/contract/rust-writes-chat.mjs` (`npm run contract:rust-writes:chat`): as 4
  escritas via Axum confirmadas direto no SQLite, segundo escritor recusado pelo lease
  (503 `writer_busy`) e retry 200, Axum morto → 503 `writer_unavailable` sem fallback,
  flag desligada → Node 200 e Axum 405/404, `quick_check` final ok.

### Resultados

- `cargo test --workspace`: verde (336: 186 da API + 22 de contratos + 128 de storage).
- `npm.cmd run typecheck`: verde.
- `contract:axum:chat`, `contract:sqlite:chat` e `contract:rust-writes:chat`: PASS.
- Regressão com a flag desligada: `contract:axum:sync` e `contract:axum:skills` PASS.

### Rollback

Remover `chat` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum: o
Express volta a atender as 4 escritas e o Axum deixa de registrá-las. Nenhum dado precisa de
reconciliação (mesmo schema, mesmas transações, lease liberado por operação).

### Riscos e pendências

- `GET /chat/sessions/:id` depende de `X-Calmon-Chat-Tasks`: estado acima do teto é omitido
  (nunca truncado) e o Axum responde 503 para o Express atender.
- O fork copia conteúdo já redigido pelo Node na gravação original; não há segunda redação no
  Rust (documentado no módulo).
- O corte de strings é feito em unidades UTF-16; um par substituto partido é descartado
  inteiro (o JS manteria o high surrogate isolado).
- G10 (remoção do caminho Node) e 72 h de monitoramento com a flag ligada seguem abertos.

## Progresso G11 (Lote P: escritas do domínio `security`) (2026-12-15)

### Escopo

Três escritas do `securityRouter` passaram ao Axum com `CALMON_RUST_WRITES=security`:
`POST /security/network-isolation` (admin), `POST /security/apply-policy`
(admin/developer) e `PUT /security/permissions-matrix/:agentRole` (admin). Todas
persistem `app_state_snapshots` (`security_flags`/`permissions_matrix`) e, nas duas
últimas, `audit_logs` com `BEGIN IMMEDIATE`, sob o protocolo do ADR-008.
Continuam no Node: `POST /security/scan-cves/:projectId` (disco/cwd do Node),
`POST /security/sentinel/scan` e `POST /security/sentinel/incidents/:id/playbook`
(mutam estado em memória e emitem WebSocket) e `POST /security/sentinel/vault`
(cofre/PIN com lockout em tempo constante).

### Protocolo por operação

`DomainWriter::with_lease` (um `WriterCoordinator` por processo): lease (≤5 s) →
`WriteGuard::check` (epoch) → `SecurityRepository::writable` → `BEGIN IMMEDIATE`
→ operação → fecha a conexão → libera o lease. Lease ocupado → 503 `writer_busy`;
epoch antigo → 409 `stale_epoch`; falha do coordenador → 503
`writer_lease_error`; SQLite → 500. O proxy do Express não tem fallback duplo:
com o Axum morto a resposta é 503 `writer_unavailable`. As flags/matriz atuais
vêm do Node por header interno (`X-Calmon-Security-Flags`,
`X-Calmon-Permissions-Matrix`) para o snapshot ser reescrito completo.

### Equivalência

`scripts/contract/sqlite-security-equivalence.mjs` (`npm run contract:sqlite:security`):
2 cenários em cópias do banco comparando as 3 escritas do Node (`persistSecurity`
+ `recordAuditEntry`) com o example Rust `security-equivalence` (feature
`test-writable`). Normalização declarada: timestamps ISO-8601 → `<ts>`; ids de
auditoria não entram no dump. Divergência declarada: o corte de `folder_scope`
em 64 unidades UTF-16 descarta par substituto partido no Rust (o JS manteria o
high surrogate isolado).

### Contratos

- `scripts/contract/axum-security.mjs` (`npm run contract:axum:security`):
  12 rotas. 401/404 nos 3 backends, 403 de `requireRole` e 403 de CSRF
  cookie-only idênticos, 5 leituras 200 comparadas Express off × on × Axum,
  fronteira de headers (503 ausente, 400 inválido), sequência das 3 escritas
  (200/200/200/404/400/200/200) idêntica off × on × Axum direto e as 4 adiadas
  mantendo o contrato no Express com Axum 404.
- `scripts/contract/rust-writes-security.mjs` (`npm run contract:rust-writes:security`):
  as 3 escritas via Axum confirmadas por leitura Express, segundo escritor
  recusado pelo lease (503 `writer_busy`) e retry 200, Axum morto → 503
  `writer_unavailable` sem fallback, flag desligada → Node 200 e Axum 404,
  `quick_check` final ok.

### Resultados

- `cargo test --workspace`: verde (356: 201 da API + 22 de contratos + 133 de storage).
- `npm.cmd run typecheck`: verde.
- `contract:axum:security`, `contract:sqlite:security` e `contract:rust-writes:security`: PASS.
- Regressão com a flag desligada: `contract:axum:skills` PASS.

### Rollback

Remover `security` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar
Express e Axum: o Express volta a atender as 3 escritas e o Axum deixa de
registrá-las. Nenhum dado precisa de reconciliação (mesmo schema, mesmas
transações, lease liberado por operação).

### Riscos e pendências

- Matriz/incidentes acima do teto do header são omitidos (nunca truncados): a
  escrita responde 503 e o Express não é chamado (sem fallback); documentado.
- O PIN do cofre, o lockout e as mutações da Sentinela com WebSocket exigem um
  contrato de segurança próprio antes de migrar.
- G10 (remoção do caminho Node) e 72 h de monitoramento com a flag ligada seguem
  abertos.


## Lote Q da Fase 4: leitura do cofre no domínio `models` (2026-12-15)

### Escopo

Uma única leitura SQLite migrou para o Axum: `GET /models/vault`
(`provider_vault_keys`). Ela lista METADADOS do cofre do dono da sessão
(`key_id`, rótulo, provedor, chave mascarada, URL, modelo, flags e último teste)
ordenados por `is_default DESC, updated_at DESC`. A coluna
`encrypted_api_key` não é selecionada: nenhuma cifra, derivação de chave ou
cookie selado foi portada. As demais 25 rotas do domínio seguem no Express
(cofre/criptografia, rede, IA, SSE, worker Python ou estado do Node).

### Implementação Rust

`calmon-storage/src/models.rs`: `ModelsRepository::read_only` (rusqlite
READ-ONLY + `query_only` + `busy_timeout` 5 s) e
`list_provider_vault_keys(owner)` com o mesmo SQL de `vaultRepo.ts`; string
vazia em `last_tested_at/status/message` vira `null` como no Node, e
`is_active`/`is_default` são `Boolean(INTEGER)`. `external_provider_name` porta
o mapa `EXTERNAL_PROVIDERS[...]?.name || provider` (chave exata).

### Sem protocolo de escrita neste lote

Nenhuma escrita de `models` pôde migrar: todas as mutações dependem do cofre
cifrado + cookie selado, de rede/download, de IA ou do estado em memória do
Node. Portanto `models` não entra em `CALMON_RUST_WRITES`, não há
lease/epoch deste domínio e as garantias do ADR-008 continuam valendo pelo
lado do Node (único escritor). O contrato `axum-models.mjs` roda o Express com
proxy com `CALMON_RUST_WRITES=models` e prova que o comportamento não muda
(flag desconhecida ignorada; `PUT /models/hardware` continua no Express e o
Axum não expõe nenhuma escrita).

### Equivalência

`scripts/contract/sqlite-models-equivalence.mjs` (`npm run contract:sqlite:models`):
3 cenários (`admin`, `ana`, `ninguem`) em cópias do banco. O Node usa
`store.listProviderVaultKeys`; o Rust usa o example `models-equivalence`
(READ-ONLY, sem feature de escrita). Nada é normalizado (timestamps semeados) e
o sha256 da cópia Rust é comparado antes/depois para provar que a leitura não
modifica o arquivo. Casos de borda: default primeiro, `updated_at` como
desempate, string vazia → `null`, inativo, provedor desconhecido, Unicode e
dono diferente.

### Resultados

- `cargo test --workspace`: verde (377: 216 da API + 26 de contratos + 135 de storage).
- `npm.cmd run typecheck`: verde.
- `contract:axum:models`: PASS (26 rotas; 4 migradas × 3 backends).
- `contract:sqlite:models`: PASS (3 cenários; cópia Rust intacta).

### Rollback

`CALMON_USE_AXUM=0` e reiniciar o Express: `GET /models/vault` volta ao
handler Express. Sem flag/lease e sem dado a reconciliar.

### Riscos e pendências

- `GET /models/vault` expõe só metadados, mas continua sendo superfície do
  cofre: qualquer evolução (detected/enabled models, cookie, default) volta
  para o contrato do cofre no Express.
- O dono no Axum é `SessionUser.username`; o caminho de companion
  (`getCompanionCaller`) só existe no Express e não é proxiado.
- As 22 rotas adiadas exigem contrato próprio de cofre/PIN, rede, SSE, IA,
  worker Python e estado do Node antes de migrar.

## Lote R da Fase 4: escritas do domínio `voice` sob flag (2026-12-15)

### Escopo

Duas escritas do `voiceCompanionRouter` passaram ao Axum com
`CALMON_RUST_WRITES=voice`: `PUT /push/config` (merge da configuração de push e
persistência de `push_bridge_config`) e `DELETE /devices/:id` (revogação em
`paired_devices` + filtro da lista em memória). As demais 20 rotas do domínio
foram classificadas no doc de `routes/voice.rs`: 7 leituras migradas e 13
adiadas por IA/TTS/STT, áudio, probes do worker Python, WebSocket, estado
efêmero do Node ou ZIP binário.

### Protocolo por operação

`DomainWriter::with_lease` (um `WriterCoordinator` por processo): lease (≤5 s) →
`WriteGuard::check` (epoch) → `VoiceRepository::writable` → `BEGIN IMMEDIATE` →
operação → fecha a conexão → libera o lease. Lease ocupado → 503 `writer_busy`;
epoch antigo → 409 `stale_epoch`; falha do coordenador → 503
`writer_lease_error`; SQLite → 500. O proxy do Express não tem fallback duplo:
com o Axum morto a resposta é 503 `writer_unavailable`.

`PUT /push/config` recebe do Node a configuração atual
(`X-Calmon-Push-Bridge-Config`, teto 4.096 B) e as notificações recentes
(`X-Calmon-Recent-Push-Notifications`, 8.192 B) para reproduzir a resposta
`getPushConfigPayload()` sem expor o token (mascarado no Axum). `DELETE
/devices/:id` recebe `X-Calmon-Paired-Devices` (8.192 B). Depois do 2xx o proxy
recarrega `serverState.pushBridgeConfig` do snapshot e `pairedDevicesList` da
resposta.

### Equivalência (`scripts/contract/sqlite-voice-equivalence.mjs`, npm `contract:sqlite:voice`)

Banco temporário com o schema real, cópia para o lado Rust, mesmas operações nas
duas implementações e comparação de resultados + dump de
`app_state_snapshots`/`paired_devices` (+ `quick_check`). Normalização
declarada: só `updated_at` do snapshot e `revoked_at` dos dispositivos
(relógios diferentes). 2 cenários / 11 operações: merge válido, webhook local
recusado, limpeza do webhook, cortes de 64/160/240 e tipos errados; revogação
existente, repetida e desconhecida. PASS.

### Contratos

- `scripts/contract/axum-voice.mjs` (`npm run contract:axum:voice`): 22 rotas.
  7 leituras migradas comparadas Express off × on × Axum (briefing, manifesto,
  sentenças de TTS, push config, companion state/script e devices, com o estado
  do proxy em header), 401 nas 7, 403 de CSRF cookie-only, 400 de JSON inválido;
  as 2 escritas sem flag e as 13 adiadas com 401 off/on idênticos e Axum
  404/405. Nenhum aviso `[axum-proxy]`. PASS.
- `scripts/contract/rust-writes-voice.mjs` (`npm run contract:rust-writes:voice`):
  pareamento real no Node → `DELETE /devices/:id` pelo Axum confirmado pela
  leitura Express e por `revoked_at`; `PUT /push/config` confirmado pela leitura
  Express e pelo snapshot; webhook local → 400 sem gravação; segunda instância
  recusada (503 `writer_busy`) e retry 200; Axum morto → 503
  `writer_unavailable` sem fallback e sem gravação; flag desligada → Node 200 e
  Axum 405/404; `quick_check` final ok. PASS.

### Resultados

- `cargo test --workspace`: verde (399: 231 da API + 26 de contratos + 142 de storage).
- `npm.cmd run typecheck`: verde.
- `contract:axum:voice`, `contract:sqlite:voice` e `contract:rust-writes:voice`: PASS.
- Regressão com a flag desligada: `contract:axum:models` e `contract:axum:skills` PASS.

### Rollback

Remover `voice` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express
e Axum: o Express volta a atender as 2 escritas e o Axum deixa de registrá-las.
As leituras voltam ao Express com `CALMON_USE_AXUM=0`. Nenhum dado precisa de
reconciliação (mesmo schema, mesmo snapshot, lease liberado por operação).

### Riscos e pendências

- O 400 de `PUT /push/config` é atômico no Axum: o Express muta parcialmente a
  memória (campos anteriores ao webhook inválido) antes de responder 400, sem
  persistir. Divergência declarada; o banco não é afetado em nenhum dos lados.
- Estado do companion acima do teto do header é omitido (nunca truncado): o
  Axum responde 503 e o Express atende. `GET /devices` com sessão de pareamento
  expirada também cai no Express, que renova a sessão.
- IA/TTS/STT, áudio binário, WebSocket, probes do worker Python e ZIP do app
  Android exigem contrato próprio. G10 (remoção do caminho Node) e 72 h de
  monitoramento seguem abertos.

## Lote S da Fase 4: domínio `assistant` (2026-12-15)

### Escopo

Das 46 rotas de `assistantRouter.ts` (39) + `assistantAutomationRoutes.ts` (7),
27 passaram ao Axum e 19 continuam no Express. Migradas: 17 leituras (sessões e
turns, governança, memórias semânticas, auditoria, backup, fila offline,
notificações, automações/execuções/outbox e as funções puras playbooks,
meta/support, app-check, volume-clamp, lock-command e action-card) e 10 escritas
sob flag (`DELETE /assistant/sessions/:sessionId`, `PUT /assistant/governance`,
`DELETE /assistant/brain/memories`, `POST /assistant/brain/restore`,
`POST /assistant/offline/queue|sync`,
`POST /assistant/notifications/ack|ack-all`,
`POST /assistant/automations/outbox/:id/ack` e
`POST /assistant/automations/decide`). Adiadas: IA/SSE (`command`,
`command/stream`), xlsx (`excel-dashboard`), rede (`connectors/*`,
`briefing/live`), SO (`system/diagnostics`, `system/winget-search`), cofre/PIN
(`security/pin*`), estado do Node (`metrics`, `winget-validate`, `mobile/pair*`,
`mobile/devices*`), companion + notebooks (`upload-to-folder`) e o executor de
automações (`automations/webhook`, `automations/:id/run`).

### Operações migradas (`calmon-storage/src/assistant.rs`)

`AssistantRepository` (read-only nas leituras; gravável só sob lease ou em
cópia de teste) porta as consultas/mutações dos módulos reais:

| Rota | Operação Rust |
|---|---|
| `GET /assistant/sessions` | `list_sessions` (subqueries de contagem e última mensagem, preview 140 UTF-16) |
| `GET /assistant/sessions/:id` | `get_session` (limite 1..500, mensagens em ordem cronológica) |
| `DELETE /assistant/sessions/:id` | `delete_session` (checa dono, apaga mensagens e sessão em `BEGIN IMMEDIATE`) |
| `GET/PUT /assistant/governance` | `get_governance` / `set_governance` (upsert + auditoria) |
| `GET/DELETE /assistant/brain/memories` | `list_memories` / `clear_memories` (+ auditoria) |
| `GET /assistant/brain/audit` | `list_privacy_audit` |
| `GET/POST /assistant/brain/backup|restore` | `export_backup` (SHA-256 do JSON das memórias) / `restore_backup` |
| `GET/POST /assistant/offline/queue` | `list_offline_queue` / `enqueue_offline_action` |
| `POST /assistant/offline/sync` | `mark_synced` |
| `GET /assistant/notifications` | `list_notifications` (`SELECT *`, status `all` ou filtrado, LIMIT 50) |
| `POST /assistant/notifications/ack|ack-all` | `ack_notification` / `ack_all_notifications` |
| `GET /assistant/automations` | `list_automations` (50 por `decided_at DESC`) |
| `GET /assistant/automations/runs` | `list_automation_runs` (30 por `fired_at DESC`) |
| `GET /assistant/automations/outbox` | `list_outbox` (payload JSON parseado, limite 20/100) |
| `POST .../outbox/:id/ack` | `ack_outbox_item` (id `aout_*` e status validados, só pendente) |
| `POST /assistant/automations/decide` | `decide_automation` (upsert) |

### Protocolo por operação

`DomainWriter::with_lease`: lease (≤5 s) → `WriteGuard::check` (epoch) →
`AssistantRepository::writable` → `BEGIN IMMEDIATE` → operação → fecha a
conexão → libera o lease. Lease ocupado → 503 `writer_busy`; epoch antigo → 409
`stale_epoch`; falha do coordenador → 503 `writer_lease_error`; SQLite → 500.
O proxy do Express não tem fallback duplo: com o Axum morto a resposta é 503
`writer_unavailable`.

### Equivalência (`scripts/contract/sqlite-assistant-equivalence.mjs`, npm `contract:sqlite:assistant`)

Banco temporário com o schema real dos módulos, cópia para o lado Rust, as
mesmas 40 operações no Node (módulos reais; SQL do router espelhado em
`listAutomations`/`listAutomationRuns`/`decideAutomation`, declarado) e no Rust
(example `assistant-equivalence`, feature `test-writable`). Comparação de
resultados + dump canônico de 10 tabelas + `quick_check`. Normalização
declarada: timestamps ISO → `<ts>`, ids gerados `aud_*`/`oq_*` → `<id>` e
ordenação canônica do dump (empates de timestamp e ids aleatórios). PASS.

### Contratos

- `scripts/contract/axum-assistant.mjs` (`npm run contract:axum:assistant`):
  2 Express (proxy off/on, SQLite separados e semeados) + Axum. 17 leituras
  comparadas Express off × on × Axum (sessões/turns, detalhe com limite, 404,
  governança, memórias, auditoria, backup, fila, meta/support, app-check × 10,
  volume-clamp 200/422, lock-command, action-card, notificações unread/all,
  automações, runs, outbox), 401 × 17, 403 de CSRF cookie-only e as 10 escritas
  sem flag + 19 adiadas com Express off/on idênticos e Axum 404/405. Nenhum
  aviso `[axum-proxy]`. PASS.
- `scripts/contract/rust-writes-assistant.mjs`
  (`npm run contract:rust-writes:assistant`): as 10 escritas via Axum
  confirmadas direto no SQLite (ou por leitura Express), 422 preservado,
  segunda instância recusada pelo lease (503 `writer_busy`) e retry 200, Axum
  morto → 503 `writer_unavailable` sem fallback e sem gravação, flag desligada
  → Node escreve e Axum 405/404, `quick_check` final ok. PASS.

### Resultados

- `cargo test --workspace`: verde (410: 237 da API + 26 de contratos + 147 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:axum:assistant`, `contract:sqlite:assistant` e
  `contract:rust-writes:assistant`: PASS.
- Regressão com a flag desligada: `contract:axum:voice` PASS.

### Rollback

Remover `assistant` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar
Express e Axum: o Express volta a atender as 10 escritas e o Axum deixa de
registrá-las. As 17 leituras voltam ao Express com `CALMON_USE_AXUM=0`. Nada
precisa de reconciliação (mesmo schema, mesmas transações, lease liberado por
operação).

### Riscos e pendências

- O 422 do Axum mantém a forma `{error:{code:'validation_error',fields}}`, mas as
  mensagens do zod são reproduzidas por aproximação; o contrato compara código +
  chaves dos campos (declarado).
- O SHA-256 de `restore` é calculado sobre a re-serialização do JSON: com
  strings (o formato real do backup) é idêntico; números com representação
  diferente (`1.0` × `1`) são a diferença declarada.
- `restore` com `memories` inválido é atômico no Rust (ROLLBACK); o Express,
  sem transação, gravaria os itens anteriores e depois responderia 500. Só o
  caminho de erro patológico diverge; o banco nunca fica parcial no lado Rust.
- O par substituto partido no corte UTF-16 é descartado no Rust (o JS manteria
  o high surrogate isolado).
- IA/SSE, xlsx, rede, SO, cofre/PIN, companion e o executor de automações
  exigem contrato próprio. G10 (remoção do caminho Node) e 72 h de
  monitoramento com a flag ligada seguem abertos.

## Lote T da Fase 4: dom�nio `brain` (2026-12-16)

### Escopo

Das 51 rotas de `brainRouter.ts`, 8 passaram ao Axum e 43 continuam no Express.
Migradas: 2 leituras (`GET /brain/profiles`, `GET /brain/mcp/servers`) e 6
escritas sob flag (`PATCH /brain/identity`, `POST/DELETE /brain/profiles[...]`,
`POST/PATCH/DELETE /brain/mcp/servers[...]`). Adiadas: worker Python e fila
serial (mem�ria, reindexa��o, extra��o), runtime MCP stdio/HTTP
(`discover`/`invoke`/`runtime`), daemon do agendador e gateway de canais
(estado em mem�ria + envio externo), sandbox do SO, ZIP/bin�rio
(`backup`, `bundle`), `calmon-pack`, probes de rede e estado insubstitu�vel do
Node (workspace/perfil ativos, infraestrutura).

### Opera��es migradas (`calmon-storage/src/brain.rs`)

`BrainRepository` (read-only nas leituras; grav�vel s� sob lease ou em c�pia de
teste) porta:

| Rota | Opera��o Rust |
|---|---|
| `GET /brain/profiles` | `list_brain_profiles` (`{activeProfileId, profiles}`, `rowToConnectionProfile`) |
| `GET /brain/mcp/servers` | `list_mcp_servers` (`{servers, logs}`, `rowToMcpServer`, �ltimos 25 logs) |
| `PATCH /brain/identity` | `update_identity` (trim/corte 64 e 32, auditoria) |
| `POST /brain/profiles` | `add_brain_profile` (valida��o de URL/nome, INSERT + auditoria) |
| `DELETE /brain/profiles/:id` | `delete_brain_profile` (local protegido, reativa o local se o removido era ativo) |
| `POST /brain/mcp/servers` | `add_mcp_server` (valida��o de endpoint stdio/HTTP) |
| `PATCH /brain/mcp/servers/:id/approval` | `toggle_mcp_server_approval` (auditoria approved/revoked) |
| `DELETE /brain/mcp/servers/:id` | `delete_mcp_server` (nativos protegidos, auditoria) |

A auditoria usa `aud_<ms base36>_<16 hex>` e ator `admin`/`system`, como
`appendAuditLog` do store.

### Protocolo por opera��o

`DomainWriter::with_lease`: lease (=5 s) ? `WriteGuard::check` (epoch) ?
`BrainRepository::writable` ? `BEGIN IMMEDIATE` ? opera��o ? fecha a conex�o ?
libera o lease. Lease ocupado ? 503 `writer_busy`; epoch antigo ? 409
`stale_epoch`; falha do coordenador ? 503 `writer_lease_error`; SQLite ? 500 no
runner (o handler converte o erro interno em 400/404 `{error, code}`, como o
catch-all do Express). O proxy do Express n�o tem fallback duplo: com o Axum
morto a resposta � 503 `writer_unavailable`.

### Equival�ncia (`scripts/contract/sqlite-brain-equivalence.mjs`, npm `contract:sqlite:brain`)

Banco tempor�rio com o schema real (`SQLITE_SCHEMA_DDL`), semeaduras do store
(identidade, perfis padr�o, MCP nativos), c�pia para o lado Rust, as mesmas 31
opera��es no Node (m�todos reais do store) e no Rust (example
`brain-equivalence`, feature `test-writable`). Compara��o de resultados + dump
can�nico de `brain_identity`, `brain_profiles`, `mcp_servers`, `mcp_tool_logs`
e `audit_logs` + `quick_check`/`foreign_key_check`. Normaliza��o declarada:
timestamps ISO ? `<ts>`, ids gerados `brain_*`/`mcp_*`/`aud_*`/`mcplog_*` ?
`<id>` e ordena��o can�nica do dump. PASS (3 cen�rios).

### Contratos

- `scripts/contract/axum-brain.mjs` (`npm run contract:axum:brain`): 2 Express
  (proxy off/on, SQLite separados) + Axum. 401 das 49 autenticadas id�ntico
  off/on; Axum 401 nas 8 migradas e 404 nas 43 adiadas (p�blicas `health` e
  webhook: Express responde, Axum 404); 200 � 3 backends nas 2 leituras; 403
  cookie-only sem CSRF nas 6 escritas; sequ�ncia autenticada id�ntica nos 3
  backends (200 identity, 201 perfil, 200 lista, 200/404 delete, 201 MCP,
  200/200 aprova��o, 200/400 delete, 400 valida��o). Nenhum aviso
  `[axum-proxy]`/`[axum-writer]`. PASS.
- `scripts/contract/rust-writes-brain.mjs` (`npm run contract:rust-writes:brain`):
  as 6 escritas via Axum confirmadas por leitura Express/SQLite, segunda
  inst�ncia recusada pelo lease (503 `writer_busy`) e retry 201, Axum morto ?
  503 `writer_unavailable` sem fallback e sem grava��o, flag desligada ? Node
  escreve e Axum 404/405, `quick_check` final ok. PASS.

### Resultados

- `cargo test --workspace`: verde (421: 243 da API + 26 de contratos + 152 de
  storage; 0 falhas).
- `npm.cmd run typecheck`: verde.
- `contract:axum:brain`, `contract:sqlite:brain` e `contract:rust-writes:brain`:
  PASS.
- Regress�o com a flag desligada: `contract:axum:assistant` PASS.

### Rollback

Remover `brain` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar
Express e Axum: o Express volta a atender as 6 escritas e o Axum deixa de
registr�-las; as 2 leituras voltam ao Express com `CALMON_USE_AXUM=0`. Nada
precisa de reconcilia��o (mesmo schema, mesmas tabelas, lease liberado por
opera��o).

### Riscos e pend�ncias

- As 43 adiadas exigem contratos pr�prios (worker Python, runtime MCP,
  daemon/canais, sandbox, ZIP/bin�rio) e G10/72 h de monitoramento seguem
  abertos.
- Falha de SQLite numa escrita do C�rebro responde 400 gen�rico no Axum (o
  Express responde 400 com a mensagem crua); s� o caminho de erro diverge.
- As escritas Rust s�o transacionais (INSERT + auditoria); o Express n�o � �
  uma falha entre as duas deixaria o perfil sem auditoria no Node.
- `trim` e o parser de URL seguem as diferen�as entre JS e Rust (declaradas no
  m�dulo `brain.rs`); o corte de campos usa unidades UTF-16 (`js_slice`).


## Lote U (domínio `integrations`, 2026-12-16)

- **Escritas migradas sob flag `integrations`:** `PUT /integrations/:id`,
  `POST /integrations/context-sets`, `PUT /integrations/context-sets/:id/agents`
  e `DELETE /integrations/context-sets/:id` gravam os namespaces
  `integration_connectors` e `context_sets` de `app_state_snapshots` pelo
  `IntegrationsRepository` (Rust), em `BEGIN IMMEDIATE` sob o lease/epoch do
  ADR-008.
- **Equivalência (`contract:sqlite:integrations`):** 2 cenários / 15 operações
  em cópias do banco real comparam a lógica das 4 rotas do Node com o
  repositório Rust: resultados das operações e dump final de
  `app_state_snapshots` idênticos (normalizando só a coluna `updated_at`, que o
  Node grava com o relógio real). `quick_check` ok nas duas cópias.
- **Contrato (`contract:axum:integrations`) e escrita
  (`contract:rust-writes:integrations`):** PASS no plano da Fase 4.
- **Rollback:** remover `integrations` de `CALMON_RUST_WRITES` e reiniciar
  Express e Axum; o Express volta a ser o único escritor do domínio. Sem
  reconciliação: mesmos namespaces e mesmas transações.

## Lote V (domínio `control-plane`, 2026-12-16)

- **Nenhuma escrita migrada:** as 41 rotas do control-plane leem/mutam estado
  volátil do processo Node (live, proatividade, métricas, autonomia, resumos,
  contexto, ledger de undo) ou executam capabilities/MCP (executor com
  aprovações, auditoria e WebSocket). Não há escrita persistida que o lease
  possa proteger, então `control-plane` não entra em `CALMON_RUST_WRITES` e a
  flag `control-plane` é ignorada com log.
- **Leituras migradas (8):** health, capabilities, commands, commands/help,
  undo, approvals, context/redact e mcp GET rodam no Axum com a cadeia
  sessão → CSRF → senha; o estado vivo vem por headers internos (kill switch,
  ledger de undo e approvals), com omissão acima do teto e fallback Express.
- **Contrato (`contract:axum:control-plane`):** PASS no plano da Fase 4
  (8 migradas × 3 backends; 33 adiadas com 401 off/on e Axum 404/405).
- **Rollback:** `CALMON_USE_AXUM=0` e reiniciar o Express; não há lease nem
  dado a reconciliar.

## Lote W (domínio `auth`, 2026-12-16)

- **Nenhuma escrita migrada:** as 24 rotas do `authRouter` têm 18 rotas de
  credencial/sessão/cofre e 6 leituras. Toda escrita do router termina em
  `persistAllUsersAndProfiles`, que reescreve `auth_users` inteiro (inclusive
  `salt`/`password_hash`) a partir da memória viva do Node; `PATCH
  /auth/users/:username/status` é a única mutação não-criptográfica, mas o
  mesmo persist toca credenciais e exige recarga da memória de
  `users`/`userProfiles`/`learningProgress`. Sem contrato de credenciais,
  `auth` não entra em `CALMON_RUST_WRITES` (flag ignorada com log) e o Node
  segue único escritor.
- **Leituras migradas (6):** `GET /auth/mode`, `/auth/me`, `/auth/profiles`,
  `/auth/users`, `/user/profile` e `/learning/progress`, com a cadeia
  sessão → CSRF → senha onde o Express a aplica (e fora dela em `/auth/me`),
  estado em memória por headers internos e omissão acima do teto.
- **Contrato (`contract:axum:auth`):** PASS (24 rotas; 6 migradas × 3
  backends; 18 adiadas com Express off/on idênticos e Axum 404/405).
- **Rollback:** `CALMON_USE_AXUM=0` e reiniciar o Express; não há lease nem
  dado a reconciliar.
