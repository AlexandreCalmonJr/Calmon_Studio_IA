# ADR-012 — Consolidação das aprovações

**Status:** Proposto · 2026-12-15
**Grupo:** Aprovações ([`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md), §"Sobreposições funcionais")
**Regra desta decisão:** nenhuma rota é removida antes de fachada publicada + confirmação do dono do contrato mobile. Nenhuma aprovação pendente é migrada nesta fatia.

---

## 1. Contexto e evidência

O MAPA identifica **quatro endpoints `decide`** com semântica divergente. A inspeção confirma que apenas um executa a capability aprovada.

| Rota | Declaração | O que faz de fato | Executa capability? | Auditoria |
|---|---|---|---|---|
| `POST /approvals/:id/decide` | `server/routes/systemRouter.ts:484-496` | Exige `requireRole('admin')`; procura em `serverState.approvals`; muda `status`; persiste o namespace `approvals` | **Não** | Não registra entrada de auditoria |
| `POST /control-plane/approvals/:id/decide` | `server/control-plane/controlPlaneRouter.ts:353-369` | Chama `decideApproval` (`server/control-plane/toolGateway.ts:283-343`) | **Sim**: `invokeCapability` em `toolGateway.ts:327` com `approvalId`, input e contexto | Sim (reject em `toolGateway.ts:300-310`; execução registra `execution`) |
| `POST /coding/approvals/:id/decide` | `server/routes/studiosRouter.ts:150-158` | Procura em `serverState.approvals`; muda `status`; persiste | **Não** | Não |
| `POST /assistant/automations/decide` | `server/routes/assistantAutomationRoutes.ts:218-242` | `id` vem do **body**, não da URL; grava/atualiza a tabela `assistant_automations` | **Não** (é decisão de regra de automação) | Não |

**Achados relevantes:**

- `decideApproval` é o único que valida `status === 'pending'` (`toolGateway.ts:292`), executa a capability e grava `decidedAt`/`decidedBy`/`reason`/`execution` (`:294-340`).
- `/coding/approvals/:id/decide` devolve `{ status: 'approved' }` mesmo quando o id **não existe** (`if (item)` em `studiosRouter.ts:153`); é um falso sucesso.
- `/approvals/:id/decide` e `/coding/approvals/:id/decide` só alteram o status: a capability fica pendente de execução, com estados divergentes dos gravados por `decideApproval`.
- `/assistant/automations/decide` opera outro recurso (`assistant_automations`), com outro id e outro payload (`decision`, `rule`). Não é o mesmo agregado de aprovação.
- `POST /companion/commands/:id/decide` (`voiceCompanionRouter.ts:550-583`) também se chama `decide`, mas decide comando remoto (`serverState.remoteCommands`), não aprovação. Fica fora deste grupo.

**Chamadores no frontend:**

- `/approvals/:id/decide`: `src/services/api/security.ts:16`, `src/services/api/workspace.ts:30`.
- `/control-plane/approvals/:id/decide`: `src/services/api/opsCenter.ts:492`, `src/features/assistant/hud/AssistantHudView.tsx:2619,2678`.
- `/coding/approvals/:id/decide`: `src/services/api/coding.ts:110`.
- `/assistant/automations/decide`: `src/services/api/opsCenter.ts:562`, `AssistantHudView.tsx:2620,2679`, `src/features/mobile/MobileCompanionShell.tsx:220`.

## 2. Opções

| Opção | Descrição | Prós | Contras |
|---|---|---|---|
| **A. Manter APIs paralelas como aliases** | Cada rota continua com sua semântica | Zero risco imediato | Três estados diferentes para a mesma aprovação; capability aprovada mas não executada |
| **B. Unificar em uma API canônica** | Só `/control-plane/approvals/:id/decide`; remover as demais | Uma semântica e uma execução | Quebra HUD, workspace, coding e mobile se remover direto |
| **C. Fachada de compatibilidade** | `/control-plane/approvals/:id/decide` é canônica; as outras delegam a `decideApproval` com payload adaptado | Consistência sem quebrar clientes | Exige mapear `action` × `decision` × `id` no body |

## 3. Decisão proposta

**Adotar a Opção C, com `decideApproval` (`server/control-plane/toolGateway.ts:283`) como fonte canônica, exposta por `/control-plane/approvals/:id/decide`.**

Justificativa pela propriedade dos dados e uso real:

- É o único caminho que possui o agregado completo da aprovação (capability, input, contexto, execução, undo) e que **executa** o que foi aprovado.
- É o único com idempotência básica (`status !== 'pending'` → erro) e trilha de auditoria.
- O HUD do assistente já usa essa rota quando a aprovação é do control-plane (`AssistantHudView.tsx:2619,2678`).

`/assistant/automations/decide` **não** entra na fachada: é outro recurso (regra de automação), não uma aprovação de capability. Deve ser documentado como distinto e, se possível, renomeado para `/assistant/automations/:id/decide` (id na URL) em uma mudança compatível.

## 4. Plano de migração seguro

1. **Fase 0 — testes de contrato atuais:** para cada rota, capturar payload de request/response e o efeito no store.
2. **Fase 1 — fachadas:**
   - `/approvals/:id/decide` valida `ApprovalDecideSchema` e chama `decideApproval` com o ator da sessão; resposta mantém `{ status, id }`.
   - `/coding/approvals/:id/decide` idem, sem exigir admin (mantém a regra atual) e retornando 404 quando o id não existir.
   - `/assistant/automations/decide` permanece separado, com teste que comprove que não toca `serverState.approvals`.
3. **Fase 2 — telemetria:** contar chamadas por rota; mapear clientes (web HUD, workspace, coding, mobile).
4. **Fase 3 — depreciação:** após uma release sem chamadas fora da fachada, marcar as rotas antigas como `Deprecated` no OpenAPI.
5. **Testes de contrato obrigatórios:**
   - aprovar por cada fachada executa a capability **exatamente uma vez** e grava `execution`;
   - segunda decisão → 409 (`approval_approved`/`approval_rejected`), nunca reexecuta;
   - rejeitar por fachada não executa a capability;
   - id inexistente → 404 (corrige o falso sucesso de `/coding/approvals`);
   - `/assistant/automations/decide` grava `assistant_automations` e não altera `serverState.approvals`.

## 5. Confirmação externa necessária antes de remover

- **Mobile companion:** `MobileCompanionShell.tsx:220` chama `/assistant/automations/decide`. O dono do contrato mobile precisa confirmar payload (`id`, `decision`, `rule`) antes de qualquer mudança nessa rota.
- **Web/HUD:** confirmar com o dono do HUD (`AssistantHudView.tsx`) e das telas de coding/workspace qual rota cada fluxo deve usar após a fachada.
- **Webhooks/OAuth:** nenhum consumidor externo foi encontrado para este grupo.
- Aprovações pendentes gravadas no namespace `approvals` devem ser preservadas; a fachada lê o mesmo `serverState.approvals` (`toolGateway.ts:278-280`), sem migração.

## 6. Consequências e riscos

**Positivas:** uma única semântica de decisão; capability sempre executada após aprovação; auditoria e idempotência consistentes; elimina o falso sucesso do coding.

**Negativas e riscos:**
- Mudar `/approvals/:id/decide` para executar a capability pode disparar efeitos reais que hoje não acontecem. Mitigação: testes com capability de teste e rollback por flag de fachada.
- `requireRole('admin')` existe só em `/approvals`; as outras rotas têm regras diferentes. A fachada deve preservar a regra de cada rota na fase 1 para não ampliar permissões.
- O payload de `/assistant/automations/decide` é diferente; não deve ser forçado no molde de aprovação.
- Aprovações antigas com `capabilityId` inválido podem falhar na execução via fachada. Mitigação: retornar erro explícito e manter o status pendente em caso de falha.

## 7. Alternativas rejeitadas nesta proposta

| Alternativa | Motivo |
|---|---|
| Manter as quatro rotas (A) | Três estados divergentes para o mesmo agregado; aprovação sem execução. |
| Escolher `/approvals/:id/decide` como canônica | Não executa a capability; é apenas mutação de status. |
| Remover as rotas antigas agora (B) | HUD, coding, workspace e mobile ainda as usam. |

## 8. Referências

- [`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md) — grupo Aprovações e ordem de avaliação ("consolidar no `decideApproval` do toolGateway").
- Código: `server/control-plane/toolGateway.ts`, `controlPlaneRouter.ts`, `server/routes/systemRouter.ts`, `studiosRouter.ts`, `assistantAutomationRoutes.ts`, `voiceCompanionRouter.ts`, `src/features/assistant/hud/AssistantHudView.tsx`, `src/services/api/opsCenter.ts`, `security.ts`, `workspace.ts`, `coding.ts`.
