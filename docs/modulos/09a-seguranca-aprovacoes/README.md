# 9a · Segurança & Aprovações

**Camada:** L4 (Borda) · **Status:** rascunho acordado · **Depende de:** 1 Núcleo (observa os demais por evento) · **É usado por:** ninguém (só o 10 Shell exibe).
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Governar e vigiar: aprovação humana, Sentinel/SOC, auditoria, RBAC, quotas e resposta a incidente. Decide e registra; não executa. |
| **Fronteira** | Não executa ação de produto nem escreve dado de outro módulo. Não é importado por ninguém. A execução privilegiada é do 11 (futuro). |
| **API pública** | `securityRouter` (`/security/*`); rotas de aprovação, auditoria e kill switch no `systemRouter`; no Rust `security.rs`, `system.rs`. |
| **Dados** | `audit_logs`. Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `notification.created`, `audit.appended`, `approval.decided`. Consome todos os eventos do sistema. |
| **Dependências** | 1 Núcleo. |
| **Pronto** | Auditoria completa e imutável; aprovação com escopo de dono; RBAC testado; quotas aplicadas; kill switch efetivo; diagnóstico sanitizado. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-SEG-*) | rascunho |
| [`node.md`](./node.md) | Express: security, approvações, audit, kill switch | rascunho |
| [`rust.md`](./rust.md) | `security.rs`, `system.rs` | rascunho |
| [`dados.md`](./dados.md) | `audit_logs` | rascunho |
| [`frontend.md`](./frontend.md) | features security/approvals | rascunho |
| [`contratos.md`](./contratos.md) | `contract:*` de security e system | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- **4c decide a política; 9a mostra, notifica e audita.** A caixa de aprovação humana é daqui.
- Auditoria é append-only e só o 9a escreve.
- Firewall e execução privilegiada serão do 11; o 9a define a intenção e as regras.

## Aberto

- O `systemRouter` ainda mistura Núcleo, 9a, 9b e 9c; o corte por prefixo não foi feito.
- Central de Segurança futura (SOC + incidentes + firewall) terá subfichas próprias quando a L4 for implementada.
