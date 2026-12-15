# ADR-011 — Consolidação das credenciais de provedores

**Status:** Proposto · 2026-12-15
**Grupo:** Credenciais ([`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md), §"Sobreposições funcionais")
**Regra desta decisão:** nenhuma rota é removida antes de fachada publicada + confirmação do dono do frontend/cookie. Nenhuma credencial é migrada nesta fatia.

---

## 1. Contexto e evidência

Duas APIs HTTP escrevem na **mesma tabela** `provider_vault_keys` (`server/brain/models.ts:964`, repositório `server/brain/repos/vaultRepo.ts`), com modelos de endereçamento diferentes.

| API | Rotas (arquivo:linha) | Endereçamento | Recursos que só ela tem |
|---|---|---|---|
| **`/settings/provider-keys`** | GET `:493`; PUT `:provider` `:498`; POST `:provider/test` `:596`; POST `/health` `:634`; POST `:provider/default` `:698`; DELETE `:provider` `:723` | Por **provedor**, com `keyId = session_${providerId}` fixo (`modelsRouter.ts:525`) | Validação de `base_url` (519), probe do modelo default (537-566), payload agregado `buildSessionProviderKeysPayload`, cookie HttpOnly `calmon_provider_vault` (`server/providers/providerEngine.ts:169`), limite diário de tokens (584-586), health em lote |
| **`/models/vault`** | GET `:736`; POST `:757`; DELETE `:keyId` `:810`; POST `:keyId/default` `:817`; POST `:keyId/test` `:828` | Por **`key_id`** (PK da tabela), aceita id arbitrário (`:780-784`) e múltiplas chaves por provedor | CRUD genérico do recurso, listagem com `last_tested_at`/`last_test_status`, teste por `key_id` |

**Chamadores reais no frontend:**

- `/models/vault`: `src/services/api/models.ts:239,261,274,285,296`; UI `src/features/models/KeyVaultManager.tsx` (listar, cadastrar com `key_id` livre, testar, definir default, remover).
- `/settings/provider-keys`: `src/services/api/models.ts:388,397,421,461,492,505`; usado pela configuração de provedores.

**Achados relevantes:**

- As duas APIs chamam o mesmo repositório: `store.upsertProviderVaultKey` em `modelsRouter.ts:569` e `:787`; `listProviderVaultKeys` em `:738`; `deleteProviderVaultKey` em `:730` e `:812`; `setDefaultProviderVaultKey` em `:819`. Portanto uma escrita em uma API é visível na outra.
- O frontend envia `?scope=account|global` em delete/test (`models.ts:274,296`), mas os handlers **ignoram `req.query.scope`** e usam sempre `ownerUserId` (`modelsRouter.ts:810-815,828-830`). O parâmetro é contrato morto; **requer verificação** se há intenção de cofre global.
- `session_${providerId}` é uma convenção da API de settings; `/models/vault` pode criar ids diferentes para o mesmo provedor. Hoje podem coexistir várias linhas do mesmo provedor, e `is_default` é por usuário (`vaultRepo.ts:312-314`).
- O cookie HttpOnly é sincronizado nas duas APIs (`modelsRouter.ts:583,799,813,824`) e consumido na resolução de credencial do servidor.

## 2. Opções

| Opção | Descrição | Prós | Contras |
|---|---|---|---|
| **A. Manter APIs paralelas como aliases** | As duas continuam donas da mesma tabela | Zero risco imediato | Duas semânticas de id, validações diferentes, risco de sobrescrita silenciosa |
| **B. Unificar em uma API canônica** | Uma API assume todo o CRUD; a outra é removida | Um contrato | Quebra a UI que usa a outra; perde recursos exclusivos se não forem portados |
| **C. Fachada de compatibilidade** | Uma API canônica por recurso; a outra delega, preservando payload | Unifica a semântica sem quebrar UI | Exige portar validações e mapear provider ↔ key_id |

## 3. Decisão proposta

**Adotar a Opção C, com `/models/vault` como API canônica de credenciais e `/settings/provider-keys` como fachada orientada a provedor.**

Justificativa pela propriedade dos dados e uso real:

- `provider_vault_keys` é endereçada por **`id`/`key_id`** (PK) e admite múltiplas credenciais por provedor; `/models/vault` endereça exatamente o recurso pela PK (`modelsRouter.ts:780-784`). `/settings/provider-keys` assume uma única chave por provedor (`session_${providerId}`) e não consegue representar a cardinalidade real da tabela.
- `KeyVaultManager.tsx` usa `/models/vault` para listar, criar, testar, definir default e remover; é a UI que exibe o recurso inteiro.
- A fachada `/settings/provider-keys` mantém o contrato por provedor, mas deve **delegar** ao mesmo serviço de vault e preservar as garantias exclusivas: validação de URL, probe de modelo, health, cookie e limite diário.

## 4. Plano de migração seguro

1. **Fase 0 — testes de contrato atuais:** fixtures de GET/PUT/DELETE/test/default/health das duas APIs; verificar que ambas leem a mesma linha após escrita.
2. **Fase 1 — serviço compartilhado:** extrair `ProviderVaultService` (sobre `vaultRepo`) com: validação de URL, probe de modelo, sincronização do cookie, teste e health. As duas rotas passam a chamar o serviço; nenhum payload muda.
3. **Fase 2 — fachada:** `/settings/provider-keys/:provider` mapeia `provider` → chave default/ativa do usuário e delega; `/models/vault` continua sendo o CRUD por `key_id`.
4. **Fase 3 — depreciação:** após uma release sem chamadas diretas ao repositório pelas rotas, marcar `/settings/provider-keys` como `Deprecated` no OpenAPI, mantendo-a até a UI de Settings migrar.
5. **Testes de contrato obrigatórios:**
   - salvar por `/models/vault` → GET em `/settings/provider-keys` reflete a chave; salvar por settings → GET em vault reflete;
   - remover por uma API → a outra deixa de listar; default é único por usuário;
   - segredo nunca retorna em claro; `masked_key` consistente;
   - `base_url` inválida → 400 nas duas;
   - `?scope=global` (hoje ignorado) → decisão explícita: 400 ou implementação; não manter silencioso.

## 5. Confirmação externa necessária antes de remover

- **Nenhum contrato mobile, webhook ou OAuth** foi encontrado para este grupo. Os consumidores são a UI web e o cookie HttpOnly.
- Confirmar com o dono do frontend de Settings e da Central de Modelos (`src/services/api/models.ts`, `KeyVaultManager.tsx`) qual superfície deve permanecer.
- Confirmar com o dono do fluxo de autenticação se `calmon_provider_vault` pode ser emitido por uma única rota antes de desligar a outra.
- Se existir intenção de cofre `global`, isso é decisão de produto: hoje o parâmetro é ignorado. Requer verificação antes de qualquer remoção.

## 6. Consequências e riscos

**Positivas:** uma semântica de id (PK `key_id`); múltiplas chaves por provedor preservadas; validações e health portados para um único serviço; fim da escrita concorrente em duas rotas com regras diferentes.

**Negativas e riscos:**
- A fachada de settings pode ficar complexa ao mapear `provider` → `key_id`. Mitigação: helper único e testes de contrato.
- `?scope=global` ignorado é uma divergência de contrato real. Mitigação: decidir explicitamente (400 documentado ou implementação) antes da depreciação.
- Duas UIs podem definir defaults diferentes. Mitigação: `setDefaultProviderVaultKey` já zera os demais (`vaultRepo.ts:312-314`); testar concorrência.
- Se a fachada for removida antes da migração da UI, Settings quebra. Mitigação: depreciação só após telemetria zerar.

## 7. Alternativas rejeitadas nesta proposta

| Alternativa | Motivo |
|---|---|
| Manter as duas (A) | Mesma tabela, dois modelos de id e regras de validação divergentes; risco de sobrescrita. |
| Escolher `/settings/provider-keys` como canônica | Não representa múltiplas chaves por provedor e endereça por convenção (`session_${provider}`), não pela PK. |
| Remover `/settings/provider-keys` agora (B) | A UI de Settings e o contrato do cookie ainda dependem dela. |

## 8. Referências

- [`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md) — grupo Credenciais ("mesma tabela").
- [`ADR-008-PROTOCOLO-SQLITE.md`](./ADR-008-PROTOCOLO-SQLITE.md) — `provider_vault_keys` e ownership do `brain.db`.
- [`PROVEDORES_E_TOOLS.md`](./PROVEDORES_E_TOOLS.md) — provedores externos suportados.
- Código: `server/routes/modelsRouter.ts`, `server/brain/repos/vaultRepo.ts`, `server/brain/models.ts`, `server/providers/providerEngine.ts`, `src/services/api/models.ts`, `src/features/models/KeyVaultManager.tsx`.
