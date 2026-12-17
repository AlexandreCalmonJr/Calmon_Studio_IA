# Fase 4 — Encerramento da migração Express → Axum

**Data:** 2026-12-16 · **Commit de validação:** `b81cc25` · **Escopo:** 490 declarações de rota (489 + 1 `router.all`) em ~24 routers.

## Resumo executivo

- 24 domínios com contrato Express × Axum. **123 leituras** migradas, **90 escritas sob flag** (`CALMON_RUST_WRITES`: 84 dos lotes da Fase 4 + 6 de `skills` na G9) e **251 rotas adiadas com motivo**.
- **213/490 (43,5%)** são atendidas pelo Axum em algum modo (leitura via `CALMON_USE_AXUM` ou escrita sob flag). Estrito ao plano da Fase 4: 207/490 = 42,2%.
- As **26 rotas restantes** de `system` não têm registro individual no plano e continuam no Express.
- Validação (RELATORIO_VALIDACAO_BACKEND): **68 PASS · 1 BLOQUEADO · 0 FAIL**; 498 testes Rust, 655 unitários e E2E desktop verdes.
- **Estado: ENCERRADA COM ADIAMENTOS** — nenhuma rota removida; as adiadas exigem capacidade que o Axum ainda não tem.

## Tabela por domínio

| Domínio | Rotas | Leitura no Axum | Escrita sob flag | Adiadas |
|---|---:|---:|---:|---:|
| `system` | s/d¹ | 4 | 0 | 26 não classificadas¹ |
| `intelligence` | 3 | 3 | 0 | 0 |
| `skills` | 8 | 2 | 6² | 0² |
| `notebooks` | 11 | 4 | 7 | 0 |
| `media` | 11 | 2 | 0 | 9 |
| `workflows` | 9 | 2 | 4 | 3 |
| `workspace` | 21 | 8 | 5 | 8 |
| `knowledge` | 17 | 4 | 7 | 6 |
| `packs` | 10 | 1 | 3 | 6 |
| `maestro` | 11 | 4 | 3 | 4 |
| `sync` | 2 | 1 | 0 | 1 |
| `remote-control` | 13 | 0 | 1 | 12 |
| `studios` | 26 | 15 | 5 | 6 |
| `studio-extensions` | 28 | 9 | 15 | 4 |
| `agents` | 32 | 8 | 5 | 19 |
| `chat` | 21 | 5 | 4 | 12 |
| `security` | 12 | 5 | 3 | 4 |
| `models` | 26 | 4 | 0 | 22 |
| `voice` | 22 | 7 | 2 | 13 |
| `assistant` | 46 | 17 | 10 | 19 |
| `brain` | 51 | 2 | 6 | 43 |
| `integrations` | 15 | 2 | 4 | 9 |
| `control-plane` | 41 | 8 | 0 | 33 |
| `auth` | 24 | 6 | 0 | 18 |
| **Soma dos 24 domínios (sem `system`)** | **460** | **119** | **90** | **251** |

¹ O plano só detalha 4 rotas de `system` (update-check, health, sidecar, onboarding). As 26 restantes vêm da diferença 490 − 464 e seguem no Express, sem classificação individual.
² `skills`: o Lote A adiou as 6 escritas; a G9 da Fase 5 migrou-as para `CALMON_RUST_WRITES=skills`. As 123 leituras incluem as 4 de `system`.

## Rotas adiadas por capacidade faltante (251)

| Capacidade | Exemplos |
|---|---|
| Runtime de IA/streaming | `POST /chat`, `POST /chat/stream`, `POST /agents/:role/stream`, `POST /voice/tts`, `POST /workflows/:id/run`, `POST /studio-projects/:id/documents` |
| Ponte WebSocket | `POST /companion/commands`, `POST /push/test`, `POST /security/sentinel/scan`, `POST /remote/ring`, `POST /sync/delta` |
| Criptografia de cofre | `GET/POST /models/hybrid-config`, `GET/PUT /settings/provider-keys/*`, `POST /models/vault`, `POST /security/sentinel/vault`, `POST /assistant/security/pin` |
| Execução no SO | `POST /remote/input`, `GET /remote/screen-peek`, `POST /chat/runs/:runId/sandbox`, `GET /assistant/system/diagnostics`, `POST /security/scan-cves/:projectId` |
| Binários/multipart | `POST /knowledge/upload`, `GET /media/videos/:jobId/file`, `GET /agents/:role/package/export`, `POST /android-app/package.zip`, `POST /assistant/excel-dashboard` |
| Estado privado do Node | `GET /chat/runs`, `GET /remote/status`, `GET /packs`, `POST /auth/login`, `POST /maestro/route`, `POST /control-plane/commands/resolve` |

Justificativa comum: a regra de ouro da fase proíbe duplicar regra de negócio do Node e proíbe escrita SQLite em Rust sem flag/lease (ADR-008). Portar qualquer grupo exigiria o runtime inteiro (IA, WS, cofre, SO, binários ou dono do estado). Rede externa/OAuth aparece dentro de “estado privado” (`/integrations/oauth/*`, `/packs/registry`) e de runtime (probes de provedores).

## Critérios de saída

| Critério | Evidência | Resultado |
|---|---|---|
| Nenhuma rota removida | MAPA_ROTAS_DECISAO: 490 declarações = 490 endpoints, “nenhuma rota foi removida”; contratos `contract:axum:*` provam Express off/on idênticos e Axum 404/405 nas adiadas | ATENDIDO |
| Contratos verdes | RELATORIO_VALIDACAO_BACKEND (`b81cc25`): 64 contratos → 63 PASS, 1 BLOQUEADO (`contract:check`: `fastapi` ausente no Python ativo), 0 FAIL; 69 verificações → 68 PASS/1/0 | ATENDIDO (1 bloqueio ambiental) |
| Frontend sem reescrita | Contratos comparam os mesmos status/corpos (proxy off/on × Axum); `npm run typecheck` PASS; `test:e2e:desktop` PASS | ATENDIDO |
| Rollback por flag | `CALMON_USE_AXUM=0` (leituras), remover o domínio de `CALMON_RUST_WRITES` ou esvaziar (escritas), `CALMON_AXUM_FRONTDOOR=0` (4b); documentado em cada lote, no ADR-008 e na G9, e exercitado com a flag desligada nos contratos | ATENDIDO |

## Estado e reabertura

**ENCERRADA COM ADIAMENTOS.** A Fase 4 entrega contratos, proxy, escritor por lease e a porta de entrada invertida (4b). G10 (remoção do caminho Node) e 72 h de monitoramento são portas da Fase 5, não desta. A validação manual do app Tauri empacotado com a 4b segue pendente.

Reabriria a fase:

- regressão ou divergência de contrato numa rota migrada, ou mudança do inventário de 490 rotas;
- migrar qualquer rota adiada: exige runtime de IA/streaming, ponte WS, contrato de cofre, ponte de SO, binário/multipart ou dono do estado do Node;
- completar as rotas de `system` não detalhadas;
- falha na validação empacotada da 4b ou no monitoramento de 72 h com as flags ligadas;
- antecipar a G10 (remoção do caminho Node).

## Reabertura parcial: ponte WebSocket (2026-12-16)

Uma rota do grupo "ponte WebSocket" foi migrada sem duplicar estado: `POST /api/v1/remote/notification` (domínio `remote-control`) agora roda no Axum sob `CALMON_RUST_WRITES` contendo `remote-control` **e** a ponte de eventos configurada. Os clientes WS continuam só no Express (`realtimeClients`); o Axum envia `{type, payload, target?}` para o endpoint interno `POST /internal/realtime/broadcast` (loopback + `CALMON_INTERNAL_EVENT_TOKEN` + corpo ≤ 16 KB), que executa o mesmo `broadcastRealtimeEvent`. Na 4b o caminho interno é 404 local do Axum (nunca proxiado). Contrato: `contract:axum:ws-bridge`. As demais rotas do grupo (`/remote/ring`, `/remote/battery`, `/companion/commands`, roundtable, `/push/test`, `/sync/delta`, `/security/sentinel/scan`) seguem adiadas. Detalhes no PLANO_FASE4_AXUM.md.

## Reabertura parcial: binários/multipart (2026-12-16)

O subconjunto viável do grupo migrou mantendo os mesmos limites e regras do Express: `POST /knowledge/upload` (multipart 5 MB ou JSON 2 MB), `POST /knowledge/index-folder` (disco + path guard) e `POST /remote/upload` (base64 → disco do dono + evento WS), sob `CALMON_RUST_WRITES=knowledge,remote-control` e a ponte de eventos. Seguem adiadas as respostas que dependem de buffers/geradores só do Node: `/media/videos/:jobId/file`, `/spreadsheets/:id/download`, `/brain/bundle.zip`, `/android-app/package.zip`, `/workspace/projects/:id/export-zip`, `/agents/:role/package/export`, download de artefato do chat e `/assistant/excel-dashboard` (não existem `GET /brain/backup` nem `GET /brain/bundle.zip`; a rota real de backup é `POST /brain/backup`, JSON, que segue no Node). Contrato: `contract:axum:binaries` (Express sem/com proxy × Axum; 201/200, 400/401/403/404/413, bytes do arquivo, eventos WS, rate limit 20/min e rollback 404). Rollback: remover os domínios de `CALMON_RUST_WRITES` e reiniciar; nada a reconciliar. Detalhes e riscos no PLANO_FASE4_AXUM.md.

## Reabertura parcial: execução no SO (2026-12-16)

O subconjunto viável de `remote-control` que executa no host migrou para o Axum sob `CALMON_RUST_WRITES=remote-control`: `POST /remote/media`, `POST /remote/input`, `POST /remote/slides`, `GET /remote/screen-peek`, `GET/POST /remote/clipboard` e `GET /remote/status` (estas três também exigem a ponte de eventos, que agora é o dono do cache de clipboard). As operações usam Win32 nativo via `windows-sys` (entrada, cursor e clipboard) sem shell genérico; a captura de tela executa o mesmo script PowerShell fixo do Express, com timeout. Em SO não-Windows os envelopes do Express são preservados com a mensagem "Controle Win32 disponível apenas no Windows.".

Segue no Express `POST /remote/system-action` (aprovações em `serverState`, auditoria e WS), além de `POST /remote/ring|battery` (dono do WebSocket). Contrato: `contract:axum:remote-control-os` (401/403/400, status 200, clipboard 200 somente leitura, Axum morto 503/200); os contratos `contract:axum:remote-control` e `contract:rust-writes:remote-control` continuam verdes. Rollback: remover o domínio de `CALMON_RUST_WRITES` e reiniciar; o cache de clipboard é em memória e não há dado a reconciliar. Riscos: a flag governa leitura e escrita do grupo; a leitura nativa do clipboard é UTF-16 fiel enquanto o PowerShell do Express é lossy para não-ASCII; `system-action` e ring/battery dependem de estado/WS do Node. Detalhes no PLANO_FASE4_AXUM.md.

## Reabertura parcial: criptografia de cofre (2026-12-16)

O esquema do cofre foi descoberto e portado ao Rust com paridade bidirecional comprovada: chave = `SHA-256("calmon-provider-vault-v1:" + segredo.trim())` sobre `KEYVAULT_MASTER_KEY` → `JWT_SECRET` (mínimo 16 unidades UTF-16), AES-256-GCM com IV de 12 bytes, envelope `v1:<iv b64>:<tag b64>:<ciphertext b64>` e cookie `calmon_provider_vault` em base64url do envelope selado (JSON `{ownerUserId, updatedAt, entries}` conferido contra o dono esperado). Módulo: `calmon-storage/src/vault_crypto.rs`; repositório de escrita: `calmon-storage/src/vault.rs`.

Duas rotas do grupo migraram no Axum sob `CALMON_RUST_WRITES=models` com lease/epoch: `POST /models/vault` e `DELETE /models/vault/:keyId` (auditoria, máscara, validação de URL do provedor e `Set-Cookie` selado iguais ao Express). As demais rotas do cofre (`hybrid-config`, `settings/provider-keys`, `:keyId/default`, `:keyId/test`, PIN da Sentinela) seguem no Express porque dependem de `serverState`, cotas, probes HTTP e do lockout do PIN. A fiação do proxy Express dessas duas rotas em `server.ts` permanece pendente; no modo frontdoor o Axum atende direto.

Contratos: `contract:vault-crypto` (Node → Rust e Rust → Node; IV fixo byte a byte; tamper de tag/IV/ciphertext; chave errada; unicode, 100 KB; cookie com dono certo/errado/adulterado) e `contract:rust-writes:models-vault` (Express flag off × Axum flag on: POST 201, segundo POST, DELETE, lease ocupado 503 `writer_busy`, flag off 405, `quick_check`). `cargo test --workspace` (563) e `npm run typecheck` verdes.

Rollback: remover `models` de `CALMON_RUST_WRITES` e reiniciar o Axum; o Express volta a ser o único dono das rotas do cofre e nada precisa ser reconciliado (mesmo schema, mesmas chaves cifradas). Diferença declarada: sem chave mestre válida o Rust responde 503 em vez do seed efêmero do Node.

## Reabertura parcial: control-plane — registro e política (2026-12-17)

Primeiras fatias do grupo "runtime de IA" do ADR-017, sem migrar rota nenhuma e
sem tocar estado: `calmon-api/src/control_plane/registry.rs` (registro das 81
capabilities a partir do manifesto, nomes de ferramenta com golden do JS real e
declarações neutras) e `policy.rs` (porte de `policyEngine.ts` sem estado
global). Nenhuma das 33 rotas adiadas de `control-plane` mudou de dono; elas
seguem no Express até o gateway (fatias 3c–3f) existir. `cargo test -p
calmon-api`: 379 verdes. Escopo, invariantes e próximo passo no ADR-017.

**Referências:** PLANO_FASE4_AXUM.md, PLANO_FASE5_SQLITE.md, ADR-008, ADR-014, ADR-015, ADR-016, ADR-017, MAPA_ROTAS_DECISAO.md, RELATORIO_VALIDACAO_BACKEND.md, FASE4_PROXIMOS_DOMINIOS.md.
