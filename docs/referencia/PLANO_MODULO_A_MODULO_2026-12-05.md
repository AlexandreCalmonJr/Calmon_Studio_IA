# Plano de correção e verificação módulo a módulo — 05/12/2026

Documento de execução derivado da
[auditoria de integração](./AUDITORIA_INTEGRACAO_FRONTEND_BACKEND_2026-12-05.md)
e da varredura funcional da §13. O objetivo é fechar os contratos quebrados e
elevar cada módulo ao mesmo nível de verificação já aplicado em `/assistente` e
nos fluxos de chat, tarefas, arquitetura, estúdios, Android, modelos e loja.

> Regra de ouro: **nenhuma correção sem teste que reproduza o problema antes.**
> Cada módulo segue o mesmo ciclo — mapear contrato → escrever teste funcional →
> corrigir → rodar regressão → atualizar documentação.

---

## 1. Estado de partida (baseline)

| Item | Estado em 05/12/2026 |
| :--- | :--- |
| Rotas canônicas | 35 |
| Módulos bloqueados por pacote (banco novo) | 10 |
| Módulos após instalar os 5 pacotes | **0 bloqueados** |
| Abas clicadas na varredura com pacotes | **134** |
| Ações de leitura acionadas | **138** |
| Respostas 5xx | **0** |
| Exceções JS / telas quebradas | **0** |
| Rotas com 4xx | **1** (`/executive-report`, 3 chamadas `intelligence/*`) |
| Suíte E2E | **8/8** dos novos specs; falha antiga só de acessibilidade |
| `tsc --noEmit` | limpo |

Ferramentas já disponíveis:

- `scripts/audit-integration.mjs` (`npm run audit:integration`)
- `tests/e2e/frontend-verification.spec.ts` (rotas + contratos)
- `tests/e2e/frontend-tabs-verification.spec.ts` (abas)
- `tests/e2e/assistant-hud.spec.ts` (HUD)
- `tests/e2e/frontend-modules.spec.ts` (módulos com pacotes)
- `tests/e2e/frontend-modules-flows.spec.ts` (fluxos funcionais)
- `docs/referencia/artefatos/modulos/modules.json` (relatório por página/aba)

---

## 2. Modelo de execução por módulo

Cada módulo é tratado como um cartão com cinco etapas fixas:

1. **Contrato** — listar método + path de cada chamada do frontend e a rota
   correspondente no backend (`file:line` nos dois lados).
2. **Teste de reprodução** — spec Playwright que falha enquanto o defeito
   existir (contrato errado, tela vazia, 4xx/5xx, ação sem efeito).
3. **Correção** — no frontend, no backend ou em ambos; sem alias improvisado
   quando a rota correta já existe.
4. **Regressão** — rodar o spec do módulo + os specs transversais
   (`frontend-verification`, `frontend-modules`) e `tsc --noEmit`.
5. **Documentação** — atualizar a auditoria e, se necessário, a ficha do módulo.

**Definition of Done (DoD) de um módulo:**

- [ ] Nenhum 4xx/5xx inesperado ao abrir a tela e ao trocar todas as abas.
- [ ] A ação principal do módulo conclui com sucesso (ou degrada com mensagem
      clara, sem tela quebrada).
- [ ] Spec do módulo cobre abertura + ação principal + caso de erro.
- [ ] `tsc --noEmit` limpo.
- [ ] `docs/referencia/...` atualizado com evidência (`file:line` e status).

---

## 3. Fases

### Fase 0 — Guardrails e ambiente (bloqueante, curta)

**Objetivo:** impedir que os mesmos defeitos voltem e padronizar o ambiente de
teste.

| # | Tarefa | Arquivo/alvo | Aceite |
| :--- | :--- | :--- | :--- |
| 0.1 | Instalar os 5 pacotes num `globalSetup` do Playwright | `config/playwright.config.ts` | Toda a suíte vê os 35 módulos destravados |
| 0.2 | Isolar artefatos do `test-results/` | specs novos | Relatório persiste em `docs/referencia/artefatos/` |
| 0.3 | Estender `contract:node:gen` para todas as rotas | `scripts/node-contract-gen.mjs` | F-01/F-02/F-03 detectados pelo contrato |
| 0.4 | Rodar `audit:integration` no CI com baseline | CI + `scripts/audit-integration.mjs` | Falha se `backendOnly`/`unusedApiExports` crescerem |
| 0.5 | Definir provedor LLM de teste (mock ou `ADMIN_PASSWORD` + fallback) | `config/playwright.config.ts` | Fluxos de chat/tarefas determinísticos |
| 0.6 | Rodar `npm run build` antes do E2E | `config/playwright.config.ts` / script | `dist/` sempre reflete o código atual |

**Saída:** baseline verde e reproduzível; nenhuma correção de produto ainda.

---

### Fase 1 — Contratos P0/P1 (quebra fluxo obrigatório)

> **Status: concluída em 05/12/2026.** `phase1-contracts.spec.ts` **5/5**.
> Evidências na §14 da auditoria.

Módulos: **auth (global)**, **mobile-companion**, **learning**,
**executive-report**, **remote**.

#### M-auth — troca de senha (F-01, P0)

> **Status: concluído.** URL corrigida em `InitialPasswordChangeModal.tsx:39`.

- **Contrato atual:** `POST /api/v1/auth/password/change`
  (`src/shared/common/InitialPasswordChangeModal.tsx:39`).
- **Backend real:** `POST /api/v1/auth/change-password`
  (`server/routes/authRouter.ts:269`).
- **Ação:** trocar a URL no modal; revisar payload (`current_password` /
  `new_password`) contra o handler; cobrir troca obrigatória no primeiro login.
- **Teste:** `tests/e2e/auth-password.spec.ts` — login, forçar
  `must_change_password`, trocar e relogar.
- **Aceite:** 200, sessão preservada e senha nova aceita no próximo login.

#### M-mobile-companion — `/api` sem `/v1` (F-04, P0)

> **Status: concluído.** As 6 chamadas usam `/api/v1/assistant/...`.

- **Contrato atual:** 6 chamadas em
  `src/features/mobile/MobileCompanionShell.tsx:65,89,128,150,173,196`.
- **Backend real:** tudo em `/api/v1` (`server.ts:368`).
- **Ação:** prefixar as 6 URLs com `/api/v1` **ou** criar alias server-side
  (`/api/...` → `/api/v1/...`) e documentar. Preferir prefixo no cliente.
- **Teste:** pareamento, diagnóstico, upload e decisão de automação via UI.
- **Aceite:** nenhuma resposta HTML de fallback; todos os endpoints retornam
  JSON com 2xx/4xx de negócio.

#### M-learning — progresso de aprendizado (F-02, P1)

> **Status: concluído.** UI usa `POST` + `completed_modules`.

- **Contrato atual:** `PUT /learning/progress` com `{ completed_ids }`
  (`src/features/learning/LearningCenterView.tsx:324-328`).
- **Backend real:** `POST /learning/progress` com `{ completed_modules }`
  (`server/routes/authRouter.ts:464-477`).
- **Ação:** alinhar método e payload; remover o `catch` silencioso que deixa o
  progresso só em `localStorage` (`:288-296`).
- **Teste:** marcar guia como concluído, recarregar e confirmar persistência no
  servidor (não só no `localStorage`).
- **Aceite:** `POST` 200 e progresso sobrevive a novo login em outro contexto.

#### M-executive-report — `intelligence/*` (F-03, P1)

> **Status: concluído.** Opção escolhida: montar com dados reais existentes.
> Implementado em `server/routes/intelligenceRouter.ts` e registrado em
> `server.ts:185`.

- **Contrato atual:** `src/services/api/studios.ts:103-115` chama
  `GET /intelligence/tech-debt/:id`, `GET /intelligence/productivity-roi` e
  `GET /intelligence/executive-report`.
- **Backend real:** **inexistente** (confirmado na §13: três 404).
- **Decisão necessária (escolher uma):**
  1. implementar `server/routes/intelligenceRouter.ts` com os três endpoints; ou
  2. reaproveitar dados já existentes (`/workspace/projects`,
     `/usage/telemetry`, `/architecture/analyze`) e montar o relatório no
     servidor; ou
  3. desabilitar a tela atrás de um estado "em breve" até existir backend.
- **Recomendação:** opção 2 (não inventar métricas); se não houver tempo, opção 3.
- **Teste:** `/executive-report` sem 404 e com seções preenchidas.
- **Aceite:** 0 chamadas 4xx e conteúdo real (ou tela explicitamente
  indisponível, sem erro de rede).

#### M-remote — gate de admin (P2)

> **Status: concluído.** `remote` entrou no ramo admin de `canAccessTab`
> (`src/App.tsx:329-330`).

- **Contrato:** `canAccessTab` (`src/App.tsx:327-354`) não trata `remote`;
  `remoteControlRouter.ts:188` exige `requireRole('admin')` em todo `/remote`.
- **Ação:** incluir `remote` no ramo `authKind === 'human' && authRole ===
  'admin'` (junto de `advisor`/`server_logs`).
- **Teste:** admin vê a tela; developer não vê (ou vê bloqueio explícito), sem
  `403` silencioso.
- **Aceite:** nenhum `GET /remote/status` 403 para perfil sem permissão.

**Gate da Fase 1:** F-01, F-04, F-02, F-03 e gate do `/remote` cobertos por
spec; suíte E2E verde (exceto a11y conhecida).

---

### Fase 2 — Núcleo diário — ✅ concluída (05/12/2026)

Módulos: **chat**, **assistente**, **office**, **tasks**, **overview**,
**workflows**, **store**.

| Módulo | Foco | Ações | Teste |
| :--- | :--- | :--- | :--- |
| `/chat` | Streaming, sessões, anexos, comparação | ✅ C.2: `OpenBotConversationRail.tsx` consulta `GET /chat/search` (debounce 300 ms, descarte de resposta obsoleta); `chatRepo.searchChatForUser` complementa por título mesmo sem mensagens | ✅ busca na UI + contrato por título |
| `/assistente` | HUD, voz, PIN, pareamento | ✅ regressão mantida em `assistant-hud.spec.ts` | ✅ onboarding, conversas, comando, Modo Studio, PIN |
| `/office` | Mesa redonda / launchpad | ✅ "Mesa Redonda ao Vivo" executada e veredito renderizado | ✅ rodada + veredito |
| `/tasks` | Delegação e estados | ✅ P2: `agentsRouter.ts:652-681` degrada falha de LLM para 200 `llm_unavailable`; `TaskManagerView.tsx:81-91` mostra aviso e preserva o prompt | ✅ delegar sem modelo local |
| `/overview` | Métricas e atalhos | ✅ "Atualizar métricas" dispara `GET /system/inference-telemetry`; atalhos presentes | ✅ abrir + atualizar |
| `/workflows` | Gerar/salvar/executar | ✅ geração por prompt, cron válido/inválido, salvar e executar com passos `success` | ✅ prompt → salvar → executar |
| `/store` | Instalar/remover pacotes | ✅ remover + reinstalar pelo cartão (`data-pack-id`), feedback inline | ✅ remover/reinstalar via UI |

**Gate da Fase 2:** ✅ chat e tarefas com fluxo principal verde; 502 de tarefas
tratado como erro de negócio claro (`llm_unavailable`, `retryable: true`).
Evidência: `tests/e2e/phase2-contracts.spec.ts` 10/10; regressão
`frontend-verification` + `frontend-modules` + `frontend-modules-flows` 11/11;
`tsc` limpo; `npm run build` OK.

---

### Fase 3 — Conhecimento, agentes e modelos

Módulos: **agents**, **skills**, **knowledge**, **models**, **brain-server**.

| Módulo | Foco | Ações | Teste |
| :--- | :--- | :--- | :--- |
| `/agents` | CRUD e núcleos | C.6: montar CRUD de memórias (`fetchAgentMemories`/`deleteAgentMemory`) ou mover para o Inspector; C.7: trocar `KNOWN_MCP_SERVERS` por `GET /tools`/`/mcp/servers` | criar/editar/testar agente |
| `/skills` | Catálogo e vínculo | validar ativar/desativar, diretrizes e importar | toggle + importar |
| `/knowledge` | Segundo Cérebro | busca semântica (`GET /brain/memories?search=`), pin, esquecer; federação de assistentes | busca + CRUD memória |
| `/models` | Provedores | C.1: montar `HybridGatewayConfig` (`models.ts:38,44,64` + `modelsRouter.ts:228,240,281`); diagnóstico ao vivo já coberto | salvar/testar gateway híbrido |
| `/brain-server` | Cérebros e MCP | C.8: exibir `GET /brain/mcp/runtime` (`brainRouter.ts:1078`); validar backups/updates | status + runtime MCP |

**Gate da Fase 3:** gateway híbrido acessível; busca de conhecimento usando
backend; runtime MCP visível.

---

### Fase 4 — Segurança e operações

Módulos: **security**, **approvals**, **logs**, **usage**, **companion**.

| Módulo | Foco | Ações | Teste |
| :--- | :--- | :--- | :--- |
| `/security` | Escudo e contenção | C.3: expor `fetchCyberShieldStatus`/`toggleNetworkIsolation` (`security.ts:52,61`; `securityRouter.ts:66,76`); testar kill switch com confirmação | status + isolamento |
| `/approvals` | Aprovar/rejeitar | criar pedido e decidir; validar 403 para não-admin | aprovar + rejeitar |
| `/logs` | Filtros/export | validar filtros INFO/WARNING/ERROR e export JSON/CSV | filtrar + exportar |
| `/usage` | Telemetria e cotas | validar filtros de período/agente e salvar cota | filtrar + salvar |
| `/companion` | Pareamento/offline | gerar QR, fila offline, push/Telegram | parear + enfileirar |

**Gate da Fase 4:** controles de segurança visíveis e testados; nenhum toggle
sem efeito real.

---

### Fase 5 — Construção e código

Módulos: **coding**, **workspace**, **backend-studio**, **quality**, **design**,
**architecture**, **app-builder**, **github-import**.

| Módulo | Foco | Ações | Teste |
| :--- | :--- | :--- | :--- |
| `/coding` | IDE e diff | abas, diff com agente, checkpoints, terminal (leitura) | abrir arquivo + diff |
| `/workspace` | Projetos | C.4: exibir `GET /workspace/projects/:id/git-history` (`workspaceRouter.ts:281`) | abrir projeto + histórico |
| `/backend-studio` | Mock/SQL | criar rota simulada e testar; playground SQL | criar + testar rota |
| `/quality` | Testes | recarregar/executar suíte e gerar roteiro Playwright | executar + gerar |
| `/design` | Paleta/WCAG | validar paleta, acessibilidade e componentes | gerar tokens |
| `/architecture` | C4/ADRs | reanalisar (já coberto) e discutir com @arquiteto | analisar + ADR |
| `/app-builder` | Gerar app | gerar preview e pacote (quando backend permitir) | criar app |
| `/github-import` | Repositórios | ler repositório e incorporar (rede) | analisar repo |

**Gate da Fase 5:** cada estúdio executa sua ação principal ou explica
claramente por que não pode.

---

### Fase 6 — Mídia, dispositivos e pacotes

Módulos: **creative-studio**, **android-app**, **pack-studio**, **studios**.

| Módulo | Foco | Ações | Teste |
| :--- | :--- | :--- | :--- |
| `/creative-studio` | Planilhas/imagem/vídeo | gerar `.xlsx` por preset e por prompt | gerar planilha |
| `/android-app` | QR/pacote | novo QR (coberto), confirmar pareamento, baixar `.zip` | parear + baixar |
| `/pack-studio` | Pacotes custom | criar, editar, publicar e aplicar updates | publicar pacote |
| `/studios` | Favoritos | favoritar (coberto) e abrir estúdio | favoritar + abrir |

**Gate da Fase 6:** geração de arquivo/pacote validada sem 5xx.

---

### Fase 7 — Preferências e ajuda

Módulos: **settings**, **learning** (após F-02).

| Módulo | Foco | Ações | Teste |
| :--- | :--- | :--- | :--- |
| `/settings` | Preferências | C.5: persistir notificações (`GeneralAndAccountSection.tsx:41-44,551`) em backend ou `localStorage` | alterar + recarregar |
| `/learning` | Guias | além do F-02, validar `completed_modules` e retomada | concluir + retomar |

**Gate da Fase 7:** preferências sobrevivem a reload; progresso idem.

---

### Fase 8 — Backend sem UI e clientes órfãos

Itens da auditoria: **A.1–A.9** (~82 rotas reais sem consumo) e **C.9** (13
clientes de API sem consumidor).

- **Decisão por rota:** expor em painel, usar no módulo correspondente ou marcar
  como API interna na documentação.
- **Prioridade:** C.9 primeiro (já existe cliente + rota; falta só montar).
- **Aceite:** cada rota backend-only tem decisão registrada (`exposta`,
  `interna` ou `removida`) e o baseline do `audit:integration` não cresce.

---

### Fase 9 — Fechamento

| Item | Ação |
| :--- | :--- |
| Acessibilidade | corrigir contraste do botão "Entrar agora" (branco sobre `#ea580c`, 3,55:1 → ≥4,5:1) |
| CI | rodar `tsc`, `lint`, `audit:integration`, `test:e2e:modules` |
| Documentação | consolidar §13 e este plano com status final |
| Release | checklist de regressão manual dos 8 fluxos críticos |

---

## 4. Matriz dos 35 módulos

Legenda de fase: **F1..F9**; prioridade: **P0/P1/P2/P3**.

| # | Módulo | Rota | Estado atual | Achado | Ação | Fase | Prio |
| ---: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | Assistente | `/assistente` | funcional | — | manter regressão + voz/PIN | F2 | P3 |
| 2 | Mobile Companion | `/mobile-companion` | **quebrado** | F-04 | prefixar `/api/v1` | F1 | **P0** |
| 3 | Chat | `/chat` | funcional | C.2 | busca via `/chat/search` | F2 | P2 |
| 4 | Office | `/office` | funcional | — | mesa redonda | F2 | P3 |
| 5 | Coding | `/coding` | funcional | — | diff/checkpoints | F5 | P3 |
| 6 | Overview | `/overview` | funcional | — | métricas/atalhos | F2 | P3 |
| 7 | Workspace | `/workspace` | funcional | C.4 | git-history | F5 | P2 |
| 8 | Tarefas | `/tasks` | degradado | 502 LLM | fallback claro | F2 | P2 |
| 9 | Agentes | `/agents` | funcional | C.6/C.7 | memórias + tools | F3 | P2 |
| 10 | Skills | `/skills` | funcional | — | toggle/import | F3 | P3 |
| 11 | Conhecimento | `/knowledge` | funcional | — | busca semântica | F3 | P3 |
| 12 | Modelos | `/models` | funcional | C.1 | montar gateway | F3 | P1 |
| 13 | Aprovações | `/approvals` | funcional | — | aprovar/rejeitar | F4 | P3 |
| 14 | Segurança | `/security` | funcional | C.3 | escudo/isolamento | F4 | P1 |
| 15 | Advisor | `/advisor` | funcional | hardware off | rescan/prefs | F4 | P3 |
| 16 | Logs | `/logs` | funcional | — | filtros/export | F4 | P3 |
| 17 | Workflows | `/workflows` | funcional | — | gerar/executar | F2 | P3 |
| 18 | Uso & Custos | `/usage` | funcional | — | filtros/cota | F4 | P3 |
| 19 | Loja | `/store` | funcional | — | instalar/remover | F2 | P3 |
| 20 | Backend Studio | `/backend-studio` | funcional | — | mock/SQL | F5 | P3 |
| 21 | Qualidade | `/quality` | funcional | — | executar/gerar | F5 | P3 |
| 22 | Design | `/design` | funcional | — | tokens/WCAG | F5 | P3 |
| 23 | Relatório ROI | `/executive-report` | **quebrado** | F-03 | implementar/desabilitar | F1 | **P1** |
| 24 | Aprendizado | `/learning` | **quebrado** | F-02 | POST + payload | F1 | **P1** |
| 25 | Configurações | `/settings` | funcional | C.5 | persistir prefs | F7 | P2 |
| 26 | Companion | `/companion` | funcional | — | pareamento/fila | F4 | P3 |
| 27 | Remoto | `/remote` | gate errado | P2 | gate admin | F1 | P2 |
| 28 | Estúdio Criativo | `/creative-studio` | funcional | — | gerar planilha | F6 | P3 |
| 29 | App Builder | `/app-builder` | funcional | — | gerar app | F5 | P3 |
| 30 | GitHub Import | `/github-import` | funcional | — | analisar repo | F5 | P3 |
| 31 | Android App | `/android-app` | funcional | — | QR/zip | F6 | P3 |
| 32 | Brain Server | `/brain-server` | funcional | C.8 | runtime MCP | F3 | P3 |
| 33 | Arquitetura | `/architecture` | funcional | — | C4/ADR | F5 | P3 |
| 34 | Pack Studio | `/pack-studio` | funcional | — | publicar pacote | F6 | P3 |
| 35 | Hub de Estúdios | `/studios` | funcional | — | favoritar/abrir | F6 | P3 |

---

## 5. Fichas dos módulos críticos

### Ficha A — Troca de senha (`InitialPasswordChangeModal`)

- **Repro:** `POST /api/v1/auth/password/change` → 404.
- **Correção:** `InitialPasswordChangeModal.tsx:39` → `/auth/change-password`.
- **Payload:** conferir nomes no handler `authRouter.ts:269`.
- **Teste:** `auth-password.spec.ts` (novo).
- **Risco:** modal é montado globalmente (`App.tsx:1263`); regressão afeta login.

### Ficha B — Mobile Companion

- **Repro:** `/api/assistant/...` devolve HTML (fallback SPA).
- **Correção:** 6 URLs `MobileCompanionShell.tsx:65,89,128,150,173,196`.
- **Teste:** `mobile-companion.spec.ts` (novo) com host pareado.
- **Risco:** host pareado pode variar; usar base URL do teste.

### Ficha C — Aprendizado

- **Repro:** `PUT /learning/progress` → 404/405; progresso só local.
- **Correção:** `LearningCenterView.tsx:324-328` → `POST` + `completed_modules`.
- **Teste:** persistência após reload e novo login.
- **Risco:** `catch` silencioso esconde falha; remover.

### Ficha D — Relatório ROI

- **Repro:** três 404 `intelligence/*`.
- **Correção:** implementar endpoints ou montar com dados existentes; se não,
  desabilitar a tela com estado explícito.
- **Teste:** abrir `/executive-report` sem 4xx.
- **Risco:** métricas inventadas; preferir dados reais ou indisponibilidade.

### Ficha E — Tarefas

- **Repro:** `POST /agents/jarvis_master/task` → 502 (sem LLM).
- **Correção:** fallback local com mensagem e status 200/422 previsível, como
  `/assistant/command`.
- **Teste:** delegar com provedor offline e com provedor mockado.
- **Risco:** não mascarar falha real de provedor; usar `degraded: true`.

### Ficha F — Gateway híbrido

- **Repro:** componente não montado; clientes sem consumidor.
- **Correção:** montar `HybridGatewayConfig` em `/models` (aba de provedores).
- **Teste:** salvar config e testar conexão.
- **Risco:** credenciais; garantir que não vazam em log.

### Ficha G — Segurança

- **Repro:** escudo/isolamento sem botão.
- **Correção:** montar status + toggle com confirmação.
- **Teste:** ativar/pausar escudo e isolamento.
- **Risco:** kill switch é destrutivo; exigir confirmação dupla.

### Ficha H — Workspace

- **Repro:** histórico Git sem UI.
- **Correção:** aba "Histórico" no workspace consumindo `fetchGitHistory`.
- **Teste:** abrir projeto com commits e listar.
- **Risco:** repositórios sem Git; tratar vazio.

### Ficha I — Configurações

- **Repro:** notificações só em memória.
- **Correção:** persistir (backend ou `localStorage`) e refletir no reload.
- **Teste:** alterar, recarregar e conferir.
- **Risco:** privacidade; não sincronizar sem consentimento.

### Ficha J — Agentes

- **Repro:** memórias em modal órfão; lista MCP fixa.
- **Correção:** expor CRUD de memórias e usar backend de MCP.
- **Teste:** criar/editar/testar agente + memória.
- **Risco:** permissões de admin.

---

## 6. Ordem de execução e gates

| Onda | Fases | Entrega | Gate |
| :--- | :--- | :--- | :--- |
| Onda 0 | F0 | guardrails + CI | baseline verde e reproduzível |
| Onda 1 | F1 | contratos P0/P1 | F-01, F-02, F-03, F-04, `/remote` |
| Onda 2 | F2 | núcleo diário | chat, assistente, tarefas, workflows, loja |
| Onda 3 | F3 | conhecimento/agentes/modelos | gateway híbrido e busca semântica |
| Onda 4 | F4 | segurança/operações | escudo, aprovações, logs, usage |
| Onda 5 | F5 | construção/código | 8 estúdios com ação principal |
| Onda 6 | F6 | mídia/dispositivos/pacotes | geração de arquivo/pacote |
| Onda 7 | F7–F8 | preferências + backend-only | decisões registradas |
| Onda 8 | F9 | fechamento | a11y + CI + docs + release |

**Critério de avanço entre ondas:** o gate da onda anterior precisa estar
verde; caso contrário, corrigir antes de abrir a próxima.

---

## 7. Riscos e dependências

| Risco | Impacto | Mitigação |
| :--- | :--- | :--- |
| Sem LLM local/Gemini no CI | tarefas/chat instáveis | provedor mock ou fallback determinístico (F0.5) |
| Pacotes instalados por execução | estado diferente entre specs | `globalSetup` (F0.1) |
| `test-results/` apagado a cada run | perda de evidência | artefatos em `docs/referencia/artefatos/` |
| Limite de registro 5/h por IP | 429 em specs novos | usar admin semeado; não registrar conta |
| Rotas destrutivas em varredura | efeitos colaterais | allowlist de leitura (já aplicada) |
| Kill switch / remoção de pacote | perda de estado | confirmação e teste isolado |
| Credenciais de provedores | vazamento | nunca logar segredo; mascarar |

---

## 8. Comandos

```bash
# inventário estático
npm run audit:integration

# rotas + contratos
npx playwright test --config config/playwright.config.ts frontend-verification.spec.ts

# abas de todas as páginas
npx playwright test --config config/playwright.config.ts frontend-tabs-verification.spec.ts

# módulos com pacotes + fluxos funcionais
npm run test:e2e:modules

# tipo
npm run typecheck
```

---

## 9. Próxima ação sugerida

A **Onda 1 (Fase 1)** foi concluída em 05/12/2026 — F-01, F-04, F-02, F-03 e o
gate do `/remote` estão corrigidos e cobertos por `phase1-contracts.spec.ts`
(5/5). O relatório executivo foi o único item com decisão de produto e seguiu a
opção recomendada: montar com dados reais já existentes.

A **Onda 2 (Fase 2)** também foi concluída em 05/12/2026:

1. `/tasks` — falha de LLM degrada para 200 `llm_unavailable` com aviso na UI
   e prompt preservado;
2. `/chat` — rail consulta `GET /chat/search` (conteúdo) e o backend também
   encontra sessões pelo título sem mensagens;
3. `/workflows` — geração por prompt, validação de cron, save e execução
   cobertos;
4. `/assistente`, `/office`, `/overview` e `/store` — fluxos principais
   cobertos por `phase2-contracts.spec.ts` (10/10).

Seguir para a **Onda 3 (Fase 3)** — conhecimento, agentes e modelos:
`/agents`, `/skills`, `/knowledge`, `/models` e `/brain-server` (C.1, C.6, C.7
e C.8).

Antes de cada execução E2E, lembrar do `npm run build` (o servidor de teste roda
em modo produção e serve `dist/`).
