# 1 · Núcleo

**Camada:** L0 (Kernel) · **Status:** rascunho acordado · **Depende de:** nada · **É usado por:** todos os módulos.
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Garantir identidade, sessão, criptografia, persistência SQLite e configuração para todos os módulos. |
| **Fronteira** | Não tem regra de produto: não gera artefato, não fala com provedor de IA, não conhece agentes, chat nem estúdios. |
| **API pública** | `authRouter`; base do `systemRouter`; `vaultSecret` (AES-256-GCM); `serverState`/`requireAuth`; `sqliteBrainStore` + `brainStoreFacade`; `securityHeaders`, `corsAllowlist`, `rateLimiter`, `redaction`, `csrfOriginGuard`; no Rust `vault_crypto`, `path`, `query`, `recovery`, `write_support`, `writer_lease`. |
| **Dados** | `auth_users`, `auth_sessions`, `brain_identity`, `brain_profiles`, `app_state_snapshots`; coordena schema/migrações versionadas e o lease de escritor. Detalhe em [`dados.md`](./dados.md) quando escrito. |
| **Eventos** | Publica `auth.session.created`, `auth.session.revoked`, `settings.changed`, `vault.key.updated`. Não consome nenhum. |
| **Dependências** | Nenhuma dos módulos 2–10. Só bibliotecas externas. |
| **Pronto** | Testes de `auth`/`state`/`security` verdes; contratos `contract:axum:auth` e `contract:vault-crypto` fechados; schema versionado com recuperação de corrupção; nenhum módulo importa arquivo interno do Núcleo. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras de negócio do kernel (RN-NUC-*) | rascunho |
| [`node.md`](./node.md) | Express: `authRouter`, `systemRouter`, `server/state`, `server/security` | rascunho |
| [`rust.md`](./rust.md) | `calmon-storage` (vault, lease, path, query, recovery) + rotas de auth | rascunho |
| [`dados.md`](./dados.md) | 5 tabelas, repositórios, migrações, lease | rascunho |
| [`frontend.md`](./frontend.md) | `features/auth`, base de `features/settings` | rascunho |
| [`contratos.md`](./contratos.md) | `contract:axum:auth`, `contract:vault-crypto`, `contract:sqlite:*` | rascunho |
| [`testes.md`](./testes.md) | gates de unit/server/e2e e cobertura por contrato | rascunho |

## Decisões

- A cripto do cofre é do Núcleo; a regra de provedor e a tabela `provider_vault_keys` são do módulo 5.
- O Núcleo coordena a ordem das migrações; cada módulo é dono das suas tabelas.

## Aberto

- `provider_vault_keys` fica no 5 mesmo? (proposta: sim)
- Migrações: centralizadas em `sqliteBrainSchema` ou uma por módulo, com o Núcleo só ordenando?
- `systemRouter`: o corte por prefixo com o `9b` ainda não foi feito.
