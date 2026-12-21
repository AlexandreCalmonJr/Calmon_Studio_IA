# Modelos, Provedores & Voz · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gestor de modelos, cofre de chaves, arena, hardware advisor e voz. |
| **Dono / arquivos** | `src/features/models/`; `src/features/hardware/`; `src/services/providers/{providerHealthMetrics,providerPingValidation,hardwareAdvisor}.ts`; `src/services/voice/`; `src/services/api/{models,hardware}.ts`; `src/services/security/secureVaultCrypto.ts`. |
| **Entradas/saídas** | Conectar provedor, testar ping, ver saúde, escolher modelo, configurar voz. |
| **Depende de / é consumido por** | API do 5 / consumido pelo 10 Shell (e pelo HUD do 2). |
| **Evidência de pronto** | `src/services/providers/*.test.ts`, `src/services/voice/*.test.ts`; `npm run typecheck`; `npm run lint:a11y`. |
| **Status** | `estável` no legado; port para o frontend 4.0 pendente · 2026-12-21 |

## Notas

- A chave nunca é guardada em claro no navegador: `secureVaultCrypto` guarda só metadados criptografados via Web Crypto (AES-GCM 256).
- O hardware advisor só recomenda; a decisão de modelo é do usuário.
