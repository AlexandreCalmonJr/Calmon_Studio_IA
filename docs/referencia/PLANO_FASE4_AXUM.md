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
