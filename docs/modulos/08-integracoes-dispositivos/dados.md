# Integrações & Dispositivos · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As 2 tabelas de dispositivo e canal. |
| **Dono / arquivos** | `server/brain/models.ts`, repositórios de mobile/canais. |
| **Entradas/saídas** | Dispositivo pareado (token, validade, revogação) e binding de canal (provedor, configuração). |
| **Depende de / é consumido por** | Núcleo (schema/lease) / 2 (entrega), 9a (auditoria). |
| **Evidência de pronto** | `contract:sqlite:integrations`, `contract:sqlite:sync`. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `paired_devices` | dispositivos pareados, token e validade | `mobile`/`voiceCompanion` |
| `channel_bindings` | canais conectados por dono | `integrationsEngine` |

## Notas

- O token do companion não fica em claro na tabela; segue a regra do Núcleo (hash/cripto).
- Sessões de sync são idempotentes por chave, não por linha nova.
