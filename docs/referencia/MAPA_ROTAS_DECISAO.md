# Mapa de decisão das rotas do backend

**Data:** 2026-12-15 · **Escopo:** 490 declarações de rota (+4 `app.*`) em ~25 routers.
**Método:** extração das declarações + busca de chamadores no repositório + análise de sobreposições funcionais. Nenhuma rota foi removida.

## Números do inventário

| Métrica | Valor |
|---|---:|
| Declarações | 490 |
| Endpoints únicos (método+caminho) | 490 |
| Caminhos únicos | 429 |
| USED (chamados por código) | 460 |
| WEAK (chamada indireta verificada) | 7 |
| INTERNAL / TEST-only / DOC-only | 4 / 4 / 8 |
| NO-CALLER-FOUND | 7 |
| Caminhos com mais de uma declaração | 57 (36 pares GET+POST legítimos) |

**Conclusão:** quase todas as rotas são necessárias. A poda possível é pequena (~7 sem chamador + 8 só documentadas), sempre com confirmação de contrato externo, mobile e webhooks.

## Candidatos a depreciação (marcar, não apagar sem confirmação)

- **Sem chamador:** `POST /control-plane/proactivity/suggest`, `GET /control-plane/memory/summaries/:sessionId`.
- **Só documentação:** `/brain/mcp/runtime`, `/maestro/playbooks`, `/maestro/excel-dashboard`, `/remote/notification|upload|battery`, `/assistant/notifications/ack-all`, `/assistant/mobile/action-card`.
- **Só testes:** `/agents/:role/references`, `/assistant/automations/webhook/:id`, `/intelligence/executive-report`, `/models/huggingface/install`.
- **Confirmar antes:** callbacks OAuth, `/mock/*`, `/assistant/metrics`, `/assistant/mobile/devices(+revoke)`, `/media/videos/:jobId/file`, `/companion/script`, `/brain/infra/diagnostics`.

## Sobreposições funcionais (10 grupos)

Classificação de consolidação: **SEGURO** (interno), **CONFIRMAR** (contrato externo/mobile), **MANTER** (semântica distinta).

| Grupo | Exemplos | Relação | Consolidação |
|---|---|---|---|
| Voz/TTS | `/voice/tts`, `/voice/tts/sentences`, `/voice/engines`, `/voice/local-models`, `/voice/converse` × WS `live.*` | redundância de motores | CONFIRMAR |
| Memória/contexto | `/brain/memories`, `/memory/*`, `/assistant/brain/memories`, `/workspace/.../memory`, `/agents/:role/memories` | 5 stores distintos | CONFIRMAR |
| Saúde/diagnóstico | `/health`, `/system/health`, `/control-plane/health`, `/info`, `/system/metrics`, `/diagnostics-bundle`, `/python/status` × `/system/sidecar` | redundantes | CONFIRMAR |
| Credenciais | `/models/vault` × `/settings/provider-keys` | mesma tabela | CONFIRMAR |
| Pareamento | `/mobile/pair`, `/assistant/mobile/pair/*`, `/companion/*`, `/devices/pair/*` | 3 stacks | CONFIRMAR |
| Aprovações | 4 endpoints `decide` (system, control-plane, coding, automation) | semântica divergente | CONFIRMAR |
| Assistant × Maestro | playbooks, excel-dashboard, fila offline, entrada de comando | equivalentes/complementares | SEGURO (2) / CONFIRMAR (2) |
| Estúdios/artefatos | containers, planilhas, namespace, backup SQLite (`/system/backup` × `/brain/backup`) | parcialmente redundantes | MANTER/CONFIRMAR |
| MCP | `/mcp/servers*`, `/mcp/runtime`, `/control-plane/mcp`, `/mcp/reload` | complementares | CONFIRMAR |
| Hardware/Update | `/models/hardware` × `/system/hardware-profile`, `/system/check-release` × `/update-check` | redundantes | CONFIRMAR |

## Ordem de avaliação recomendada

1. **Memória/contexto** — definir a fonte única por escopo antes de tocar em rotas.
2. **Pareamento/companion** — unificar no `companionPairingEngine` persistente.
3. **Credenciais de provedores** — escolher uma API (`/models/vault` ou `/settings/provider-keys`) e transformar a outra em alias.
4. **Aprovações** — consolidar no `decideApproval` do toolGateway (é o único que executa a capability).
5. **Voz** — unificar o pipeline conversacional e deixar TTS/STT como transporte.

## Impacto no plano da Fase 4

- Migrar para Axum **apenas a superfície canônica** de cada domínio; não portar duplicatas.
- Ordem dos domínios ajustada: primeiro os sem sobreposição (`system` já em andamento, `intelligence`, `skills`, `notebooks`), e só depois os consolidados (`memory`, `pairing`, `providers`, `approvals`, `voice`).
- Toda consolidação é mudança de produto: exige ADR próprio e confirmação de contrato externo.
