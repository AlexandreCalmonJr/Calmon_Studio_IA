# Relatório de Validação do Backend (Fases 4/5)

- **Data:** 2026-12-16 · **Commit:** `b81cc25` (árvore limpa)
- **Ambiente:** Windows, Node 26, Rust 1.100, PATH com `~/.cargo/bin`
- **Escopo:** contratos `contract:*`, `cargo test` (workspace e Tauri), typecheck, unit e E2E desktop
- **Logs completos:** `bench-results/validation-2026-12-16T15-00-06/` e `bench-results/validation-extras-2026-12-16T15-09-58/`

## Classificação dos scripts `contract:*`

| Classe | Scripts |
| --- | --- |
| Axum HTTP | `contract:axum:*` (27: system, health, session, skills, notebooks, media, workflows, workspace, intelligence, knowledge, packs, maestro, sync, remote-control, studios, studio-extensions, agents, chat, security, models, voice, assistant, brain, integrations, control-plane, auth, frontdoor) |
| SQLite equivalência | `contract:sqlite:*` (18) |
| Rust writes | `contract:rust-writes:*` (17) |
| Outros | `contract:check`, `contract:node:check` |
| Não executados | `contract:gen`, `contract:node:gen` — escrevem arquivos gerados; fora do escopo de "não alterar contratos". Os `:check` equivalentes foram executados. |

## Contratos (64)

| Script | Resultado | Evidência curta |
| --- | --- | --- |
| contract:check | BLOQUEADO | `ModuleNotFoundError: No module named 'fastapi'` (OpenAPI do worker Python); dica do script: `sidecar:install` |
| contract:node:check | PASS | Contrato Node OpenAPI em dia (32 rotas, 23 schemas) |
| contract:axum:system | PASS | update-check 200 (versões iguais, `update_available:false`) |
| contract:axum:system:health | PASS | kill-switch Axum: `global_killed:true`, `degraded` |
| contract:axum:system:session | PASS | onboarding 200 `{"completed":true}` proxy = Axum |
| contract:axum:skills | PASS | 8 rotas: 2 migradas, 6 adiadas |
| contract:sqlite:skills | PASS | 13 cenários Node ↔ Rust |
| contract:rust-writes:skills | PASS | migração controlada; quick_check final ok |
| contract:sqlite:notebooks | PASS | 8 cenários Node ↔ Rust |
| contract:rust-writes:notebooks | PASS | migração controlada; quick_check final ok |
| contract:axum:notebooks | PASS | 11 rotas: 4 migradas, 7 adiadas |
| contract:axum:media | PASS | 11 rotas: 2 migradas, 9 adiadas |
| contract:axum:workflows | PASS | 9 rotas: 2 migradas, 7 adiadas |
| contract:sqlite:workflows | PASS | 8 cenários Node ↔ Rust |
| contract:rust-writes:workflows | PASS | migração controlada; quick_check final ok |
| contract:axum:workspace | PASS | 21 rotas: 8 migradas, 5 sob flag, 8 adiadas |
| contract:sqlite:workspace | PASS | 10 cenários Node ↔ Rust |
| contract:rust-writes:workspace | PASS | migração controlada; quick_check final ok |
| contract:axum:intelligence | PASS | 3 rotas migradas |
| contract:axum:knowledge | PASS | 17 rotas: 4 leituras, 6 adiadas, 7 escritas sob flag |
| contract:sqlite:knowledge | PASS | 5 cenários Node ↔ Rust |
| contract:rust-writes:knowledge | PASS | migração controlada; quick_check final ok |
| contract:axum:packs | PASS | 6 rotas adiadas (Axum 404, Express mantém) |
| contract:sqlite:packs | PASS | 3 cenários, 16 operações equivalentes |
| contract:rust-writes:packs | PASS | quick_check final ok |
| contract:axum:maestro | PASS | 7 rotas adiadas (Axum 404/405) |
| contract:sqlite:maestro | PASS | 4 cenários, 27 operações equivalentes |
| contract:rust-writes:maestro | PASS | quick_check final ok |
| contract:axum:sync | PASS | 2 rotas: 1 migrada, 1 adiada |
| contract:sqlite:sync | PASS | 5 cenários Node ↔ Rust |
| contract:axum:remote-control | PASS | sem flag: 13/13 rotas 404 no Axum |
| contract:rust-writes:remote-control | PASS | sem flag: POST /remote/wol 404 |
| contract:axum:studios | PASS | 9 chamadas de 6 rotas adiadas |
| contract:sqlite:studios | PASS | 4 cenários, 22 operações equivalentes |
| contract:rust-writes:studios | PASS | quick_check final ok |
| contract:axum:studio-extensions | PASS | 4 rotas adiadas |
| contract:sqlite:studio-extensions | PASS | 7 cenários, 69 operações equivalentes |
| contract:rust-writes:studio-extensions | PASS | quick_check final ok |
| contract:axum:agents | PASS | 32 rotas: 8 leituras + 5 escritas, 19 adiadas |
| contract:sqlite:agents | PASS | 4 cenários Node ↔ Rust |
| contract:rust-writes:agents | PASS | domínio agents sob flag completo |
| contract:sqlite:chat | PASS | 7 cenários Node ↔ Rust |
| contract:axum:chat | PASS | 21 rotas: 5 migradas + 4 sob flag + 12 adiadas |
| contract:rust-writes:chat | PASS | quick_check final ok |
| contract:axum:security | PASS | 4 rotas adiadas |
| contract:sqlite:security | PASS | 2 cenários, 13 operações equivalentes |
| contract:rust-writes:security | PASS | quick_check final ok |
| contract:axum:models | PASS | 26 rotas: 4 migradas, 22 adiadas |
| contract:sqlite:models | PASS | 3 cenários; cópia Rust intacta (sha256) |
| contract:axum:voice | PASS | 22 rotas: 7 leituras + 2 escritas, 13 adiadas |
| contract:sqlite:voice | PASS | 2 cenários, 11 operações equivalentes |
| contract:rust-writes:voice | PASS | quick_check final ok |
| contract:axum:assistant | PASS | 46 rotas: 17 leituras + 10 escritas, 19 adiadas |
| contract:sqlite:assistant | PASS | 1 cenário, 40 operações equivalentes |
| contract:rust-writes:assistant | PASS | quick_check final ok |
| contract:axum:brain | PASS | sequência autenticada idêntica nos 3 backends |
| contract:sqlite:brain | PASS | 3 cenários, 31 operações equivalentes |
| contract:rust-writes:brain | PASS | quick_check final ok |
| contract:axum:integrations | PASS | adiadas executáveis: 400 e 501 idênticos off/on |
| contract:sqlite:integrations | PASS | 2 cenários, 15 operações equivalentes |
| contract:rust-writes:integrations | PASS | quick_check final ok |
| contract:axum:control-plane | PASS | 41 rotas: 8 migradas, 33 adiadas |
| contract:axum:auth | PASS | 24 rotas: 6 leituras migradas, 18 adiadas |
| contract:axum:frontdoor | PASS | frontdoor: proxy idêntico, SSE, upload, WS, 401/403, CORS |

## Suítes de teste

| Comando | Resultado | Evidência curta |
| --- | --- | --- |
| `cargo test --workspace` (src-rust) | PASS | 7 suítes, **498 testes, 0 falhas** |
| `cargo test` (src-tauri) | PASS | compila e executa; 0 testes definidos |
| `npm.cmd run typecheck` | PASS | `tsc --noEmit` sem erros |
| `npm.cmd run test:unit` | PASS | **655 testes, 0 falhas**, 655 pass / 0 fail |
| `npm.cmd run test:e2e:desktop` | PASS | Playwright Electron: 1 passed (19,2 s) |

## Totais

- **Contratos:** 64 → 63 PASS · 1 BLOQUEADO · **0 FAIL**
- **Suítes:** 5 → 5 PASS
- **Geral:** 69 verificações → **68 PASS · 1 BLOQUEADO · 0 FAIL**

## Falhas agrupadas por causa

1. **Dependência de ambiente Python (1):** `contract:check` não gera o OpenAPI do worker Python porque `fastapi` não está instalado no Python ativo. Não é defeito de código; `contract:node:check` passou. Ação: `npm run sidecar:install` e repetir.

## Riscos e observações

- Processos pré-existentes `calmon-desktop` (PID 10464) e `calmon-node` (PID 14160), iniciados às 14:53 antes da validação, ficaram ativos; os contratos usam portas livres e diretórios temporários, então o risco é baixo, mas não é um ambiente 100% isolado.
- O E2E desktop usou o `dist/` já presente, não um rebuild; um `dist` desatualizado poderia mascarar regressões de UI. `typecheck` cobre a fonte.
- Validação somente em Windows; Linux/macOS não foram exercitados nesta rodada.
- Sem processos órfãos ao final: nenhum `calmon-api`, `node` de contrato ou `cargo` remanescente; portas de escuta (5040, 7680) iguais ao baseline.

## Recomendação de prontidão (Fase 9)

**PRONTO COM RESSALVA.** Nenhuma falha de código encontrada: 68/69 verificações PASS, incluindo os 498 testes Rust do workspace, 655 testes unitários, typecheck, E2E desktop e o contrato de frontdoor completo. Antes da auditoria final, corrigir apenas o item bloqueado: instalar as dependências do sidecar Python (`npm run sidecar:install`) e reexecutar `npm run contract:check` em ambiente isolado, idealmente com rebuild do `dist` para o E2E.
