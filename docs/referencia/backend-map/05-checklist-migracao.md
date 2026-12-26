# Checklist da migração Node → Rust

**Atualizado:** 2026-12-26 · **Fonte:** `ADR-017`, `backend-map/01-node.md`, `02-rust.md`, `04-pendencias.md`, scripts `contract:*` do `package.json`.

Este documento é o checklist vivo da retirada do Express. Ele responde: **onde estamos, o que falta e o que fazer a seguir**. Os números são sempre citados com a fonte; contagem escrita à mão envelhece.

---

## 1. Onde estamos (evidências)

| Gate | Resultado local | Fonte |
|---|---|---|
| TypeScript frontend | passa | `npm run typecheck` |
| TypeScript backend | passa | `npm run typecheck:server` |
| Testes Node | 999/999 passam (2026-12-26) | `npm test` |
| Rust Quality | verde em `934aeda` (Axum `cargo fmt`/`clippy`/`test` + shell Tauri) | workflow `rust-quality.yml` |
| Build frontend | passa; o bundler ainda reporta avisos de CSS e chunks grandes | `npm run build` |
| Build do bundle Node | passa | `npm run build:server` |
| Rotas por domínio | sem total agregado confiável; conferir cada contrato | `package.json` (`contract:axum:*`, `contract:sqlite:*`, `contract:rust-writes:*`) |

> Os totais agregados anteriores foram removidos: os documentos davam valores diferentes para o mesmo conjunto. Não publicar percentual global até a contagem ser gerada e validada pelos contratos.

---

## 2. Marco histórico

- [x] **Fase 4 encerrada** (ADR-017): marco histórico; o número agregado antigo não é usado como cobertura atual.
- [x] **Control plane completo**: todas as 41 rotas no Axum.
- [x] **Chat**: as 21 rotas do `chatRouter.ts` em `routes/chat.rs`.
- [x] **Cérebro**: brain, knowledge, notebooks, workspace memory/registry, MCP `discover`/`invoke`.
- [x] **Workspace/IDE**: projetos, arquivos, checkpoint/restore, `ide/propose|apply`.
- [x] **Agendador, canais e backups**: 10 rotas migradas.
- [x] **Estúdios**: studios, studio-extensions, brand kits e apresentações (escritas sob lease).
- [x] **Cofre**: paridade de criptografia (`contract:vault-crypto`).
- [x] **Proxy do frontdoor**: o Axum pode ser a porta pública (`CALMON_AXUM_FRONTDOOR`).
- [x] **Corte mobile do shell** (2026-12-25): `android/`, Capacitor e seu job de build foram removidos; o produto aqui é desktop.
- [x] **Contrato do Cérebro reconciliado** (2026-12-21): `axum-brain.mjs` passou de 34 para 51 rotas migradas (todas). O webhook de canal ganhou `code` de erro igual ao Express e `POST /profiles/:id/ping` foi migrado (probe HTTP em `reqwest`, saúde persistida).

---

## 3. Contrato por domínio (o que falta)

Legenda: ✓ existe script · — não existe.

| Domínio | axum | sqlite | rust-writes | O que falta |
|---|---|---|---|---|
| agents | ✓ | ✓ | ✓ | — |
| assistant | ✓ | ✓ | ✓ | — |
| **auth** | ✓ | — | — | contratos de leitura/escrita SQLite e escrita Rust |
| binaries | ✓ | — | — | paridade SQLite/escrita (grupamento de binários) |
| brain | ✓ | ✓ | ✓ | — |
| **brand-kits** | — | — | ✓ | contrato de rota e de SQLite |
| chat | ✓ | ✓ | ✓ | — |
| control-plane | ✓ | ✓* | ✓* | conferir cobertura dos scripts do grupo |
| **frontdoor** | ✓ | n/a | n/a | teste de borda no CI |
| integrations | ✓ | ✓ | ✓ | — |
| **intelligence** | ✓ | — | — | paridade SQLite/escrita |
| knowledge | ✓ | ✓ | ✓ | — |
| maestro | ✓ | ✓ | ✓ | — |
| **media** | ✓ | — | — | paridade SQLite/escrita |
| models | ✓ | ✓ | ✓ (models-vault) | — |
| notebooks | ✓ | ✓ | ✓ | — |
| packs | ✓ | ✓ | ✓ | — |
| **presentations** | — | — | ✓ | contrato de rota e de SQLite |
| remote-control | ✓ | — | ✓ | paridade SQLite |
| remote-control-os | ✓ | n/a | n/a | execução no SO ainda adiada |
| security | ✓ | ✓ | ✓ | — |
| skills | ✓ | ✓ | ✓ | — |
| studio-extensions | ✓ | ✓ | ✓ | — |
| studios | ✓ | ✓ | ✓ | — |
| sync | ✓ | ✓ | — | escrita Rust |
| **system** | ✓ | — | — | paridade SQLite/escrita (corte entre Núcleo/9a/9b/9c) |
| voice | ✓ | ✓ | ✓ | — |
| workflows | ✓ | ✓ | ✓ | — |
| workspace | ✓ | ✓ | ✓ | — |
| ws-bridge | ✓ | n/a | n/a | WebSocket nativo |

\* conferir: o grupo control-plane foi migrado ponta a ponta no ADR-017, mas não tem scripts próprios com esse nome.

---

## 4. Bloqueios estruturais (o que falta de verdade)

| Grupo | Rotas | Depende de | Ação |
|---|---:|---|---|
| (h) Outros: CRUD multi-namespace, packs, OAuth/integrações, system, skills, notebooks, mocks | ≈110 | estado efêmero do Node, rede/OAuth, disco | migrar domínio a domínio; cortar o `systemRouter` primeiro |
| (d) Cofre/cripto: login/sessão, provider-keys, PIN/DPAPI, Sentinela | 33 | `vault_crypto` (pronto), auth mutável, DPAPI, rate limit | fechar auth com contrato SQLite/escrita |
| (e) Execução no SO: winget, sidecar, backup, hardware, sandbox exec, workspace em disco | 24 | `platform.rs` (Win32 pronto), spawn de ferramentas externas | migrar para o futuro módulo 11 (Runtime do SO) |
| (a) Binários/multipart: ZIP, XLSX, PDF/PPTX/PNG, uploads, downloads, assets | ≈20 | crates de zip/xlsx/pdf/image/tempfile | escolher crates e migrar o grupo inteiro |
| (g) Runtime de IA restante: python/reindex/extract-facts/status, MCP, scheduler, canais, assistant metrics | ≈14 | ponte stdio (pronta), workspace store/registry (prontos), MCP supervisor, filas | próxima fatia recomendada |
| (f) WebSocket/eventos: sync, assistants, sentinel, IDE apply/restore | 9 | `axum/ws` + barramento nativo | é o último bloqueio estrutural |
| (c) Voz/companion: push, pair, heartbeat, commands, devices | 8 | estado efêmero + WS | depende de (f) |
| (b) Áudio: TTS, STT, engines | 3 | provedores de áudio/ffmpeg | por último |

---

## 5. O que fazer agora (próximas fatias, em ordem)

- [ ] Trocar `POST /memory/search` pela ponte stdio (`hybrid_search`) e migrar `GET /python/status`, `POST /python/reindex`, `POST /python/extract-facts`.
- [ ] Fechar `mcp/servers/:id/discover` e `/invoke` no Axum (supervisor MCP + ponte).
- [ ] Fechar o runtime de IA restante: `assistant/metrics`, `scheduler/*`, `channels/*`.
- [ ] Cofre/auth: as 33 rotas do grupo (d), com contrato SQLite e escrita Rust.
- [ ] Execução no SO: as 24 rotas do grupo (e), já no desenho do módulo 11.
- [ ] Binários/mídia: as ≈20 rotas do grupo (a).
- [ ] WebSocket nativo: as 9 rotas do grupo (f) + remover `/internal/realtime/broadcast`.
- [ ] Grupo (h) restante, começando pelo corte do `systemRouter`.
- [ ] Atualizar os scripts `contract:*` restantes (`axum-brain.mjs` foi reconciliado em 2026-12-21; o `axum-chat.mjs` ainda trata rotas migradas como adiadas).
- [ ] Cumprir as 72 h de monitoramento.

**Critério de saída de cada fatia:** contrato Node × Rust verde, teste SQLite equivalente verde (quando há escrita), e nenhuma duplicação de lógica entre os runtimes.

---

## 6. Critério para retirar o Express

- [ ] Todos os grupos migrados.
- [ ] Todos os contratos verdes por 72 h de monitoramento.
- [ ] WebSocket nativo no Axum e `/internal/realtime/broadcast` removido.
- [ ] Nenhum recurso novo no Express (só correções urgentes, por decisão do ADR-017).
- [ ] `server.ts` reduzido a toolchain do frontend (Vite) ou removido.
- [ ] `docs/referencia/backend-map/` e este checklist atualizados.

---

## 7. Regras de trabalho (anti-retrabalho)

1. **Cada grupo migra inteiro** — sem duplicar lógica Express × Axum.
2. **Contrato antes da troca** — script de equivalência verde primeiro, flag depois.
3. **Um escritor por domínio** — o lease do ADR-008 decide quem escreve no SQLite.
4. **Nenhuma feature nova no Express** (ADR-017).
5. **Este checklist é atualizado pelos scripts**, não à mão.
