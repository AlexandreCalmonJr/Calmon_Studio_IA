# Modelos, Provedores & Voz · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | O cofre de chaves de provedor e a telemetria de saúde. |
| **Dono / arquivos** | `server/brain/models.ts` (DDL), `repos/vaultRepo.ts`, `providerEngine.ts`. |
| **Entradas/saídas** | Chave criptografada, metadados e última medição por provedor. |
| **Depende de / é consumido por** | Núcleo (cripto e schema) / 2, 4, 6, 7 (usam o provedor). |
| **Evidência de pronto** | `contract:sqlite:models`, `contract:rust-writes:models-vault`. |
| **Status** | `paridade` parcial · 2026-12-21 |

## Tabela `provider_vault_keys`

| Coluna | Conteúdo |
|---|---|
| `provider` | nome do provedor |
| `encrypted_api_key` | chave cifrada (AES-256-GCM) |
| `masked_key` | versão mascarada para exibir |
| `base_url` | endpoint validado (HTTPS) |
| `default_model` | modelo padrão do provedor |
| `is_default` | provedor padrão |
| `last_tested_at`, `last_test_status`, `last_test_message` | última sondagem |
| `last_latency_ms`, `last_status_code` | latência e status HTTP medidos |

## Notas

- O segredo do cofre (`vault-pin.secret`) não fica no banco: fica em `SQLITE_DATA_DIR` (regra RN-NUC-007).
- A cota diária de chaves (`tokenQuotaManager`) usa estado persistido no SQLite; ver `contract:sqlite:models`.
