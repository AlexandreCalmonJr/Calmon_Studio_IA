> **Estado vigente em 30/12/2026 — revisão atualizada após a Fase 2.** As seções históricas abaixo registram achados de momentos anteriores e não devem ser lidas isoladamente como estado atual. A ponte Express do Live foi removida; o IA Studio e o Live agora compartilham o pipeline Rust. Consulte a seção “Estado atual da Fase 2” antes de usar os achados históricos.

## Estado atual da Fase 2

### Implementado por revisão estática

1. **Pipeline único:** POST /assistant/command e seu SSE usam generate_assistant_reply, que reutiliza o loop de ferramentas e aplica política de privacidade, timeout, contexto de turno, seleção de modelo, política de ferramentas e callbacks de token/ferramenta.
2. **Despacho determinístico antes do LLM:** o fluxo chama dispatch_local_maestro_intent antes de resolver provedor. Há executores locais para cálculo/conversão, timer persistente, lembretes/listas, volume, abertura de aplicativos por allowlist e controles básicos de mídia.
3. **Live sem Express:** live_assistant_reply chama diretamente run_assistant_command. Foi removida a chamada HTTP a /api/v1/assistant/intent no upstream Express. O Live recebe a mesma política de privacidade, contexto, HybridRouter e gateway do IA Studio.
4. **Contexto multiagente:** o turno carrega catálogo, agente de sessão, memórias, context sets, projetos, skills, rotas e especialistas secundários. O resultado de orquestração é devolvido no envelope do Assistant/Live.
5. **Segurança das ferramentas:** o gateway continua sendo o único executor; o agente primário recebe allowlist/autonomia derivadas de AgentToolPolicy. Ferramentas externas dependem da flag ASSISTANT_EXTERNAL_TOOLS; a política do gateway continua aplicável às ferramentas nativas.
6. **Streaming:** o caminho de inferência unificado publica eventos de token e início/fim de ferramenta no canal SSE; o Live textual usa o mesmo executor. Nenhum teste ou build foi executado nesta etapa.

### Matriz de intenções Maestro

| Intenção / ação | Executor atual | Estado |
|---|---|---|
| Cálculo e conversões | evaluate_quick_math_or_conversion | **PARIDADE local suportada** |
| Timer / pomodoro | assistant_sessions + writer assistant | **PARCIAL** — depende do schema/migração e validação operacional |
| Lembretes e listas | create_assistant_item sob writer assistant | **PARCIAL** — dependente do writer e schema |
| Volume | Evento realtime estruturado para cliente desktop | **PARCIAL** — entrega depende do cliente desktop conectado |
| Abrir aplicativos | Allowlist de alvos; evento realtime, sem shell livre | **PARCIAL** — confirmação/resultado final do host não é retornado ao comando |
| Controles de mídia | Evento realtime com teclas permitidas | **PARCIAL** — depende do host desktop e player disponível |
| Conversa, pesquisa e especialistas | Pipeline LLM + gateway/skills autorizadas | **PARCIAL** — sem garantia de conector de domínio específico |
| Economia, ciência, notícias, clima, saúde, IoT, mídia e automações | LLM e capacidades registradas quando elegíveis; conectores específicos não estão todos no Axum | **BLOQUEADO/PARCIAL** por capacidade, credencial ou integração ausente; não declarar execução sem retorno de ferramenta |
| Workspace, TI e ações de SO | Somente capacidades efetivamente registradas no gateway; não há execução livre por prompt | **BLOQUEADO** quando não houver handler nativo e autorização correspondente |

### Bloqueios que impedem declarar paridade integral

- **Aprovações, undo e auditoria do Control Plane:** os stores do gateway continuam em memória. O AuditSink existe como ponto de extensão, mas o runtime padrão não o conecta a uma persistência SQLite; aprovação pendente, ledger de undo e parte da auditoria não sobrevivem a reinício. Não habilitar ações críticas com a expectativa de recuperação durável.
- **Air-gapped:** agora permite apenas runtime identificado como modelo local Ollama (tag com `:` e sem `/`), bloqueia runtime externo e desabilita tool-calling. Sem runtime local elegível, falha fechado sem fallback cloud. A seleção automática e a homologação ainda estão pendentes.
- **Resposta estruturada do Live:** a desambiguação do Maestro é propagada; control, pendingApproval e card ainda não são produzidos pelo resultado simplificado do comando.
- **Conectores específicos:** rotas e capacidades externas que ainda dependem do Express ou de serviços não integrados ao runtime Axum não são consideradas paridade. Devem permanecer explicitamente indisponíveis até receberem cliente, credenciais, timeout, política e tratamento de erro nativos.

### Critério de conclusão

O pipeline comum e a remoção da ponte Express do Live estão implementados. A Fase 2 **não deve ser marcada como paridade integral** enquanto persistência/recuperação de aprovações, undo e auditoria, seleção automática/homologação local air-gapped e os contratos estruturados do Live permanecerem pendentes. Não houve build, teste, cargo fmt, Clippy, execução de migrações ou acesso a banco real.

---
# Auditoria de paridade — Assistant Rust

**Branch:** `fix/sqlite-quarantine-preserve-original`  
**Escopo:** `routes/assistant.rs`, `assistant_loop.rs`, `assistant_llm.rs`, `assistant_bridge.rs`, `maestro_engine.rs`, `orchestration.rs`, `turn_context.rs`, `offline_brain.rs`, `gateway.rs` e `executor.rs`.

## Resultado executivo

O Assistant possui uma base Rust significativa, mas **não está em paridade funcional com o pipeline determinístico do Node**. O caminho atual de `POST /assistant/command` monta contexto e plano multiagente, calcula uma rota Maestro apenas para compor os metadados de resposta e segue diretamente para o LLM OpenAI-compatible com ferramentas do gateway.

A própria implementação declara que os ramos determinísticos do Maestro, intenções pessoais, conectores de domínio, mídia, notebooks e modo air-gapped ainda não foram portados para esse caminho.

## Achados

### A1 — Bloqueador: comandos determinísticos não são despachados no fluxo principal

Em `run_assistant_command`:
- calcula `plan_multi_agent_execution` e monta contexto com `build_turn_context`;
- executa `run_assistant_turn` diretamente;
- calcula `route_maestro_command` e `select_cascade_tier` somente depois da resposta do modelo;
- não despacha a decisão por `MaestroActionKind` para handlers determinísticos.

Consequência: classificar um pedido como volume, timer, cálculo, clima, mídia, automação, TI ou outra intenção não significa que a ação correspondente será executada pelo motor determinístico. O modelo ainda recebe o pedido e decide como responder/chamar ferramentas.

### A2 — Bloqueador: a ponte de intenções ainda depende do Express

`live_assistant_reply` tenta `/api/v1/assistant/intent` no upstream Express quando há Frontdoor configurado. Só depois de falha/ausência de intenção ele usa o runtime Rust.

No runtime Rust standalone não há upstream Express; portanto, essa ponte não fornece paridade nativa. Não devemos manter essa chamada como solução final, pois o objetivo arquitetural é remover Node como backend.

### A3 — Paridade parcial: dois caminhos de LLM

Há dois módulos com responsabilidades próximas:
- `assistant_loop.rs`: loop OpenAI-compatible usado por `run_assistant_command`;
- `assistant_llm.rs`: porta mais ampla de `generateAssistantReply`, com política de privacidade, timeout, contexto de turno, callbacks e fallback `Option`.

O comando principal usa `assistant_loop`, não `generate_assistant_reply`. É necessário consolidar a seleção de caminho antes de ampliar funcionalidades, para evitar duas implementações divergentes de privacidade, timeout, histórico e tools.

### A4 — Risco de segurança/consistência: estado do gateway é volátil

`ToolGateway` mantém aprovações, undo, auditoria, kill switch, overrides e métricas em memória. O próprio módulo documenta persistência futura em SQLite.

Consequência: reiniciar o processo perde estado de aprovações/undo/auditoria mantido apenas no gateway. Não habilitar ações sensíveis em produção nativa antes de definir persistência, expiração e recuperação segura desse estado.

### A5 — Paridade incompleta de contexto e roteamento

- `orchestration.rs` documenta que os exemplos dos catálogos JSON usados pelo detector Node não foram portados; há apenas regras determinísticas e desempates.
- `turn_context.rs` porta seleção de contexto, skills e memórias, mas declara que a semeadura de AgentCore a partir do blueprint fica fora dessa fatia.
- `assistant_loop.rs` constrói a instrução base com defaults; a entrada do comando não passa explicitamente nome do assistente, rótulo especialista ou resumo multiagente para essa instrução.
- O resultado do comando não inclui `control`, `disambiguation`, `pendingApproval` e `card`, diferença já registrada no código.

### A6 — Capacidades do gateway não equivalem a todas as intenções do Maestro

O executor encaminha chamadas de ferramentas somente para capacidades declaradas no registro e handlers efetivamente registrados. Isso é uma fronteira de segurança correta, mas não substitui os fluxos de domínio ausentes (ex.: conectores externos, mídia, sistema operacional e notebooks). Cada intenção deve ter um handler Rust real, autorização, aprovação e resultado verificável antes de ser marcada como migrada.

## Ordem recomendada de implementação

1. **Unificar o pipeline de inferência**: escolher `generate_assistant_reply` como núcleo ou incorporar nele os recursos necessários do `assistant_loop`; manter um único ponto de aplicação de privacidade, timeout, contexto e tool-calling.
2. **Criar despacho determinístico antes do LLM**: usar `route_maestro_command` antes da inferência; intenções tratáveis devem retornar resultado estruturado ou pedido de desambiguação, sem depender do modelo para decidir uma ação determinística.
3. **Portar intenções locais seguras primeiro**: cálculo/conversão, timer e controles locais reversíveis, sempre via gateway e com confirmação conforme política.
4. **Portar intenções que exigem serviços externos** separadamente: clima/notícias/pesquisa, mídia e conectores, sem reintroduzir Express.
5. **Persistir estado crítico do Control Plane**: aprovações, decisões, auditoria e undo, com migrações e recuperação testadas.
6. **Só então retirar a ponte Express e os caminhos Node antigos**, após contratos e paridade demonstrados.

## Restrições preservadas nesta auditoria

- Nenhum código de runtime ou comportamento de rota foi alterado nesta etapa.
- Nenhuma dependência Node foi adicionada.
- Nenhuma escrita em banco real.
- Nenhum build, `cargo fmt`, `cargo test` ou `cargo clippy` foi executado, conforme a sequência acordada.
- Os testes existentes são evidência de intenção/contrato, não validação executada nesta etapa.

## Critério de conclusão do domínio Assistant

O domínio só poderá ser considerado migrado quando cada intenção determinística tiver contrato e handler Rust identificados, a política de privacidade estiver aplicada em um único pipeline, as ações passarem exclusivamente pelo gateway com aprovação/undo/auditoria persistidos, e os contratos HTTP/SSE forem validados contra fixtures equivalentes ao comportamento anterior.

## Atualização — unificação do pipeline de inferência

A rota `POST /assistant/command` e seu caminho SSE agora chamam `generate_assistant_reply` como núcleo único de inferência, reutilizando o loop de ferramentas por baixo. O fluxo injeta nome do assistente, plano multiagente, contexto do turno, histórico, modelo resolvido e callbacks de token/ferramenta.

- A preferência `privacyMode` é lida do SQLite por usuário antes da inferência.
- `hybrid_redacted` aplica redação ao prompt, histórico e contexto extra antes do envio externo.
- `air_gapped` falha fechado: não chama provedor externo. Ainda falta o caminho determinístico offline.
- `ASSISTANT_EXTERNAL_TOOLS` é respeitada; ausente/desligada significa sem tool-calling externo.
- Timeout e resumo dos resultados de ferramentas passam pelo mesmo módulo `assistant_llm`.
- O gateway continua sendo o único executor de capacidades.

**Limites restantes:** a ponte de intenções Express em `live_assistant_reply` permanece temporariamente; não foi removida nesta mudança. O contexto durável de sessão ainda não é passado como `memory_summary` separado; as memórias e instruções do turno continuam vindo do `build_turn_context`. Não houve build/teste/format/clippy.


### Despacho determinístico local — primeira fatia

A rota do Assistant agora consulta `route_maestro_command` antes de preparar o runtime do provedor. Quando a ação é `alexa_calculo` e `evaluate_quick_math_or_conversion` consegue resolver a expressão, responde diretamente pelo motor Rust, sem LLM, catálogo de agentes, rede ou gateway.

- Abrange percentuais, raiz quadrada, conversões suportadas e expressões aritméticas simples já cobertas pelo motor.
- A resposta mantém o envelope de comando (`route`, `cascadeTier`, `orchestration`, `reply`, `llm`) e usa `cascadeTier=local_fast`.
- No SSE, envia o resultado como evento `token` e mantém o evento `final` produzido pela rota.
- Se o motor não reconhecer ou não conseguir resolver a expressão, o fluxo segue para o pipeline LLM; não inventa resultado.
- O despacho `alexa_timer` recebeu uma primeira implementação persistente, documentada na seção Assistant Timer deste plano/inventário; a escrita segue bloqueada até a validação do writer.
- Volume, abertura de aplicativos e ações do SO também continuam fora deste despacho; exigem integração nativa, autorização e confirmação.
- Testes de unidade foram adicionados, mas não executados. Sem build/fmt/clippy.
