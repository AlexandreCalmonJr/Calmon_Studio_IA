# Segurança & Aprovações · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | A tabela de auditoria. |
| **Dono / arquivos** | `server/brain/models.ts`, `server/system/`, `systemRouter`. |
| **Entradas/saídas** | Evento de ação → linha de auditoria imutável (quem, o quê, quando, resultado). |
| **Depende de / é consumido por** | Núcleo (schema/lease) / 9b (métricas leem por API). |
| **Evidência de pronto** | `contract:sqlite:security`. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `audit_logs` | trilha de auditoria append-only | só o 9a |

## Notas

- Nenhum outro módulo escreve nesta tabela; eles publicam eventos.
- A retenção/limpeza de auditoria é uma decisão aberta (não há rota de delete).
