# Agentes & Skills · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Centro de agentes, editor de skills e loja de packs. |
| **Dono / arquivos** | `src/features/agents/` (centro, criador, playground, pacote, rotas, skills, templates); `src/features/skills/`; `src/features/store/` (parte de packs); `src/services/agents/{agentCoreEngine,agentRules,agentSync,agentTemplates,multiOrchestrator}.ts`; `src/services/api/{agents,skills,packs}.ts`. |
| **Entradas/saídas** | Telas de definição, edição e distribuição de agentes e skills. |
| **Depende de / é consumido por** | API do 4a / consumido pelo 10 Shell. |
| **Evidência de pronto** | `src/services/agents/*.test.ts`; `npm run typecheck`; `npm run lint:a11y`. |
| **Status** | `estável` no legado; port para o frontend 4.0 pendente · 2026-12-21 |
