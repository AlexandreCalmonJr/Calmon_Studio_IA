# Agentes & Skills · Regras de negócio

Extraídas do código e dos testes em 2026-12-21. ID: `RN-AG-<n>`.

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-AG-001 | Agente é escopado por dono | Acesso a agente de outro usuário → recusa | `server/agents/agentOwnerScope.ts` | `agentOwnerScope.test.ts` | implementada · testada |
| RN-AG-002 | Pacote de agente tem hash e migração | Pacote SOUL/MEMORY/SKILL alterado → hash recalculado e migração versionada | `agentPackagePrompt.ts`, `agentPackagesMigration.ts` | `agentPackagePrompt.test.ts`, `agentPackagesMigration.test.ts` | implementada · testada |
| RN-AG-003 | Skill só entra no contexto se ativada | Skill não atribuída ao agente → não entra no prompt | `server/agents/skillActivation.ts` | `skillActivation.test.ts` | implementada · testada |
| RN-AG-004 | Orçamento de contexto e de iteração | Prompt acima do orçamento → truncamento controlado; iterações acima do limite → run encerra | `contextBudget.ts`, `iterationBudget.ts` | `contextBudget.test.ts`, `iterationBudget.test.ts` | implementada · testada |
| RN-AG-005 | Ferramenta obedece à política do agente | Chamada fora da allowlist → recusada | `server/agents/agentToolPolicy.ts` | `agentToolPolicy.test.ts` | implementada · testada |
| RN-AG-006 | Kill switch interrompe | Kill switch ligado → nova ferramenta/iteração recusada | `killSwitchGuard.ts` | `killSwitchGuard.test.ts` | implementada · testada |
| RN-AG-007 | Referência de pacote só de origem permitida | Referência a caminho fora da origem permitida → recusada | `agentPackageReferenceOrigin` | `agentPackageReferenceOrigin.test.ts` | implementada · testada |
| RN-AG-008 | Fallback quando o modelo falha | Provedor não responde → agente cai no fallback configurado | `agentFallback.ts` | `agentFallback.test.ts` | implementada · testada |
| RN-AG-009 | Blueprint é gerado, não editado à mão | Alteração em `agentBlueprints.generated.ts` → deve vir de `scripts/agent-blueprints` | `server/agents/agentBlueprints.generated.ts` | `npm run audit:agents` | implementada · sem prova automatizada no gate padrão |
| RN-AG-010 | Instalação de pack é versionada | Instalar/atualizar pack → registro em `installed_packs` com versão | `server/routes/packsRouter.ts`, `repos/packsRepo.ts` | `contract:axum:packs` | implementada · prova de contrato |
| RN-AG-011 | Pacote de agente é exportável/restaurável | Export → arquivo; restore → volta o pacote anterior | `agentsRouter` (`/package`, `/package/restore`) | `agentPackagesRouter.test.ts` | implementada · testada |

## Dívidas expostas

- RN-AG-009 só é verificada se o script de auditoria rodar no CI; hoje não está no gate padrão.
