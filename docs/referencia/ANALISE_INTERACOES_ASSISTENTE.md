# Análise de Interações do Assistente

Data: 2026-12-16 · Escopo: `src/services/assistant/intents`, `server/routes/assistantIntents`, `server/control-plane`, `server/agents`, `server/services/streamOrchestrator.ts` · Somente leitura (nenhum código alterado).
Severidade: P0 = exploração/perda imediata · P1 = barreira de segurança contornável · P2 = comportamento incorreto com impacto real · P3 = inconsistência/ruído.
Não repete os temas de `ANALISE_ORQUESTRACAO_AGENTES.md` e `ANALISE_CENARIOS_AGENTES.md` (redundância do Maestro, handoffs, fallback, isolamento, kill switch).

## Resumo executivo

1. O contrato catálogo × detector × handler passa (`assistantIntentContract.test.ts`), mas a **alcançabilidade** não é testada: 3 handlers nunca executam e vários gatilhos se sobrepõem, vencendo sempre o primeiro da lista.
2. `allowed_tools` e `is_read_only` do agente são **declarativos**: nenhum executor de ferramenta os consulta; autonomia vem do papel do usuário da requisição, não do agente.
3. O loop autônomo executa Sandbox e MCP **fora do Tool Gateway**; o Sandbox tem allowlist estrita, o MCP não tem classificação de risco nem aprovação por ferramenta.
4. A aprovação do Gateway é validada apenas pela **presença** de `approvalId`, não por vínculo com a capacidade ou com a entrada.
5. O contexto não tem teto agregado: cada seção tem limite próprio (e às vezes dois limites diferentes), mas `system_prompt`, missão, skills ativas e memórias de projeto são ilimitados; só o histórico é cortado, do mais antigo para o mais novo.
6. P1 concentram-se em **aplicação de permissões**, não em detecção de intenção.

## 1. Cobertura de intenções do assistente

| Achado | Evidência | Impacto | Sev. | Proposta |
|---|---|---|---|---|
| Handlers inalcançáveis: `small_talk`, `fallback` e `unknown` existem, mas `tryExecuteAssistantIntent` retorna antes de consultar o handler | `assistantIntents/index.ts:54,169`; `meta.ts:216,260-263,273-277` | Qualidade: fallback parece coberto, mas todo prompt não casado vai ao LLM (`assistantCommandHandler.ts:747`) | P3 | Remover os handlers mortos ou executá-los no ponto de fallback com telemetria |
| "lista de tarefas" casa `manage_tasks` e `todo_list`; o early-return sempre entrega `manage_tasks` | `intentDetector.ts:554,561,959-964` | Qualidade: pedido de lista de compras/tarefas cai no gerenciador genérico | P3 | Desambiguar por verbo/slot ou fundir os dois handlers |
| "temperatura" casa `get_weather` antes de `check_device_status` e `system_monitoring` | `intentDetector.ts:594,720,753` | Qualidade: "temperatura da CPU" responde como clima | P2 | Exigir contexto meteorológico ou adicionar `excludes` para cpu/dispositivo/sensor |
| "mensagens não lidas"/"caixa de entrada" casam `read_notifications` antes de `summarize_messages` | `intentDetector.ts:476,483` | Qualidade: pedido de resumo devolve listagem | P3 | Reservar `summarize_messages` para verbos resumir/sintetizar ou excluir no primeiro |
| Dois registries disputam a mesma frase e o Control Plane sempre vence: "o que você pode fazer" casa `universal.help` e `list_capabilities`; "pausa a música" casa `media.pause` e `control_media` | `commandRegistry.ts:369,579`; `intentDetector.ts:649-653,830`; `assistantCommandHandler.ts:140-180,185` | Qualidade: dono da intenção depende da ordem dos subsistemas, não do contrato | P3 | Definir dono único por frase e teste cruzado entre registries |
| `todo_list` remove de `assistant_intent_tasks`, mas insere em `tasks` | `productivity.ts:290-292` vs `295-305` | Qualidade: "removi da lista" é falso; item continua | P2 | Excluir de `tasks` por `list_name`+título e testar o round-trip |
| `fallback`/`unknown` estão no catálogo mas não têm regra no detector (exceção explícita no teste) | `intentDetector.ts:892-897`; `assistantIntentContract.test.ts:14` | Qualidade: sem sinal determinístico de "não entendi" para telemetria | P3 | Emitir `unknown` de baixa confiança ou remover do catálogo |

## 2. Permissões de ferramentas por agente

Matriz resumida: o agente **declara** `read_file/propose_patch/run_tests/scan_secrets/...` (`serverState.ts:235-780`), o playground oferece só `read_agent_reference` (`agentsRouter.ts:228-263`), o Chat oferece leitura de workspace + memória + referências (`streamOrchestrator.ts:694-710`) e o loop oferece Sandbox/MCP (`agentToolLoop.ts:95-156`). Os três vocabulários não se mapeiam.

| Classe de agente (declarado) | Chat nativo | Sandbox/MCP | Escrita |
|---|---|---|---|
| estudo/UX/design (`[]` ou `read_file`) | leitura de workspace, memória, referências | sim, via `/sandbox` e `/mcp` | só via ferramenta MCP |
| dev/QA/segurança (`propose_patch`, `run_tests`, `scan_secrets`) | as mesmas de leitura | sim | `propose_patch`/`run_tests` não existem no executor; MCP pode escrever |
| `calmon_master` (`delegate_agent`, `request_approval`) | as mesmas de leitura | sim | `request_approval` não gateia Sandbox/MCP; MCP pode escrever |

| Achado | Evidência | Impacto | Sev. | Proposta |
|---|---|---|---|---|
| `allowed_tools` não é aplicado em nenhum executor: o loop não recebe o agente e a execução nativa não recebe a lista | `agentToolLoop.ts:213-227`; `nativeToolCalling.ts:326-494`; `streamOrchestrator.ts:694-710` | Segurança: agente declarado sem ferramentas lê workspace e memória | P1 | Filtrar declarações e execução pela união efetiva (agente + skills ativas) |
| `is_read_only`/`autonomy_level` do agente não entram no `ToolContext`; autonomia vem do papel do usuário (admin → `autonomous`) | `agentsRouter.ts:456-460,555`; `controlPlaneRouter.ts:148-161`; `serverState.ts:1424` | Segurança: no produto single-user todo agente roda autônomo, mesmo os marcados somente leitura | P1 | Propagar autonomia/read-only do agente e aplicá-los no Gateway e no loop |
| Sandbox/MCP burlam o Tool Gateway: o hook pré-tool só checa orçamento e path traversal; o Sandbox tem allowlist, o MCP não tem risco nem aprovação | `agentToolLoop.ts:95-156,323-325`; `streamOrchestrator.ts:425-442`; `sandboxRunner.ts:47,166-236` | Segurança: ferramenta MCP aprovada pode escrever, apagar ou exfiltrar sem classificação | P1 | Executar MCP via `invokeCapability` com risco por ferramenta e aprovação quando necessário |
| `approvalId` é aceito por presença: a política libera qualquer execução `review` se o campo existir, e ele vem do corpo da requisição | `policyEngine.ts:142-149`; `toolGateway.ts:130-134`; `controlPlaneRouter.ts:279-309` | Segurança: qualquer string forjada dispensa a aprovação humana | P2 | Validar existência, status `pending`, capacidade e hash da entrada; consumir atomicamente |
| `decideApproval` reexecuta com contexto `role: 'admin'`, `scopes: ['*']`, `autonomy: 'autonomous'` | `toolGateway.ts:314-325` | Segurança: escopos/autonomia originais do solicitante são ignorados na execução aprovada | P2 | Preservar o contexto original e só acrescentar `approvalId` |
| Vocabulário triplicado de ferramentas (declarado, legado, capacidade, nativo) | `agentsRouter.ts:1730-1753`; `nativeToolCalling.ts:79-183`; `serverState.ts:235-780` | Qualidade: matriz agente × ferramenta não é auditável; ids não executam nada | P2 | Manifesto único id → declaração → executor |
| `resolveActiveSkillsForAgent` aceita skill com `is_approved` ausente (só rejeita `false`) | `agentRuntime.ts:151-161` | Segurança: skill não aprovada pode ativar | P3 | Exigir `is_approved === true` |
| Ferramentas nativas de leitura são oferecidas a qualquer agente e, sem projeto, o workspace é `process.cwd()` (raiz do repo) | `streamOrchestrator.ts:683-710` | Segurança/privacidade: leitura ampla do repositório por qualquer agente | P2 | Exigir projeto/workspace explícito ou confinar por agente |

## 3. Orçamento de contexto

Medições por seção (chars): SOUL 1.400/1.800 · MEMORY 1.200 · SKILL 1.600 essencial ou 4.000 corpo · índice de referências 600 · índice de skills 600 · diretivas 900 · regras do projeto 1.400 · memórias do agente 6×260 · Segundo Cérebro N×280 · context sets 2×320 · memórias de projeto 4×ilimitado · histórico 12 turnos / 9.000. Soma dos tetos conhecidos (pacote + histórico) ≈ 22.800 chars ≈ 5.700 tokens, antes de `system_prompt`, missão, skills ativas e memórias de projeto.

| Achado | Evidência | Impacto | Sev. | Proposta |
|---|---|---|---|---|
| Sem teto agregado por turno: só o histórico é orçado; o restante é concatenado | `agentRuntime.ts:389-394`; `contextBudget.ts:73-76` | Custo/latência: prompt cresce sem limite superior conhecido | P2 | Orçamento total em tokens com corte explícito e log do que foi cortado |
| O mesmo artefato tem dois limites: `agentRuntime` fixa 1.400/1.200/1.600/900 e `AGENT_PACKAGE_LIMITS` define 1.800/1.200/1.200/4.000/600 | `agentRuntime.ts:271-287`; `agentPackagePrompt.ts:45-53` | Qualidade/custo: o mesmo agente recebe contexto diferente conforme o caminho | P2 | Importar as constantes do pacote como fonte única |
| Seções ilimitadas: `system_prompt`, missão, instruções de skills ativas e conteúdo de memória de projeto | `agentRuntime.ts:254-260,312-313,364` | Custo: caso patológico domina o prompt | P2 | Truncar cada uma e somar ao orçamento global |
| Ordem de truncamento: histórico mais antigo primeiro (mensagem antiga → 2.000 chars, depois janela de 12 turnos e 9.000 chars); nas seções estáticas corta-se MEMORY não prioritária, depois cauda de SOUL e de SKILL; `system_prompt` nunca | `contextBudget.ts:89-116`; `agentRuntime.ts:168-200`; `agentPackagePrompt.ts:75-109` | Qualidade: perde-se o contexto inicial da conversa e mantém-se persona sem limite | P3 | Documentar a ordem e adicionar âncora do primeiro turno |
| MEMORY vive em `agent_cores` + espelho em disco + `workspaceMemoryStore` indexado no Cérebro e é injetada como MEMORY e como hit do Segundo Cérebro | `agentsRepo.ts:65-76`; `workspaceMemoryStore.ts:8,87`; `agentRuntime.ts:273-275,336-340` (já reportado em `ANALISE_CENARIOS_AGENTES.md`, cenário 4) | Custo/qualidade: tokens duplicados e fatos conflitantes | P2 | Store canônico por escopo; injetar uma vez |
| Resumo da sessão e histórico completo vão juntos ao LLM | `assistantCommandHandler.ts:98-108,752,758`; `memorySummarizer.ts:277-280` | Custo: os mesmos turnos aparecem duas vezes | P3 | Incluir o resumo só quando o histórico foi compactado |
| Teto de tokens é consultivo: `consumeTokens` retorna `false` e o valor é ignorado | `streamOrchestrator.ts:666-668`; `iterationBudget.ts:92-101` | Custo: o limite de 160k avisa mas não interrompe | P2 | Tratar `false` como bloqueio antes da inferência |

## Top 5 prioridades

1. **P1 · Aplicar permissões do agente**: passar `allowed_tools` + autonomia/read-only ao executor nativo e ao loop de Sandbox/MCP (`agentToolLoop.ts`, `nativeToolCalling.ts`).
2. **P1 · MCP pelo Tool Gateway**: classificar risco por ferramenta e exigir aprovação para escrita/destrutiva/externa.
3. **P1 · Validar aprovação de verdade**: `approvalId` existente, pendente, vinculado à capacidade e à entrada; preservar o contexto original em `decideApproval`.
4. **P2 · Orçamento de contexto único**: teto agregado por turno e fonte única de limites entre `agentPackagePrompt` e `agentRuntime`.
5. **P2 · Corrigir interações**: colisão `temperatura`, remoção do `todo_list` e teste de alcançabilidade dos handlers.

## Requer verificação

- Quem consegue forjar `approval_id` na prática (cliente HTTP é o próprio usuário; agentes não passam pelo Gateway hoje).
- Se o conteúdo de `workspaceMemoryStore/MEMORY.md` é indexado e retornado como memória do Cérebro em produção (o teste de poliglotas sugere que sim).
