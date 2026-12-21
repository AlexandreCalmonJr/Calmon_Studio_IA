# 4c · Control Plane

**Camada:** L2 (Interação) · **Status:** rascunho acordado · **Depende de:** 1 Núcleo · **É usado por:** 4b Workflows & Execuções (e qualquer executor futuro).
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Decidir o que pode ser feito: registro de capacidades, política, aprovação, idempotência, orçamento, undo e kill switch. |
| **Fronteira** | Não executa nada, não conversa com o usuário e não audita. Recebe um pedido, responde `allow`/`deny`/`ask` e registra a decisão. |
| **API pública** | `controlPlaneRouter` (`/control-plane/*`); `capabilityRegistry`, `policyEngine`, `commandRegistry`, `idempotency`, `pendingIntentStore`, `autonomyGovernor`, `contextService`; no Rust `control_plane.rs` + `control_plane_manifest.json`. |
| **Dados** | Nenhuma das 47 tabelas. Hoje usa estado em memória (approvals, undo, idempotência) — persistência própria é item aberto. |
| **Eventos** | Publica `approval.requested`, `approval.decided`, `capability.denied`. Consome `run.*` (para orçamento e undo), `auth.session.*`. |
| **Dependências** | 1 Núcleo. |
| **Pronto** | Persistência de aprovação/idempotência/undo; manifesto do control plane gerado e verificado; política com testes adversariais; nenhum executor com caminho fora do 4c. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-CP-*) | rascunho |
| [`node.md`](./node.md) | Express: `server/control-plane` | rascunho |
| [`rust.md`](./rust.md) | `control_plane.rs` + manifesto | rascunho |
| [`dados.md`](./dados.md) | Sem tabela própria; persistência pendente | rascunho |
| [`contratos.md`](./contratos.md) | `contract:axum:control-plane`, `gen:control-plane-manifest` | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

Sem `frontend.md`: o 4c não tem tela própria. A caixa de aprovação humana é do 9a.

## Decisões

- **4c decide; 9a mostra e audita.** A fila de aprovação visível ao humano é do 9a.
- O 4c é reutilizável por qualquer executor (workflow, coding agent, app de estúdio, comando remoto). Por isso não pode importar o 4b.
