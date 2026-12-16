# Fase 4 — Migração gradual do backend Express para Axum (plano de entrada)

**Regra:** migrar **um domínio por vez**, preservando integralmente os contratos `/api/v1/*`. Nenhuma rota pode desaparecer ou mudar de resposta silenciosamente.

## Arquitetura de transição

```
[desktop/web] → Express (porta pública, como hoje)
                  ├─ domínios migrados  → proxy interno → Axum (127.0.0.1:<porta interna>)
                  └─ domínios restantes → handlers Express atuais
```

- **Fase 4a (baixo risco):** Express continua sendo a porta de entrada; ele delega apenas os domínios migrados ao Axum interno. Nada muda para o cliente.
- **Fase 4b (virada):** quando a maioria das rotas estiver no Axum, o Axum vira a porta de entrada e delega o restante ao Express.
- Durante toda a Fase 4, **o escritor do SQLite continua sendo o Node** (ver Fase 5).

## Crates propostos

```
src-rust/            (workspace Cargo próprio, fora de src-tauri para não misturar shell e API)
├─ calmon-api        # binário Axum: routers, middlewares, compat proxy
├─ calmon-contracts  # tipos serde dos envelopes e DTOs compartilhados
├─ calmon-core       # regras puras
├─ calmon-security   # auth, CSRF, origin allowlist, RBAC
├─ calmon-runtime    # config, tracing, lifecycle
└─ calmon-services   # integrações externas
```

## Primeiro domínio: `system` (somente leitura/estado)

Por que: inclui rotas sem banco (`/system/health`, versão, métricas básicas), alto tráfego de diagnóstico e baixo acoplamento. `sync`/`intelligence` vêm depois.

Passos por domínio:

1. Ler a implementação Express e listar rotas, métodos, parâmetros, respostas, erros e auth.
2. Criar testes de contrato contra o Express (golden JSON, códigos HTTP).
3. Implementar o mesmo em Axum (`calmon-api`).
4. Rodar o contrato contra os dois backends e comparar byte a byte (normalizando campos voláteis: timestamp, id, uptime).
5. Validar autenticação, autorização e envelope de erro `{detail,error,code}`.
6. Ligar o proxy de compatibilidade.
7. Executar a suíte de regressão do frontend contra a versão mista.
8. Documentar e só então seguir ao próximo domínio.

## Ordem sugerida dos domínios

1. `system` (health/diagnóstico)
2. `sync` (2 rotas)
3. `intelligence` (3)
4. `skills` (8)
5. `notebooks`, `maestro`, `media` (baixo acoplamento)
6. `workspace`, `knowledge`, `workflows`
7. `chat`, `agents`, `assistant`, `control-plane` (alto acoplamento; por último)
8. `auth`, `security` (só após contratos de segurança completos)

## Critérios de aceite por domínio

- [ ] Mesmo conjunto de rotas (método + caminho), verificado por script.
- [ ] Mesmos códigos HTTP e corpos JSON nos casos de sucesso e erro.
- [ ] Mesma autenticação/autorização (401/403 idênticos).
- [ ] Testes de contrato verdes nos dois backends.
- [ ] Nenhuma duplicação de regra de negócio.
- [ ] Frontend funciona sem reescrita.

## Riscos

| Risco | Mitigação |
|---|---|
| Divergência de contrato | Golden tests Express × Axum |
| Duas implementações ativas | Domínio migrado some do Express após o gate |
| Concorrência de escrita SQLite | Rust só lê até a Fase 5 |
| Latência do proxy interno | Medir com o harness; comparar p95 |

## Progresso

### 2026-12-15 — primeira fatia: `GET /api/v1/system/update-check`

- **Rota migrada:** `GET /api/v1/system/update-check` (antes em `server/routes/systemRouter.ts`) para o workspace `src-rust/`:
  - `calmon-api`: Axum (rotas em `routes/system.rs`, `state.rs`, `error.rs`) escutando em `127.0.0.1:${CALMON_AXUM_PORT:-4310}`.
  - `calmon-contracts`: DTO serde `UpdateCheckResponse` (mesma ordem de campos do `res.json` do Express).
- **Proxy:** em `server.ts`, somente com `CALMON_USE_AXUM=1`, o Express delega essa única rota ao Axum com timeout de 2 s. Em erro/timeout ele loga `[axum-proxy]` e cai no handler Express (comportamento sem a variável é idêntico ao anterior).
- **Como rodar:**
  - `npm run axum:dev` (sobe o Axum; use `CALMON_AXUM_PORT` para outra porta).
  - `npm run axum:test` (`cargo test` do workspace: handler via `tower::ServiceExt::oneshot`, status, content-type e JSON).
  - `npm run contract:axum:system` (sobe Express + Axum em portas livres, compara status + JSON sem normalização; imprime `PASS`/`FAIL` e encerra ambos).
  - Proxy local: `CALMON_USE_AXUM=1 CALMON_AXUM_PORT=4310 npm run dev` com o Axum já rodando.
- **Resultado:** `cargo test` verde (3 testes), `npm run typecheck` verde e contrato Express × Axum `PASS` (`{"current_version":"4.1.7-contract",...}`). Proxy e fallback validados manualmente (Axum no ar → resposta do Axum; Axum morto → resposta do Express com log).
- **Critério para a próxima rota:** só migrar quando (1) o contrato Express × Axum estiver verde para sucesso e erro, (2) o proxy tiver fallback comprovado, (3) nenhuma regra de negócio estiver duplicada e (4) o frontend funcionar sem reescrita. Próxima candidata: o restante do domínio `system` sem banco (health/versão) ou `sync`.

### 2026-12-15 — segunda fatia: `GET /api/v1/system/health`

- **Rota migrada:** `GET /api/v1/system/health` (antes em `server/routes/systemRouter.ts:64-75`) para o Axum:
  - `calmon-api`: handler em `routes/system.rs` retornando `HealthResponse`.
  - `calmon-contracts`: DTOs `HealthResponse`/`HealthComponents`/`InferenceQueue`/`KillSwitch` com a mesma ordem de campos do `res.json` do Express.
- **Estado (kill-switch):** o Axum **não lê** estado do Node. O proxy injeta o header interno `X-Calmon-Kill-Switch` (`"1"` = true, `"0"`/ausente = false) a partir de `serverState.killSwitchActive`; qualquer outro valor responde **400** no envelope `{detail,error,code}` (`invalid_kill_switch_header`). **O Node continua sendo a fonte da verdade do kill-switch nesta fase.**
- **Proxy:** em `server.ts`, somente com `CALMON_USE_AXUM=1`, o Express delega também essa rota ao Axum com timeout de 2 s; em erro/timeout loga `[axum-proxy]` e cai no handler Express.
- **Como rodar:**
  - `npm run axum:test` (`cargo test`: casos false, true, `"0"` explícito e header inválido via `tower::ServiceExt::oneshot`).
  - `npm run contract:axum:system:health` (Express com proxy ativo × Axum no estado padrão false, depois Axum direto com header `"1"` validando o JSON true; falha se o proxy cair no fallback; encerra os dois processos no finally).
- **Resultado:** `cargo test` verde (9 testes: 6 da API + 3 de contratos), `npm run typecheck` verde, `contract:axum:system` e `contract:axum:system:health` `PASS`.
- **Pendências:** restante do domínio `system` sem banco (health/details exige auth e uptime dinâmico), validar o proxy com o frontend e repetir o gate acima antes da próxima rota.

### 2026-12-15 — terceira fatia: domínio `intelligence` (0 de 3 rotas migradas)

- **Rotas analisadas** (`server/routes/intelligenceRouter.ts`, montadas em `/api/v1`):
  | Rota | Auth | Dependências | Contrato |
  |---|---|---|---|
  | `GET /intelligence/productivity-roi` | `requireAuth` + `requireRole('admin')` | `serverState.tasksList`, `serverState.telemetryRecords` | 200 JSON de ROI; 401/403 |
  | `GET /intelligence/tech-debt/:projectId` | `requireAuth` | `serverState.workspaceProjects`, `serverState.ideFiles`, arquivos do disco em `process.cwd()` | 200 JSON de dívida; 401; 404 `{error:{code,message}}` |
  | `GET /intelligence/executive-report` | `requireAuth` (+ papel da sessão) | mesmos estados acima | 200 JSON com Markdown; 401; 404 |
- **Decisão: nenhuma migrada; as 3 adiadas**, com motivo:
  - todas leem estado mutável do Node (`serverState`), vedado pela regra de ouro desta fase;
  - todas exigem sessão e ainda não há mecanismo de auth compartilhado Express × Axum; o proxy atual não repassa credenciais;
  - `tech-debt` ainda depende do `process.cwd()` do Node para resolver caminhos seguros e do fallback `ideFiles`;
  - transferir esses dados por header interno duplicaria regra de negócio e não preservaria o contrato.
- **src-rust:** `routes/intelligence.rs` documenta o adiamento e fixa a fronteira com o teste `dominio_intelligence_continua_adiado_no_axum`, que exige fallback 404 no envelope `{detail,error,code}` para as 3 rotas.
- **server.ts:** sem alteração; nenhuma rota deste domínio entra no proxy `CALMON_USE_AXUM=1`.
- **Contrato:** `npm run contract:axum:intelligence` (`scripts/contract/axum-intelligence-deferred.mjs`) sobe Axum + 2 Express (proxy off/on, diretórios SQLite separados, portas livres) e valida, para as 3 rotas: Express 401 idêntico com proxy off/on (`{detail, code:"unauthorized"}`), Axum 404 (não exposta), nenhum aviso `[axum-proxy]` e limpeza dos processos no `finally`.
- **Resultado:** `cargo test` verde (10 testes: 7 da API + 3 de contratos), `npm run typecheck` verde e `contract:axum:intelligence` PASS (`Express 401 · Axum 404` nas 3 rotas).
- **Pendências:** migrar `intelligence` só quando houver (1) validação de sessão compartilhada (ou proxy repassando credenciais) e (2) contrato de leitura do estado na Fase 5; até lá o domínio permanece no Express.

### 2026-12-15 — infraestrutura de auth compartilhada + leitura SQLite (sem migrar rotas)

- **Novo crate `calmon-storage`** (`src-rust/crates/calmon-storage`):
  - pool SQLx SQLite **READ-ONLY** (`read_only(true)`, `query_only`, `busy_timeout` 5 s); WAL continua configurado só pelo Node;
  - caminho: `CALMON_SQLITE_PATH` → `SQLITE_DATA_DIR/brain.db` → `./.calmon-brain/brain.db` (com expansão de `~`);
  - arquivo ausente retorna erro claro (`DatabaseMissing`), nunca panic;
  - API de consulta (`fetch_all`/`fetch_optional`) só aceita `SELECT`: `validate_read_query` rejeita `INSERT`/`UPDATE`/`DELETE`/`PRAGMA`/`ATTACH`/DDL e instruções empilhadas **antes** de chegar ao SQLite. A conexão read-only é a segunda barreira.
- **Auth no `calmon-api`** (`auth.rs`): middleware `require_session` aceita `X-calmon-Session`, `Authorization: Bearer` ou cookie `calmon_session` (mesma precedência do Express), valida `auth_sessions.expires_at` (ms) no futuro e `auth_users.is_active = 1`, e injeta `SessionUser { session_id, username, role }` nas extensões. Ausente/inválida/expirada → **401** no envelope `{detail,error,code}` (`unauthorized`); banco indisponível → 503.
- **RBAC:** `Role` (`admin`/`developer`/`auditor`), `require_role` e `role_guard` (adaptador para `middleware::from_fn`); papel insuficiente → **403** (`forbidden`).
- **Sem migração de rota:** nenhum domínio passou a usar auth nesta fatia; `intelligence` continua adiado.
- **Testes:** `cargo test` verde (29: 14 da API + 3 de contratos + 12 de storage), incluindo banco temporário com schema mínimo de `auth_users`/`auth_sessions`, sessão válida/expirada/usuário inativo, header/Bearer/cookie, precedência da credencial explícita, 401/403 e rejeição de escrita. `npm run typecheck` verde.
- **Pendências:** repassar credenciais pelo proxy e definir a fonte de estado para migrar `intelligence`; CSRF/origin guard e `must_change_password` ainda não portados.

### 2026-12-15 — quarta fatia: `GET /api/v1/system/sidecar` + `GET /api/v1/system/onboarding` (com sessão)

- **Rotas migradas** (`server/routes/systemRouter.ts:104-115` e `186-188`), ambas com `requireAuth`:
  - `calmon-api`: `routes/system.rs` monta as duas rotas com `route_layer(middleware::from_fn_with_state(..., require_session))`; o middleware lê `auth_sessions`/`auth_users` no SQLite read-only (mesmo contrato do slice anterior).
  - `calmon-contracts`: `SidecarStatusResponse` (`state,url,pid,restarts,lastError`) e `OnboardingResponse` (`completed`) na mesma ordem do `res.json` do Express.
- **Credencial:** o proxy repassa ao Axum a credencial original (`X-calmon-Session`, `Authorization` ou cookie) sem reescrever a precedência.
- **Estado (Node é a fonte da verdade):** o proxy injeta `X-Calmon-Sidecar-Status` (JSON ASCII, não-ASCII escapado como `\uXXXX`, teto de 2048 bytes com truncamento só de `lastError`) e `X-Calmon-Onboarding` (`0|1`). No Axum: header ausente → **503** `service_unavailable`; JSON inválido/excedente ou valor diferente de `0|1` → **400** (`invalid_sidecar_status_header`/`invalid_onboarding_header`).
- **401:** o Axum passou a responder 401 exatamente como o `requireAuth` do Express (`{detail, code}`, sem `error`); os demais status seguem o envelope `{detail,error,code}`.
- **Proxy:** `server.ts` só com `CALMON_USE_AXUM=1`, timeout de 2 s; 4xx do Axum (ex.: 401) são repassados, 5xx/erro/timeout caem no handler Express com log `[axum-proxy]`.
- **Como rodar:**
  - `npm run contract:axum:system:session` (`scripts/contract/axum-system-sidecar-onboarding.mjs`): sobe 2 Express (proxy off/on, diretórios SQLite separados) + Axum lendo o SQLite do proxy; obtém sessão real via `POST /api/v1/auth/local` (loopback), conclui a troca de senha obrigatória e compara 200 autenticado (normalizando só `url`/`pid` do sidecar) e 401 sem credencial nos três backends; valida header inválido → 400 e encerra tudo no `finally`.
  - `npm run axum:test` (`cargo test`).
- **Resultado:** `cargo test` verde (42: 24 da API + 6 de contratos + 12 de storage), `npm run typecheck` verde e os 4 contratos `PASS` (`contract:axum:system`, `:health`, `:session`, `:intelligence`).
- **Pendências:** CSRF/origin guard e `must_change_password` continuam só no Express (o Axum aceita a sessão mesmo com troca de senha pendente); validar o proxy com o frontend antes da próxima rota.

### 2026-12-15 — quinta fatia: CSRF/Origin guard + bloqueio de troca de senha pendente no Axum

- **Referência Express:** `passesCsrfOriginGuard`/`requireAuth` em `server/state/authSessionManager.ts` e `server/security/corsAllowlist.ts`.
- **`calmon-api/src/auth.rs`** ganhou três middlewares componíveis, na ordem do `requireAuth` (sessão → CSRF → senha):
  - `require_session`: inalterado no contrato, mas a extensão `SessionUser` agora carrega `must_change_password` (lido de `auth_users`, read-only).
  - `csrf_origin_guard`: só para POST/PUT/PATCH/DELETE autenticados **exclusivamente** por cookie `calmon_session`; credencial explícita (`X-calmon-Session` ou qualquer `Authorization`) é isenta. Exige `calmon_csrf` == `X-CSRF-Token` (tempo constante, ambos não vazios) e, quando há `Origin`/`Referer`, origem normalizada como `new URL()` contra a allowlist: shell Tauri (`http://tauri.localhost`, `tauri://localhost`), same-host (`Host`/`X-Forwarded-Host`), loopback de dev (fora de `NODE_ENV=production`) e `calmon_ALLOWED_ORIGINS`. Sem `Origin`, vale o double-submit (como no Express). Bloqueio → **403** `{detail}` exatamente como o Express.
  - `require_password_change_cleared`: `must_change_password = 1` → **403** `{detail, code:"password_change_required", must_change_password:true}` (mesmo formato), liberando `/auth/me`, `/auth/logout`, `/auth/change-password` e `/auth/password/change` (com ou sem o prefixo `/api/v1`).
- **Rotas `system` migradas** (`sidecar`/`onboarding`) passaram a aplicar os três middlewares.
- **Divergência encontrada no Express:** `passesCsrfOriginGuard` termina com `return Boolean(normalizedOrigin)`, então **qualquer** origem parseável passa quando o token é válido (a allowlist é calculada mas não decide nada) — confirmado executando o guard com `http://atacante.invalid`. O Axum aplica a allowlist de fato (comportamento descrito no modelo do guard e em `corsAllowlist.ts`), logo é mais estrito que o Express nesse caso.
- **Testes:** `cargo test` verde (62: 44 da API + 6 de contratos + 12 de storage), com banco temporário: CSRF ausente/divergente/válido, cookie × header, Origin Tauri/same-host/negada/inválida/ausente, isenção por header/Bearer, normalização e allowlist, `must_change_password` 0/1, rotas liberadas e sessão expirada (401 antes do 403). `npm run typecheck` verde.
- **Pendências:** nenhuma rota `auth` foi migrada (não há handler de troca de senha no Axum); validar o guard com o frontend real via proxy.

### 2026-12-15 — Lote A: domínio `skills` (2 de 8 rotas migradas)

- **Rotas** (`server/routes/skillsRouter.ts`, montadas em `/api/v1`):
  | Rota | Auth | Situação | Motivo |
  |---|---|---|---|
  | `GET /skills` | `requireAuth` | **migrada** | só lê `serverState.skillsList` |
  | `GET /skills/ponytail` | `requireAuth` | **migrada** | só lê `serverState.ponytailState` |
  | `POST /skills/:id/toggle` | `requireAuth` | adiada | muta `skillsList` e persiste via store (SQLite) |
  | `POST /skills/:id/assign-agents` | `requireAuth` | adiada | muta `skillsList`+`agentsList` e persiste |
  | `POST /skills/ponytail` | `requireAuth` | adiada | muta `ponytailState` no Node; sem escrita de volta o GET seguinte divergiria |
  | `POST /skills/create` | `requireAuth` | adiada | cria em `skillsList` e persiste |
  | `POST /skills/import-ecc` | `requireAuth` | adiada | cria em `skillsList` e persiste |
  | `DELETE /skills/:id` | `requireAuth` | adiada | remove de `skillsList` e persiste |
- **src-rust:** `routes/skills.rs` monta as 2 rotas de leitura com a mesma cadeia de middlewares do `requireAuth` (sessão → CSRF → senha). O estado vem do Node pelos headers internos `X-Calmon-Skills-List` (teto 12.288 bytes) e `X-Calmon-Ponytail-State` (teto 2.048 bytes); ausente → 503, inválido/acima do teto → 400. `calmon-contracts` ganhou `SkillRecord` (16 campos na ordem do Express + `flatten` para chaves futuras) e `PonytailState`, com testes byte a byte.
- **server.ts:** o proxy repassa credencial + estado e só com `CALMON_USE_AXUM=1`; se o estado não couber no teto o header é **omitido** (nunca truncado), o Axum responde 503 e o proxy cai no handler Express. As 6 rotas de escrita não são interceptadas.
- **Contrato:** `npm run contract:axum:skills` (`scripts/contract/axum-skills.mjs`): 2 Express (proxy off/on, SQLite separados) + Axum lendo o do proxy. Migradas: 200 × 3 backends (normalizando só `created_at`/`updated_at`), 401 × 3 e 400 de header inválido no Axum. Adiadas: 401 e 403 (cookie sem `X-CSRF-Token`) idênticos off/on, Axum 404 (405 em `POST /skills/ponytail`, onde o caminho existe só para GET) e sucesso autenticado off/on para todas (toggle, assign, create, import-ecc, delete 200/404, ponytail) com estado final reconferido via proxy.
- **Resultado:** `cargo test` verde (78: 57 da API + 9 de contratos + 12 de storage), `npm run typecheck` verde e os 5 contratos `PASS`.
- **Pendências:** o 403 de senha pendente não é reproduzível por API pública em instalação nova (o flag só é marcado na rotação legada); está coberto pelos testes Rust. As 6 escritas seguem no Express até a Fase 5 (dono único do SQLite).

### 2026-12-15 — Lote B: domínio `notebooks` (4 de 11 rotas migradas)

- **Rotas** (`server/routes/notebooksRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`):
  | Rota | Situação | Motivo |
  |---|---|---|
  | `GET /notebooks/folders` | **migrada** | `SELECT` read-only em `assistant_folders` |
  | `GET /notebooks/folders/:id/sources` | **migrada** | `SELECT` read-only em `assistant_folder_sources` |
  | `POST /notebooks/folders/:id/query` | **migrada** | só lê as fontes; ranking híbrido é puro (sem escrita) |
  | `GET /notebooks/folders/:id/deliverables` | **migrada** | `SELECT` read-only em `assistant_folder_deliverables` |
  | `POST /notebooks/folders` | adiada | `INSERT` em `assistant_folders` |
  | `DELETE /notebooks/folders/:id` | adiada | `DELETE` em `assistant_folders` |
  | `POST /notebooks/folders/:id/sources` | adiada | `INSERT` da fonte + `UPDATE` da pasta (e fetch HTTP externo para links) |
  | `POST /notebooks/folders/:id/sources/upload` | adiada | extração de arquivo + `INSERT` da fonte |
  | `PATCH /notebooks/folders/:id/sources/:sourceId` | adiada | `UPDATE` de `selected` |
  | `DELETE /notebooks/folders/:id/sources/:sourceId` | adiada | `DELETE` da fonte |
  | `POST /notebooks/folders/:id/deliverables` | adiada | `INSERT` da entrega |
- **src-rust:** `routes/notebooks.rs` monta as 4 leituras com a mesma cadeia de middlewares do `requireAuth` (sessão → CSRF → senha) e usa `SessionUser.username` como `user_id` (equivalente a `getOwnerUserId`). As 4 rodam direto no `calmon-storage` read-only, sem headers de estado: o `NotebookEngine` foi portado para Rust (tokenização com folding de acentos, BM25, trigramas, cosseno, RRF k=60 e arredondamento de 5 casas) e coberto pelo contrato byte a byte contra o Express.
- **calmon-contracts:** `AssistantFolder`, `AssistantFolderSource` (`selected` bool), `AssistantFolderDeliverable`, `FolderCitationHit` (camelCase), `NotebookQueryResponse`, envelopes `{folders|sources|deliverables}` e `DetailCodeError` (`{detail, code}`), com testes de serialização byte a byte.
- **Envelopes de erro:** as rotas `notebooks` respondem `{detail, code}` sem `error` (400 `NOTEBOOK_EMPTY_QUERY`, 404, etc.), forma reproduzida por `NotebookError`; o envelope padrão `{detail,error,code}` continua nos 5xx internos. O contrato revelou que o 403 do guard CSRF também sai `{detail, code:"forbidden"}` no Express (o wrapper da API acrescenta o code) e o Axum foi alinhado a isso.
- **server.ts:** o proxy repassa credencial, `Origin`/`Referer`, `X-CSRF-Token` e `X-Forwarded-Host` (allowlist same-host do Axum) e, no POST, o corpo bruto. Em erro/timeout devolve o corpo ao pipeline do Express (`req._body`) e cai no handler original. Só com `CALMON_USE_AXUM=1`.
- **Contrato:** `npm run contract:axum:notebooks` (`scripts/contract/axum-notebooks.mjs`): 2 Express (proxy off/on, SQLite separados) + Axum lendo o do proxy. Migradas: 200 × 3 backends para as 4 rotas (normalizando só ids/timestamps; `rrfScore` comparado exato), 401 × 3, 400 de pergunta vazia × 3, 403 cookie-only sem CSRF × 3, 200 com cookie + double-submit + Origin same-host × 3 e pasta inexistente → lista vazia. Adiadas: 401 off/on, Axum 404/405, e sucesso autenticado off/on de todas as 7 (create/upload/patch/delete/deliverable/delete folder + 404s).
- **Resultado:** `cargo test` verde (94: 69 da API + 13 de contratos + 12 de storage), `npm run typecheck` verde e `contract:axum:notebooks` `PASS` (11 rotas: 4 migradas, 7 adiadas documentadas).
- **Pendências:** as 7 escritas seguem no Express até a Fase 5; o corte de `js_slice` em par substituto é descartado (o JS manteria o high surrogate isolado) e a remoção de acentos cobre letras latinas decomponíveis (documentado no módulo).

### 2026-12-15 — Lote E: escrita do domínio `notebooks` sob flag (7 rotas no Axum)

- **Flag generalizada:** `CALMON_RUST_WRITES` passa a ser uma lista separada por vírgula (`skills,notebooks`), validada nos dois lados (`server.ts` e `calmon-api/src/writer.rs::parse_write_domains`): espaços e maiúsculas são normalizados, repetidas deduplicadas e domínios desconhecidos ignorados com log (`[rust-writes] domínio desconhecido ignorado: ...`). Vazio (default) = Node único escritor; `=skills` mantém o comportamento da G9.
- **7 rotas de escrita agora servidas pelo Axum quando `notebooks` está na flag** (as 4 leituras do Lote B não mudaram): `POST /notebooks/folders`, `DELETE /notebooks/folders/:id`, `POST /notebooks/folders/:id/sources`, `POST .../sources/upload`, `PATCH/DELETE .../sources/:sourceId`, `POST .../deliverables`.
- **Lease por operação:** `DomainWriter::with_lease` (generalização do `SkillsWriter`; um único `WriterCoordinator` por processo): lease (≤5 s) → `WriteGuard::check` (epoch) → `NotebooksRepository::writable` → `BEGIN IMMEDIATE` → operação → fecha a conexão → libera. Erros no envelope: lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500.
- **Repositório Rust:** `calmon-storage/src/notebooks.rs` (`NotebooksRepository`) espelha `NotebookEngine` (defaults, `slice` UTF-16, validação de cor, cascata de FK, `updated_at` da pasta ao adicionar fonte, entrega montada das fontes selecionadas).
- **Fronteira declarada na extração:** upload (exceljs, transcrição de áudio, PDF/DOCX) e fetch/limpeza de link continuam no Node, uma vez, no proxy; o Axum recebe o conteúdo final e faz SÓ a escrita no SQLite. Chamadas diretas ao Axum ainda extraem texto/PDF/DOCX e metadados de áudio; `.xlsx` direto responde 400 (o caminho real é o proxy).
- **Schema:** com a flag ligada, o Express roda `ensureNotebookSchema` (idempotente) no boot para a primeira escrita proxied não falhar em banco novo; os DML seguintes são do Axum.
- **Como rodar:** `npm run contract:sqlite:notebooks` (equivalência em cópias do banco) e `npm run contract:rust-writes:notebooks` (Express + Axum reais, flag ligada/desligada, segundo escritor e Axum morto).
- **Resultado:** `cargo test --workspace` verde (173: 102 da API + 18 de contratos + 53 de storage), `npm.cmd run typecheck` verde, `contract:rust-writes:notebooks` PASS (7 escritas confirmadas por leitura Express, 503 `writer_busy` do segundo escritor, 503 `writer_unavailable` sem fallback, flag desligada → Node escreve/Axum 405/404) e `contract:sqlite:notebooks` PASS (8 cenários). Regressão com a flag desligada: `contract:axum:notebooks`, `contract:axum:skills`, `contract:sqlite:skills` e `contract:rust-writes:skills` PASS.
- **Rollback:** remover `notebooks` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 7 rotas e o Axum deixa de registrá-las. Nenhum dado precisa de reconciliação (mesmo schema, mesmas transações, lease liberado por operação).
- **Pendências:** G10 (remoção do caminho Node do domínio) e monitoramento de 72 h com a flag ligada; o teste de crash não foi repetido (já provado na G9 de skills com o mesmo lease/WAL); o corte UTF-16 de Rust descarta par substituto partido (o JS manteria o high surrogate isolado) e `.xlsx`/transcrição direto no Axum dependem do Node.

### 2026-12-15 — Lote C: domínio `media` (2 de 11 rotas migradas)
- **Rotas** (`server/routes/mediaRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`):
  | Rota | Situação | Motivo |
  |---|---|---|
  | `GET /spreadsheets` | **migrada** | só lê `serverState.spreadsheetStore` + `SPREADSHEET_PRESETS` (estado via headers) |
  | `GET /media/videos/:jobId` | **migrada** | só lê `serverState.videoJobStore.get(jobId).job` (estado via header) |
  | `POST /spreadsheets/generate` | adiada | gera spec (IA/credencial externa), renderiza XLSX e escreve em `spreadsheetStore` |
  | `GET /spreadsheets/:id/download` | adiada | devolve `xlsxBuffer` binário (ou CSV) do estado do Node; não cabe em header |
  | `DELETE /spreadsheets/:id` | adiada | muta `spreadsheetStore` no Node |
  | `GET /media/youtube/search` | adiada | rede externa (YouTube/Deezer) + caches; portar duplicaria a regra do Node |
  | `GET /media/assets` | adiada | `imageGallery` carrega `dataUrl` base64 (não cabe em header) + job store |
  | `POST /media/images` | adiada | geração por IA + escrita em `imageGallery`/`assetOwners` |
  | `POST /media/videos` | adiada | inicia job assíncrono e escreve em `videoJobStore` |
  | `GET /media/videos/:jobId/file` | adiada | devolve o buffer binário do vídeo |
  | `DELETE /media/assets/:id` | adiada | muta `imageGallery`/`videoJobStore`/`assetOwners` |
- **src-rust:** `routes/media.rs` monta as 2 leituras com a mesma cadeia do `requireAuth` (sessão → CSRF → senha). `GET /spreadsheets` recebe `X-Calmon-Spreadsheet-Presets` (teto 4.096 B) e `X-Calmon-Spreadsheet-Items` (teto 12.288 B), ordena os itens por `createdAt` decrescente (mesmo comparador do Express) e devolve `{presets, items}`. `GET /media/videos/:jobId` recebe `X-Calmon-Video-Job` (teto 4.096 B): ausente → **404** `{error, code:"not_found"}` literal do Express; presente → **200** `{job}` espelhando o JSON; marcador `X-Calmon-Video-Job-Overflow: 1` → **503** para o proxy cair no Express (nunca truncar).
- **calmon-contracts:** `SpreadsheetsResponse` (`presets`/`items` como `serde_json::Value` — o Node segue dono do DTO aninhado da planilha) e `ErrorCodeBody` (`{error, code}`), com testes byte a byte. A feature `preserve_order` do `serde_json` foi ativada no workspace para o Axum re-serializar os JSONs do Node na mesma ordem de chaves.
- **server.ts:** o proxy injeta presets e specs do `spreadsheetStore`, e para o job de vídeo injeta o `entry.job` (ou o marcador de overflow). Estado acima do teto é **omitido**, nunca truncado: o Axum responde 503 e o handler Express atende. Só com `CALMON_USE_AXUM=1`.
- **Contrato:** `npm run contract:axum:media` (`scripts/contract/axum-media.mjs`): 2 Express (proxy off/on, SQLite separados) + Axum lendo o do proxy. Migradas: `GET /spreadsheets` 200 × 3 (2 planilhas semeadas via `POST /spreadsheets/generate` com `useAi:false`; normalizando só id/createdAt), `GET /media/videos/:jobId` 200 × 3 (job real criado por `POST /media/videos` com chave fictícia; normalizando id/createdAt/status/progressMessage/error/completedAt), 404 de job inexistente × 3, 401 × 3, 400 de header inválido, 503 de overflow e de estado ausente no Axum. Adiadas: 401 off/on idênticos, Axum 404 e 403 cookie-only sem CSRF nas escritas.
- **Resultado:** `cargo test` verde (145: 83 da API + 15 de contratos + 47 de storage), `npm run typecheck` verde e `contract:axum:media` `PASS` (11 rotas: 2 migradas, 9 adiadas documentadas).
- **Pendências:** as 9 rotas restantes (arquivos binários, geração por IA e mutações do estado em memória) seguem no Express até a Fase 5; `GET /media/assets` só migra quando a galeria deixar de carregar `dataUrl` no estado.

### 2026-12-15 — Lote D: domínio `workflows` (2 de 9 rotas migradas)

- **Rotas** (`server/routes/workflowsRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`):
  | Rota | Situação | Motivo |
  |---|---|---|
  | `GET /office/state` | **migrada** | só lê `officeAgentStatuses`/`activeRoundtable`/`recentRoundtables` (estado via headers) |
  | `GET /workflows` | **migrada** | só lê `savedWorkflows`/`workflowRuns` (estado via headers) + templates estáticos |
  | `POST /office/roundtable` | adiada | deliberação por IA, muta status/mesa/cérebro, persiste e emite WS |
  | `POST /workflows/generate` | adiada | cria em `savedWorkflows` e persiste no SQLite |
  | `POST /workflows` | adiada | cria em `savedWorkflows` e persiste no SQLite |
  | `PUT /workflows/:id` | adiada | muta o fluxo e persiste no SQLite |
  | `DELETE /workflows/:id` | adiada | remove de `savedWorkflows` e persiste no SQLite |
  | `POST /workflows/:id/run` | adiada | inferência por IA, muta fluxo/execuções/cérebro, persiste e emite WS |
  | `POST /artifacts/generate` | adiada | geração de artefato por IA (PPTX/PDF/PNG) |
- **src-rust:** `routes/workflows.rs` monta as 2 leituras com a mesma cadeia do `requireAuth` (sessão → CSRF → senha). `GET /workflows` recebe `X-Calmon-Workflows` e `X-Calmon-Workflow-Runs` (teto 12.288 B cada) e aplica o mesmo corte do Express (`runs` em 20); `GET /office/state` recebe `X-Calmon-Office-Statuses` (8.192 B), `X-Calmon-Active-Roundtable` (8.192 B, objeto ou `null`) e `X-Calmon-Recent-Roundtables` (12.288 B, cortado em 6). Header ausente → **503**; inválido, tipo errado ou acima do teto → **400**.
- **Templates:** `workflowTemplates` é uma constante **privada** de `workflowsRouter.ts` (não exportada), então o proxy não consegue repassá-la sem editar o router. Ela foi portada para `WORKFLOW_TEMPLATES_JSON` no Axum; o contrato compara Express × Axum byte a byte e falha em qualquer divergência. Propriedade: o Express segue como referência até a Fase 5; depois o Axum assume.
- **calmon-contracts:** `WorkflowsResponse` (`workflows`/`runs`/`templates`) e `OfficeStateResponse` (`statuses`/`active_roundtable`/`recent_roundtables`), com elementos `serde_json::Value` (o fluxo é `any` no Express) e testes byte a byte (ordem de chaves preservada, mesa inativa `null`).
- **server.ts:** o proxy injeta o estado em memória do Node nos headers internos. Estado acima do teto é **omitido**, nunca truncado: o Axum responde 503 e o handler Express atende. Só com `CALMON_USE_AXUM=1`.
- **Contrato:** `npm run contract:axum:workflows` (`scripts/contract/axum-workflows.mjs`): 2 Express (proxy off/on, SQLite separados) + Axum lendo o do proxy. Migradas: `GET /workflows` e `GET /office/state` 200 × 3 (normalizando só `created_at`/`updated_at`/`last_run_at`/`started_at`/`finished_at`), round trip de `POST /workflows` no Express visível no GET via proxy, 401 × 3, 400 de header inválido/acima do teto e 503 de estado ausente no Axum. Adiadas: 401 off/on idênticos, Axum 404 (405 em `POST /workflows`, onde o caminho existe só para GET) e 403 cookie-only sem CSRF nas 7 escritas.
- **Resultado:** `cargo test` verde (162: 97 da API + 18 de contratos + 47 de storage), `npm run typecheck` verde e `contract:axum:workflows` `PASS` (9 rotas: 2 migradas, 7 adiadas documentadas).
- **Pendências:** as 7 escritas (incluindo IA e WS) seguem no Express até a Fase 5; `POST /office/roundtable` e `POST /workflows/:id/run` exigem um contrato próprio para IA/streaming quando o domínio fechar.

### 2026-12-15 — Lote F: escrita de CRUD do domínio `workflows` sob flag

- **Rotas migradas para o Axum com `CALMON_RUST_WRITES=workflows`** (as leituras do Lote D não mudaram):
  | Rota | Implementação Axum | Fonte Node |
  |---|---|---|
  | `POST /workflows` | `routes/workflows.rs::create_workflow` | `workflowsRouter.ts:234-258` |
  | `POST /workflows/generate` | `generate_workflow` (parser determinístico, sem IA) | `:214-232` + `parseWorkflowPromptToGraph` |
  | `PUT /workflows/:id` | `update_workflow` | `:260-282` |
  | `DELETE /workflows/:id` | `delete_workflow` | `:284-288` |
- **Adiadas (documentadas):** `POST /workflows/:id/run` e `POST /office/roundtable` continuam no Express (inferência por IA, streaming e WebSocket); `POST /artifacts/generate` idem (fábrica de artefatos por IA). O contrato de escrita prova que o proxy não as intercepta (run inexistente → 404 do Express; roundtable sem tema → 400 do Express).
- **src-rust:** as 4 rotas só são registradas quando `state.workflows_writer` existe; cada escrita executa lease (≤5 s) → `WriteGuard::check` (epoch) → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha a conexão → libera. Lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500; 400/404 mantêm `{detail, code}` do Express (`api_error`/`not_found`).
- **calmon-storage:** `workflows.rs` (`WorkflowsRepository`) espelha os 4 handlers + `persistWorkflows`: snapshot `saved_workflows`, `workflow_runs` cortado em 60 e espelho `workflows` upsert-only de todos os fluxos (nunca apaga; `edges_json` vem de `edges`, não de `connections`). O parser do Flow Architect foi portado fielmente (`normalizeToken` com folding de acentos, agenda diária/semanal, especialistas na ordem do Node, entregável, `slice` em unidades UTF-16).
- **Fronteira declarada:** `persistWorkflows` também re-sincroniza `agents`/`skills`/`knowledge_documents` a partir da memória do Node; isso fica no Node (o Axum não tem esse estado e regravá-lo com dados velhos seria pior). É no-op quando a memória foi hidratada do banco.
- **server.ts:** `workflows` entra em `CALMON_RUST_WRITES`; no boot, se `saved_workflows`/`workflow_runs` ainda não existem, o Node grava o estado em memória uma vez (o Axum não tem de onde semear); o proxy das 4 rotas é registrado antes dos routers, **sem fallback**, e após 2xx recarrega `serverState.savedWorkflows`/`workflowRuns` do snapshot.
- **Como rodar:** `npm run contract:sqlite:workflows` e `npm run contract:rust-writes:workflows`.
- **Resultado:** `cargo test --workspace` verde (189: 105 da API + 18 de contratos + 66 de storage), `npm.cmd run typecheck` verde, `contract:sqlite:workflows` PASS (8 cenários) e `contract:rust-writes:workflows` PASS (4 rotas confirmadas por leitura Express, lease recusado, Axum morto sem fallback, flag desligada, `quick_check` final ok). Regressão com a flag desligada: `contract:axum:workflows` e `contract:rust-writes:notebooks` PASS.
- **Rollback:** remover `workflows` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 4 rotas e o Axum deixa de registrá-las. Nenhum dado precisa de reconciliação (mesmo schema, mesmo snapshot, lease liberado por operação).
- **Pendências:** G10 (remoção do caminho Node) e 72 h de monitoramento com a flag ligada; `run`/`roundtable`/`artifacts` exigem contrato próprio de IA/streaming quando migrarem; o `syncWorkspaceSnapshot` de agents/skills/knowledge segue exclusivo do Node.

### 2026-12-15 — Lote E: domínio `workspace` (21 rotas: 8 leituras, 5 escritas sob flag, 8 adiadas)

- **Rotas** (`server/routes/workspaceRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`):
  | # | Rota | Estado Node / banco / disco | Corpo/resposta | Situação |
  |---|---|---|---|---|
  | 1 | `GET /workspace/projects` | `workspaceProjects` | array | **migrada** |
  | 2 | `DELETE /workspace/projects/:id` | `workspaceProjects`+`projectMemories`; persiste 4 namespaces | `{deleted,project_id}`; 404 | **migrada sob flag** |
  | 3 | `POST /workspace/import` | `workspaceProjects`; `readdir`/`stat` do cwd | `folder_path`,`name`; 201 | adiada (disco do processo Node) |
  | 4 | `GET /workspace/projects/:id/file` | `ideFiles`+`workspaceProjects`+`vaultLocked`; lê arquivo | `path` (query); até 200k | adiada (disco + estado + Vault Lock) |
  | 5 | `POST /workspace/projects/:id/files/write` | `ideFiles`+checkpoints; path guard/Vault Lock | `path`,`content`,`reason` | **migrada sob flag** |
  | 6 | `GET /workspace/projects/:id/memory` | `projectMemories` | array | **migrada** |
  | 7 | `POST /workspace/projects/:id/memory` | `projectMemories`; persiste | 201 entrada | **migrada sob flag** |
  | 8 | `GET /workspace/projects/:id/git-history` | `ideCheckpoints` | 12 commits | **migrada** |
  | 9 | `POST /workspace/projects/:id/rollback` | `ideCheckpoints`+`ideFiles`; persiste | 200/404 | **migrada sob flag** |
  | 10 | `GET /workspace/projects/:id/preview` | `workspaceProjects` | HTML | **migrada** |
  | 11 | `GET /workspace/projects/:id/export-zip` | `ideFiles`+allowlist; JSZip | binário ZIP | adiada (binário/download) |
  | 12 | `POST /workspace/projects/:id/dockerize` | `ideFiles`; persiste | 200 | **migrada sob flag** |
  | 13 | `POST /workspace/open-root` | nenhum (web mode) | JSON estático | **migrada** |
  | 14 | `POST /workspace/projects/:id/open-folder` | `workspaceProjects` | JSON | **migrada** |
  | 15 | `POST /workspace/projects/:id/open-code` | nenhum (web mode) | JSON estático | **migrada** |
  | 16 | `GET /architecture/analyze` | disco via `architectureAnalyzer.ts` | relatório | adiada (engine Node) |
  | 17 | `GET /ide/workspace` | `ideFiles`+`ideCheckpoints`+`vaultLocked` | `{files,checkpoints,vault_locked}` | **migrada** |
  | 18 | `POST /ide/propose` | IA (`runHybridInference`) + permissões + estado | diff | adiada (IA) |
  | 19 | `POST /ide/apply` | `ideFiles`+checkpoints; auditoria; WS | 200 | adiada (WebSocket + auditoria) |
  | 20 | `POST /ide/checkpoints/:id/restore` | idem; WS | 200/404 | adiada (WebSocket + auditoria) |
  | 21 | `POST /workspace/symbols` | worker Python externo + disco | símbolos | adiada (worker Python) |
- **Envelope dos erros de rota:** o `fail(...)` do Express responde `{error:{code,message}}` (sem `detail`); o Axum reproduz essa forma (`WorkspaceRouteError::Fail`) e mantém `{detail,error,code}` só para lease/SQLite e `{detail,code}` no 401/CSRF.
- **src-rust:** `routes/workspace.rs` monta as 8 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e recebe o estado do Node por headers internos: `X-Calmon-Workspace-Projects` (8.192 B), `X-Calmon-Project-Memories` (12.288 B), `X-Calmon-Ide-Files` (12.288 B), `X-Calmon-Ide-Checkpoints` (12.288 B) e `X-Calmon-Vault-Locked` (`0|1`). Ausente → **503**; inválido/acima do teto → **400**; estado grande é omitido (nunca truncado) e o proxy cai no Express.
- **Escritas (Lote E):** as 5 rotas existem no Axum só com `CALMON_RUST_WRITES` contendo `workspace`; cada uma executa lease (≤5 s) → `WriteGuard::check` (epoch) → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500.
- **calmon-storage:** `workspace.rs` (`WorkspaceRepository`) espelha `persistWorkspace` (4 namespaces; checkpoints em 60; memórias como entradas de `Map`) e as 5 mutações, incluindo o porte do path guard de `serverHardening.ts`, do hard-block/Vault Lock de `sentinelSecurity.ts` e do `fs.existsSync` da base do projeto. `ALLOWED_IDE_EXTENSIONS` fica documentada para as rotas adiadas que a usam (`export-zip`, `ide/apply`).
- **server.ts:** o proxy de leitura repassa credencial, CSRF/Origin/host e os headers de estado; o de escrita (flag `workspace`) não tem fallback e, após 2xx, recarrega os quatro namespaces em `serverState` (projetos, arquivos, checkpoints e `projectMemories`). No boot com a flag, o Node semeia os namespaces ausentes uma única vez.
- **Como rodar:** `npm run contract:axum:workspace` (leitura + fronteira), `npm run contract:sqlite:workspace` (equivalência em cópias do banco) e `npm run contract:rust-writes:workspace` (flag, lease, Axum morto, rollback da flag).
- **Resultado:** `cargo test --workspace` verde (205: 113 da API + 18 de contratos + 74 de storage), `npm.cmd run typecheck` verde, `contract:axum:workspace` PASS (21 rotas: 8 migradas, 5 sob flag ausentes sem flag, 8 adiadas), `contract:sqlite:workspace` PASS (10 cenários) e `contract:rust-writes:workspace` PASS (5 escritas confirmadas por leitura Express/snapshot, lease recusado, Axum morto sem fallback, flag desligada, `quick_check` final). Regressão com a flag desligada: `contract:axum:workflows`, `contract:axum:skills`, `contract:rust-writes:skills` e `contract:sqlite:skills` PASS.
- **Rollback:** remover `workspace` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 5 rotas e o Axum deixa de registrá-las. Nenhum dado precisa de reconciliação (mesmo schema, mesmos quatro snapshots, lease liberado por operação).
- **Pendências:** G10 (remoção do caminho Node do domínio) e 72 h de monitoramento com a flag ligada; `import`, `file`, `export-zip`, `architecture/analyze`, `ide/propose`, `ide/apply`, `ide/checkpoints/:id/restore` e `workspace/symbols` exigem contratos próprios (disco, binário, IA, WS e worker Python).

### 2026-12-15 — Lote G: domínio `knowledge` (17 rotas: 4 leituras, 7 escritas sob flag, 6 adiadas)

- **Rotas** (`server/routes/knowledgeRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`):
  | # | Rota | Auth | Estado / banco | Corpo/resposta | Situação |
  |---|---|---|---|---|---|
  | 1 | `GET /knowledge/documents` | sessão | lê `knowledge_docs` | array de docs | **migrada** |
  | 2 | `POST /knowledge/index-text` | sessão | grava `knowledge_docs` + espelho | `{name,category,chunks,size_bytes,file_type,indexed_at,content}`; 201 | **migrada sob flag** |
  | 3 | `POST /knowledge/upload` | sessão | multipart/binário 5 MB + grava | `{status,document,...doc}`; 201/400/413 | adiada (multipart) |
  | 4 | `POST /knowledge/index-folder` | sessão | disco do processo + path guard + grava | `{status,folder,indexed_count}`; 200/400/404 | adiada (disco do Node) |
  | 5 | `POST /knowledge/search` | sessão | só lê `knowledge_docs` | `{query,limit}` → `[{doc_name,category,score,snippet}]` | **migrada** |
  | 6 | `DELETE /knowledge/documents/:name` | sessão | grava `knowledge_docs` + espelho | `{deleted:true}` | **migrada sob flag** |
  | 7 | `GET /brain/memories` | sessão | lê `brain_memories` + `security_flags` | `{memories,counts,auto_distill_enabled}` | **migrada** |
  | 8 | `POST /brain/memories` | sessão | grava `brain_memories` (300) | memória; 201/400 | **migrada sob flag** |
  | 9 | `POST /brain/distill` | sessão | destilação pura + grava | memória; 201/400 | **migrada sob flag** |
  | 10 | `PUT /brain/memories/:id` | sessão | grava `brain_memories` | memória; 200/404 | **migrada sob flag** |
  | 11 | `DELETE /brain/memories/:id` | sessão | grava `brain_memories` | `{deleted:true}`; 200/404 | **migrada sob flag** |
  | 12 | `PUT /brain/settings` | sessão | grava `security_flags` | `{auto_distill_enabled}` | **migrada sob flag** |
  | 13 | `GET /assistants/federation` | sessão | lê peers/mensagens/assets/perfis do Node | `{peers,messages,shared_assets,household_memories_count}` | **migrada** |
  | 14 | `PUT /assistants/peers/:id` | sessão | muta só memória do Node | peer; 200/404 | adiada (estado do Node) |
  | 15 | `POST /assistants/relay` | sessão | muta memória + WS | `{message,reply,memory}`; 201/400 | adiada (estado do Node) |
  | 16 | `POST /assistants/share-asset` | sessão | muta memória + WS | transfer; 201/400 | adiada (estado do Node) |
  | 17 | `POST /assistants/shared-assets/:id/accept` | sessão | muta memória + WS | `{transfer,installed_name}`; 200/404 | adiada (estado do Node) |
- **src-rust:** `routes/knowledge.rs` monta as 4 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha). `knowledge`, `brain/memories` GET e `knowledge/search` rodam direto no `calmon-storage` READ-ONLY (`app_state_snapshots`), sem headers de estado. `federation` recebe o estado em memória do Node por headers internos (`X-Calmon-Federation-Peers/Messages`, `X-Calmon-Shared-Assets`, `X-Calmon-User-Profiles`, `X-Calmon-Household-Memories`), com teto e omissão (nunca truncamento): ausente → 503, inválido/acima do teto → 400. A busca semântica de memórias (`tokenizeSemanticText`, `computeTextEmbedding`, `cosineSimilarity`, `searchBrainMemories`) e a destilação determinística foram portadas do `secondBrain.ts`.
- **Envelopes:** 400/404 de handler saem `{detail, code}` (ex.: `api_error`, `not_found`), como o wrapper do Express; 401 `{detail, code}`; 403 CSRF `{detail, code:"forbidden"}`; erros internos de header/lease/SQLite no envelope `{detail,error,code}`.
- **Escritas sob flag:** cada uma executa lease (≤5 s) → `WriteGuard::check` (epoch) → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500. `PUT /brain/settings` recebe as flags de segurança atuais do Node por `X-Calmon-Security-Flags`.
- **server.ts:** o proxy de leitura repassa credencial, CSRF/Origin/host, query string e corpo; o de escrita (flag `knowledge`) não tem fallback e, após 2xx, recarrega `knowledge_docs`/`brain_memories` do snapshot, atualiza `brainAutoDistill` e reemite os eventos WS `brain_memory_updated` (o Axum não tem clientes WS). Upload/index-folder e as 4 escritas dos assistentes não são interceptadas.
- **Como rodar:** `npm run contract:axum:knowledge`, `npm run contract:sqlite:knowledge` e `npm run contract:rust-writes:knowledge`.
- **Resultado:** `cargo test --workspace` verde (229: 122 da API + 21 de contratos + 86 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS e, sem a flag, `contract:axum:skills/notebooks/workflows/workspace/intelligence` e `contract:rust-writes:skills` PASS.
- **Rollback:** remover `knowledge` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 7 rotas e o Axum deixa de registrá-las. Nada precisa de reconciliação (mesmo schema, mesmos snapshots, lease liberado por operação).
- **Pendências:** G10 e 72 h de monitoramento; upload multipart (5 MB), index-folder (disco + path guard) e as 4 rotas de assistentes (estado em memória + WS) exigem contrato próprio; `GET /brain/memories` vê no máximo as 300 memórias persistidas (a memória do Node pode ter mais) e o replay do evento WS é best-effort no proxy.

### 2026-12-15 — Lote H: domínio `packs` (10 rotas: 1 leitura, 3 escritas sob flag, 6 adiadas)

- **Rotas** (`server/routes/packsRouter.ts`, montadas em `/api/v1`):
  | # | Rota | Auth | Estado / banco | Situação |
  |---|---|---|---|---|
  | 1 | `GET /packs` | `requireAuth` | lê `installed_packs`/`custom_packs` + PROVISIONA agentes/skills/trilhas (memória + SQLite + arquivos) | adiada (estado insubstituível do Node) |
  | 2 | `GET /packs/updates` | `requireAuth` | idem + `packageVersionEngine` | adiada (provisionamento + version engine) |
  | 3 | `GET /packs/registry` | `requireAuth` | idem + fetch externo do registry + cache | adiada (rede externa + cache + catálogo) |
  | 4 | `POST /packs/:packId/install` | `requireAuth` | grava `installed_packs` + provisiona + persiste `agents_list`/`skills_list` | adiada (provisionamento) |
  | 5 | `DELETE /packs/:packId` | `requireAuth` | grava `installed_packs` + filtra agentes + provisiona | adiada (provisionamento) |
  | 6 | `POST /admin/packs/updates/apply` | `requireAuth` + papel | `packageVersionEngine` + provisiona + persiste | adiada (provisionamento + version engine) |
  | 7 | `GET /admin/packs` | `requireAuth` + papel | lê `custom_packs` + catálogo estático | **migrada** |
  | 8 | `POST /admin/packs` | `requireAuth` + papel | grava `custom_packs` + semeadura de `installed_packs` + auditoria | **migrada sob flag `packs`** |
  | 9 | `PUT /admin/packs/:packId` | `requireAuth` + papel | idem 8 | **migrada sob flag** |
  | 10 | `DELETE /admin/packs/:packId` | `requireAuth` + papel | apaga `custom_packs`/`installed_packs` + filtra `agents_list` + auditoria | **migrada sob flag** |
- **Fronteira declarada:** as 6 adiadas dependem de `hydrateInstalledPackResourcesForUser` (provisiona `serverState`, `agent_cores`, snapshots e arquivos do workspace a partir do catálogo + version engine) ou do fetch externo do registry. As migradas reproduzem o corpo JSON do payload sem o provisionamento incidental; a próxima `GET /packs` no Express reexecuta a hidratação idempotente.
- **src-rust:** `routes/packs.rs` monta a cadeia sessão → CSRF/Origin → senha → papel (403 `{detail, code:"forbidden"}` literal do `requirePackStudioRole`). `calmon-storage/src/packs.rs` porta `sanitizeCustomPackInput`, `mergeCatalogWithCustomPacks`, `getUnlockedTabsForPacks`, `summarizeInstalledPacks` e o `PacksRepository` (custom/instalados/auditoria/`agents_list`). O catálogo estático vem de `packs_catalog.json`, gerado de `modulePackEngine.ts` e validado pelo contrato.
- **Escritas sob flag:** lease → epoch → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera; lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500. Sem fallback no proxy; `server.ts` recarrega `agents_list` após 2xx.
- **Como rodar:** `npm run contract:axum:packs`, `npm run contract:sqlite:packs` e `npm run contract:rust-writes:packs`.
- **Resultado:** `cargo test --workspace` verde (244: 129 da API + 21 de contratos + 94 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS e, sem a flag, `contract:axum:skills`, `contract:rust-writes:skills` e `contract:axum:knowledge` PASS.
- **Rollback:** remover `packs` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 3 escritas e o Axum deixa de registrá-las. Nada precisa de reconciliação.
- **Pendências:** G10 e 72 h de monitoramento; provimento/versionamento/registry exigem contrato próprio quando o provisionamento sair do Node.

### 2026-12-15 — Lote I: domínio `maestro` (11 rotas: 4 leituras, 3 escritas sob flag, 4 adiadas)

- **Rotas** (`server/routes/maestroRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`):
  | # | Rota | Estado / banco | Corpo/resposta | Situação |
  |---|---|---|---|---|
  | 1 | `GET /maestro/playbooks` | constante `ENRICHED_AGENT_PLAYBOOKS` | `{playbooks}` | **migrada** |
  | 2 | `POST /maestro/route` | motor `routeMaestroCommand` + cache (grava) + conectores BCB/OpenAlex | `{prompt}` → decisão/card | adiada (IA do Maestro + cache de escrita) |
  | 3 | `POST /maestro/excel-dashboard` | função pura | `{title,rows,labelKey,valueKey}` → `{dashboard}` | **migrada** |
  | 4 | `POST /offline-brain/cache` | grava `offline_semantic_cache` | `{question,answer,sourceLabel}`; 201/400 | **migrada sob flag** |
  | 5 | `POST /offline-brain/query` | lê `offline_semantic_cache` | `{question}` → `{hit}` | **migrada** |
  | 6 | `GET /offline-brain/queue` | lê `offline_sync_queue` | `{items}` | **migrada** |
  | 7 | `POST /offline-brain/queue` | grava `offline_sync_queue` | `{entityType,payload}`; 201 | **migrada sob flag** |
  | 8 | `POST /offline-brain/sync` | atualiza `offline_sync_queue` | `{ids}` → `{syncedCount}` | **migrada sob flag** |
  | 9 | `GET /domains/economy/selic` | rede externa BCB SGS | card | adiada (integração externa do Maestro) |
  | 10 | `GET /domains/science/search` | rede externa OpenAlex | `?q` → card | adiada (idem) |
  | 11 | `GET /domains/health/product/:barcode` | rede externa Open Food Facts | card | adiada (idem) |
- **Fronteira declarada:** as rotas 9–11 são conectores HTTP de terceiros (BCB/OpenAlex/Open Food Facts), sem contrato reproduzível offline e já implementados no Node (`domainConnectors.ts`); a rota 2 usa esses mesmos conectores, escreve na cache e depende do motor de roteamento do Maestro (a regra de orquestração da IA), que ainda não tem dono em Rust. O restante do domínio fecha em 7 rotas migradas.
- **src-rust:** `routes/maestro.rs` monta as 4 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e as 3 escritas só com `CALMON_RUST_WRITES` contendo `maestro`. `calmon-storage/src/maestro.rs` porta `buildExcelGenUiDashboard`, o casamento da cache semântica (`normalizeCacheText`, stopwords, trigramas em ordem de inserção, cosseno, `toFixed(4)`, limiar 0.42), o `MaestroRepository` (cache/fila com `BEGIN IMMEDIATE`) e `js_to_fixed`. Os playbooks vêm de `maestro_playbooks.json`, gerado de `maestroEngine.ts` por `scripts/contract/maestro-playbooks.ts` e validado pelo contrato.
- **Envelopes:** o 400 de `POST /offline-brain/cache` sai só `{detail}` (literal do Express); 401 `{detail, code}`; 403 CSRF `{detail, code:"forbidden"}`; lease/SQLite `{detail, error, code}`.
- **Escritas sob flag:** lease (≤5 s) → epoch → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera; lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500. Sem fallback no proxy; o engine do Express lê a fila/cache direto do SQLite a cada requisição, então não há memória a recarregar após 2xx.
- **Como rodar:** `npm run contract:axum:maestro`, `npm run contract:sqlite:maestro` e `npm run contract:rust-writes:maestro`.
- **Resultado:** `cargo test --workspace` verde (259: 136 da API + 21 de contratos + 102 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS e, com a flag desligada, `contract:axum:packs` e `contract:axum:skills` PASS.
- **Rollback:** remover `maestro` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 3 escritas e o Axum deixa de registrá-las. Nada precisa de reconciliação (mesmo schema, mesmas tabelas, lease liberado por operação).
- **Pendências:** G10 e 72 h de monitoramento; `POST /maestro/route` e os 3 conectores externos exigem contrato próprio (motor do Maestro + stub de rede) quando migrarem; com a flag ligada, `POST /maestro/route` ainda pode escrever na cache pelo Node, fora do lease (WAL + `busy_timeout` serializam; risco declarado).

### 2026-12-15 — Lote J: domínio `sync` (2 rotas: 1 leitura migrada, 1 adiada)

- **Rotas** (`server/routes/syncRouter.ts`, montadas em `/api/v1`, ambas com `requireAuth`):
  | # | Rota | Estado / banco | Situação |
  |---|---|---|---|
  | 1 | `GET /sync/delta?since=<ISO>` | lê `chat_sessions`/`chat_messages` + agentes/skills/mídia/provedores/dispositivos/fallback de `chatSessions` | **migrada** |
  | 2 | `POST /sync/delta` | muta só `serverState.chatSessions` (memória) e emite WS (`sync_delta_applied`, `voice_calibration_synced`) | adiada (estado do Node + WebSocket) |
- **GET:** `routes/sync.rs` aplica a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e lê o SQLite READ-ONLY por `SyncRepository` (`calmon-storage/src/sync.rs`), com as mesmas consultas de `listChatSessionsForUser(owner,{limit:60})` e `getChatSessionMessagesRelational(id,40)` (filtro de owner, `pinned DESC, updated_at DESC`, branch ativo, ordem cronológica, preview de 140 unidades UTF-16 e clamps de limite). O `since` é filtrado depois do LIMIT, como no Express.
- **Estado do Node via headers internos** (o Node segue fonte da verdade): `X-Calmon-Agents-List` (32.768 B), `X-Calmon-Skills-List` (12.288 B, mesmo header do domínio skills), `X-Calmon-Media-Assets` (12.288 B), `X-Calmon-Provider-Connectivity` (2.048 B, objeto ou `null`), `X-Calmon-Hybrid-Config` (2.048 B, idem), `X-Calmon-Paired-Devices` (contagem) e `X-Calmon-Chat-Sessions` (8.192 B). Ausente → **503**; inválido/acima do teto → **400**. Acima do teto o proxy OMITE o header (nunca trunca) e o Axum responde 503 para o Express atender.
- **Fallback de `chatSessions`:** o proxy só serializa sessões em memória SEM mensagens relacionais no SQLite (`{first_prompt, messages: últimas 40}`); se não couber, envia `X-Calmon-Chat-Sessions-Overflow: 1` e o Axum só responde 503 se alguma sessão da resposta realmente precisar do fallback (caso contrário 200). O Axum aplica `last_message_preview || first_prompt || ''` e `messages.slice(-40)`.
- **Projeções:** agentes (10 campos, `installed_skills || []`), skills (7 campos) e mídia (`has_data = Boolean(data_url)`, corte 40) copiam só as chaves que o Express copia; chave ausente continua ausente (o `JSON.stringify` do JS descarta `undefined`). `desktop_ai` usa `Boolean(...)` de conectividade e `default_model || 'gemini-2.5-flash'`.
- **POST adiada:** o handler Express não grava no SQLite; migrá-lo para o Axum criaria uma segunda fonte da verdade (a memória do Node ficaria velha) e o Axum não tem clientes WebSocket. O Axum registra só o GET e responde **405** no POST.
- **server.ts:** `proxyStateRoute` ganhou `forwardQuery` (preserva `?since=`) e o GET `/api/v1/sync/delta` é proxied só com `CALMON_USE_AXUM=1`; 4xx do Axum são repassados e 5xx/erro/timeout caem no Express com log `[axum-proxy]`. O POST não é interceptado.
- **Como rodar:** `npm run contract:axum:sync` e `npm run contract:sqlite:sync`.
- **Resultado:** `cargo test --workspace` verde (273: 146 da API + 22 de contratos + 105 de storage), `npm.cmd run typecheck` verde, `contract:axum:sync` PASS (200 × 3 backends com 3 sessões semeadas, `?since` × 3, 401 × 3, 400/503 do Axum, POST 401/200 off/on idênticos + Axum 405, fallback de `chatSessions` após o POST, sem aviso de fallback) e `contract:sqlite:sync` PASS (5 cenários em cópias do banco). Regressão com a flag desligada: `contract:axum:skills` e `contract:axum:maestro` PASS.
- **Rollback:** `CALMON_USE_AXUM=0` (ou remover a variável) e reiniciar o Express; o GET volta ao handler Express e o Axum deixa de ser chamado. Não há flag/lease nem dado a reconciliar (somente leitura).
- **Pendências:** CSRF com Origin real via proxy; o corte UTF-16 de Rust descarta par substituto partido (o JS manteria o high surrogate isolado) e `?since` não-escalar (`?since[a]=b`) é normalizado (o Axum ignora a chave, o Express stringifica o objeto). O POST e o restante da memória de `chatSessions` seguem no Express até a Fase 5.

### 2026-12-15 — Lote K: domínio `remote-control` (13 rotas: 1 escrita sob flag, 12 adiadas)

- **Rotas** (`server/routes/remoteControlRouter.ts`, montadas em `/api/v1`; TODAS sob `router.use('/remote', requireAuth, requireRole('admin'))`):
  | # | Rota | Auth | Estado Node / SQLite / disco | Corpo/resposta | WS | Situação |
  |---|---|---|---|---|---|---|
  | 1 | `GET /remote/status` | admin | `os.*` + `serverState.pairedDevicesList` + cache de clipboard em variável de MÓDULO do router | JSON com 9 campos | — | adiada (estado insubstituível do Node) |
  | 2 | `POST /remote/media` | admin | executa PowerShell (`keybd_event`) | `{action}` → `{ok, action, detail}` | — | adiada (execução no SO) |
  | 3 | `POST /remote/input` | admin | executa PowerShell (mouse/teclado) | `{kind, dx, dy, button, text}` → `{ok, kind}` | — | adiada (execução no SO) |
  | 4 | `GET /remote/clipboard` | admin | PowerShell `Get-Clipboard` + cache do módulo | `{text, updated_at}` | — | adiada (SO + estado do Node) |
  | 5 | `POST /remote/clipboard` | admin | PowerShell `Set-Clipboard` + cache do módulo | `{text, target_session_id}` → `{ok, updated_at}` | `clipboard_sync` | adiada (SO + WS + estado do Node) |
  | 6 | `POST /remote/system-action` | admin + rate limit 15/min | PowerShell + `serverState.approvals` (SQLite) + auditoria | `{action, approval_id, service_name}` → 200/202/400/403 | `approval_requested` | adiada (SO + aprovações + WS) |
  | 7 | `POST /remote/notification` | admin | só memória | `{title, body, app_name}` → `{ok:true}` | `mobile_notification` | adiada (WebSocket) |
  | 8 | `POST /remote/upload` | admin + rate limit 20/min | grava em `~/Downloads/CalmonReceive/<actor>` | `{filename, content_base64}` → 201/400/500 | `mobile_file_received` | adiada (upload/binário + disco + WS) |
  | 9 | `GET /remote/screen-peek` | admin + rate limit 12/min | captura de tela (PowerShell) | `{ok, mime_type, image_base64}`; 500 | — | adiada (binário + execução no SO) |
  | 10 | `POST /remote/slides` | admin | executa PowerShell (`SendKeys`) | `{action}` → `{ok, action}`; 400 | — | adiada (execução no SO) |
  | 11 | `POST /remote/wol` | admin | nenhum estado; socket UDP | `{mac}` → `{ok, mac}`; 400/500 | — | **migrada sob `CALMON_RUST_WRITES=remote-control`** |
  | 12 | `POST /remote/ring` | admin | só memória | `{}` → `{ok, message}` | `ring_phone` | adiada (WebSocket) |
  | 13 | `POST /remote/battery` | admin | só memória | `{level, charging}` → `{ok, level, charging}` | `mobile_battery_updated` | adiada (WebSocket) |
- **Fronteira declarada:** as 12 adiadas dependem de execução no SO (PowerShell/entrada/captura de tela), WebSocket (o efeito é o evento), upload/binário (arquivo em disco, tela em base64) ou estado insubstituível do Node (cache de clipboard em variável privada do router, `serverState.approvals`). Nenhuma grava estado do domínio no SQLite de forma que o Axum possa assumir como dono nesta fase. A `GET /remote/status` não migra porque `latestClipboardText`/`latestClipboardUpdatedAt` não são exportados pelo router (e o router está fora do escopo desta migração); o proxy não os obtém sem duplicar o estado.
- **src-rust:** `routes/remote_control.rs` registra só `POST /remote/wol` e só com `state.remote_control_writer` presente (`CALMON_RUST_WRITES` contendo `remote-control`; `writer.rs`/`server.ts` conhecem o domínio). Cadeia completa do `requireAuth`: sessão → CSRF/Origin → senha → papel. O `requireRole('admin')` é reproduzido localmente com o corpo observável do Express (`{detail, code:"forbidden"}`; o `requireRole` responde `{detail}` e o wrapper da API acrescenta o `code`). O MAC é sanitizado como no Express (`replace(/[^a-fA-F0-9]/g, '')`), o magic packet é 6×`0xff` + 16×MAC e o envio usa `std::net::UdpSocket` com broadcast para `255.255.255.255:9` (mesmo `dgram` do Node). 400/500 de handler saem `{detail, code}` (`api_error`/`internal_error`), como no wrapper.
- **Escrita:** lease (≤5 s) → `WriteGuard::check` (epoch) → envio → libera. Lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**. Não há transação SQLite porque não há estado no banco (o lease é a posse do domínio); o contrato prova `quick_check` e contagem por tabela idênticos antes/depois.
- **server.ts:** `remote-control` entra em `RUST_WRITE_DOMAINS`; o proxy de escrita de `POST /remote/wol` não tem fallback e não há memória do Node a recarregar após 2xx. Nenhuma rota de leitura é proxied (nenhuma leitura migrou).
- **Contratos:**
  - `npm run contract:axum:remote-control` (`scripts/contract/axum-remote-control.mjs`): 2 Express (proxy off/on, SQLite separados) + Axum sem flag. 401 × 13 idêntico off/on; 403 de papel (`GET /remote/status`, rota segura) idêntico off/on; `GET /remote/status` 200 normalizado só em `uptime_seconds`; `POST /remote/wol` 200 e 400 idênticos; 400/403 das validações que retornam antes de qualquer ação no SO; eventos WS sem estado (notification/ring/battery); Axum 404 nas 13; nenhum aviso `[axum-proxy]`/`[axum-writer]`. As rotas com efeito real no host (input, clipboard POST, screen-peek, clipboard GET, ações reais de system-action) NÃO são exercitadas com sessão válida de propósito.
  - `npm run contract:rust-writes:remote-control` (`scripts/contract/rust-writes-remote-control.mjs`): prova a flag ligada (wol 200/400 pelo proxy = Axum direto), 403 de papel Axum × Express, 403 de CSRF cookie-only, segundo escritor recusado pelo lease (503) e retry 200, Axum morto → 503 `writer_unavailable` sem fallback, banco intacto (`quick_check` + contagem por tabela), flag desligada → Node atende 200 e Axum sem flag → 404.
- **Equivalência SQLite:** não aplicável ao que migrou (o WOL não lê nem grava o banco); a prova de não-regressão do banco é o snapshot do contrato de escrita (documentado em `PLANO_FASE5_SQLITE.md`).
- **Resultados:** `cargo test --workspace` verde (281: 154 da API + 22 de contratos + 105 de storage), `npm.cmd run typecheck` verde e os 2 contratos novos PASS. Regressão com a flag desligada: `contract:axum:maestro`, `contract:rust-writes:maestro`, `contract:axum:sync` e `contract:axum:skills` PASS.
- **Rollback:** remover `remote-control` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender `POST /remote/wol` e o Axum deixa de registrá-la. Nada precisa de reconciliação (nenhum estado persistido; lease liberado por operação).
- **Pendências:** as 12 adiadas exigem uma ponte de execução no SO (ou deixá-las no Electron/Node), dono de WebSocket no Axum e a Fase 5 para o clipboard/aprovações; `GET /remote/status` só migra quando o cache de clipboard tiver um dono acessível ao proxy.

### 2026-12-15 — Lote L: domínio `studios` (26 rotas registradas: 15 leituras, 5 escritas sob flag, 6 adiadas)

- **Rotas** (`server/routes/studiosRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`; o briefing fala em 25, a contagem real de registros é 26 porque `router.all(/^\/mock(\/.*)?$/)` é uma rota):
  | # | Rota | Estado Node / SQLite / disco | Situação |
  |---|---|---|---|
  | 1 | `GET /coding/tools` | lê `mcp_servers` | **migrada** |
  | 2 | `POST /mcp/reload` | lê `mcp_servers` (sem efeito) | **migrada** |
  | 3 | `GET /coding/sessions/:id/messages` | lê `coding_session_messages` | **migrada** |
  | 4 | `POST /coding/sessions/:id/messages` | grava a mesma tabela | **migrada sob flag** |
  | 5 | `DELETE /coding/sessions/:id/messages` | apaga a mesma tabela | **migrada sob flag** |
  | 6 | `POST /coding/approvals/:id/decide` | muta `approvals` + persiste | **migrada sob flag** |
  | 7 | `POST /coding/run/stream` | IA + SSE + grava mensagens | adiada (IA/SSE) |
  | 8 | `GET /mock-server/endpoints` | `serverState.mockEndpoints` | **migrada** |
  | 9 | `POST /mock-server/endpoints` | muta lista + persiste | **migrada sob flag** |
  | 10 | `DELETE /mock-server/endpoints/:id` | muta lista + persiste | **migrada sob flag** |
  | 11 | `ALL /mock(/*)?` | lê mock endpoints; latência até 2 s | adiada (latência > timeout do proxy) |
  | 12–15 | `backend-studio` databases/inspect/query/audit | nenhum (amostras) | **migradas** |
  | 16–19 | `quality-studio` tests/run/playwright/chaos | nenhum | **migradas** |
  | 20–22 | `design-studio` palette/audit-wcag/components | nenhum (puras) | **migradas** |
  | 23 | `GET /apps` | `appProjectStore` (memória + ZIP) | adiada (estado insubstituível) |
  | 24 | `POST /apps/scaffold` | IA + JSZip + muta o store | adiada (IA + binário) |
  | 25 | `GET /apps/:id/download` | ZIP binário do store | adiada (binário) |
  | 26 | `DELETE /apps/:id` | muta o store em memória | adiada (estado insubstituível) |
- **src-rust:** `routes/studios.rs` monta as 15 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e as 5 escritas só com `CALMON_RUST_WRITES=studios`. `GET /mock-server/endpoints` recebe `X-Calmon-Mock-Endpoints` (teto 12.288 B; ausente → 503, inválido → 400). `calmon-storage/src/studios.rs` porta `listMcpServers`/`rowToMcpServer`, as mensagens de código (slices UTF-16) e as mutações de snapshot de mock/approvals.
- **server.ts:** `studios` entra em `RUST_WRITE_DOMAINS`; as 15 leituras são proxiadas só com `CALMON_USE_AXUM=1`; as 5 escritas só com a flag, sem fallback, com reload de `serverState.mockEndpoints`/`approvals` após 2xx; no boot com a flag o Node semeia uma vez os namespaces `mock_endpoints`/`approvals` que não existirem.
- **Como rodar:** `npm run contract:axum:studios`, `npm run contract:sqlite:studios` e `npm run contract:rust-writes:studios`.
- **Resultado:** `cargo test --workspace` verde (292: 161 da API + 22 de contratos + 109 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS e, sem a flag, `contract:axum:skills` e `contract:rust-writes:skills` PASS.
- **Rollback:** remover `studios` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 5 escritas e o Axum deixa de registrá-las. Nada precisa de reconciliação.
- **Pendências:** G10 e 72 h de monitoramento; as 6 adiadas exigem dono de ZIP/binário, memória de apps e SSE/IA no Axum; com a flag ligada o Node ainda grava mensagens em `POST /coding/run/stream` fora do lease (WAL + `busy_timeout` serializam; risco declarado).

### 2026-12-15 — Lote M: domínio `studio-extensions` (28 rotas: 9 leituras, 15 escritas sob flag, 4 adiadas)

- **Rotas** (`server/routes/studioExtensionsRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`):
  | # | Rota | Estado Node / SQLite | Corpo/resposta | Situação |
  |---|---|---|---|---|
  | 1 | `GET /chat/folders` | lê `chat_folders` | `{folders}` | **migrada** |
  | 2 | `POST /chat/folders` | grava `chat_folders` | `{folder}`; 201/400 | **migrada sob flag** |
  | 3 | `PATCH /chat/folders/:id` | grava `chat_folders` | `{folder}`; 200/404 | **migrada sob flag** |
  | 4 | `DELETE /chat/folders/:id` | grava `chat_folders` + `chat_sessions` | `{deleted:true}`; 200/404 | **migrada sob flag** |
  | 5 | `GET /studio-projects` | lê `studio_projects` + contagem | `{projects}` | **migrada** |
  | 6 | `GET /studio-projects/:id` | lê projeto + documentos + chunks | `{project}`; 200/404 | **migrada** |
  | 7 | `POST /studio-projects` | grava `studio_projects` | `{project}`; 201/400 | **migrada sob flag** |
  | 8 | `PATCH /studio-projects/:id` | grava `studio_projects` | `{project}`; 200/404 | **migrada sob flag** |
  | 9 | `DELETE /studio-projects/:id` | grava `studio_projects` + `chat_sessions` | `{deleted:true}`; 200/404 | **migrada sob flag** |
  | 10 | `POST /studio-projects/:id/documents` | grava documento + chunks + reindex semântico (IA) | `{document,chunks_indexed,embedding_model}`; 201/400/404 | adiada (IA/embeddings) |
  | 11 | `POST .../documents/upload` | base64 + extração PDF/DOCX + IA + grava | idem + `extractor`; 201/400/404 | adiada (binário + IA) |
  | 12 | `DELETE /studio-projects/:id/documents/:docId` | grava `studio_project_documents` | `{deleted:true}`; 200/404 | **migrada sob flag** |
  | 13 | `GET /prompts` | lê `prompt_templates` (+ seed incidental) | `{prompts}` | **migrada (503 se seed pendente)** |
  | 14 | `POST /prompts` | grava `prompt_templates` + `prompt_versions` | `{prompt}`; 201/400 | **migrada sob flag** |
  | 15 | `PATCH /prompts/:id` | grava as duas tabelas | `{prompt}`; 200/404 | **migrada sob flag** |
  | 16 | `DELETE /prompts/:id` | grava `prompt_templates` | `{deleted:true}`; 200/404 | **migrada sob flag** |
  | 17 | `GET /prompts/:id/versions` | lê `prompt_versions` | `{versions}` | **migrada** |
  | 18 | `POST /prompts/:id/use` | grava `prompt_templates` | `{updated}` | **migrada sob flag** |
  | 19 | `GET /artifacts/:id/versions` | lê `artifact_versions` | `{versions}` | **migrada** |
  | 20 | `POST /artifacts/:id/versions` | grava `artifact_versions` | `{version}`; 201/400 | **migrada sob flag** |
  | 21 | `POST /artifacts/inline-edit` | IA (`runHybridInference`) + grava versões | `{version,updated_content,model_used,diff}`; 200/400/502 | adiada (IA) |
  | 22 | `POST /system/provider-diagnostics` | probes Gemini/Ollama + cofre | `{checked_at,active_default_model,providers}` | adiada (rede/IA + cofre) |
  | 23 | `GET /usage/quotas` | lê `user_quotas` + `usage_ledger` | `{quota,usage,evaluation,postgres,team_quotas?}` | **migrada** |
  | 24 | `PUT /usage/quotas` | grava `user_quotas` | idem | **migrada sob flag** |
  | 25 | `GET /usage/pgvector-schema` | nenhum (constantes) | `{version,sql,readiness}` | **migrada** |
  | 26 | `GET /studios/preferences` | lê `studio_module_usage` | `{preferences}` | **migrada** |
  | 27 | `POST /studios/preferences/visit` | grava `studio_module_usage` | `{preference}`; 200/400 | **migrada sob flag** |
  | 28 | `POST /studios/preferences/favorite` | grava `studio_module_usage` | `{preference}`; 200/400 | **migrada sob flag** |
- **Fronteira declarada:** as 4 adiadas dependem de IA/embeddings (`documents`, `inline-edit`), binário/base64 com extração (`upload`) ou probes de rede + cofre (`provider-diagnostics`). O `GET /prompts` tem uma escrita incidental: com zero prompts do owner o repositório Express semeia 3 modelos. O Axum não escreve em leitura: responde **503 `state_unavailable`**, o proxy cai no Express (que mantém o seed) e as leituras seguintes são do Axum. O contrato prova esse único fallback declarado.
- **src-rust:** `routes/studio_extensions.rs` monta as 9 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e as 15 escritas só com `CALMON_RUST_WRITES=studio-extensions`; `SessionUser.username` é o `ownerUserId` (`getOwner`). `calmon-storage/src/studio_extensions.rs` porta o repositório Node (pastas, projetos/documentos, prompts/versões, versões de artefato, cotas/ledger com `evaluateUserQuotaStatus`/`sanitizeQuotaPatch` e preferências) e as constantes de pgvector.
- **server.ts:** `studio-extensions` entra em `RUST_WRITE_DOMAINS`; as 9 leituras são proxiadas só com `CALMON_USE_AXUM=1`; as 15 escritas só com a flag, sem fallback. Todo o estado é SQLite, então não há memória do Node a recarregar após 2xx.
- **Como rodar:** `npm run contract:axum:studio-extensions`, `npm run contract:sqlite:studio-extensions` e `npm run contract:rust-writes:studio-extensions`.
- **Resultado:** `cargo test --workspace` verde (304: 169 da API + 22 de contratos + 113 de storage), os 3 contratos novos PASS (equivalência 7 cenários/69 operações; contrato 28 rotas; escrita 15 rotas confirmadas, lease recusado, Axum morto sem fallback, flag desligada) e, com a flag desligada, `contract:axum:studios`, `contract:axum:skills` e `contract:rust-writes:skills` PASS. `npm.cmd run typecheck` falha só por um erro pré-existente do worktree do usuário em `src/features/chat/ChatInput.tsx` (fora do escopo), sem erros em `server.ts`.
- **Rollback:** remover `studio-extensions` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 15 escritas e o Axum deixa de registrá-las. Nada precisa de reconciliação (mesmo schema, mesmas transações, lease liberado por operação).
- **Pendências:** G10 e 72 h de monitoramento; `documents`/`upload`/`inline-edit`/`provider-diagnostics` exigem contrato próprio de IA/binário/probes; o seed de prompts segue como escrita do Express no primeiro `GET`.

### 2026-12-15 — Lote N: domínio `agents` (32 rotas: 8 leituras, 5 escritas sob flag, 19 adiadas)

- **Rotas** (`server/routes/agentsRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`):
  | # | Rota | Estado / banco | Corpo/resposta | Situação |
  |---|---|---|---|---|
  | 1 | `GET /agents` | `agents_list` + provisão de pacotes + semeadura | array | adiada (provisão/semeadura escrevem) |
  | 2 | `GET /agents/cores` | `agent_cores` + provisão + semeadura | `{cores}` | adiada (idem) |
  | 3 | `GET /agents/:role/core` | `agent_cores` (semeia se ausente) | `{core,readiness}` | adiada (escrita incidental) |
  | 4 | `PUT /agents/:role/core` | `agent_cores` + `agent_routes` + `agents_list` + disco | `{core,readiness}` | adiada (multi-namespace + disco) |
  | 5 | `POST /agents` | `agents_list` + `skills_list` + `agent_versions` | agente; 201/400 | adiada (multi-namespace) |
  | 6 | `GET /agents/:role` | `agents_list` | agente; 404 | **migrada** (header interno) |
  | 7 | `PUT /agents/:role/config` | `agents_list` + versões + rotas + core | agente; 404 | adiada (multi-namespace) |
  | 8 | `PUT /agents/:role/skills` | `agents_list` + `skills_list` + versões | `{agent,attached_skill_ids}` | adiada (multi-namespace) |
  | 9 | `DELETE /agents/:role` | `agents_list` + versões + `skills_list` | `{deleted,role,name}`; 400/404 | adiada (multi-namespace) |
  | 10 | `GET /agents/:role/versions` | `agent_versions` | array | **migrada** (header interno) |
  | 11 | `POST /agents/:role/rollback` | `agents_list` + versões | agente; 404 | adiada (multi-namespace) |
  | 12 | `GET /agent-routes` | `agent_routes` (por dono) | `{routes}` | **migrada** (header interno) |
  | 13 | `PUT /agent-routes/:role` | `agent_routes` (por dono) | rota | **migrada sob flag** |
  | 14 | `DELETE /agent-routes/:role` | `agent_routes` (por dono) | `{deleted:true}` | **migrada sob flag** |
  | 15 | `GET /agents/:role/memories` | `agent_memories` (por dono) | array | **migrada** (header interno) |
  | 16 | `POST /agents/:role/memories` | `agent_memories` (por dono) | memória; 201 | **migrada sob flag** |
  | 17 | `DELETE /agents/:role/memories/:memoryId` | `agent_memories` (por dono) | `{deleted:true}` | **migrada sob flag** |
  | 18 | `GET /agents/:role/package` | núcleo + referências + blueprint (semeia) | pacote | adiada (semeadura/blueprint) |
  | 19 | `PUT /agents/:role/package` | núcleo + referências + disco | pacote; 400/413/422 | adiada (disco + blueprint + cota) |
  | 20 | `POST /agents/:role/package/restore` | idem 19 | pacote; 400/409 | adiada (idem) |
  | 21 | `GET /agents/:role/references` | `agent_references` | `{agent_role,total,references}`; 400 | **migrada** (SQLite read-only) |
  | 22 | `GET /agents/:role/references/:referencePath` | `agent_references` | resumo + conteúdo; 400/404 | **migrada** (SQLite read-only) |
  | 23 | `PUT /agents/:role/references/:referencePath` | `agent_references` + arquivos + auditoria | resumo; 200/201/400/409/413/422 | adiada (disco + auditoria) |
  | 24 | `DELETE /agents/:role/references/:referencePath` | idem 23 | `{deleted,path}`; 404 | adiada (idem) |
  | 25 | `GET /agents/:role/package/export` | núcleo + referências → ZIP | binário | adiada (binário) |
  | 26 | `POST /agents/:role/package/import` | ZIP + núcleo + referências | pacote; 201/400/413/422 | adiada (binário) |
  | 27 | `POST /agents/:role/playground` | IA + histórico | resposta | adiada (IA) |
  | 28 | `POST /agents/:role/task` | IA + histórico + `app_tasks` | tarefa | adiada (IA) |
  | 29 | `POST /agents/:role/stream` | IA + SSE + histórico | SSE | adiada (IA/streaming) |
  | 30 | `POST /agents/apply-model-recommendations` | `agents_list` | `{updated_count}` | **migrada sob flag** |
  | 31 | `GET /agents/:role/history?session_id=` | `agent_conversation_history` (por dono) | `{agent_role,session_id,messages}` | **migrada** (SQLite read-only) |
  | 32 | `GET /tools` | constante `capabilityManifest()` | array | **migrada** (estática) |
- **Escopo por dono:** o catálogo de agentes é compartilhado; memórias, histórico e rotas pertencem ao dono da sessão (`normalizeOwnerUserId(session.username)`), como em `agentOwnerScope.ts` (defesa em profundidade, ADR-015). Entradas legadas só de papel continuam indo para o admin local de forma idempotente.
- **src-rust:** `routes/agents.rs` monta as 8 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e as 5 escritas só com `CALMON_RUST_WRITES` contendo `agents`. `calmon-storage/src/agents.rs` porta `normalizeOwnerUserId`, a chave composta `owner\0role`, a normalização de legado, `normalizeAgentRoleSlug`/`isValidAgentRoleSlug`, o path guard `references/<slug>.md`, `inferExternalProviderFromModel`/`isGeminiModelId`, as consultas de referências e histórico e as escrituras de snapshot (`agent_memories`, `agent_routes`, `agents_list`) em `BEGIN IMMEDIATE`.
- **Estado via headers internos:** `X-Calmon-Agents-List` (32.768 B), `X-Calmon-Agent-Versions` (12.288 B), `X-Calmon-Agent-Routes` (8.192 B), `X-Calmon-Agent-Memories` (32.768 B) e `X-Calmon-Hybrid-Config` (2.048 B, só no PUT de rota). Ausente → 503; inválido/acima do teto → 400; estado grande é omitido (nunca truncado) e o Express atende.
- **`GET /tools`:** o manifesto de capacidades é gerado do Node para `agents_tools.json` (`npm run gen:agents-tools`) e validado byte a byte pelo contrato.
- **Escritas sob flag:** lease (≤5 s) → epoch → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera; lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500. O proxy não tem fallback; após 2xx recarrega `agents_list`, `agent_routes` e `agent_memories` (normalizadas) do snapshot. No boot com a flag, o Node semeia uma vez os três namespaces ausentes.
- **Como rodar:** `npm run contract:axum:agents`, `npm run contract:sqlite:agents` e `npm run contract:rust-writes:agents`.
- **Resultado:** `cargo test --workspace` verde (319: 178 da API + 22 de contratos + 119 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS e, com a flag desligada, `contract:axum:skills`/`contract:axum:sync` PASS.
- **Rollback:** remover `agents` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 5 escritas e o Axum deixa de registrá-las. Nada precisa de reconciliação (mesmos namespaces, mesmas transações, lease liberado por operação).
- **Pendências:** G10 e 72 h de monitoramento; as 19 adiadas exigem dono de IA/SSE, ZIP/binário, blueprint/semeadura e arquivos de workspace no Axum; o CRUD do catálogo mexe em três namespaces + memória viva e só migra com contrato próprio (Fase 5).

### 2026-12-15 — Lote O: domínio `chat` (21 rotas: 5 leituras, 4 escritas sob flag, 12 adiadas)

- **Rotas** (`server/routes/chatRouter.ts`, montadas em `/api/v1`, todas com `requireAuth`):
  | # | Rota | Estado Node / SQLite / IA | Situação |
  |---|---|---|---|
  | 1 | `GET /chat/preflight` | cofre de provedores + conectividade/config viva | adiada (cofre + estado do Node) |
  | 2 | `POST /chat/compare` | IA (2 modelos) | adiada (IA) |
  | 3 | `GET /chat/sessions` | lê `chat_sessions`/`chat_messages` | **migrada** |
  | 4 | `GET /chat/sessions/:id` | lê o banco + `tasks` da memória | **migrada** |
  | 5 | `PATCH /chat/sessions/:id` | grava `chat_sessions` | **migrada sob flag** |
  | 6 | `DELETE /chat/sessions/:id` | grava `chat_sessions` | **migrada sob flag** |
  | 7 | `POST /chat/sessions/:id/fork` | copia sessão + mensagens | **migrada sob flag** |
  | 8 | `POST /chat/sessions/:id/branch` | troca o branch ativo | **migrada sob flag** |
  | 9 | `GET /chat/search` | FTS5 + fallback LIKE | **migrada** |
  | 10 | `GET /chat/sessions/:id/export` | lê o banco → Markdown | **migrada** |
  | 11 | `POST /chat` | IA + persistência do turno | adiada (IA) |
  | 12 | `POST /chat/stream` | IA/SSE | adiada (IA/SSE) |
  | 13 | `GET /chat/runs` | motor de runs duráveis | adiada (estado do Node) |
  | 14 | `GET /chat/runs/stats` | idem | adiada (estado do Node) |
  | 15 | `GET /chat/runs/:runId` | idem | adiada (estado do Node) |
  | 16 | `POST /chat/runs/:runId/sandbox` | executa comando no sandbox | adiada (sandbox) |
  | 17 | `POST /chat/runs/:runId/resume` | IA + retomada | adiada (IA) |
  | 18 | `GET /chat/runs/:runId/artifacts/:artifactId/download` | artefato binário | adiada (binário) |
  | 19 | `GET /tasks` | `tasksList` do Node via header | **migrada** |
  | 20 | `DELETE /tasks/:id` | memória + `app_tasks` | adiada (memória é a fonte do `deleted`) |
  | 21 | `POST /tasks/purge` | memória + `app_tasks` | adiada (idem, `max(mem, db)`) |
- **Fronteira declarada:** as 12 adiadas dependem de IA/SSE (`chat`, `stream`, `compare`, `resume`), sandbox (`runs/:runId/sandbox`), binário (download de artefato), do motor de execuções duráveis em memória (`runs`, `runs/stats`, `runs/:runId`), do cofre/conectividade viva (`preflight`) ou da memória do Node como fonte da resposta (`tasks` DELETE/purge).
- **src-rust:** `routes/chat.rs` monta as 5 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e as 4 escritas só com `CALMON_RUST_WRITES` contendo `chat`. `calmon-storage/src/chat.rs` porta `ChatRepository`: listagem/projeção de sessões, detalhe com metadados de ramo (`branch_index`/`branch_count`/`sibling_ids`), busca FTS5 → LIKE → complemento por título, export Markdown, patch (com upsert de `Nova conversa`), delete, fork transacional e troca de ramo. `SessionUser.username` é o `getOwnerUserId` (`user?.username || 'admin'`); o `admin` é o dono legado (defesa em profundidade, ADR-015).
- **Estado via headers internos:** `X-Calmon-Chat-Tasks` (8.192 B, tarefas da sessão pedida) e `X-Calmon-Tasks-List` (32.768 B). Ausente → 503; inválido/acima do teto → 400; estado grande é OMITIDO (nunca truncado) e o Express atende.
- **Envelopes:** 401 `{detail, code}`; 403 CSRF/senha `{detail, code}`; 404 de sessão `{detail, code:"not_found"}`; export 404 em `text/plain`; 422 de validação `{error:{code:"validation_error",fields}}`; lease/SQLite `{detail, error, code}`.
- **Escritas sob flag:** lease (≤5 s) → epoch → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera; lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500. Sem fallback no proxy; após 2xx o Express espelha a memória (PATCH atualiza `title`, DELETE remove a sessão).
- **Como rodar:** `npm run contract:axum:chat`, `npm run contract:sqlite:chat` e `npm run contract:rust-writes:chat`.
- **Resultado:** `cargo test --workspace` verde (336: 186 da API + 22 de contratos + 128 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS (equivalência 7 cenários; contrato 21 rotas; escrita 4 rotas confirmadas no SQLite, lease recusado com retry, Axum morto sem fallback, flag desligada) e, com a flag desligada, `contract:axum:sync` e `contract:axum:skills` PASS.
- **Rollback:** remover `chat` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 4 escritas e o Axum deixa de registrá-las. Nada precisa de reconciliação (mesmo schema, mesmas transações, lease liberado por operação). As leituras voltam ao Express com `CALMON_USE_AXUM=0`.
- **Pendências:** G10 e 72 h de monitoramento; IA/SSE/sandbox/binário, motor de runs e mutações de `tasks` exigem contrato próprio; a busca usa `LOWER()` do SQLite (ASCII) no fallback LIKE e `toLowerCase` no trecho, como o Node, com diferença Unicode documentada.

### 2026-12-15 — Lote P: domínio `security` (12 rotas: 5 leituras, 3 escritas sob flag, 4 adiadas)

- **Rotas** (`server/routes/securityRouter.ts`, montadas em `/api/v1`):
  | # | Rota | Auth | Estado / SQLite / cofre | Corpo/resposta | Situação |
  |---|---|---|---|---|---|
  | 1 | `GET /security/cyber-shield-status` | sessão | `networkIsolated`, `killSwitchActive`, `approvals` pendentes | `{status,network_isolated,kill_switch_active,pending_approvals,active_policies}` | **migrada** |
  | 2 | `POST /security/network-isolation` | sessão + admin | muta `networkIsolated`; grava `security_flags` | `{isolated}` | **migrada sob flag** |
  | 3 | `GET /security/policy-templates` | sessão | constante | array de 2 templates | **migrada** |
  | 4 | `POST /security/scan-cves/:projectId` | sessão | lê `package.json` do `process.cwd()` do Node | relatório | adiada (disco/cwd do Node) |
  | 5 | `POST /security/red-team/:projectId` | sessão | `vaultLocked`, `piiShieldEnabled`, `ideFiles.length` | relatório | **migrada** |
  | 6 | `POST /security/apply-policy` | sessão + admin/developer | muta `vaultLocked` (secret-guard); grava flags + auditoria | `{status,project_id,template_id,applied_at}` | **migrada sob flag** |
  | 7 | `GET /security/permissions-matrix` | sessão | `permissionsMatrix`, `vaultLocked` | `{rules,vault_locked}` | **migrada** |
  | 8 | `PUT /security/permissions-matrix/:agentRole` | sessão + admin | muta a regra; grava matriz + auditoria | regra | **migrada sob flag** |
  | 9 | `GET /security/sentinel` | sessão | flags + incidentes + constantes | payload da Sentinela | **migrada** |
  | 10 | `POST /security/sentinel/scan` | sessão | inspeção pura + pode gravar incidente + WS | `{scan,incident,vault_locked}` | adiada (muta estado do Node + WebSocket) |
  | 11 | `POST /security/sentinel/incidents/:id/playbook` | sessão | muta incidente/estado + auditoria + WS | `{incident,state}` | adiada (WebSocket + estado do Node) |
  | 12 | `POST /security/sentinel/vault` | sessão + admin + rate limit | PIN do cofre, lockout, muta estado | payload da Sentinela; 429 | adiada (cofre/PIN: contrato próprio) |
- **Fronteira declarada:** as 4 adiadas dependem de disco/cwd do processo Node (`package.json`), de mutação do estado em memória com WebSocket (scan/playbook) ou do cofre/PIN com lockout (`sentinel/vault`). O PIN é verificado em tempo constante no Express (`node:crypto`); reimplementá-lo exigiria um contrato de segurança próprio, então o domínio do cofre permanece no Node. O modelo de segurança (papéis, Vault Lock, lockout) não foi alterado.
- **src-rust:** `routes/security.rs` monta as 5 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e as 3 escritas só com `CALMON_RUST_WRITES=security`; `requireRole` é reproduzido com o corpo observável do Express (`{detail, code:"forbidden"}`). O estado vem do Node por headers internos: `X-Calmon-Network-Isolated`, `X-Calmon-Kill-Switch`, `X-Calmon-Pending-Approvals`, `X-Calmon-Vault-Locked`, `X-Calmon-Pii-Shield`, `X-Calmon-Ide-Files-Count`, `X-Calmon-Permissions-Matrix` (12.288 B), `X-Calmon-Quarantined-Agents` (4.096 B) e `X-Calmon-Sentinel-Incidents` (12.288 B). Ausente → 503; inválido/acima do teto → 400; o proxy omite (nunca trunca) e o Express atende. `calmon-storage/src/security.rs` (`SecurityRepository`) porta `persistSecurity` (snapshot completo das flags/matriz) e `recordAuditEntry`/`appendAuditLog` (id `aud_<ms base36>_<16 hex>`, ator vazio → `system`), além da validação de `mode`/`folder_scope` (64 unidades UTF-16)/capabilities.
- **server.ts:** `security` entra em `CALMON_RUST_WRITES`; no boot com a flag o Node semeia uma vez `permissions_matrix`, `sentinel_incidents` e `security_flags` ausentes. As 5 leituras são proxiadas só com `CALMON_USE_AXUM=1`; as 3 escritas só com a flag, sem fallback, recebendo `X-Calmon-Security-Flags`/`X-Calmon-Permissions-Matrix` do estado atual e recarregando flags, matriz e incidentes após 2xx.
- **Envelopes:** 401 `{detail, code}`; 403 de papel/CSRF/senha `{detail, code}`; 400/404 de handler `{detail, code}` (`api_error`/`not_found`); lease/SQLite `{detail, error, code}`.
- **Como rodar:** `npm run contract:axum:security`, `npm run contract:sqlite:security` e `npm run contract:rust-writes:security`.
- **Resultado:** `cargo test --workspace` verde (356: 201 da API + 22 de contratos + 133 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS (12 rotas no contrato; equivalência 2 cenários/13 operações; escrita 3 rotas confirmadas por leitura Express, lease recusado, Axum morto sem fallback, flag desligada) e, com a flag desligada, `contract:axum:skills` PASS.
- **Rollback:** remover `security` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 3 escritas e o Axum deixa de registrá-las. Nada precisa de reconciliação (mesmo schema, mesmas transações, lease liberado por operação). As leituras voltam ao Express com `CALMON_USE_AXUM=0`.
- **Pendências:** G10 e 72 h de monitoramento; cofre/PIN + lockout, scan/playbook da Sentinela (WS + estado do Node) e scan-cves (disco do Node) exigem contrato próprio; o corte UTF-16 de Rust descarta par substituto partido (o JS manteria o high surrogate isolado).



### 2026-12-15 — Lote Q: domínio `models` (26 rotas: 4 leituras migradas, 0 escritas, 22 adiadas)

- **Rotas** (`server/routes/modelsRouter.ts`, montadas em `/api/v1`; TODAS com `requireAuth`, `requireRole('admin')` em 3):
  | # | Rota | Estado / banco / rede | Situação |
  |---|---|---|---|
  | 1 | `GET /models` | payload do cofre + probe Ollama | adiada (cofre + rede) |
  | 2 | `GET /models/hardware` | estado do Node + worker Python `/hardware/scan` | adiada (worker Python) |
  | 3 | `POST /models/detect-provider` | função pura do prefixo da chave | **migrada** |
  | 4 | `PUT /models/hardware` | muta perfis de hardware do Node | adiada (estado do Node) |
  | 5 | `PUT /models/providers` | muta conectividade/config híbrida do Node | adiada (estado do Node) |
  | 6 | `POST /models/recommendations/apply` | muta `agentsList`/`agentVersions` + advisor | adiada (estado do Node) |
  | 7 | `POST /models/arena` | IA + cofre | adiada (IA + cofre) |
  | 8 | `GET /models/hybrid-config` | cofre (decifra) + cookie + estado | adiada (cofre/criptografia) |
  | 9 | `POST /models/hybrid-config` | cifra chave, grava cofre, sela cookie | adiada (cofre/criptografia) |
  | 10 | `POST /models/hybrid-config/test` | probes HTTP de provedores/Ollama | adiada (rede externa) |
  | 11 | `GET /models/huggingface/curated` | `huggingface_connected` + perfil ativo via headers | **migrada** |
  | 12 | `GET /models/huggingface/search` | rede Hugging Face | adiada (rede externa) |
  | 13 | `POST /models/huggingface/install` | SSE + download no Ollama | adiada (download/SSE) |
  | 14 | `GET /models/agent-recommendations` | advisor (probe Ollama no proxy) via header | **migrada** |
  | 15 | `GET /settings/provider-keys` | cofre + cookie selado + cota | adiada (cofre/criptografia) |
  | 16 | `PUT /settings/provider-keys/:provider` | cifra chave, grava cofre, sela cookie, probe | adiada (cofre/criptografia) |
  | 17 | `POST /settings/provider-keys/:provider/test` | probe HTTP + grava cofre | adiada (rede + cofre) |
  | 18 | `POST /settings/provider-keys/health` | probes HTTP + grava cofre | adiada (rede + cofre) |
  | 19 | `POST /settings/provider-keys/:provider/default` | grava cofre + sela cookie | adiada (cofre/criptografia) |
  | 20 | `DELETE /settings/provider-keys/:provider` | apaga cofre + sela cookie | adiada (cofre/criptografia) |
  | 21 | `GET /models/vault` | `SELECT` de METADADOS em `provider_vault_keys` | **migrada** |
  | 22 | `POST /models/vault` | cifra chave, grava cofre, sela cookie | adiada (cofre/criptografia) |
  | 23 | `DELETE /models/vault/:keyId` | apaga cofre + sela cookie | adiada (cofre/criptografia) |
  | 24 | `POST /models/vault/:keyId/default` | grava cofre + sela cookie | adiada (cofre/criptografia) |
  | 25 | `POST /models/vault/:keyId/test` | decifra chave + probe HTTP + grava cofre | adiada (cofre + rede) |
  | 26 | `POST /models/calmon-ia/provision` | cria modelo no Ollama (rede) | adiada (rede/download) |
- **Fronteira:** nada da criptografia do cofre (AES-256-GCM, derivação de chave, cookie selado) foi portado; as rotas que cifram/decifram/selam continuam no Express. `GET /models/vault` só lista metadados (a coluna `encrypted_api_key` nem é lida). `models` NÃO entra em `CALMON_RUST_WRITES`: nenhuma das mutações é migrável sem cofre, rede, IA ou estado do Node, então não há lease/epoch deste domínio neste lote.
- **src-rust:** `routes/models.rs` monta as 4 rotas com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha). `calmon-storage/src/models.rs` (`ModelsRepository`) porta `listProviderVaultKeys` (mesmo `WHERE`/`ORDER BY`, `last_*` vazio → `null`) e o mapa estático de nomes de provedores (busca pela chave exata, fallback para o id). O catálogo curado e `estimateVramGbFromModelName`/`evaluateVramFit` foram portados de `hardwareAdvisor.ts`/`hybridAiEngine.ts` (sem rede).
- **Estado via headers internos:** `X-Calmon-Hf-Connected` (`0|1`) e `X-Calmon-Hardware-Profile` (JSON do perfil ativo, teto 2 KB); `X-Calmon-Agent-Recommendations` (JSON compacto de `{agent_role, recommended_model, reason, execution_mode}`, teto 12 KB; o advisor roda no proxy porque faz probe do Ollama). Ausente → **503**; inválido/acima do teto → **400**; acima do teto o proxy OMITE (nunca trunca) e o Express atende.
- **Contratos:**
  - `npm run contract:axum:models` (`scripts/contract/axum-models.mjs`): 2 Express (proxy off/on, SQLite separados e semeados) + Axum. As 4 migradas: 200 × 3 backends (detect-provider em 9 chaves; curated com perfil determinístico via `PUT /models/hardware`; recommendations com o advisor real; vault com 2 credenciais semeadas), 401 × 3, 403 CSRF cookie-only, 400 de JSON inválido e 400/503 de headers. As 22 adiadas: 401 off/on idênticos e Axum 404/405. Nenhum aviso `[axum-proxy]`.
  - `npm run contract:sqlite:models` (`scripts/contract/sqlite-models-equivalence.mjs`): 3 cenários (admin/ana/ninguem) em cópias do banco comparando `listProviderVaultKeys` do Node × example Rust `models-equivalence` (READ-ONLY), sem normalização; sha256 prova que a cópia Rust não muda.
- **Resultado:** `cargo test --workspace` verde (377: 216 da API + 26 de contratos + 135 de storage), `npm.cmd run typecheck` verde, `contract:axum:models` PASS (26 rotas: 4 migradas, 22 adiadas) e `contract:sqlite:models` PASS (3 cenários).
- **Rollback:** `CALMON_USE_AXUM=0` (ou remover a variável) e reiniciar o Express; as 4 leituras voltam ao handler Express. Não há flag/lease nem dado a reconciliar (nenhuma escrita migrou).
- **Pendências:** as 22 adiadas exigem o contrato de segurança do cofre (cifra/cookie/PIN), probes de rede, SSE/download, IA, worker Python e dono do estado do Node; quando os metadados do cofre forem além da listagem, a rota volta junto do contrato do cofre. `models` só entra em `CALMON_RUST_WRITES` quando existir escrita migrável.

### 2026-12-16 — Reabertura parcial: criptografia do cofre (`models`)

- **Esquema descoberto** (`server/providers/providerEngine.ts:186-260`):
  - chave = `SHA-256("calmon-provider-vault-v1:" + segredo.trim())` com `KEYVAULT_MASTER_KEY` e depois `JWT_SECRET`; segredo com menos de 16 unidades UTF-16 cai num seed efêmero por processo no Node (dados ilegíveis após reiniciar);
  - AES-256-GCM, IV de 12 bytes, tag de 16 bytes, envelope `v1:<iv b64>:<tag b64>:<ciphertext b64>` em base64 padrão com padding;
  - cookie `calmon_provider_vault`: base64url sem padding do envelope selado; JSON `{ownerUserId, updatedAt, entries}`; ao abrir exige o dono esperado e `entries` com `typeof 'object'`; atributos `Path=/api/v1; HttpOnly; Max-Age=2592000; SameSite=Lax` (ou `None; Secure` em HTTPS);
  - escopo por dono em duas camadas: `owner_user_id` nas linhas de `provider_vault_keys` e `ownerUserId` dentro do cookie selado.
- **src-rust:** `calmon-storage/src/vault_crypto.rs` porta derivação, cifra/decifra, selagem/abertura do cookie, header `Set-Cookie` e `maskApiKey` (semântica UTF-16), com a decodificação base64 tolerante do `Buffer.from`; `calmon-storage/src/vault.rs` (`VaultRepository`) porta upsert/delete/leitura do `vaultRepo.ts` (transação `BEGIN IMMEDIATE`, preservação de chave, sanitização de modelos e auditoria); `calmon-api/src/routes/models.rs` migra **`POST /models/vault`** e **`DELETE /models/vault/:keyId`** sob `CALMON_RUST_WRITES=models` (lease/epoch do `DomainWriter`, `Set-Cookie` selado). `models` entra em `KNOWN_WRITE_DOMAINS`.
- **Diferenças declaradas:** sem segredo mestre válido o Rust responde 503 em vez do seed efêmero do Node; a decodificação base64 do Rust recusa IV ≠ 12 bytes/tag ≠ 16 bytes que o Node aceitaria em envelopes construídos à mão; o `POST /models/vault` exige `api_key` nos dois lados.
- **Contratos:**
  - `npm run contract:vault-crypto` (`scripts/contract/vault-crypto-parity.mjs`, via exemplo `vault-crypto-parity` do calmon-storage): derivação idêntica; Node sela → Rust dessela e Rust sela → Node dessela (ASCII, unicode, 100 KB, espaços, JSON); IV fixo com envelope byte a byte igual; tamper de tag/IV/ciphertext, chave errada e plaintext vazio recusados dos dois lados; cookie selado com dono certo/errado, `entries` inválido e cookie adulterado.
  - `npm run contract:rust-writes:models-vault` (`scripts/contract/rust-writes-models-vault.mjs`): Express (flag off) × Axum (`CALMON_RUST_WRITES=models`) sobre cópias do mesmo banco temporário — POST 201 com corpo, linha do cofre (chave decifrada), cookie e auditoria equivalentes; segundo POST; DELETE `{deleted:true}`; lease ocupado → 503 `writer_busy` sem escrita; flag off → 405; `quick_check` final.
- **Resultado:** `cargo test --workspace` verde (563: 359 da API + 26 de contratos + 178 de storage), `npm.cmd run typecheck` verde, `contract:vault-crypto` PASS, `contract:rust-writes:models-vault` PASS e `contract:axum:models` segue PASS.
- **Rollback:** remover `models` de `CALMON_RUST_WRITES` e reiniciar o Axum; as duas rotas deixam de existir no Axum (405) e o Express volta a ser o único dono. Nada a reconciliar: mesmo schema e as mesmas chaves cifradas.
- **Pendências:** a fiação do proxy dessas duas rotas em `server.ts` não foi feita (fora do escopo de arquivos desta tarefa); no modo frontdoor o Axum já as atende direto. `PUT /settings/provider-keys/:provider`, `:keyId/default`, `:keyId/test`, `hybrid-config` e o PIN da Sentinela seguem no Express (probes de rede, cotas, `serverState` e lockout).

### 2026-12-15 — Lote R: domínio `voice` (22 rotas: 7 leituras, 2 escritas sob flag, 13 adiadas)

- **Rotas** (`server/routes/voiceCompanionRouter.ts`, montadas em `/api/v1`; 21 com `requireAuth`, `POST /companion/heartbeat` com auth própria por sessão, código de pareamento ou token de dispositivo):
  | # | Rota | Estado Node / SQLite / IA / WS | Situação |
  |---|---|---|---|
  | 1 | `GET /voice/briefing` | perfil, aprovações, incidentes e workflows (headers) + saudação pura | **migrada** |
  | 2 | `POST /voice/converse` | IA híbrida + memória do Node | adiada (IA) |
  | 3 | `GET /voice/engines` | probes HTTP de Kokoro e do worker Python | adiada (worker Python/TTS) |
  | 4 | `GET /voice/local-models` | manifesto constante + `PIPER_BIN_PATH` | **migrada** |
  | 5 | `POST /voice/tts/sentences` | função pura `splitSpeechSentences` | **migrada** |
  | 6 | `POST /voice/tts` | síntese neural (provedores/cofre) | adiada (TTS) |
  | 7 | `POST /voice/transcribe` | STT + áudio base64 + rate limit | adiada (STT/áudio) |
  | 8 | `GET /push/config` | `pushBridgeConfig` + notificações (header) | **migrada** |
  | 9 | `PUT /push/config` | grava `push_bridge_config` + memória | **migrada sob flag** |
  | 10 | `POST /push/test` | memória + WebSocket `push_notification` | adiada (WS + estado) |
  | 11 | `GET /companion/state` | pareamento/dispositivos/comandos (header) | **migrada** |
  | 12 | `POST /companion/pair` | código efêmero na memória do Node | adiada (estado do Node) |
  | 13 | `POST /companion/heartbeat` | memória + WebSocket | adiada (WS + estado) |
  | 14 | `POST /companion/commands` | memória + auditoria + WebSocket | adiada (WS + estado) |
  | 15 | `POST /companion/commands/:id/decide` | memória + WebSocket; 404/403 | adiada (WS + estado) |
  | 16 | `GET /companion/script` | script gerado no Node (host + código) via header | **migrada** |
  | 17 | `GET /devices` | dispositivos + sessão de pareamento (header) | **migrada** |
  | 18 | `POST /devices/pair/init` | memória (sessão de pareamento); 400 | adiada (estado do Node) |
  | 19 | `POST /devices/pair/confirm` | memória + grava `paired_devices`; 201/400 | adiada (estado do Node) |
  | 20 | `DELETE /devices/:id` | grava `paired_devices` + memória | **migrada sob flag** |
  | 21 | `POST /android-app/preview` | ZIP em memória + HTML de preview; 400 | adiada (binário/estado) |
  | 22 | `POST /android-app/package.zip` | download ZIP binário | adiada (binário) |
- **Fronteira declarada:** as 13 adiadas dependem de IA/TTS/STT (`converse`, `tts`, `transcribe`), áudio binário, probes do worker Python (`engines`), WebSocket (`push/test`, `heartbeat`, `commands`, `decide`), estado efêmero insubstituível do Node (`companion/pair`, `devices/pair/*`) ou ZIP binário (`android-app/*`). Nenhuma síntese/transcrição de áudio foi reimplementada.
- **src-rust:** `routes/voice.rs` monta as 7 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e as 2 escritas só com `CALMON_RUST_WRITES=voice`. `calmon-storage/src/voice.rs` porta `validateSafeExternalUrl`, o merge de `PUT /push/config`, `maskSecret`/`getPushConfigPayload` e o `VoiceRepository` (`push_bridge_config` em `app_state_snapshots`, `revokePairedDevice` em `paired_devices`, ambos em `BEGIN IMMEDIATE`). `formatTextForNaturalSpeech`/`splitSpeechSentences` e `buildContextualGreeting` foram portados de `ttsEngine.ts`/`voiceCompanion.ts`.
- **Estado via headers internos:** o proxy serializa `X-Calmon-Assistant-Name`, `X-Calmon-User-Name`, `X-Calmon-Local-Hour`, contadores do briefing, `X-Calmon-Push-Config`, `X-Calmon-Companion-State`, `X-Calmon-Companion-Script` e `X-Calmon-Devices-State` (teto 12.288 B cada). Ausente → **503**; inválido/acima do teto → **400**; estado grande é OMITIDO (nunca truncado) e o Express atende. `GET /devices` só é proxiado com a sessão de pareamento válida: expirada, o Express renova e responde.
- **Escritas sob flag:** lease (≤5 s) → epoch → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera; lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500. `PUT /push/config` recebe a configuração atual e as notificações recentes por header; `DELETE /devices/:id` recebe a lista em memória. O proxy **não** tem fallback para o Express e recarrega a memória após 2xx (config do snapshot; dispositivos da própria resposta).
- **server.ts:** `voice` entra em `RUST_WRITE_DOMAINS`; as 7 leituras são proxiadas só com `CALMON_USE_AXUM=1`; as 2 escritas só com a flag. As 13 adiadas não são interceptadas.
- **Como rodar:** `npm run contract:axum:voice`, `npm run contract:sqlite:voice` e `npm run contract:rust-writes:voice`.
- **Resultado:** `cargo test --workspace` verde (399: 231 da API + 26 de contratos + 142 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS (22 rotas: 7 leituras + 2 escritas sob flag, 13 adiadas; equivalência 2 cenários/11 operações; escrita com lease recusado, Axum morto sem fallback e flag desligada) e, com a flag desligada, `contract:axum:models` e `contract:axum:skills` PASS.
- **Rollback:** remover `voice` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender `PUT /push/config` e `DELETE /devices/:id` e o Axum deixa de registrá-las. As leituras voltam ao Express com `CALMON_USE_AXUM=0`. Nada precisa de reconciliação (mesmo schema, mesmo snapshot, lease liberado por operação).
- **Pendências:** G10 e 72 h de monitoramento; IA/TTS/STT, áudio, probes do sidecar, WebSocket e ZIP binário exigem contrato próprio; o 400 de `PUT /push/config` é atômico no Axum (o Express muta parcialmente a memória antes de validar o webhook), divergência declarada.

### 2026-12-15 — Lote S: domínio `assistant` (46 rotas: 17 leituras, 10 escritas sob flag, 19 adiadas)

- **Rotas** (`server/routes/assistantRouter.ts` 39 + `assistantAutomationRoutes.ts` 7, montadas em `/api/v1`; `requireAuth` na maioria, `requireAuthOrCompanion` em 6, 2 públicas, admin em `metrics`):
  | # | Rota | Auth | Estado Node / banco / IA / SO | Situação |
  |---|---|---|---|---|
  | 1 | `GET /assistant/playbooks` | sessão | constante estática | **migrada** |
  | 2 | `GET /assistant/metrics` | sessão + admin | métricas em memória | adiada (estado do Node) |
  | 3 | `POST /assistant/command` | sessão/companion + rate limit | IA + ferramentas + memória | adiada (IA) |
  | 4 | `POST /assistant/command/stream` | idem + gate | SSE | adiada (SSE) |
  | 5 | `GET /assistant/sessions` | sessão | lê `assistant_sessions` | **migrada** |
  | 6 | `GET /assistant/sessions/:sessionId` | sessão | idem + mensagens | **migrada** |
  | 7 | `DELETE /assistant/sessions/:sessionId` | sessão | apaga as duas tabelas | **migrada sob flag** |
  | 8 | `POST /assistant/excel-dashboard` | sessão | rows JSON ou xlsx (exceljs) | adiada (binário xlsx) |
  | 9 | `GET /assistant/governance` | sessão | lê `assistant_governance_prefs` | **migrada** |
  | 10 | `PUT /assistant/governance` | sessão | grava prefs + auditoria | **migrada sob flag** |
  | 11 | `GET /assistant/brain/memories` | sessão | lê `offline_semantic_cache` | **migrada** |
  | 12 | `DELETE /assistant/brain/memories` | sessão | apaga cache + auditoria | **migrada sob flag** |
  | 13 | `GET /assistant/brain/audit` | sessão | lê `assistant_privacy_audit` | **migrada** |
  | 14 | `GET /assistant/brain/backup` | sessão | lê cache + SHA-256 | **migrada** |
  | 15 | `POST /assistant/brain/restore` | sessão | valida SHA-256 e grava cache | **migrada sob flag** |
  | 16 | `GET /assistant/offline/queue` | sessão | lê `offline_sync_queue` | **migrada** |
  | 17 | `POST /assistant/offline/queue` | sessão | grava `offline_sync_queue` | **migrada sob flag** |
  | 18 | `POST /assistant/offline/sync` | sessão | atualiza `offline_sync_queue` | **migrada sob flag** |
  | 19 | `GET /assistant/meta/support` | sessão | função pura | **migrada** |
  | 20 | `POST /assistant/connectors/home-assistant` | sessão | rede externa | adiada (rede) |
  | 21 | `POST /assistant/connectors/youtube-search` | sessão | rede externa | adiada (rede) |
  | 22 | `POST /assistant/system/app-check` | sessão | allowlist estática | **migrada** |
  | 23 | `POST /assistant/system/volume-clamp` | sessão | função pura | **migrada** |
  | 24 | `POST /assistant/system/winget-validate` | sessão | lock em memória | adiada (estado do Node) |
  | 25 | `GET /assistant/system/lock-command` | sessão | constante | **migrada** |
  | 26 | `GET /assistant/system/diagnostics` | sessão/companion | executa diagnóstico no SO | adiada (SO) |
  | 27 | `GET /assistant/system/winget-search` | sessão | executa winget | adiada (SO) |
  | 28 | `GET /assistant/briefing/live` | sessão | Google APIs | adiada (rede) |
  | 29 | `POST /assistant/security/pin` | sessão | DPAPI + cofre PIN | adiada (SO + cofre) |
  | 30 | `POST /assistant/security/pin/verify` | sessão | cofre PIN | adiada (cofre/PIN) |
  | 31 | `GET /assistant/notifications` | sessão | lê `assistant_intent_notifications` | **migrada** |
  | 32 | `POST /assistant/notifications/ack` | sessão | grava a mesma tabela | **migrada sob flag** |
  | 33 | `POST /assistant/notifications/ack-all` | sessão | grava a mesma tabela | **migrada sob flag** |
  | 34 | `POST /assistant/mobile/pair/ticket` | sessão | bilhete efêmero | adiada (estado do Node) |
  | 35 | `POST /assistant/mobile/pair/exchange` | pública + rate limit | pareamento em memória | adiada (estado do Node) |
  | 36 | `GET /assistant/mobile/devices` | sessão | store de pareamento | adiada (estado do Node) |
  | 37 | `POST /assistant/mobile/devices/revoke` | sessão | muta o store | adiada (estado do Node) |
  | 38 | `POST /assistant/mobile/upload-to-folder` | sessão/companion | grava notebooks + auth companion | adiada (cross-domain + companion) |
  | 39 | `POST /assistant/mobile/action-card` | sessão | função pura | **migrada** |
  | 40 | `POST /assistant/automations/webhook/:id` | HMAC público | executor com efeitos externos | adiada (executor) |
  | 41 | `GET /assistant/automations` | sessão | lê `assistant_automations` | **migrada** |
  | 42 | `GET /assistant/automations/runs` | sessão | lê `assistant_automation_runs` | **migrada** |
  | 43 | `POST /assistant/automations/:id/run` | sessão | executor | adiada (executor) |
  | 44 | `GET /assistant/automations/outbox` | sessão | lê `assistant_automation_outbox` | **migrada** |
  | 45 | `POST /assistant/automations/outbox/:id/ack` | sessão | grava o outbox | **migrada sob flag** |
  | 46 | `POST /assistant/automations/decide` | sessão/companion | grava `assistant_automations` | **migrada sob flag** |
- **Fronteira declarada:** as 19 adiadas dependem de IA/SSE (`command`, `command/stream`), xlsx binário (`excel-dashboard`), rede externa (`connectors/*`, `briefing/live`), execução no SO (`system/*`), cofre/PIN (`security/pin*`), estado efêmero do Node (`metrics`, `winget-validate`, `mobile/pair*`, `mobile/devices*`), auth de companion + escrita do domínio notebooks (`upload-to-folder`) ou do executor de automações com efeitos externos (`automations/webhook`, `automations/:id/run`). Nenhuma IA/streaming/áudio foi reimplementada.
- **src-rust:** `routes/assistant.rs` monta as 17 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e as 10 escritas só com `CALMON_RUST_WRITES` contendo `assistant`. `calmon-storage/src/assistant.rs` (`AssistantRepository`) porta as consultas e mutações de `assistantSessions.ts`, `offlineBrainEngine.ts`, do notifier de intents e do outbox de automações, em `BEGIN IMMEDIATE`. As funções puras `describeMetaAccountSupport`, `resolveAllowedAppLaunch`, `clampSystemVolume`, `buildLockWorkstationCommand` e `buildActionableMobileNotification` foram portadas literalmente.
- **Sem header de estado:** todas as 17 leituras migradas leem SQLite ou constantes; nenhuma depende de memória do Node. O proxy repassa credencial, CSRF/Origin/host, query string e corpo.
- **Escritas sob flag:** lease (≤5 s) → epoch → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera; lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500. O proxy não tem fallback para o Express; todo o estado é SQLite, então não há memória a recarregar após 2xx.
- **server.ts:** `assistant` entra em `RUST_WRITE_DOMAINS`; as 17 leituras são proxiadas só com `CALMON_USE_AXUM=1`; as 10 escritas só com a flag; as 19 adiadas não são interceptadas.
- **Como rodar:** `npm run contract:axum:assistant`, `npm run contract:sqlite:assistant` e `npm run contract:rust-writes:assistant`.
- **Resultado:** `cargo test --workspace` verde (410: 237 da API + 26 de contratos + 147 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS (46 rotas: 17 migradas no contrato de leitura, 10 escritas provadas com lease recusado, Axum morto sem fallback e flag desligada; equivalência 40 operações) e, com a flag desligada, `contract:axum:voice` PASS.
- **Rollback:** remover `assistant` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 10 escritas e o Axum deixa de registrá-las. As leituras voltam ao Express com `CALMON_USE_AXUM=0`. Nada precisa de reconciliação (mesmo schema, mesmas transações, lease liberado por operação).
- **Pendências:** G10 e 72 h de monitoramento; IA/SSE, xlsx, rede, SO, cofre/PIN, companion e executor exigem contrato próprio quando migrarem; o 422 valida a mesma forma `{error:{code,fields}}`, mas as mensagens do zod são reproduzidas por aproximação (o contrato compara code + chaves, declarado).

### 2026-12-16 � Lote T: dom�nio `brain` (51 rotas: 2 leituras, 6 escritas sob flag, 43 adiadas)

- **Rotas** (`server/brain/brainRouter.ts`, montadas em `/api/v1/brain`; 49 com `requireAuth`, 2 p�blicas; `requireRole('admin')` em 5). A tabela completa das 51 est� no cabe�alho de `routes/brain.rs`:
  | # | Rota | Situa��o |
  |---|---|---|
  | 1 | `GET /health` | adiada (estado do processo: perfil ativo, sa�de, uptime, Gemini) |
  | 2 | `GET /info` | adiada (store + adaptadores de infraestrutura) |
  | 3 | `PATCH /identity` | **migrada sob flag** |
  | 4 | `GET /schema` | adiada (PRAGMA/estat�sticas do store) |
  | 5 | `GET /profiles` | **migrada** |
  | 6 | `POST /profiles` | **migrada sob flag** |
  | 7 | `POST /profiles/:id/activate` | adiada (muta perfil ativo + callback no Node) |
  | 8 | `POST /profiles/:id/ping` | adiada (probe HTTP externo) |
  | 9 | `DELETE /profiles/:id` | **migrada sob flag** |
  | 10�22 | `GET /workspaces`, `POST /workspaces`, `POST /workspaces/:slug/activate`, `GET/PUT /memory/markdown[...]`, `GET/POST/DELETE /memory/entries[...]`, `POST /memory/search`, `GET /python/status`, `POST /python/reindex`, `POST /python/extract-facts`, `GET /lanes` | adiadas (workspace ativo, worker Python, fila serial, estado da fila) |
  | 23 | `GET /mcp/servers` | **migrada** |
  | 24 | `POST /mcp/servers` | **migrada sob flag** |
  | 25 | `PATCH /mcp/servers/:id/approval` | **migrada sob flag** |
  | 26�27 | `POST /mcp/servers/:id/discover`, `POST /mcp/servers/:id/invoke` | adiadas (runtime MCP stdio/HTTP + worker Python) |
  | 28 | `DELETE /mcp/servers/:id` | **migrada sob flag** |
  | 29�34 | `POST /export`, `POST /import`, `GET /backups`, `POST /backup`, `POST /bundle/preview`, `POST /bundle.zip` | adiadas (estado do Node, disco, ZIP/bin�rio) |
  | 35�36 | `GET /infra/diagnostics`, `POST /infra/postgres/migrate` | adiadas (infra do Node/PostgreSQL) |
  | 37�38 | `GET /sandbox/sessions`, `POST /sandbox/exec` | adiadas (sandbox/SO) |
  | 39 | `GET /mcp/runtime` | adiada (supervisor MCP) |
  | 40�46 | `GET /scheduler/status`, `POST /scheduler/tick`, `POST /scheduler/toggle`, `GET/POST /scheduler/jobs`, `POST /scheduler/jobs/:id/run`, `DELETE /scheduler/jobs/:id` | adiadas (daemon em mem�ria, executor IA/MCP) |
  | 47�50 | `GET/POST /channels/bindings[...]`, `POST /channels/bindings/:id/test-reply`, `DELETE /channels/bindings/:id` | adiadas (gateway em mem�ria + envio externo) |
  | 51 | `POST /channels/webhook/:provider` | adiada (agente executor IA + estado do Node) |

- **Fronteira declarada:** as 43 adiadas dependem de worker Python/fila serial, runtime MCP stdio/HTTP, daemon do agendador e gateway de canais (estado em mem�ria e envio externo), sandbox do SO, ZIP/bin�rio, `calmon-pack` ou estado insubstitu�vel do Node (workspace/perfil ativos, infraestrutura). Nada de IA/MCP/cofre foi reimplementado; o Axum assume s� as bordas SQLite.
- **src-rust:** `routes/brain.rs` monta as 8 rotas com a cadeia do `requireAuth` (sess�o ? CSRF/Origin ? senha) e as 6 escritas s� com `CALMON_RUST_WRITES` contendo `brain`; as 3 MCP de escrita checam `admin` no handler (403 `{detail, code:"forbidden"}` literal do wrapper). `calmon-storage/src/brain.rs` (`BrainRepository`) porta `listBrainProfiles`/`rowToConnectionProfile`, `listMcpServers`/`rowToMcpServer`/`listMcpToolLogs`, `updateIdentity`, `addBrainProfile`, `deleteBrainProfile`, `addMcpServer`, `toggleMcpServerApproval`, `deleteMcpServer`, `appendAuditLog` e `validateBrainProfileUrl` (hosts privados/metadata, HTTP s� em LAN, normaliza��o de host/caminho).
- **Escopo por dono:** `brain_identity`, `brain_profiles` e `mcp_servers` s�o configura��o global do C�rebro (single-user, ADR-015); a sess�o continua obrigat�ria e as escritas MCP exigem admin. As tabelas com `owner_user_id`/`user_id` do dom�nio (agendador, canais, sandbox) ficam no Node, sem mudan�a de escopo.
- **Envelopes:** os erros de handler do C�rebro saem `{error}` e o wrapper da API acrescenta `code` (`api_error`/`not_found`), reproduzido como `{error, code}`; 401 `{detail, code}`; 403 `{detail, code}`; lease/SQLite `{detail, error, code}`.
- **Escritas sob flag:** lease (=5 s) ? epoch ? conex�o grav�vel ? `BEGIN IMMEDIATE` ? opera��o ? fecha ? libera; lease ocupado ? **503 `writer_busy`**, epoch antigo ? **409 `stale_epoch`**, falha do coordenador ? **503 `writer_lease_error`**. Sem fallback no proxy; como todo o estado � SQLite, n�o h� mem�ria do Node a recarregar ap�s 2xx.
- **server.ts:** `brain` entra em `RUST_WRITE_DOMAINS`; as 2 leituras s�o proxiadas s� com `CALMON_USE_AXUM=1`; as 6 escritas s� com a flag, sem fallback; as 43 adiadas n�o s�o interceptadas.
- **Como rodar:** `npm run contract:axum:brain`, `npm run contract:sqlite:brain` e `npm run contract:rust-writes:brain`.
- **Resultado:** `cargo test --workspace` verde (421: 243 da API + 26 de contratos + 152 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS (51 rotas no contrato; equival�ncia 3 cen�rios/31 opera��es; escrita com 6 rotas confirmadas no SQLite, lease recusado, Axum morto sem fallback e flag desligada) e `contract:axum:assistant` PASS como regress�o com a flag desligada.
- **Rollback:** remover `brain` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 6 escritas e o Axum deixa de registr�-las; as leituras voltam ao Express com `CALMON_USE_AXUM=0`. Nada precisa de reconcilia��o (mesmo schema, mesmas tabelas, lease liberado por opera��o).
- **Pend�ncias:** G10 e 72 h de monitoramento; as 43 adiadas exigem contratos pr�prios (worker Python, runtime MCP, daemon/canais, sandbox, ZIP/bin�rio). Diverg�ncias declaradas: falha de SQLite numa escrita do C�rebro vira 400 gen�rico no Axum (o Express tamb�m responde 400, com a mensagem crua do SQLite); as escritas Rust s�o transacionais (o Express n�o �) e `trim`/parsing de URL seguem as diferen�as entre JS e Rust (documentadas no m�dulo).


### 2026-12-16 — Lote U: domínio `integrations` (15 rotas: 2 leituras, 4 escritas sob flag, 9 adiadas)

- **Rotas** (`server/routes/integrationsRouter.ts`, montadas em `/api/v1`; 13 com `requireAuth`, 2 callbacks OAuth públicos com `state`):
  | # | Rota | Auth | Estado Node / SQLite / rede | Corpo/resposta | Situação |
  |---|---|---|---|---|---|
  | 1 | `GET /integrations` | sessão | `integrationConnectors`, `providerConnectivity`, `contextSets` | `{connectors,context_sets}` | **migrada** (estado via header) |
  | 2 | `PUT /integrations/:id` | sessão | muta conector + `integrationSecrets` (memória); grava `integration_connectors`+`context_sets` | conector; 404 | **migrada sob flag** |
  | 3 | `POST /integrations/github/inspect` | sessão | rede GitHub; muta conector; persiste | inspeção; 400 | adiada (rede externa) |
  | 4 | `POST /integrations/github/import-skill` | sessão | rede GitHub; muta skills/contextSets; persiste | `{skill,context_set,inspection}`; 201/400 | adiada (rede + multi-namespace) |
  | 5 | `POST /integrations/figma/sync` | sessão | rede Figma + SSRF guard; muta conector/contextSets | `{pack,context_set,connector}`; 201/400 | adiada (rede externa) |
  | 6 | `POST /integrations/context-sets` | sessão | grava `context_sets` (+ conectores) | context set; 201/400 | **migrada sob flag** |
  | 7 | `PUT /integrations/context-sets/:id/agents` | sessão | muta context set; persiste | context set; 404 | **migrada sob flag** |
  | 8 | `DELETE /integrations/context-sets/:id` | sessão | remove context set; persiste | `{deleted:true}` | **migrada sob flag** |
  | 9 | `GET /github/history` | sessão | `githubInspectionStore` (Map em memória) + constante | `{examples,items}` | **migrada** (estado via header) |
  | 10 | `POST /github/inspect` | sessão | rede GitHub (+ IA opcional); muta o Map | inspeção; 400 | adiada (rede/IA) |
  | 11 | `POST /github/incorporate` | sessão | muta agents/skills/knowledge e persiste 4 namespaces | `{mode,inspection,created,message}`; 201/400/404 | adiada (estado insubstituível do Node) |
  | 12 | `GET /integrations/oauth/github/start` | sessão | mapa OAuth em memória + redirect externo | 302; 501 | adiada (OAuth) |
  | 13 | `GET /integrations/oauth/github/callback` | pública (`state`) | troca code por token na rede; grava conector | redirect; 400/500/501 | adiada (OAuth/rede) |
  | 14 | `GET /integrations/oauth/google/start` | sessão | mapa OAuth em memória + redirect externo | 302; 501 | adiada (OAuth) |
  | 15 | `GET /integrations/oauth/google/callback` | pública (`state`) | troca code por token na rede; grava conector | redirect; 400/500/501 | adiada (OAuth/rede) |
- **Fronteira declarada:** as 9 adiadas dependem de rede externa (GitHub/Figma/Google), de IA opcional (`/github/inspect`), do mapa OAuth em memória do processo (state de uso único) ou de mutações multi-namespace do estado do Node (`/github/incorporate` mexe em agentes, skills e conhecimento). Nenhuma foi reimplementada; o guard de SSRF (`validateSafeExternalUrl`) e a validação de `state` continuam no Express.
- **src-rust:** `routes/integrations.rs` monta as 2 leituras com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e as 4 escritas só com `CALMON_RUST_WRITES` contendo `integrations`. O estado das leituras vem do Node por headers internos: `X-Calmon-Integration-Connectors` (8.192 B), `X-Calmon-Hf-Connected` (`0|1`), `X-Calmon-Context-Sets` (12.288 B) e `X-Calmon-Github-Inspections` (12.288 B). Ausente → **503**; inválido/acima do teto → **400**; acima do teto o proxy OMITE (nunca trunca) e o Express atende.
- **calmon-storage:** `integrations.rs` (`IntegrationsRepository`) porta as 4 mutações de `persistIntegrations` sobre `app_state_snapshots` (`integration_connectors`/`context_sets`), incluindo `maskSecret` (reuso de `voice::mask_secret`), `Math.max(40, Math.round(content.length/4))` em unidades UTF-16, `String(value)` do JS para `allowed_agents` e os defaults do Context Set.
- **Escritas sob flag:** lease → epoch → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera; lease ocupado → **503 `writer_busy`**, epoch antigo → **409 `stale_epoch`**, falha do coordenador → **503 `writer_lease_error`**, SQLite → 500; namespaces ausentes → **503**. `DomainWriter::with_lease_domain` preserva o erro de domínio (400/503) em vez de esmagá-lo em 500.
- **server.ts:** `integrations` entra em `RUST_WRITE_DOMAINS`; no boot com a flag o Node semeia uma vez os namespaces ausentes. As 2 leituras são proxiadas só com `CALMON_USE_AXUM=1`; as 4 escritas só com a flag, sem fallback, e após 2xx recarregam `integrationConnectors`/`contextSets` do snapshot (conectores só se não vazios, como a hidratação). O proxy espelha ainda o que vive só na memória do Express: `providerConnectivity.huggingface_connected` e o token puro em `integrationSecrets` (o snapshot guarda só o `masked_token`). As 9 adiadas não são interceptadas.
- **Envelopes:** 400/404 de handler saem `{detail, code}` (`api_error`/`not_found`); 401 `{detail, code}`; 403 CSRF `{detail, code:"forbidden"}`; lease/SQLite/estado ausente `{detail, error, code}`.
- **Como rodar:** `npm run contract:axum:integrations`, `npm run contract:sqlite:integrations` e `npm run contract:rust-writes:integrations`.
- **Resultado:** `cargo test --workspace` verde (435: 250 da API + 26 de contratos + 159 de storage), `npm.cmd run typecheck` verde, os 3 contratos novos PASS (15 rotas no contrato: 6 migradas com 401/403/sucesso/400/404 idênticos off/on/Axum, 9 adiadas com Axum 404 e OAuth 400 off/on; equivalência 2 cenários/15 operações em cópias do banco; escrita com 4 rotas confirmadas por leitura Express, lease recusado, Axum morto sem fallback e flag desligada) e, com a flag desligada, `contract:axum:skills` e `contract:rust-writes:skills` PASS.
- **Rollback:** remover `integrations` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar Express e Axum; o Express volta a atender as 4 escritas e o Axum deixa de registrá-las. As leituras voltam ao Express com `CALMON_USE_AXUM=0`. Nada precisa de reconciliação (mesmos namespaces, mesmas transações, lease liberado por operação).
- **Pendências:** G10 e 72 h de monitoramento; as 9 adiadas exigem contrato próprio de OAuth/rede externa, IA ou dono do estado multi-namespace no Axum; `GET /github/history` com inspeções reais acima de 12 KB cai no Express (estado omitido, nunca truncado).

### 2026-12-16 — Lote V: domínio `control-plane` (41 rotas: 8 leituras migradas, 0 escritas, 33 adiadas)

- **Rotas** (`server/control-plane/controlPlaneRouter.ts`, montadas em `/api/v1`, TODAS com `requireAuth`). A tabela completa das 41 está no cabeçalho de `routes/control_plane.rs`:
  | # | Rota | Estado / motor | Situação |
  |---|---|---|---|
  | 1 | `GET /control-plane/health` | `killSwitchActive` + contagens estáticas | **migrada** (header) |
  | 2 | `GET /control-plane/capabilities` | manifesto estático + filtros | **migrada** |
  | 3 | `GET /control-plane/commands` | registro estático | **migrada** |
  | 4 | `GET /control-plane/commands/help` | registro estático | **migrada** |
  | 5 | `POST /control-plane/commands/resolve` | motor `matchCommands` | adiada (motor de comandos) |
  | 6–7 | `POST /control-plane/commands/execute`, `POST /control-plane/invoke` | executor de capabilities + aprovações | adiadas (executor) |
  | 8 | `GET /control-plane/undo` | ledger em memória | **migrada** (header) |
  | 9–10 | `POST /control-plane/undo/latest`, `POST /control-plane/undo/:id` | executa undo + auditoria | adiadas (efeito real) |
  | 11 | `GET /control-plane/approvals` | `serverState.approvals` | **migrada** (header) |
  | 12 | `POST /control-plane/approvals/:id/decide` | aprova e executa | adiada (executor/aprovações) |
  | 13–19 | `POST /live/session`, `GET /live/sessions`, `GET/DELETE /live/session/:id`, `interrupt`, `mute`, `mode` | live sessions | adiadas (live transport) |
  | 20–21 | `POST /context/snapshot`, `GET /context` | snapshots em memória por usuário | adiadas (muta estado; estado por usuário) |
  | 22 | `POST /context/redact` | `redactPii` puro | **migrada** |
  | 23–29 | `GET /proactivity`, `suggest`, `snooze`, `configure`, `GET/POST /proactivity/queue`, `tick` | preferências (semeia/muta) + relógio | adiadas (muta estado) |
  | 30–32 | `GET /memory/summaries`, `GET /memory/summaries/:sessionId`, `POST /memory/summarize` | store de resumos (SQLite + memória) | adiadas (estado/limite) |
  | 33–37 | `GET /metrics/summary`, `trace`, `loops`, `export`, `cost` | métricas em memória + SQLite + telemetria | adiadas (estado do Node; export com dois donos) |
  | 38–39 | `GET/POST /autonomy` | overrides em memória + métricas | adiadas (estado do Node) |
  | 40 | `GET /control-plane/mcp` | estático | **migrada** |
  | 41 | `POST /control-plane/mcp` | executor MCP | adiada (executor) |
- **Fronteira declarada:** as 33 adiadas dependem do executor de capabilities/MCP (com aprovações, auditoria e WS), de live transport, de estado volátil do processo mutado pelos próprios handlers (proatividade, summaries, métricas, autonomia, contexto por usuário, ledger de undo) ou do motor de comandos. O modelo de aprovações/capabilities não foi reimplementado: nenhuma capacidade executa no Axum.
- **Escritas:** nenhuma migrada. As mutações do domínio vivem na memória do processo Node ou no executor; um escritor Axum sem dono desse estado criaria uma segunda fonte da verdade, e não há escrita persistida que o lease proteja. `control-plane` NÃO entra em `CALMON_RUST_WRITES`; a flag `control-plane` é ignorada com log (nada a leasear), então não há lease/epoch deste domínio e o Node continua atendendo as 33 rotas.
- **src-rust:** `routes/control_plane.rs` monta as 8 rotas com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha). `calmon-contracts`/manifesto: `control_plane_manifest.json` é gerado das fontes do Node (`capabilityManifest()`, `listCommands()`, `commandHelp()`) por `npm run gen:control-plane-manifest` e validado byte a byte pelo contrato. O filtro de capabilities reproduz `listCapabilities(namespace)` (namespace exato OU prefixo `id`) + `risk` + `tag`. `redactPii` foi portado com o crate `regex` (`(?-u)` para a semântica ASCII de `\b`/`\d` do JS) e o 422 do `parseBody` reproduz as mensagens do zod v4.
- **Estado via headers internos:** `X-Calmon-Kill-Switch` (`0|1`), `X-Calmon-Undo-Ledger` (12.288 B) e `X-Calmon-Approvals` (32.768 B). Ausente → **503**; inválido/acima do teto → **400**; o proxy OMITE (nunca trunca) e o Express atende.
- **Envelopes:** 401 `{detail, code}`; 403 CSRF/senha `{detail, code}`; 422 `{error:{code:"validation_error", fields}}`; estado ausente/inválido `{detail, error, code}`.
- **Normalizações declaradas:** `?limit` não decimal (`0x10`) cai em 20 no Axum (o `Number()` do JS aceita hex); query repetida responde 400 no Axum (o Express vê array e ignora o filtro); `namespaces` ordena por code point (idêntico para os ASCII atuais); JSON malformado no redact é normalizado (não exercitado).
- **Como rodar:** `npm run gen:control-plane-manifest` e `npm run contract:axum:control-plane`.
- **Resultado:** `cargo test --workspace` verde (450: 265 da API + 26 de contratos + 159 de storage), `npm.cmd run typecheck` verde e `contract:axum:control-plane` PASS (41 rotas: 8 migradas com 200/401/403/422/400/503 idênticos off/on/Axum; 33 adiadas com 401 off/on e Axum 404, 405 no POST /mcp; flag `control-plane` inerte com log de domínio desconhecido e sem `writer.lock`/epoch; sem aviso `[axum-proxy]`). Regressão com a flag desligada: `contract:axum:skills` e `contract:rust-writes:skills` PASS.
- **Rollback:** `CALMON_USE_AXUM=0` (ou remover a variável) e reiniciar o Express; as 8 leituras voltam ao handler Express. Não há flag/lease nem dado a reconciliar (nenhuma escrita migrou).
- **Pendências:** G10 e 72 h de monitoramento; o executor de capabilities/MCP, as aprovações, o live transport e as mutações de estado exigem contrato próprio (dono do estado no Axum ou Fase 5) antes de sair do Express.

### 2026-12-16 — Lote W: domínio `auth` (24 rotas declaradas: 6 leituras migradas, 0 escritas, 18 adiadas)

- **Rotas** (`server/routes/authRouter.ts`, montadas em `/api/v1`; o briefing fala em 23, a contagem real é 24 e a documentação de domínios também registra 24):
  | # | Rota | Auth / rate limit | Estado / banco | Situação |
  |---|---|---|---|---|
  | 1 | `GET /auth/mode` | pública | `CALMON_DEPLOYMENT_MODE` + origem loopback | **migrada** |
  | 2 | `GET /auth/me` | lê a sessão (sem `requireAuth`) | `auth_sessions`/`auth_users` + `permissionsForRole` | **migrada** |
  | 3 | `POST /auth/password-login` | rate limit login | scrypt `verifyPassword` + emite sessão | adiada (credencial) |
  | 4 | `POST /auth/login` | rate limit login | token de admin + emite sessão | adiada (credencial/token) |
  | 5 | `POST /auth/bootstrap/exchange` | rate limit bootstrap | token inicial de uso único + emite sessão | adiada (credencial/token) |
  | 6 | `POST /auth/local` | rate limit + loopback | emite sessão; `localSecurity` | adiada (emite sessão) |
  | 7 | `GET /auth/profiles` | pública | `users`/`userProfiles` (memória) | **migrada** |
  | 8 | `POST /auth/register-personal` | rate limit registro | cria conta (scrypt) + persiste | adiada (credencial) |
  | 9 | `POST /auth/firebase-session` | pública | 501 estático (verificação Firebase) | adiada (fronteira Firebase) |
  | 10 | `POST /auth/logout` | lê a sessão | apaga sessão + `Set-Cookie` | adiada (muta sessão) |
  | 11 | `POST /auth/change-password` | `requireAuth` | scrypt + invalida sessões | adiada (credencial) |
  | 12 | `GET /auth/users` | `requireAuth` + admin | `users` (memória) | **migrada** |
  | 13 | `POST /auth/users` | `requireAuth` + admin | cria conta (scrypt) + persiste | adiada (credencial) |
  | 14 | `PUT /auth/users/:username/password` | `requireAuth` + admin | scrypt + invalida sessões | adiada (credencial) |
  | 15 | `PATCH /auth/users/:username/status` | `requireAuth` + admin | `auth_users.is_active` + persiste | adiada (escrita) |
  | 16 | `POST /mobile/pair` | `requireAuth` | gera token de dispositivo | adiada (geração de token) |
  | 17 | `GET /auth/local-security` | pública + loopback | `serverState.localSecurity` (hash/PIN) | adiada (cofre local) |
  | 18 | `GET /auth/local-security/challenge` | pública + loopback | muta `challenge` + random | adiada (cofre local) |
  | 19 | `POST /auth/local-security/setup` | `requireAuth` + admin | hash de PIN/chave WebAuthn | adiada (credencial) |
  | 20 | `POST /auth/local-security/unlock` | rate limit + loopback | `verifyPassword`/challenge + emite sessão | adiada (credencial) |
  | 21 | `GET /user/profile` | `requireAuth` | `userProfiles` (memória) | **migrada** |
  | 22 | `POST /user/profile` | `requireAuth` | muta perfil + `persistAllUsersAndProfiles` | adiada (escrita) |
  | 23 | `GET /learning/progress` | `requireAuth` | `learningProgress` (memória) | **migrada** |
  | 24 | `POST /learning/progress` | `requireAuth` | muta progresso + `persistAllUsersAndProfiles` | adiada (escrita) |
- **Fronteira declarada:** nada de credencial foi reimplementado. Hashing de senha (scrypt), geração de token, criptografia/cofre local (PIN/WebAuthn) e verificação Firebase continuam exclusivamente no Express. Todas as escritas do router terminam em `persistAllUsersAndProfiles`, que reescreve `auth_users` inteiro (inclusive `salt`/`password_hash`) a partir da memória do Node; sem um contrato de credenciais nenhuma escrita migra nesta fatia e `auth` **não** entra em `CALMON_RUST_WRITES` (a flag é ignorada com log de domínio desconhecido; nenhum lease/epoch do domínio existe). `PATCH /auth/users/:username/status` é a única candidata não-criptográfica, mas o mesmo persist reescreve credenciais e a memória viva de `users`/`userProfiles`/`learningProgress` do Node precisaria de recarga própria após 2xx.
- **src-rust:** `routes/auth.rs` monta as 6 leituras. `/auth/mode` e `/auth/profiles` são públicas; `/auth/users`, `/user/profile` e `/learning/progress` usam a cadeia completa do `requireAuth` (sessão → CSRF/Origin → senha); `/auth/me` fica fora da cadeia porque o Express não aplica `requireAuth` nele e responde 401 com mensagens próprias ("Não autenticado."/"Conta inativa."). `auth.rs` ganhou `lookup_session` compartilhado (`LEFT JOIN auth_users`, `s.kind`, papel da sessão × papel do usuário) usado pelo `require_session` e por `/auth/me`. `permissionsForRole` foi portada literalmente.
- **Estado via headers internos:** `X-Calmon-Loopback` (`0|1`) e `X-Calmon-Deployment-Mode` (`local|server`) em `/auth/mode` (sem eles, o Axum decide pela própria conexão/env); `X-Calmon-Auth-Users` (8.192 B) e `X-Calmon-Auth-Profiles` (8.192 B) em `/auth/profiles`; `X-Calmon-Auth-Users` em `/auth/users`; `X-Calmon-User-Profile` (8.192 B) em `/user/profile`; `X-Calmon-Learning-Progress` (4.096 B) em `/learning/progress` (JSON `null` = sem entrada na Map). Ausente → **503**; inválido/acima do teto → **400**; o proxy OMITE (nunca trunca) e o Express atende.
- **Envelopes:** 401 `{detail, code}`; 403 de papel `{detail, code:"forbidden"}` (corpo literal do wrapper: "Apenas administradores podem gerir contas."); 400/404 de handler `{detail, code}`; header interno `{detail, error, code}`.
- **Normalizações declaradas:** `/auth/me` compara `created_at`/`must_change_password` do SQLite com a memória do Node (a memória é a fonte; o persist é síncrono nas escritas existentes); `display_name` de `/auth/me` vem de `auth_users`; `kind` é `human` nas sessões atuais. O 401 de conta inativa nas rotas com `requireAuth` mantém o detalhe genérico do middleware compartilhado (o Express responde "Conta inativa ou sessão revogada.") — divergência de texto herdada, coberta só por código/status. O `/auth/me` proxiado não executa o efeito colateral `sessions.delete` do Express para conta inativa: a sessão permanece na memória do Node (inutilizável enquanto o usuário estiver inativo) e voltaria a valer se a conta fosse reativada; o Axum nunca escreve no banco.
- **Como rodar:** `npm run contract:axum:auth` (`scripts/contract/axum-auth.mjs`).
- **Resultado:** `cargo test --workspace` verde (471: 286 da API + 26 de contratos + 159 de storage), `npm.cmd run typecheck` verde e `contract:axum:auth` PASS (24 rotas: 6 migradas com 200/401/403/400/503 idênticos off/on/Axum; 18 adiadas com Express on/off idênticos e Axum 404, 405 nos POST dos caminhos GET). Regressão com a flag desligada: `contract:axum:system:session` e `contract:axum:skills` PASS.
- **Rollback:** `CALMON_USE_AXUM=0` (ou remover a variável) e reiniciar o Express; as 6 leituras voltam ao handler Express. Não há flag/lease nem dado a reconciliar (nenhuma escrita migrou).
- **Pendências:** G10 e 72 h de monitoramento; login/registro/troca de senha/OAuth-Firebase/cofre local/escritas de perfil e progresso exigem o contrato de credenciais e a Fase 5 (dono do estado de sessão) antes de sair do Express.

### 2026-12-16 — Lote X: domínio `intelligence` (3 rotas migradas)

- **Rotas** (`server/routes/intelligenceRouter.ts`, montadas em `/api/v1`):
  | # | Rota | Auth | Estado Node / disco | Situação |
  |---|---|---|---|---|
  | 1 | `GET /intelligence/productivity-roi` | `requireAuth` + `requireRole('admin')` | `tasksList`, `telemetryRecords` | **migrada** |
  | 2 | `GET /intelligence/tech-debt/:projectId` | `requireAuth` | `workspaceProjects`, `ideFiles`, arquivos do disco em `process.cwd()` | **migrada** |
  | 3 | `GET /intelligence/executive-report` | `requireAuth` | os mesmos acima + papel da sessão | **migrada** |
- **Estado via headers internos:** `X-Calmon-Tasks-List` (projeção `{is_completed,status}`, 32.768 B), `X-Calmon-Telemetry-Records` (projeção `{provider,prompt_tokens,completion_tokens,cost_usd}`, 32.768 B), `X-Calmon-Workspace-Projects` (8.192 B, mesmo header do domínio workspace), `X-Calmon-Ide-Files` (`content` dos 60 primeiros, 32.768 B), `X-Calmon-Process-Cwd` (string JSON do `process.cwd()` do Node, 1.024 B) e `X-Calmon-Local-Offset-Minutes` (`getTimezoneOffset()`, 8 B). Ausente → **503**; não ASCII/JSON inválido/acima do teto → **400**; acima do teto o proxy OMITE (nunca trunca) e o Express atende.
- **Disco:** `scanProject` lê até 60 arquivos declarados do projeto com `resolveSafeProjectFilePath(process.cwd(), rel)` e 200.000 unidades UTF-16 cada; o Axum recebe o **cwd real do Node** por header e porta o path guard (normalização lexical, bloqueio de `.git`/NUL/fuga da base) e o fallback `ideFiles` → `metadata`. Não foi inventada nenhuma métrica: sem header de cwd a rota responde 503 e o Express atende.
- **src-rust:** `routes/intelligence.rs` monta as 3 rotas com a cadeia do `requireAuth` (sessão → CSRF/Origin → senha) e o `requireRole('admin')` só no ROI (403 `{detail, code:"forbidden"}` literal do wrapper). `buildRoi`, `scanProject`/`analyzeSource`, `buildTechDebt` e `buildExecutiveMarkdown` foram portados; o 404 de projeto mantém o envelope do `fail(...)` do Express (`{error:{code,message}}`), e o Markdown usa os mesmos números (`js_to_fixed`, `json_number`) e o `toLocaleString('pt-BR')` a partir do offset do Node.
- **server.ts:** `proxyStateRoute` aceita caminho em função (parâmetro `:projectId`) e `forwardQuery` preserva `?project_id=`; as 3 rotas são proxiadas só com `CALMON_USE_AXUM=1`, repassando credencial + estado. 4xx do Axum são repassados; 5xx/erro/timeout caem no Express com log `[axum-proxy]`.
- **Contrato:** `npm run contract:axum:intelligence` (`scripts/contract/axum-intelligence-deferred.mjs`, substituído) sobe 2 Express (proxy off/on, SQLite separados e semeados com tarefas, telemetria, projetos e ideFiles) + Axum lendo o SQLite do proxy. Compara 200 × 3 backends nas 3 rotas (admin e não-admin no relatório; `projeto-disco` prova a varredura real do `package.json` no disco e `projeto-contrato` o fallback da IDE), 401, 403 de papel no ROI, 404 de projeto inexistente e 400/503 dos headers (ausente, inválido e acima do teto). Só timestamps ISO/pt-BR são normalizados.
- **Resultado:** `cargo test --workspace` verde (486: 301 da API + 26 de contratos + 159 de storage), `npm.cmd run typecheck` verde e `contract:axum:intelligence` PASS (3 rotas migradas). Regressão: `contract:axum:media` (proxy com caminho fixo), `contract:axum:sync` (`forwardQuery`) e `contract:axum:skills` PASS.
- **Rollback:** `CALMON_USE_AXUM=0` (ou remover a variável) e reiniciar o Express; as 3 rotas voltam ao handler Express. Não há flag/lease nem dado a reconciliar (somente leitura).
- **Pendências/divergências declaradas:** o `toLocaleString('pt-BR')` aplica o offset atual a datas passadas (DST histórico pode diferir); datas ISO sem fuso são tratadas como UTC (o `Date` do JS as trata como locais); o corte UTF-16 do Rust descarta par substituto partido e a contagem de U+FFFD de UTF-8 inválido pode diferir do Node; `Number()` de strings exóticas (hex) difere do JS; tarefas/telemetria são projeções dos campos que as rotas leem.

### 2026-12-16 — Fase 4b: inversão da porta de entrada (`CALMON_AXUM_FRONTDOOR`)

- **Flag:** `CALMON_AXUM_FRONTDOOR=1` (default desligada) no processo Axum e no Express. O Axum só liga o gateway se também houver upstream (`CALMON_EXPRESS_INTERNAL_URL` ou `CALMON_EXPRESS_INTERNAL_PORT`); o Express só muda de porta se `CALMON_EXPRESS_INTERNAL_PORT` for válido. Sem esses valores a flag é inerte (com aviso) e a topologia da Fase 4 continua.
- **Topologia 4b:** `[desktop/web] → Axum (porta pública, a que o frontend descobre via get_backend_endpoint)` → rotas migradas no Axum; todo o resto (incluindo `/ws`, estáticos/Vite, SSE, uploads e as rotas de estado do Node) é proxiado ao `Express` em `127.0.0.1:<interna>`. `PORT` continua sendo a porta pública (o Axum usa `CALMON_AXUM_PORT` = `PORT`); o Express escuta a interna.
- **Proxy (`calmon-api/src/frontdoor`)**: conexão TCP por requisição, HTTP/1.1 escrito direto no socket. Requisição: método, path+query, todos os headers (exceto hop-by-hop e `expect: 100-continue`), `X-Forwarded-For/Proto/Host` e corpo em frames (content-length repassado ou chunked quando ausente). Resposta: cabeçalho parseado com `httparse`, corpo devolvido como `Body::from_stream` (decodifica chunked, respeita content-length ou lê até fechar) — sem bufferizar o corpo inteiro. `Set-Cookie` múltiplo e `Content-Encoding` são preservados.
- **Fallback de rotas**: o `fallback` do roteador e o `method_not_allowed_fallback` vão para o proxy (405 de caminho local com outro método, com corpo intacto). Um 503 de rota local em GET/HEAD/OPTIONS é reencaminhado ao Express (estado do Node ausente, storage indisponível, seed pendente). 401/403/400/404 locais nunca caem no Express.
- **WebSocket `/ws`**: túnel TCP cru. O handshake é reenviado ao Express, o 101 (com `Sec-WebSocket-Accept`/subprotocolo/extensões) volta ao cliente e, após `hyper::upgrade::on`, `copy_bidirectional` (via `TokioIo`) copia bytes nos dois sentidos. O Axum não interpreta frames; recusas (401/403) do Express atravessam intactas.
- **Onde cada guard roda**: com o Express interno, `CALMON_USE_AXUM` e `CALMON_RUST_WRITES` são forçados a vazio no processo Express (evita loop de proxy); a escrita sob flag pertence ao processo Axum. `corsAllowlist`/`securityHeaders`/CSRF do Express continuam no Express e suas respostas são repassadas sem alteração; nas respostas locais do Axum, `frontdoor/edge.rs` aplica a mesma allowlist de origem (`allowed_csrf_origins`) e os mesmos headers de segurança, sempre com "só se ausente" (nunca duplica/remove), e responde ao preflight como o Express (204/403). O CSRF de rota migrada continua no `csrf_origin_guard` do Axum.
- **Modo dev**: o Vite roda dentro do Express, então a porta pública do Axum proxiaria HMR/assets; por isso o frontdoor fica desligado por padrão em dev (documentado). Para exercitar: `CALMON_EXPRESS_INTERNAL_PORT=3001 PORT=3000 npm run dev` + `CALMON_AXUM_FRONTDOOR=1 CALMON_AXUM_PORT=3000 CALMON_EXPRESS_INTERNAL_URL=http://127.0.0.1:3001 npm run axum:dev`.
- **Contrato:** `npm run contract:axum:frontdoor` (`scripts/contract/axum-frontdoor.mjs`) sobe Express interno (SQLite temporário, `NODE_ENV=production`, estático temporário) + Axum frontdoor em portas livres e prova: rota migrada no Axum (`update-check`, `chat/sessions` com sessão real criada via `POST /auth/local` proxiado); rota não migrada proxiada 200 idêntica (`/livez`, estático `/`, `server-logs` com query); 503 de estado → Express (`/skills` 200 igual ao direto); 401 e 403 CSRF iguais aos do Express; SSE de `server-logs/stream` com headers em ms e primeiro ping incremental; upload JSON de 1,5 MB e multipart de 3 MB com `size_bytes` exato; WS `/ws` conecta, recebe `connected`, envia `live.ping` e recebe `live.pong`, e WS sem sessão recebe 401; CORS do Express repassado intacto e allowlist aplicada no Axum local, sem duplicação, com preflight 204.
- **Resultado:** `cargo test --workspace` verde (498: 313 da API + 26 de contratos + 159 de storage), `npm.cmd run typecheck` verde e `contract:axum:frontdoor` PASS. Regressão com a flag desligada: `contract:axum:skills` e `contract:axum:sync` PASS.
- **Rollback:** `CALMON_AXUM_FRONTDOOR=0` (ou remover a variável) e reiniciar Express e Axum; o Express volta a escutar a porta pública com todo o comportamento da Fase 4. Nenhum dado é migrado ou reconciliado.
- **Limitações/pendências declaradas:**
  - Falta empacotar e iniciar o binário Axum no desktop Tauri (`src-tauri` intocado): hoje o modo frontdoor é exercitado em dev/contrato; em produção o sidecar continua subindo só o Express. A flag é inerte no Tauri porque `CALMON_EXPRESS_INTERNAL_PORT` não é definido.
  - O 503 de estado só cai no Express em métodos sem corpo (GET/HEAD/OPTIONS); POSTs dependentes de header de estado (raros) respondem 503 no frontdoor.
  - Sem pool de conexões upstream (uma conexão TCP por requisição) e sem HTTP/2 no upstream; upgrade WS exige HTTP/1.1.
  - Escritas sob flag com o frontdoor exigem o seed prévio dos namespaces pelo Node (o Express do modo frontdoor não roda a semeadura porque `CALMON_RUST_WRITES` é forçado a vazio) e a memória do Express não é recarregada após escritas do Axum (risco declarado, fora do contrato).
  - OPTIONS sem `Access-Control-Request-Method` em caminho local responde 405 do Axum (o Express responderia 404): divergência de borda documentada.

### 2026-12-16 — Empacotamento do Axum no desktop Tauri (`calmon-api` como externalBin)

- **Objetivo:** permitir ligar a 4b no app empacotado. Até aqui o sidecar Rust do Tauri subia só o Node/Express na porta pública, então `CALMON_AXUM_FRONTDOOR` era inerte no desktop.
- **Empacotamento:** `calmon-api` entra em `bundle.externalBin` ao lado de `calmon-node`; `scripts/desktop/prepare-sidecar.mjs` copia `src-rust/target/release/calmon-api[.exe]` para `src-tauri/binaries/calmon-api-<triple>[.exe]` (já coberto pelo gitignore). Sem o binário o script falha indicando `cargo build --release -p calmon-api --manifest-path src-rust/Cargo.toml`. O build do Tauri passa a exigi-lo mesmo com a flag desligada (externalBin é incondicional).
- **Topologia com a flag** (`CALMON_AXUM_FRONTDOOR=1` no ambiente do processo Tauri):
  - **porta pública:** sorteada livre; o Axum escuta nela (`CALMON_AXUM_PORT`) e é o endpoint devolvido por `get_backend_endpoint`;
  - **porta interna:** sorteada livre e diferente da pública (`pick_distinct_port`); o Express escuta `127.0.0.1` nela (`CALMON_EXPRESS_INTERNAL_PORT`);
  - **Node recebe `CALMON_AXUM_FRONTDOOR=1` + a porta interna**: é o `server.ts` que troca o `listen` para a interna. O shell também envia `CALMON_USE_AXUM=0` e `CALMON_RUST_WRITES=""` ao Express; o `server.ts` forçaria os dois vazios de qualquer forma (evita loop de proxy), e enviá-los já vazios evita o aviso e deixa explícito que as escritas sob flag pertencem ao processo Axum;
  - **Axum recebe** `CALMON_AXUM_FRONTDOOR=1`, `CALMON_AXUM_PORT` (pública), `CALMON_EXPRESS_INTERNAL_PORT` e `CALMON_EXPRESS_INTERNAL_URL` (interna), `SQLITE_DATA_DIR` (mesmo banco do Node), `NODE_ENV=production` e `CALMON_RUST_WRITES` herdada do shell. **Não** recebe `JWT_SECRET`/`KEYVAULT_MASTER_KEY`: autentica pela sessão no SQLite.
- **Ciclo de vida:** Node sobe primeiro, depois o Axum; readiness em duas etapas: `GET /readyz` no **Express interno** (garante que o banco já existe/migrou antes de o Axum abri-lo read-only uma única vez) e depois `GET /readyz` na **porta pública** (o Axum proxiá ao Express, então o probe prova a topologia inteira), com o timeout de 30 s existente em cada etapa. Logs separados (`logs/sidecar.log` do Node, `logs/axum.log` do Axum), cada um com rotação em 5 MB. Falha de resolução/spawn/readiness encerra o que já subiu. Shutdown sempre **Node → Axum**, com espera de 10 s e hard-stop (kill + 2 s), `kill_on_drop`: sem órfãos.
- **Flag desligada:** nenhum processo Axum é criado; o Node continua sozinho na porta pública (comportamento intacto).
- **Como ligar:** definir `CALMON_AXUM_FRONTDOOR=1` no ambiente do app (Windows: variável de usuário e reabrir o app, ou lançar o executável de um terminal com a variável) e, opcionalmente, `CALMON_RUST_WRITES=<domínios>` para as escritas no Axum. `tauri dev` não usa o sidecar (reutiliza o backend do `beforeDevCommand`), então a flag no desktop só se aplica ao caminho de produção.
- **Testes:** unitários do `src-tauri` cobrem a flag (`1` exato), o ambiente das duas topologias (portas pública/interna, `PORT` pública no Node, ausência de segredos no env do Axum, `CALMON_USE_AXUM=0`/`CALMON_RUST_WRITES=""` no Node), a escolha de porta interna distinta (colisão/erro do sorteio) e a ordem de shutdown Node → Axum com fakes. `cargo test --manifest-path src-tauri/Cargo.toml` (63 testes) e `cargo check` verdes. Smoke do binário real com o env exato do shell (porta pública livre, upstream interno inexistente, SQLite temporário): `GET /api/v1/system/update-check` 200 na porta pública.
- **Validação manual (empacotada, pendente):** `cargo build --release -p calmon-api --manifest-path src-rust/Cargo.toml` → `npm run desktop:tauri:prepare-sidecar` → `npm run desktop:tauri:build` → abrir o app com a flag e conferir `get_backend_endpoint` na porta pública, `/readyz` 200, `/ws` conectando, escrita em `logs/axum.log` e encerramento sem `calmon-api` órfão no gerenciador de processos.
- **Riscos/pendências:** a corrida entre sortear e bindar a porta já existia e continua (readiness falha de forma explícita); o shutdown coordena dois processos (mitigado pela ordem fixa + hard-stop); pelo ADR-008 o Node segue escritor único dos outros domínios e o lease por domínio protege as escritas do Axum; com `CALMON_RUST_WRITES` ligada, a 4b exige o seed prévio dos namespaces pelo Node (limitação já declarada) e a memória do Express não recarrega após escritas do Axum; a 4b em dev continua manual.

### 2026-12-16 — Ponte de eventos Axum → Express (WS) e `POST /remote/notification`

- **Problema:** o efeito de várias rotas adiadas é emitir eventos para os clientes WS, e o servidor WS (`realtimeClients`) vive no Express. Migrar essas rotas exigiria duplicar o estado dos clientes no Axum (proibido pela regra de ouro).
- **Desenho:** o Axum ganha um cliente HTTP interno tipado (`calmon-api/src/event_bridge.rs`) que envia `{type, payload, target?}` para `POST /internal/realtime/broadcast` no Express; o Express chama o mesmo `broadcastRealtimeEvent` (sem target) ou `sendRealtimeEventToTarget` (com `sessionId`/`username`). Nenhum cliente WS é criado no Axum.
- **Segurança do endpoint interno:** só loopback (`req.socket.remoteAddress`), token obrigatório `CALMON_INTERNAL_EVENT_TOKEN` (comparação `timingSafeEqual`, endpoint inexistente sem token), corpo limitado a 16 KB, `type` validado (1-64 `[A-Za-z0-9_.:-]`) e `target` restrito a `sessionId`/`username`. Na 4b o Axum registra o caminho como 404 local (nunca proxiado ao Express). O token nunca aparece em `Debug`, erro ou log.
- **Rota migrada:** `POST /remote/notification` (domínio `remote-control`, flag `CALMON_RUST_WRITES=remote-control` mantida). Existe no Axum só quando a ponte está configurada; o Express proxiá-la só com o token definido e continua atendendo sem a flag. Sem lease: não há escrita SQLite, só o evento. `title`/`body`/`app_name` mantêm `String(...).slice(...)` UTF-16 e `received_at` ISO.
- **Contrato:** `npm run contract:axum:ws-bridge` (`scripts/contract/axum-ws-bridge.mjs`) sobe Express interno + Axum frontdoor reais, conecta um cliente WS pela porta pública e prova: evento `mobile_notification` com o payload esperado; 401 sem sessão e 403 de papel; endpoint interno 401 sem/errado token, 200 para broadcast e target, 413 acima de 16 KB; caminho interno na porta pública 404 local do Axum.
- **Resultado:** `cargo test --workspace` verde (510: 325 da API + 26 de contratos + 159 de storage), `npm.cmd run typecheck` verde, `contract:axum:ws-bridge` PASS. Regressões: `contract:axum:remote-control` e `contract:axum:frontdoor` PASS.
- **Rollback:** remover `remote-control` de `CALMON_RUST_WRITES` (ou esvaziar a flag) e reiniciar; sem `CALMON_INTERNAL_EVENT_TOKEN` a ponte e a rota migrada somem e o Express volta a atender. Nenhum dado a reconciliar.
- **Pendências:** as demais rotas do grupo (`/remote/ring`, `/remote/battery`, `/companion/commands`, roundtable, `/push/test`, `/sync/delta`, `/security/sentinel/scan`) ainda exigem estado do Node além do WS ou decisão sobre o dono do estado; a ponte cobre o caso "só emitir evento".

### 2026-12-16 — Grupo binários/multipart: 3 rotas migradas, 6 do briefing adiadas (8 binárias no total)

- **Enumeração real** (não só a lista do briefing):
  | Rota | Origem | Situação |
  |---|---|---|
  | `POST /knowledge/upload` | `knowledgeRouter.ts` (multipart manual 5 MB ou JSON) | **migrada sob `CALMON_RUST_WRITES=knowledge`** |
  | `POST /knowledge/index-folder` | `knowledgeRouter.ts` (disco + `resolveSafeProjectFilePath`) | **migrada sob `CALMON_RUST_WRITES=knowledge`** |
  | `POST /remote/upload` | `remoteControlRouter.ts` (base64 → `~/Downloads/CalmonReceive/<actor>` + WS) | **migrada sob `remote-control` + ponte de eventos** |
  | `GET /media/videos/:jobId/file` | `mediaRouter.ts` | adiada: `videoJobStore` é buffer em memória do Node |
  | `GET /spreadsheets/:id/download` | `mediaRouter.ts` | adiada: `xlsxBuffer` em memória do Node (xlsx ou CSV) |
  | `POST /brain/bundle.zip` | `brainRouter.ts` | adiada: `buildDualModeBundleZip` gera o ZIP a partir de templates/lógica do Node; não há `GET /brain/bundle.zip` nem `GET /brain/backup` (a real é `POST /brain/backup`, JSON, que cria backup SQLite no lane do Node) |
  | `POST /android-app/package.zip` | `voiceCompanionRouter.ts` | adiada: `packageAndroidProjectToZip` gera o projeto Android (JSZip + templates) |
  | `GET /workspace/projects/:id/export-zip` | `workspaceRouter.ts` | adiada: ZIP do `ideFiles` com `JSZip`; os bytes do ZIP não seriam idênticos aos do Node |
  | `GET /agents/:role/package/export` | `agentsRouter.ts` | adiada: ZIP montado da lógica do pacote de agente |
  | `GET /chat/runs/:runId/artifacts/:artifactId/download` | `chatRouter.ts` | adiada: artefato binário em memória do Node |
  | `POST /assistant/excel-dashboard` | `assistantRouter.ts` | adiada: xlsx via exceljs |
- **Binário tratado:** as três migradas são uploads. O corpo é lido com teto rígido (5 MB multipart · 2 MB JSON, os mesmos números efetivos do Express) e nunca além disso; `knowledge/upload` faz o parsing multipart com o mesmo algoritmo naive do Node (boundary, última parte `filename`, `name="category"`, remoção de um CRLF/LF final) e grava texto no SQLite sob lease. `remote/upload` decodifica base64 com a semântica leniente do `Buffer.from(...,'base64')`, grava em disco com `create_new` (`wx`), diretório por dono saneado e guarda de caminho (o arquivo nunca sai de `CalmonReceive/<actor>`), e emite `mobile_file_received` pela ponte com `target.username`. Nenhuma resposta binária foi migrada: todas as restantes são buffers em memória do Node ou geradores de ZIP/XLSX cuja equivalência byte a byte não é possível sem portar a lógica inteira.
- **Contrato:** `npm run contract:axum:binaries` (`scripts/contract/axum-binaries.mjs`) sobe 2 Express (SQLite separados) + Axum escritor + Axum sem flags e prova, nos 3 caminhos (Express sem proxy × Express com proxy × Axum direto): 201/200 idênticos de upload multipart e JSON, index-folder e remote/upload; leitura de volta no Express e no snapshot SQLite; bytes do arquivo gravado idênticos; dois eventos WS entregues ao cliente do Express; 400 (upload vazio, path guard, base64 ausente), 404 de pasta, 401 sem sessão, 403 cookie-only sem CSRF e 413 (>5 MB multipart no Axum/proxy, >2 MB JSON nos 3); rate limit 20/min → 429 no 21º no Express e no Axum; rollback 404 nas três rotas. Normaliza `indexed_at`.
- **Divergência declarada:** no 413 multipart o Express sem proxy chama `req.destroy()` antes de responder e o cliente vê `ECONNRESET`; com o proxy e no Axum a resposta é o 413 JSON `{detail, code}`. O limite de `/remote/upload` é o do parser JSON global (2 MB), não os 10 MB do handler nem os 8 MB de mídia: a rota não está em `LARGE_PAYLOAD_PATHS`, e o Axum preserva o comportamento efetivo.
- **Resultado:** `cargo test --workspace` verde (528: 342 da API + 26 de contratos + 160 de storage), `npm.cmd run typecheck` verde, `contract:axum:binaries` PASS. Regressões: `contract:axum:knowledge`, `contract:rust-writes:knowledge` e `contract:axum:frontdoor` PASS (multipart de 3 MB e resposta de 4 MB continuam atravessando o frontdoor).
- **Rollback:** remover `knowledge`/`remote-control` de `CALMON_RUST_WRITES` (ou esvaziar) e reiniciar Express e Axum; sem as flags as três rotas somem do Axum (404) e o Express atende. Mesmo schema e mesmos snapshots: nada a reconciliar. Sem `CALMON_INTERNAL_EVENT_TOKEN` a ponte e `/remote/upload` também somem.
- **Riscos/pendências:** `index-folder` usa o `cwd` do processo (igual ao `process.cwd()` do Express); o rate limit de `/remote/upload` é por processo (como no Node); o evento é best-effort depois do arquivo gravado; base64 inválido é decodificado como o Node, mas nomes com pares substitutos podem sanitizar um caractere a menos; os binários de resposta (ZIP/XLSX/vídeo) seguem no Express até existir um dono Rust para o estado ou uma equivalência de conteúdo aceita.

### 2026-12-16 — Execução no SO (`remote-control`): 7 rotas migradas, 1 adiada

- **Enumeração** (todas atrás de `requireAuth` + `requireRole('admin')` em `remoteControlRouter.ts`):
  | Rota | Situação |
  |---|---|
  | `GET /remote/status` | **migrada** sob `remote-control` + ponte |
  | `POST /remote/media` | **migrada** sob `remote-control` |
  | `POST /remote/input` | **migrada** sob `remote-control` |
  | `GET /remote/clipboard` | **migrada** sob `remote-control` + ponte |
  | `POST /remote/clipboard` | **migrada** sob `remote-control` + ponte |
  | `GET /remote/screen-peek` | **migrada** sob `remote-control` |
  | `POST /remote/slides` | **migrada** sob `remote-control` |
  | `POST /remote/system-action` | adiada: aprovações em `serverState` (SQLite + memória), auditoria, WS e rate limit |
- **Execução:** `calmon-api/src/platform.rs` isola as operações no trait `HostControl`; `NativeHost` usa Win32 nativo via `windows-sys` (`keybd_event` para mídia/slides, `mouse_event`/`SetCursorPos`/`GetCursorPos` para entrada, `SendInput`+`KEYEVENTF_UNICODE` para texto, clipboard com `OpenClipboard`/`GetClipboardData`/`SetClipboardData`). Sem shell genérico e sem interpolar entrada do usuário. `screen-peek` é a exceção: executa o MESMO script PowerShell fixo do Express (sem nenhum valor da requisição) com timeout de 6 s, porque o workspace não tem encoder JPEG em Rust. Em SO não-Windows o host responde `HostError::Unsupported` com o texto do Express ("Controle Win32 disponível apenas no Windows.") e os envelopes 200/500 são preservados.
- **Regras preservadas:** papel admin com o corpo literal do wrapper (`{detail, code:"forbidden"}`); allowlists `MEDIA_VK_MAP` e de slides; `kind` de entrada; `dx/dy` ±250, roda ±600, texto 200 unidades UTF-16; clipboard 16000; rate limit de 12/min em `screen-peek`; 400 antes de qualquer ação no SO.
- **Estado:** o cache de clipboard (`latestClipboardText/UpdatedAt`, antes variáveis de módulo do router) vive no `AppState` e é compartilhado por `status` e `clipboard`; as três rotas migram juntas, sob a ponte, para não dessincronizar o preview. `paired_devices_count` lê `paired_devices` do SQLite (somente leitura, mesma tabela que hidrata a lista do Node). O Express só proxiá essas rotas quando `CALMON_INTERNAL_EVENT_TOKEN` existe; sem ele o cache fica inteiro no Node.
- **Contrato:** `npm run contract:axum:remote-control-os` (`scripts/contract/axum-remote-control-os.mjs`) sobe 2 Express (proxy off/on, SQLite separados) + Axum escritor com a ponte e prova, nas 8 rotas: 401 idêntico off/on/Axum; 403 de papel em `status`/`screen-peek`; 400 de mídia/entrada/slides idêntico off/on/Axum; `status` 200 com hostname/platform/arch/dispositivos/capabilities iguais (só `uptime_seconds` normalizado); `clipboard` 200 com o texto do `Get-Clipboard` igual ao nativo quando ASCII; Axum morto → escrita 503 `writer_unavailable` sem fallback e leitura 200 pelo Express. Ações válidas de mídia/entrada/slides, escrita de clipboard e captura de tela NÃO são exercitadas com admin (efeito real no host); os limites/allowlists são provados nos testes Rust com host dublê.
- **Divergência declarada:** a leitura nativa do clipboard devolve UTF-16 fiel; o `Get-Clipboard` do Express passa pelo encoding do console do PowerShell e corrompe não-ASCII (travessão → `-`). O contrato exige igualdade só para conteúdo ASCII e registra a divergência caso contrário (sem imprimir o conteúdo). O texto do input nativo é digitado literalmente (`SendInput`), enquanto o Express interpreta `SendKeys` (`+^%~(){}[]`); a digitação literal é mais segura.
- **Resultado:** `cargo test --workspace` verde (542: 356 da API + 26 de contratos + 160 de storage, incluindo 31 de `remote_control`), `npm.cmd run typecheck` verde e `contract:axum:remote-control-os` PASS. Regressões: `contract:axum:remote-control` e `contract:rust-writes:remote-control` PASS.
- **Rollback:** remover `remote-control` de `CALMON_RUST_WRITES` (ou esvaziar) e reiniciar Express e Axum; sem a flag as rotas somem do Axum (404) e o Express atende como antes. Sem `CALMON_INTERNAL_EVENT_TOKEN` clipboard/status/upload/notification também voltam ao Node. Nenhum estado durável novo: o cache é em memória e não há esquema a reconciliar.
- **Riscos/pendências:** a flag do domínio governa leitura e escrita deste grupo (rollback conjunto); a captura de tela continua via PowerShell fixo até um encoder Rust; eventos de clipboard são best-effort; `system-action` exige o dono das aprovações (Fase 5) e ring/battery o dono do WS.
