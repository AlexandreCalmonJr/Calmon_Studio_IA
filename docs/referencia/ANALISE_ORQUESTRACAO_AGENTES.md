# Análise de Orquestração de Agentes

Data: 2026-12-15 · Escopo: `server/agents`, `server/maestro`, `server/routes` (assistant/maestro/chat), `server/control-plane`, `src/services/agents` · Somente leitura (nenhum código alterado).

## Resumo executivo

1. **Clara = `english_tutor`** (`@clara`), uma especialista do catálogo; conversar com ela significa uma sessão de Chat `agent_english_tutor`.
2. Não existe um "maestro" único: convivem **4 registries de intenção** (`routeMaestroCommand`, `assistantIntents`, `commandRegistry`, intenções naturais do `multiOrchestrator`) e **2 seletores de agente** (`detectInvokedAgent` e `detectInvokedAgents`).
3. Em `/chat/stream` com Clara ativa, o plano multi-agente **sempre roda** e hoje pode **adicionar o Maestro como secundário** (2 inferências por mensagem) e até **demover Clara** na própria sessão quando 2+ especialistas casam no texto.
4. Em `/assistant/command` o Maestro é o único caminho, mas o plano multi-agente é só **texto injetado no prompt** (não delega de verdade) — o mesmo pedido se comporta diferente no HUD e no Chat.
5. Proposta: manter o Maestro como roteador de entrada e para tarefas multi-especialista; **pular o plano quando a sessão é dedicada a um especialista** e o pedido não é explicitamente multi-agente.

## Quem é Clara

- `agent-blueprints/english_tutor/SOUL.md:1-4` — "Clara (@clara), professora de inglês & conversação".
- `server/state/serverState.ts:270-273` — `role: english_tutor`, `proper_name: Clara`, `handle: @clara`.
- `src/App.tsx:647` — abrir a agente cria a sessão `agent_${agentId}` (ex.: `agent_english_tutor`).

## Mapa do fluxo

**`POST /assistant/command`** (`server/routes/assistantRouter.ts:322`):
`assistantCommandHandler.ts:57` `routeMaestroCommand` → `:58` `selectCascadeTier` (chama `routeMaestroCommand` de novo, `maestroEngine.ts:751-752`) → `:116` `buildAssistantOrchestration` (`multiOrchestrator`) → `:140` Control Plane (`commandRegistry`, ~90 comandos) → `:185` `tryExecuteAssistantIntent` (96 intenções; `MAESTRO_OWNED_INTENTS` em `assistantIntents/index.ts:69-81`) → rotas determinísticas → `:747` `generateAssistantReply` (1 chamada de LLM com o plano no system prompt).

**`POST /chat/stream`** (`server/routes/chatRouter.ts:315`):
`streamOrchestrator.ts:110` `detectInvokedAgent` → `:131` `planMultiAgentExecution` → `:153-161` escolha do primário → `:237` e `:569` `buildAgentRuntimeContext` (2x para o primário) → `:368` tool loop → `:429-536` **1 inferência por especialista secundário** → `:628` inferência principal.

**`POST /maestro/route`** (`server/routes/maestroRouter.ts:27`): chama `routeMaestroCommand` outra vez; único consumidor no cliente é o painel Ops (`src/services/api/opsCenter.ts:683-685`).

## Achados

| # | Achado | Evidência | Impacto | Proposta |
|---|--------|-----------|---------|----------|
| 1 | Dois seletores de agente com regras diferentes | `serverState.ts:1454-1475` (substring de handle, 1º nome próprio, sessão) vs `multiOrchestrator.ts:103-151` (tokenização + intenção natural) | O mesmo prompt escolhe agentes diferentes em `/chat` (`chatCompletionService.ts:138`, só o singular) e `/chat/stream` (`streamOrchestrator.ts:110,131`) | Consolidar em um único seletor com o mesmo contrato |
| 2 | Maestro vira especialista **secundário** na sessão da Clara | `multiOrchestrator.ts:185-193` devolve `[calmon_master]` quando nada casa; `streamOrchestrator.ts:153-157` mantém Clara primária (sessão dedicada + `single`), mas `:362-364` gera `secondarySpecs=[calmon_master]` e `:489` executa inferência | +1 chamada de IA por mensagem (latência/custo) e status "Maestro delegando para Clara" (`:347`) invertido | Em sessão dedicada e pedido não multi-agente, não anexar o Maestro como secundário |
| 3 | Especialista ativo pode ser ignorado | `streamOrchestrator.ts:153-157` só respeita `activeAgent` quando `mode === 'single'`; com 2+ matches o modo vira `sequential` e `invoked[0]` assume (`multiOrchestrator.ts:195-202`) | Clara pode nem responder na própria sessão (ex.: "segurança e inglês") | Em sessão dedicada, fixar o especialista como primário e tratar os demais como opcionais |
| 4 | Plano multi-agente roda sempre no HUD | `assistantCommandHandler.ts:116` (antes de qualquer short-circuit) e `:118-126` anexa `orchestration` a toda resposta | Plano de equipe exibido para timer/lista; trabalho desperdiçado | Só montar o plano quando a rota não for determinística |
| 5 | Mesma intenção detectada no cliente e no servidor | `intentDetector.ts:2-6`, `intentCatalog.ts:52,61`, `assistantIntents/index.ts:185` | Módulo é compartilhado (bom), mas a execução da regra ocorre dos dois lados | Manter como está; mudanças no catálogo exigem teste dos dois lados |
| 6 | `MAESTRO_OWNED_INTENTS` duplica a rota do Maestro | `assistantIntents/index.ts:69-81` vs 20 `actionKind` de `maestroEngine.ts` | Lista manual; sai de sincronia silenciosamente | Derivar do `actionKind` em vez de lista fixa |
| 7 | `routeMaestroCommand` executado 2x por comando | `assistantCommandHandler.ts:57` + `maestroEngine.ts:751-752` | Custo baixo, duas verdades | Passar a decisão já calculada para `selectCascadeTier` |
| 8 | `cascadeTier` é decorativo | `assistantCommandHandler.ts:58`; só é ecoado nas respostas, nunca escolhe modelo | Campo enganoso para quem lê a API | Remover do pipeline ou usar de fato |
| 9 | `explicitAgents` calculado e ninguém consome | `maestroEngine.ts:252-264` (nenhum consumidor no repo) | Código morto | Remover ou usar no roteamento |
| 10 | Dois caminhos de Chat com orquestração diferente | `/chat` (`chatRouter.ts:276`) usa só `detectInvokedAgent`; `/chat/stream` (`:315`) usa plano multi-agente | Mesma pergunta, comportamento diferente | Unificar o serviço de orquestração |
| 11 | Contexto do primário montado 2x | `streamOrchestrator.ts:237-252` e `:569-584` | CPU e resolução de skills repetidas | Reusar o preview quando nada muda |
| 12 | Handoff declarado ≠ handoff real | `delegation_targets` (`serverState.ts:242`) e `max_delegation_depth` (`agentCoreEngine.ts:27`) vs `streamOrchestrator.ts:134` (`maxDelegationDepth: 2` fixo) e secundários guiados por keywords | Configuração do agente não tem efeito no Chat | Fonte única: usar `delegation_targets` + core do agente |
| 13 | Playbooks servidos em duas rotas | `assistantRouter.ts:184-186` e `maestroRouter.ts:23-25` retornam `ENRICHED_AGENT_PLAYBOOKS` | Superfície duplicada | Manter `/maestro/playbooks` e reutilizar |
| 14 | Instrução de orquestração morta e duplicada | `assistantBridge.ts:56-66` (`orchestrationInstruction`, sem consumidor) vs `assistantLlm.ts:59-64` | Duas redações do mesmo contrato | Consolidar em uma |
| 15 | "Roundtable" = N pareceres paralelos, não debate | `streamOrchestrator.ts:429-536`: cada secundário recebe o mesmo prompt, sem troca entre eles | N chamadas de IA com ganho limitado | Limitar a 2-3 e só com `/debate` explícito |
| 16 | Eventos de escritório emitidos para todos os invoked antes do budget | `streamOrchestrator.ts:254-278` antes do loop de `:429-536` | UI mostra agentes "trabalhando" que podem nunca rodar | Emitir dentro do loop real |

## Resposta à pergunta

**"Já estou conversando com a Clara; há necessidade de chamar o maestro?"**

**Não na maioria dos turnos.** Numa sessão dedicada (`agent_english_tutor`), o pedido típico é de inglês/conversação: Clara responde sozinha. Hoje, porém, o código **chama o Maestro de qualquer forma** como segunda inferência (achado 2) e pode até trocar quem responde (achado 3) — isso é redundância, não necessidade.

**Sim quando:**
- o pedido envolve de fato 2+ especialistas (ex.: slides + inglês, auditoria + pesquisa);
- há `/debate`, mesa redonda ou deep research explícitos;
- o entregável estruturado (pptx/pdf/png) depende de outro agente;
- você está no **HUD assistente**, onde não existe especialista ativo e o Maestro é o roteador de entrada (achado 4);
- a ação é sensível/Control Plane (aprovação, comandos de Studio).

**Regra prática:** sessão dedicada → o especialista é dono do turno; Maestro só sob demanda explícita (citar outro agente, `/debate`, pedido de entregável).

## Riscos

- Consolidar os seletores sem manter o fallback do Maestro pode deixar pedidos genéricos sem primário (hoje `multiOrchestrator.ts:185-193` garante um).
- Remover o Maestro secundário em sessões dedicadas muda respostas que hoje agregam um parecer extra (talvez desejado).
- `MAESTRO_OWNED_INTENTS` sincronizado à mão: novas rotas no `maestroEngine` podem sequestrar intenções pessoais.
- Unificar `/chat` e `/chat/stream` exige compatibilidade de eventos SSE e das sessões persistidas.
- Passar a respeitar `max_delegation_depth` do core pode desligar handoffs em agentes configurados com 0/1.
