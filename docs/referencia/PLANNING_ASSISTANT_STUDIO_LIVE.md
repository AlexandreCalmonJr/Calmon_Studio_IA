# Planejamento — Modo Assistente + Modo Studio: Live, Voz e Controle Total

> **Status:** pesquisa + proposta de arquitetura (não implementado)
> **Versão do app analisada:** `3.2.0`
> **Escopo:** evolução do Modo Assistente (`AssistantHudView`), do Modo Studio (Hub de Estúdios) e da camada de agentes.
> **Objetivo:** transformar o assistente em um **control plane conversacional** do Studio, com modo Live, gramática de voz ampliada e decomposição em agentes menores e especializados.
>
> **Especificação dos agentes (JSON):** [`assistant-studio-agents.json`](./assistant-studio-agents.json)

---

## 0. Sumário executivo

O calmonHub já tem as peças certas: HUD do assistente com estados, wake word em PT-BR, Maestro com roteamento por domínio, multi-orquestração, runtime de agentes com `allowed_tools`, central de aprovações e um Hub com 20+ estúdios. O que falta é a **cola** entre elas:

1. **Modo Live real** — hoje a voz é um ciclo `gravar → transcrever → responder → TTS` com VAD por timer. O mercado já opera em **speech-to-speech full-duplex** com barge-in, VAD semântico e tool calls durante a fala.
2. **Gramática de comandos** — o roteamento é feito por regex espalhadas (`routeMaestroCommand`, `detectModeSwitchIntent`, `detectWakeWord`). Falta um **registro único de intenções** com slots, confiança, aliases, confirmação e undo.
3. **Controle do Studio por ferramentas** — os estúdios existem como telas e endpoints, mas não como **capacidades declaradas** (`tool + schema + risco + política + undo`). Sem isso, o assistente "vê" o Studio, mas não o opera com segurança.
4. **Decomposição em agentes menores** — o catálogo já tem **17 agentes instalados + 43 templates**, mas o **Modo Assistente não os utiliza**: só o Chat chama `planMultiAgentExecution`. A proposta é um **supervisor + papéis especializados que reaproveitam o catálogo**, criando apenas as lacunas reais.

A tese central: **"controle total" não é permissão irrestrita; é cobertura completa de capacidades sob política determinística.** O modelo propõe; o *gateway* fora do modelo autoriza, executa, audita e oferece undo.

---

## 1. Como esta pesquisa foi feita

- Leitura do código real do repositório (assistente, voz, maestro, agentes, estúdios, navegação, aprovações).
- Pesquisa web em fontes de 2026 sobre: APIs de voz em tempo real, UX de voz, agentes ambientes, MCP/estúdios agênticos, computer-use por árvore de acessibilidade, orquestração multi-agente e human-in-the-loop.
- Cada recomendação abaixo aponta **o que o mercado faz**, **o que já existe aqui** e **o que muda**.

Fontes completas no [Anexo B](#anexo-b--fontes).

---

## 2. Estado atual (linha de base)

### 2.1 Modo Assistente

| Peça | Arquivo | O que já faz | Limite atual |
| :--- | :--- | :--- | :--- |
| Máquina de estados do HUD | `src/services/assistant/assistantHudEngine.ts` | `IDLE`, `LISTENING`, `THINKING`, `PLANNING`, `EXECUTING`, `SPEAKING`, `WAITING_APPROVAL`, `ERROR`, `OFFLINE`; anel LED semântico | Não há estado de **Live**, **barge-in** ou **ambiente** |
| Troca de modo por voz | `assistantHudEngine.ts` → `detectModeSwitchIntent` | "abrir modo Studio", "voltar ao assistente" | Só 2 destinos; sem confiança, sem confirmação |
| Wake word | `src/services/voice/voiceCompanion.ts` → `detectWakeWord` | Variações fonéticas PT-BR, nome customizado, comando embutido | Só detecta; não classifica intenção nem resolve slots |
| Captura de voz | `src/features/assistant/AssistantHudView.tsx` | Web Speech API, transcrição ao vivo, execução do comando | Depende do navegador; sem sessão contínua server-side |
| Voz mãos-livres | `src/features/companion/VoiceLiveHudModal.tsx` | Sessão Live por WebSocket (`liveSessionClient`) com texto/controle, barge-in, modo discrição e streaming de áudio (`live.audio.begin/chunk/end/cancel`); caminho local captura PCM16 via AudioWorklet (`pcmCapture.ts`) com VAD por RMS, parciais do faster-whisper (`live.audio.partial`), TTS Kokoro em streaming por sentença e barge-in automático por RMS durante o playback (`bargeInMonitor.ts`, com gate de AEC); `MediaRecorder` + `/voice/transcribe` ficam como fallback | VAD ainda por energia (semântico pendente) |
| Streaming de resposta | `src/services/assistant/assistantStream.ts` | SSE de `/assistant/command/stream` | Texto/áudio em pipeline separado do Live |

### 2.2 Maestro e agentes

| Peça | Arquivo | O que já faz | Limite atual |
| :--- | :--- | :--- | :--- |
| Roteamento | `server/maestro/maestroEngine.ts` → `routeMaestroCommand` | 18 domínios, `actionKind`, `requiresApproval`, `dryRunPreviewPt`, `disambiguation` | Regex monolítica; difícil descobrir, testar e explicar |
| Playbooks | `maestroEngine.ts` → `ENRICHED_AGENT_PLAYBOOKS` | 18 especialistas com metodologia e validação | Playbook não é o mesmo que ferramenta executável |
| Multi-orquestração | `src/services/agents/multiOrchestrator.ts` | `single`, `sequential`, `parallel`, `roundtable`, `deep_research`; detecção por `@handle`/nome | Falta handoff estruturado, orçamento por agente e limite de profundidade |
| Runtime | `server/agents/agentRuntime.ts`, `agentToolLoop.ts` | Contexto, tool loop, sandbox, MCP, KV-cache | Ferramentas são lista fixa; não há schema/risco/undo por ferramenta |
| Orçamento | `server/agents/iterationBudget.ts`, `contextBudget.ts` | Limites de passos, tokens, compactação | Não há orçamento **por agente** nem detecção de deadlock no Live |
| Catálogo de ferramentas | `server/routes/agentsRouter.ts` → `GET /tools` | 9 ferramentas estáticas | Não cobre estúdios, não declara risco nem política |

### 2.3 Modo Studio

O Hub (`src/features/studios/StudiosHubView.tsx`) organiza 4 categorias e 20+ módulos: criativo, design, QA, backend, app builder, escritório, workflows, knowledge, segurança, custos. Os motores de servidor já existem (`server/studios/`, `server/media/`), mas cada tela chama seu endpoint diretamente.

**Consequência:** o assistente consegue *navegar* para o Studio, mas não consegue *operar* o Studio de forma componível. Cada nova ação exige código de UI novo, não uma capacidade declarada.

### 2.4 Lacunas priorizadas

| # | Lacuna | Impacto | Severidade |
| :--- | :--- | :--- | :--- |
| L1 | Sem sessão de voz full-duplex (barge-in, VAD semântico) | Sensação de "telefone sem fio" | Alta |
| L2 | Comandos espalhados em regex | Cobertura baixa, difícil manutenção | Alta |
| L3 | Estúdios não expostos como ferramentas declaradas | Assistente não controla o Studio | Crítica |
| L4 | Aprovação/undo não são por ferramenta | Risco em ações destrutivas | Crítica |
| L5 | Maestro concentra tudo | Latência, contexto inflado, difícil evoluir | Alta |
| L6 | Sem contexto de tela/app (opt-in) | Assistente não entende "isso aqui" | Média |
| L7 | Sem proatividade com orçamento de interrupção | Risco de assistente invasivo | Média |
| L8 | Sem métricas de voz/agente | Impossível provar melhoria | Alta |
| L9 | Modo Assistente não consome o catálogo de agentes (`agentsList`) | Desperdiça 17 agentes já instalados + 43 templates; só o Chat orquestra | Crítica |

---

## 3. O que o mercado está fazendo (evidências)

### 3.1 Voz em tempo real

- **Speech-to-speech nativo** (Gemini Live, OpenAI Realtime) reduz a latência porque elimina a fronteira STT → LLM → TTS. O ganho aparece justamente em **interrupção, tom e turn-taking**.
- **VAD + fim de turno semântico**: VAD por energia confunde pausa de raciocínio com fim de fala. Sistemas maduros combinam VAD com um modelo que julga se a frase terminou.
- **Barge-in é o teste de vida**: ao detectar fala do usuário durante a resposta, o sistema deve **parar/abaixar o áudio imediatamente, descartar o áudio ainda não tocado e truncar do contexto o que o usuário não ouviu**.
- **Ferramentas não podem bloquear a conversa**: o modelo espera a ferramenta. A prática é retornar rápido (`job_id`) e continuar falando; progresso chega depois.
- **Arquitetura em 6 camadas**: cliente, mídia de borda, runtime do agente, API do modelo, *tool plane* e observabilidade. A maioria dos bugs vive nas fronteiras (cancelamento de barge-in, latência de ferramenta, deriva de sessão).
- **Transporte é arquitetura**: WebRTC para navegador/app, WebSocket quando o servidor orquestra políticas/ferramentas, SIP para telefonia. Chaves permanentes nunca vão ao cliente — usa-se token efêmero.
- **Fallback obrigatório**: se o áudio falhar, cair para texto/chat, não para o silêncio.

### 3.2 UX de voz

- **Confirmação implícita** para baixo risco ("Adicionando leite à lista") e **explícita** para irreversível ("Vou publicar para toda a equipe. Confirma?").
- **Confirmar só quando necessário**: ação clara e reversível não precisa de "você quis dizer...?"; confirmação em excesso é atrito.
- **Perguntar apenas o slot que falta**, não repetir o comando inteiro.
- **Lista de comandos visível** com frases exatas, exemplos, aliases e alternativa sem voz.
- **Estados anunciados**: ouvindo, reconhecendo, sem correspondência, desambiguação, confirmação, execução, falha, undo.
- **Correção e cancelamento** fazem parte do fluxo ("não, o segundo", "cancela", "desfaz").
- **Multimodalidade**: som + visual + háptico; nunca depender de um único sentido.

### 3.3 Assistentes ambientes e proativos

- A camada ambiente combina **contexto + sinais + timing + intervenção**. Estar sempre disponível ≠ ser proativo ≠ ser ambiente.
- **Defaults silenciosos** e limites ajustáveis são obrigatórios: o custo de um falso positivo não é uma resposta errada, é uma interrupção no momento errado.
- **Sensoriamento local** (árvore de acessibilidade, eventos de app) tende a ser melhor que screenshots na nuvem em custo e privacidade.
- **Contexto de tela sob demanda** ("olha isso") é o primeiro passo; awareness contínua é opt-in e com indicador visível.

### 3.4 Estúdios agênticos e MCP

- Figma abriu **MCP server** (leitura e, em beta, escrita no canvas); Canva e Google Stitch também expõem MCP. O padrão vencedor é **expor o estúdio como servidor de ferramentas**, não como mais um chatbot.
- O ganho vem de **design context estruturado** (tokens, componentes, hierarquia) em vez de screenshot.
- **Design tokens (DTCG)** e sistemas de design legíveis por máquina melhoram diretamente a qualidade do agente.
- Para automação de desktop, **árvore de acessibilidade** (UIA no Windows, AX no macOS, AT-SPI no Linux) é mais rápida (ms), barata (texto) e determinística que visão; apps Electron têm árvores pobres, então o prático é **híbrido** (a11y + screenshot).

### 3.5 Orquestração multi-agente

- O default de produção em 2026 é **supervisor**: um agente central decide quem age, lê cada resultado e mantém o contexto.
- Alternativas: **router** (classifica e despacha, sem acompanhar), **handoff** (o especialista fala direto com o usuário), **agent-as-tool** (especialista chamado como ferramenta). Comece por agent-as-tool/subagents.
- **Handoff estruturado**: passar *achados, decisões e perguntas abertas*, não a cadeia de pensamento inteira.
- **Limites**: iteração máxima (3 típico, 5 para código), orçamento de tokens por agente, profundidade de delegação (1 nível é o padrão), detecção de loop/deadlock.
- **Skills** (instruções + ferramentas carregadas sob demanda) são mais baratas que criar um agente para cada coisinha.

### 3.6 Human-in-the-loop e controle

- Política **por ferramenta**: `allow`, `review`, `deny`, com leitura/escrita marcadas.
- A decisão de segurança é **determinística e fora do modelo**. O modelo propõe; um *gateway* valida, autoriza, executa e audita.
- Aprovação boa mostra **o quê, por quê e qual o impacto**; aprovação ruidosa é ignorada.
- **Idempotência, verificação pós-ação, log e caminho de recuperação** são parte da ferramenta, não do prompt.
- Autonomia se **promove com evidência** (baixa taxa de undo/incidente), não por configuração otimista.

---

## 4. Proposta 1 — Modo Live

### 4.1 Conceito

Três níveis de presença, todos usando o mesmo cérebro e as mesmas ferramentas:

| Nível | Ativação | Áudio | Uso |
| :--- | :--- | :--- | :--- |
| **Push-to-talk** | Botão / atalho | Só enquanto pressionado | Default seguro, ruído, escritório |
| **Mãos-livres** | "Ei Calmon" + toggle | Sessão contínua com VAD | Casa, carro, cozinha |
| **Ambiente** | Opt-in explícito | Gate local + eventos de contexto | Proatividade assistida, com orçamento |

> **Privacidade:** no nível Ambiente, o áudio não sai do dispositivo até o gate local (VAD + wake word) liberar. Indicador visível, botão de pânico e "modo discrição" por voz.

### 4.2 Máquina de estados estendida

```ts
// src/services/assistant/assistantHudEngine.ts
export type AssistantCoreState =
  | 'IDLE' | 'LISTENING' | 'THINKING' | 'PLANNING' | 'EXECUTING'
  | 'SPEAKING' | 'WAITING_APPROVAL' | 'ERROR' | 'OFFLINE'
  // novos
  | 'LIVE_CONNECTING' | 'LIVE_LISTENING' | 'LIVE_THINKING'
  | 'LIVE_SPEAKING' | 'LIVE_BARGE_IN' | 'LIVE_RECOVERING'
  | 'LIVE_AMBIENT' | 'LIVE_MUTED';
```

Transições críticas:

```mermaid
stateDiagram-v2
  [*] --> LIVE_CONNECTING
  LIVE_CONNECTING --> LIVE_LISTENING: sessão pronta
  LIVE_LISTENING --> LIVE_THINKING: fim de turno (VAD + semântico)
  LIVE_THINKING --> LIVE_SPEAKING: primeiro delta de áudio
  LIVE_SPEAKING --> LIVE_BARGE_IN: fala do usuário
  LIVE_BARGE_IN --> LIVE_RECOVERING: áudio limpo + contexto truncado
  LIVE_RECOVERING --> LIVE_LISTENING: modelo reconhece
  LIVE_SPEAKING --> LIVE_LISTENING: turno concluído
  LIVE_LISTENING --> LIVE_AMBIENT: ociosidade + opt-in
  LIVE_AMBIENT --> LIVE_LISTENING: sinal de contexto
  LIVE_MUTED --> LIVE_LISTENING: usuário libera
```

### 4.3 Arquitetura alvo

```mermaid
flowchart LR
  subgraph Cliente
    MIC[Microfone] --> VAD[VAD local + gate]
    VAD --> CAP[Captura de contexto opt-in]
    PLAY[Playback com jitter buffer] --> DUCK[Ducking / stop imediato]
  end
  subgraph Gateway
    TOKEN[Token efêmero]
    SESSION[Sessão Live]
    POLICY[Policy Engine]
    TOOLS[Tool Gateway]
    AUDIT[Audit + Undo Ledger]
  end
  subgraph Modelo
    LIVE[Speech-to-speech]
  end
  MIC -->|WebRTC/WS| SESSION
  SESSION --> LIVE
  LIVE -->|áudio + tool calls| SESSION
  SESSION --> PLAY
  SESSION --> TOOLS
  TOOLS --> POLICY
  POLICY --> AUDIT
  TOOLS -->|job_id / resultado| SESSION
  CAP --> SESSION
```

### 4.4 Regras de implementação

1. **Token efêmero** emitido pelo servidor (`/assistant/live/session`); nunca expor chave do provedor.
2. **WebRTC primeiro**, WebSocket como fallback; transporte escolhido por capacidade do cliente.
3. **Barge-in em duas fases**: *duck* para −18 dB em <100 ms e *stop* quando o VAD confirma 3 frames (≈60 ms) acima do limiar — evita falso positivo de teclado.
4. **Truncar contexto**: registrar no histórico apenas o trecho efetivamente ouvido antes da interrupção.
5. **Fim de turno híbrido**: VAD + classificador semântico; fallback por transcrição estável (ex.: 1,2 s sem mudança).
6. **Ferramentas rápidas**: toda ferramenta responde em <300 ms com `accepted`/`job_id`; trabalhos longos publicam progresso por evento e o assistente narra ("gerando o deck, te aviso quando estiver pronto").
7. **Fallback**: se a sessão cair, manter o texto/SSE atual; nunca deixar o usuário no silêncio.
8. **Custo**: voz ao vivo só no canal de voz; sumarização, roteamento e extração usam modelo de texto mais barato.
9. **Observabilidade por turno**: `session_id`, `turn_id`, latência de primeiro áudio, latência de ferramenta, interrupções, barge-in falso, custo.

### 4.5 Modo Live dentro do HUD

- Onda de áudio + "Ouvindo" / "Pensando" / "Falando" com legendas em tempo real.
- Cartões de ação no HUD para confirmações e resultados (o padrão GenUI já existe).
- **"Assumir o volante"**: quando o assistente vai operar o Studio, o HUD mostra a trilha de passos e o botão **Parar tudo**.
- **"Modo discrição"**: responde só por texto/legenda, sem TTS.

### 4.6 Métricas de aceitação

| Métrica | Meta inicial |
| :--- | :--- |
| Latência até primeiro áudio (p50 / p95) | ≤ 700 ms / ≤ 1.500 ms |
| Parada em barge-in | ≤ 150 ms |
| Falsos barge-in por 10 min | < 1 |
| Turnos concluídos sem repetir comando | ≥ 90% |
| Queda de sessão com fallback silencioso | 0 |

---

## 5. Proposta 2 — Gramática de voz expandida

### 5.1 Problema atual

Hoje a intenção é inferida por regex em três lugares diferentes. Isso gera: baixa cobertura, conflito de prioridade, impossibilidade de explicar "por que ele entendeu isso", e nenhuma confiança para decidir confirmação.

### 5.2 Registro único de intenções

Criar `server/control-plane/commandRegistry.ts` (ou `src/services/voice/commandRegistry.ts` compartilhado por build) com:

```ts
export interface VoiceCommandSpec {
  id: string;                    // studio.design.apply_tokens
  domain: CommandDomain;         // studio | agents | navigation | media | ...
  examples: string[];            // frases canônicas em PT-BR
  aliases: string[];             // "aplica", "usa", "troca para"
  slots: SlotSpec[];             // { name, type, required, ask }
  risk: 'read' | 'write' | 'destructive' | 'external';
  reversible: boolean;
  requiresApproval: boolean;
  confirmation: 'implicit' | 'explicit' | 'never';
  handlerToolId: string;         // liga ao Capability Manifest
  help: string;                  // aparece no "o que você pode fazer"
}
```

Pipeline:

```text
áudio → wake word → ASR → normalização (sem acento, minúsculo)
      → match por gramática (registry) → score de confiança
      → [baixa confiança] desambiguação (2–3 opções)
      → [slot faltando] pergunta só o slot
      → [risco alto] confirmação explícita
      → Tool Gateway → execução → feedback + undo
```

**Fallback:** se nenhuma gramática casar, o texto vai para o Maestro/LLM com o catálogo de ferramentas — o registro não engessa a conversa.

### 5.3 Taxonomia e exemplos

| Domínio | Exemplos de comando | Risco típico |
| :--- | :--- | :--- |
| **Navegação** | "abre o Design Studio", "volta para o assistente", "mostra meus projetos", "fecha o painel" | read |
| **Sessão Live** | "modo live", "mãos-livres", "para de ouvir", "modo discrição", "fala mais devagar", "repete" | read |
| **Estúdio Criativo** | "gera uma capa 16:9 sobre X", "transforma esse texto em planilha", "exporta em PDF", "refaz mais escuro" | write |
| **Design** | "aplica os tokens da marca", "verifica contraste WCAG", "troca a fonte para Inter", "cria variante escura" | write |
| **App Builder** | "cria um app de despesas", "adiciona login", "gera o APK", "prévia no celular" | write |
| **QA** | "roda a suíte de testes", "compara com a versão anterior", "mostra regressões" | write |
| **Backend** | "cria um mock de /pedidos", "roda esse SQL", "explica o plano de consulta" | write/destructive |
| **Agentes** | "cria um agente de contratos", "dá a ferramenta X ao Atlas", "pausa a Kira", "volta a versão anterior" | write |
| **Workflows** | "cria uma rotina todo dia às 8", "desativa esse fluxo", "roda agora" | write |
| **Conhecimento** | "salva isso no cérebro", "busca nos meus documentos", "esquece esse fato" | write/destructive |
| **Mídia/Voz** | "toca lofi", "pausa", "próxima", "lê os cartões", "usa a voz da Clara" | read |
| **Sistema** | "abre o VS Code", "bloqueia a tela", "quanto de RAM", "modo foco" | destructive |
| **Governança** | "o que está pendente de aprovação?", "aprova", "recusa", "mostra o log", "desfaz" | write |
| **Ajuda** | "o que você pode fazer aqui?", "quais comandos existem no Studio?", "como exporto?" | read |

### 5.4 Comandos universais (sempre disponíveis)

| Comando | Comportamento |
| :--- | :--- |
| "cancelar" / "para" | Interrompe fala e a ação atual, se reversível |
| "desfaz" / "volta" | Executa o undo da última ação (via Undo Ledger) |
| "repete" / "mais devagar" | Repete a última resposta, ritmo ajustado |
| "o que você fez?" | Lê a trilha de ações da sessão |
| "assume o controle" / "solta o controle" | Ativa/desativa o modo de operação do Studio |
| "modo discrição" | Silencia TTS e mantém legendas |
| "ajuda" / "o que você pode fazer?" | Lista comandos por contexto, não um dump gigante |

### 5.5 Política de confirmação

| Situação | Ação |
| :--- | :--- |
| Ação reversível + confiança ≥ 0,85 | Executa e confirma **implicitamente** ("Criei o rascunho — dá para desfazer") |
| Ação reversível + confiança < 0,85 | Desambigua com 2–3 opções |
| Ação irreversível / externa / destrutiva | Confirmação **explícita** com o quê, por quê e impacto |
| Slot obrigatório ausente | Pergunta só o slot ("Para qual período?") |
| Usuário corrige no meio | Cancela o plano anterior e reinicia do ponto corrigido |

### 5.6 Descoberta

- Tela **"Comandos"** no HUD e na Ajuda, gerada do registry (nunca escrita à mão).
- Dicas contextuais: no Design Studio, mostrar 3 comandos relevantes; no Criativo, outros 3.
- Toda ação de UI tem equivalente por voz **e** toda ação de voz tem equivalente visual.

---

## 6. Proposta 3 — Assistente com controle do Studio (Control Plane)

### 6.1 O princípio

> O modelo **propõe**. O gateway **decide e executa**. O ledger **permite voltar**.

"Controle total" = **100% das capacidades do Studio declaradas e operáveis**, com política por ferramenta. Não é dar shell root ao LLM.

### 6.2 Capability Manifest

Cada ação de estúdio vira uma capacidade declarada:

```ts
export interface CapabilityManifest {
  id: string;                    // studio.design.apply_tokens
  namespace: string;             // studio.design
  title: string;                 // "Aplicar tokens de design"
  description: string;           // linguagem que o modelo entende
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  risk: 'read' | 'write' | 'destructive' | 'external';
  reversible: boolean;
  undoStrategy?: 'snapshot' | 'inverse_op' | 'none';
  requiresApproval: boolean;
  scopes: string[];              // design:write, agent:admin
  idempotent: boolean;
  timeoutMs: number;
  rateLimit?: { max: number; windowMs: number };
  dryRunSupported: boolean;
  handler: string;               // rota/função real
}
```

### 6.3 Namespaces propostos

| Namespace | Exemplos de ferramentas | Observação |
| :--- | :--- | :--- |
| `studio.creative` | `generate_image`, `generate_video`, `create_spreadsheet`, `export_artifact` | Já existe em `server/media/` e `server/studios/` |
| `studio.design` | `apply_tokens`, `check_contrast`, `create_variant`, `export_spec` | Base para o Design Studio |
| `studio.app_builder` | `create_blueprint`, `add_screen`, `build_apk`, `preview` | `server/studios/appBuilderServer.ts` |
| `studio.qa` | `run_suite`, `compare_baseline`, `list_regressions` | Ações de escrita com aprovação |
| `studio.backend` | `create_mock`, `run_sql`, `explain_plan` | `run_sql` é `destructive` |
| `studio.agents` | `create_agent`, `update_tools`, `pause_agent`, `rollback_version` | Reusa `agentsRouter` |
| `studio.workflows` | `create_flow`, `toggle_flow`, `run_flow_now` | Reusa `automation`/cron |
| `studio.knowledge` | `save_memory`, `search_brain`, `forget_memory` | `forget_memory` exige confirmação |
| `studio.media` | `play`, `pause`, `next`, `set_voice` | Baixo risco |
| `studio.system` | `open_app`, `lock_screen`, `system_status` | Alto risco, allowlist |
| `studio.governance` | `list_approvals`, `approve`, `deny`, `audit_log` | Admin |
| `studio.navigation` | `open`, `close`, `focus`, `deep_link` | Sempre `read` |

### 6.4 Fluxo de execução

```mermaid
sequenceDiagram
  participant U as Usuário
  participant M as Modelo
  participant G as Tool Gateway
  participant P as Policy Engine
  participant S as Studio
  participant L as Ledger
  U->>M: "gera um deck e aplica a marca"
  M->>G: propõe plano (2 tools)
  G->>P: valida schema + escopo + risco
  P-->>G: allow / review / deny
  alt review
    G-->>U: cartão de aprovação (o quê, por quê, impacto)
    U-->>G: aprova
  end
  G->>S: executa com idempotency_key
  S-->>G: resultado + snapshot
  G->>L: registra ação + undo token
  G-->>M: resultado
  M-->>U: "Deck pronto. Posso desfazer."
```

### 6.5 Política por risco

| Risco | Default | Exemplos |
| :--- | :--- | :--- |
| `read` | `allow` | navegar, listar, consultar status, buscar memória |
| `write` reversível | `allow` com undo | criar rascunho, aplicar token, gerar imagem, criar agente em pausa |
| `write` irreversível | `review` | publicar pacote, gerar APK final, enviar mensagem externa |
| `destructive` | `review` + confirmação explícita | apagar projeto, rodar SQL de escrita, esquecer memória |
| `external` | `review` | e-mail, WhatsApp, webhook, compra |
| Admin | `deny` por padrão | alterar permissões, kill switch, chaves |

### 6.6 Undo Ledger

- Toda ação `write`/`destructive` grava um registro: `actor`, `tool`, `input`, `snapshot`, `inverse_op`, `timestamp`, `session_id`.
- "Desfaz" executa a estratégia: `snapshot` (restaura estado), `inverse_op` (operação contrária) ou `none` (informa que não é reversível).
- Ação irreversível **nunca** é executada sem confirmação e sem registro.

### 6.7 MCP como contrato externo

- Expor cada namespace como **MCP server** (`calmon-studio-design`, `calmon-studio-creative`, etc.).
- O próprio assistente é um **MCP client** desses servidores — mesma API para uso interno e externo (Claude Code, Cursor, agentes de terceiros).
- Vantagem: um único contrato; o que o assistente pode fazer, um agente externo autorizado também pode, sob a mesma política.
- Segurança: MCP exposto só em localhost/rede confiável, com token e escopos; nunca sem autenticação.

### 6.8 Níveis de autonomia

| Nível | Nome | Comportamento |
| :--- | :--- | :--- |
| 0 | **Observar** | Só lê e responde |
| 1 | **Sugerir** | Propõe plano, não executa |
| 2 | **Executar com aprovação** | Executa `read`; `write` pede aprovação |
| 3 | **Executar dentro do envelope** | `write` reversível automático; irreversível pede aprovação |
| 4 | **Autônomo vigiado** | Executa e reporta; kill switch e auditoria sempre |

Promoção de nível por **evidência**: taxa de undo < 2%, zero incidentes, aprovação humana consistente por 30 dias.

---

## 7. Proposta 4 — Decomposição em agentes menores

### 7.1 O catálogo existente é a base (reaproveitar antes de criar)

**Sim — o assistente pessoal pode e deve usar os agentes que já existem.** Hoje o Chat já faz isso: `server/services/streamOrchestrator.ts` passa `serverState.agentsList` para `planMultiAgentExecution`, que resolve `@handle`/nome próprio e monta o plano multi-agente. O **Modo Assistente ainda não faz**: `/assistant/command` usa apenas `routeMaestroCommand` + uma chamada única de LLM. A lacuna, portanto, não é falta de agentes — é o assistente não consumir o catálogo que já existe.

Existem duas camadas de catálogo:

| Camada | Onde vive | Quantidade | Como usar |
| :--- | :--- | :--- | :--- |
| **Instalados** | `serverState.agentsList` | 17 seed + agentes instalados pelo usuário | Delegação direta (`agent-as-tool`) |
| **Loja de templates** | `AGENT_TEMPLATE_LIBRARY` | 43 | Agent Ops instala sob demanda |

**Regra de ouro:** o Modo Assistente deve reutilizar o **mesmo** `streamOrchestrator` e o **mesmo** `agentsList` do Chat. Nada de catálogo paralelo, nada de recriar especialista que já existe.

#### Mapeamento: agente existente → papel no plano

| Agente existente | Já resolve | Falta para o plano | Papel proposto |
| :--- | :--- | :--- | :--- |
| `calmon_master` (`@maestro`) | Orquestração, delegação, síntese | Live, handoff tipado, orçamento | **Maestro Live** (reuso) |
| `sentinel_security` (`@kira`) | Golpes, PDFs, privacidade | Política, aprovação, kill switch | **Safety & Approval** (reuso) |
| `cybersecurity_engineer` (`@aegis`) | Auditoria OWASP | Ferramentas de política | Safety (apoio) |
| `research_analyst` (`@atlas`) | Pesquisa web e síntese | Memória/RAG, citações | **Knowledge** (reuso) |
| `ux_ui_designer` (`@vega`) | UX/UI | Tokens, contraste, variantes | **Design** (reuso) |
| `presentation_creator` (`@dante`) | Slides/PDF | Exportação | **Creative** (reuso) |
| `document_specialist` (`@sofia`) | Documentos e e-mails | Exportação | **Creative** (reuso) |
| `flow_architect` (`@leo`) | Fluxos e rotinas | Criar/ativar/rodar | **Workflow** (reuso) |
| `frontend_mobile_developer` (`@neo`) | Frontend/mobile | Blueprint, build, preview | **App Builder** (reuso) |
| `backend_developer` (`@milo`) | Backend/APIs | Mock, SQL | **Backend & QA** (reuso) |
| `qa_engineer` (`@bia`) | Testes | Suítes, regressões | **Backend & QA** (reuso) |
| `code_reviewer` (`@caio`) | Revisão de código | Baseline, diff | Backend & QA (apoio) |
| `software_architect` (`@orion`) | Arquitetura | Análise de app | App Builder (apoio) |
| `devops_engineer` (`@theo`) | Docker/CI | Build e empacotamento | App Builder (apoio) |
| `english_tutor` (`@clara`) | Inglês | — | Fora do escopo (segue via Maestro) |
| `math_tutor` (`@newton`) | Matemática | — | Fora do escopo |
| `finance_business` (`@helena`) | Finanças | — | Fora do escopo |

Templates relevantes que ainda não estão instalados por padrão: `criador_imagens` (`@kauan`), `diretor_videos` (`@enzo`), `analista_planilhas` (`@iris`), `designer_slides_conteudo` (`@maya`), `presentation_creator` (`@mirella`), `ux_ui_designer` (`@luna`), `construtor_apps` (`@rafael`), `automation_engineer` (`@igor`), `data_scientist` (`@otto`). O Agent Ops instala o que faltar.

**Conclusão:** dos 16 especialistas, **7 já têm dono** no catálogo (Creative, Design, App Builder, Backend & QA, Workflow, Knowledge e Safety) e **7 são lacunas reais** (Live Session, Wake & Intent, Context & Screen, Memory, Proactivity, Agent Ops e Observability & Cost). Studio Navigator e Media & Voice são **ferramentas**, não agentes.

#### Cuidado com handles duplicados

Há colisões entre o seed e os templates: `@atlas` (research_analyst vs software_architect), `@vega` (ux_ui_designer vs research_analyst), `@dante` (presentation_creator vs backend_developer), `@sofia` (document_specialist vs tutor_estudos_enem), `@leo` (flow_architect vs frontend_mobile_developer), além de `@rafael` e `@enzo` repetidos dentro dos templates.

O código já reconhece parte disso: `isTemplateInstalled` compara por `template_id`/`role`, não por handle. O orquestrador deve seguir a mesma regra:

1. resolver **por `role`** primeiro;
2. depois por `template_id`;
3. por último `handle`/nome próprio, com desambiguação se houver mais de um;
4. `handle` é **alias de exibição**, nunca chave primária.

### 7.2 Topologia

Um **supervisor** (`Maestro Live`) mantém a conversa e o contexto. Os especialistas são chamados como **ferramentas** (`agent-as-tool`) ou recebem **handoff** quando precisam falar direto com o usuário. Profundidade máxima: 1 nível (um especialista não cria outro).

```mermaid
flowchart TD
  U[Usuário] --> ML[Maestro Live<br/>supervisor]
  ML --> S1[Squad Live]
  ML --> S2[Squad Studio]
  ML --> S3[Squad Ops]
  ML --> S4[Squad Trust]

  subgraph S1[Squad Live]
    L1[Live Session]
    L2[Wake & Intent]
    L3[Context & Screen]
    L4[Memory]
    L5[Proactivity]
  end

  subgraph S2[Squad Studio]
    D1[Navigator]
    D2[Creative]
    D3[Design]
    D4[App Builder]
    D5[Backend & QA]
  end

  subgraph S3[Squad Ops]
    O1[Agent Ops]
    O2[Workflow]
    O3[Knowledge]
    O4[Media & Voice]
  end

  subgraph S4[Squad Trust]
    T1[Safety & Approval]
    T2[Observability & Cost]
  end
```

### 7.3 Visão geral: supervisor + 16 especialistas

| # | Agente | Base no catálogo | Missão | Ferramentas | Autonomia |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **Maestro Live** (`@maestro`) | `calmon_master` | Supervisiona, mantém contexto, escolhe especialista, sintetiza | `delegate_agent`, `request_approval`, `read_state` | 2 |
| 2 | **Live Session** (`@live`) | **novo** (serviço) | Abrir/encerrar sessão, transporte, barge-in, fallback | `live.open`, `live.close`, `live.mute`, `live.interrupt` | 3 |
| 3 | **Wake & Intent** (`@intent`) | **novo** (NLU) | Wake word, ASR, gramática, confiança, desambiguação | `intent.classify`, `intent.disambiguate` | 3 |
| 4 | **Context & Screen** (`@contexto`) | **novo** | Contexto de tela/app sob demanda e opt-in; redigir PII | `context.snapshot`, `context.describe`, `context.redact` | 1 |
| 5 | **Memory** (`@memoria`) | **novo** (capacidade) | Curto prazo da sessão, preferências, resumo de turno | `memory.read`, `memory.write`, `memory.summarize` | 3 |
| 6 | **Proactivity** (`@proativo`) | **novo** | Sugestões com orçamento de interrupção e quiet hours | `proactivity.suggest`, `proactivity.snooze` | 1 |
| 7 | **Studio Navigator** (`@navegador`) | **ferramenta** | Abrir/focar/fechar módulos, deep links, voltar | `studio.navigation.*` | 3 |
| 8 | **Creative Studio** (`@criativo`) | `criador_imagens`, `diretor_videos`, `analista_planilhas`, `presentation_creator` | Imagem, vídeo, planilha, exportação | `studio.creative.*` | 3 |
| 9 | **Design** (`@design`) | `ux_ui_designer`, `designer_slides_conteudo` | Tokens, contraste/WCAG, variantes, specs | `studio.design.*` | 3 |
| 10 | **App Builder** (`@builder`) | `construtor_apps`, `frontend_mobile_developer` | Blueprint, telas, build, preview | `studio.app_builder.*` | 2 |
| 11 | **Backend & QA** (`@backend`) | `backend_developer`, `qa_engineer`, `code_reviewer` | Mock APIs, SQL, suítes, regressões | `studio.backend.*`, `studio.qa.*` | 2 |
| 12 | **Agent Ops** (`@agentes`) | **novo** (admin) | Criar/editar/pausar agentes, ferramentas, rollback | `studio.agents.*` | 2 |
| 13 | **Workflow** (`@fluxos`) | `flow_architect`, `automation_engineer` | Criar/ativar/rodar rotinas e fluxos | `studio.workflows.*` | 2 |
| 14 | **Knowledge** (`@cerebro`) | `research_analyst` | Salvar/buscar/esquecer memória, RAG | `studio.knowledge.*` | 2 |
| 15 | **Media & Voice** (`@midia`) | **ferramenta** (+ `diretor_videos`) | Música, TTS, voz, leitura de cartões | `studio.media.*` | 3 |
| 16 | **Safety & Approval** (`@sentinela`) | `sentinel_security`, `cybersecurity_engineer` | Aplicar política, aprovar/negar, kill switch | `policy.evaluate`, `approval.*`, `audit.*` | 3 |
| 17 | **Observability & Cost** (`@observa`) | **novo** | Latência, custo, falhas, loop, qualidade | `metrics.read`, `cost.read`, `trace.read` | 1 |

> 17 papéis no total: **1 supervisor existente** (`calmon_master`), **7 especialistas existentes**, **7 lacunas reais** e **2 ferramentas**. Nomes de exibição, prompts, ferramentas permitidas e KPIs estão em [`assistant-studio-agents.json`](./assistant-studio-agents.json).

### 7.4 Contrato de handoff

Nada de passar a conversa inteira. O handoff é estruturado:

```ts
export interface AgentHandoff {
  from: string;
  to: string;
  goal: string;                     // 1 frase
  findings: string[];               // fatos verificados
  decisions: string[];              // o que já foi decidido
  open_questions: string[];         // o que falta
  constraints: string[];            // escopo, orçamento, prazo
  artifacts: Array<{ id: string; kind: string; label: string }>;
  risk: 'low' | 'medium' | 'high';
  needs_approval: boolean;
  deadline_ms: number;
}
```

Regras: máximo 3 iterações por especialista (5 para código); orçamento de tokens por agente; se `open_questions` não bloquear, o especialista decide e registra; se bloquear, devolve ao supervisor — nunca pergunta direto ao usuário sem handoff.

### 7.5 Especificação dos agentes principais

#### 7.4.1 Maestro Live (supervisor)

- **Missão:** entender o pedido, montar o plano mínimo, delegar, reconciliar e responder em uma voz só.
- **Ferramentas:** `delegate_agent`, `request_approval`, `read_state`, `cancel_run`.
- **Não faz:** executar ferramenta de estúdio diretamente; isso é do especialista.
- **Saída:** plano + resultado consolidado + próximo passo sugerido.
- **KPIs:** plano correto na 1ª tentativa ≥ 85%; delegações desnecessárias < 10%; latência de decisão < 400 ms.

#### 7.4.2 Live Session

- **Missão:** manter a sessão viva, barata e interrompível.
- **Ferramentas:** `live.open`, `live.close`, `live.mute`, `live.interrupt`, `live.set_mode`.
- **Guardrails:** token efêmero; nunca logar áudio bruto; queda → fallback texto.
- **KPIs:** parada de barge-in ≤ 150 ms; reconexão < 2 s; zero áudio órfão.

#### 7.4.3 Wake & Intent

- **Missão:** transformar fala em intenção estruturada com confiança.
- **Ferramentas:** `intent.classify`, `intent.disambiguate`, `intent.explain`.
- **Guardrails:** abaixo de 0,6 → não executa; 0,6–0,85 → desambigua; alto risco → confirma.
- **KPIs:** acerto top-1 ≥ 90% nos comandos canônicos; taxa de desambiguação < 15%; PT-BR com sotaques regionais.

#### 7.4.4 Context & Screen

- **Missão:** responder "isso aqui" com contexto mínimo necessário.
- **Ferramentas:** `context.snapshot`, `context.describe`, `context.redact`.
- **Guardrails:** sob demanda por padrão; ambiente só opt-in; PII redigida antes do modelo; nada de screenshot em nuvem sem consentimento.
- **KPIs:** contexto útil ≥ 80%; vazamento de PII = 0.

#### 7.4.5 Studio Navigator

- **Missão:** levar o usuário ao lugar certo e manter o estado.
- **Ferramentas:** `studio.navigation.open|close|focus|deep_link|back`.
- **Guardrails:** não navega durante confirmação pendente sem cancelar.
- **KPIs:** navegação correta ≥ 98%; tempo até a tela < 300 ms.

#### 7.4.6 Creative Studio

- **Missão:** gerar e iterar mídia e planilhas.
- **Ferramentas:** `studio.creative.generate_image|generate_video|create_spreadsheet|export|refine`.
- **Guardrails:** jobs longos retornam `job_id`; custo estimado antes de gerar vídeo; exportação com aprovação se externa.
- **KPIs:** primeira prévia < 10 s; retrabalho por prompt < 2 iterações; custo por entrega dentro do teto.

#### 7.4.7 Design

- **Missão:** aplicar identidade visual com precisão, não por screenshot.
- **Ferramentas:** `studio.design.apply_tokens|check_contrast|create_variant|export_spec`.
- **Guardrails:** tokens como fonte da verdade; contraste WCAG AA mínimo; nunca sobrescrever componente sem snapshot.
- **KPIs:** aderência ao token ≥ 95%; zero regressão de contraste; undo disponível em 100% das escritas.

#### 7.4.8 Agent Ops

- **Missão:** criar, configurar e versionar agentes com segurança.
- **Ferramentas:** `studio.agents.create|update_tools|pause|resume|rollback|list`.
- **Guardrails:** agente novo nasce pausado; `allowed_tools` nunca maior que o escopo do solicitante; rollback sempre disponível.
- **KPIs:** criação < 30 s; zero agente sem dono; rollback em 1 comando.

#### 7.4.9 Safety & Approval

- **Missão:** ser o adulto na sala.
- **Ferramentas:** `policy.evaluate`, `approval.request|decide`, `audit.query`, `kill_switch`.
- **Guardrails:** decisão determinística, fora do modelo; nega por padrão o que não estiver declarado; registra quem aprovou e por quê.
- **KPIs:** 100% das ações de alto risco com registro; aprovação com contexto completo; tempo de decisão < 2 min.

#### 7.4.10 Observability & Cost

- **Missão:** provar que ficou melhor e mais barato.
- **Ferramentas:** `metrics.read`, `cost.read`, `trace.read`, `regression.read`.
- **Guardrails:** read-only; agrega por sessão/agente/ferramenta.
- **KPIs:** dashboard de 6 métricas em tempo real; alerta de loop em < 30 s; custo por sessão visível.

### 7.6 O que **não** deve virar agente

| Item | Por quê | Onde fica |
| :--- | :--- | :--- |
| Formatação de resposta | Custo sem ganho | Supervisor + template |
| Confirmação/undo | Precisa ser determinístico | Policy Engine + Ledger |
| Navegação simples | Latência desnecessária | Navigator/atalho direto |
| Ações de 1 ferramenta | Overhead de handoff | Skill carregada sob demanda |
| Regras de segurança | Não pode ser negociado pelo modelo | Código |

---

## 8. Roadmap por fases

### Fase 0 — Contratos e instrumentação (1–2 semanas)

- Criar `CapabilityManifest` + `commandRegistry` (mesmo catálogo alimenta voz, ajuda, UI e prompt).
- Ligar o Modo Assistente ao `streamOrchestrator`/`agentsList` (reuso do catálogo) e canonicalizar por `role`/`template_id`.
- Criar `toolGateway` + `policyEngine` + `undoLedger` em modo *shadow* (só audita, não bloqueia).
- Instrumentar latência/turno, custo e taxa de erro.
- Feature flags: `live_mode`, `studio_tools`, `ambient_mode`.

**Saída:** catálogo com ≥ 30 capacidades mapeadas; dashboard básico; zero mudança de comportamento.

### Fase 1 — Modo Live P0 (2–4 semanas)

- Sessão full-duplex com token efêmero, WebSocket + fallback texto (WebRTC pendente).
- Barge-in, VAD + fim de turno semântico, legendas, fallback texto.
- Comandos universais (cancelar, desfaz, repete, ajuda, modo discrição).
- `VoiceLiveHudModal` migrado para a sessão Live (WS como transporte primário de
  texto e áudio; `/voice/transcribe` + `/voice/tts` como fallback).
- WebRTC nativo só entra depois da escolha de SFU (LiveKit/mediasoup); o
  transporte WS cobre navegador desktop/mobile enquanto isso.

**Saída:** latência p95 ≤ 1,5 s; barge-in ≤ 150 ms; 0 sessão muda.

### Fase 2 — Controle do Studio (3–5 semanas)

- Ferramentas `read` de todos os estúdios (navegar, listar, status, consultar).
- Escritas reversíveis do Criativo, Design e Agentes com undo.
- Aprovação por ferramenta na Central de Aprovações.
- "Assumir o controle" no HUD com trilha de passos e "Parar tudo".

**Saída:** 10 comandos de estúdio ponta a ponta; 100% das escritas com undo; 0 ação sem auditoria.

### Fase 3 — Mãos-livres, contexto e MCP (3–6 semanas)

- Modo mãos-livres com wake word local e VAD ajustável.
- Contexto de tela sob demanda ("olha isso") + redaction.
- Expor `studio.design`, `studio.creative`, `studio.agents` como MCP.
- Proatividade com quiet hours e orçamento de interrupção.

**Saída:** 3 MCP servers; proatividade com < 1 sugestão indesejada por hora; opt-in claro.

### Fase 4 — Autonomia vigiada (contínuo)

- Promoção de autonomia por evidência.
- Agentes especialistas completos (17) com handoff estruturado.
- Otimização de custo e qualidade por agente.
- Avaliação contínua (golden set de comandos e tarefas).

**Saída:** nível 3 para escritas reversíveis; nível 2 para irreversíveis; NPS/confiança em alta.

### 8.1 Status de implementação (P0–P3)

O Control Plane está implementado em `server/control-plane/` e montado em `server.ts`
sob o prefixo `/control-plane`. O Modo Assistente consome o mesmo pipeline do Chat.

| Fase | Entrega | Estado |
| :--- | :--- | :--- |
| P0 | `CapabilityManifest` declarativo (`capabilities.ts`), com schema Zod, risco, escopo, undo e handler | ✅ |
| P0 | `commandRegistry.ts` PT-BR com aliases, slots, confiança, desambiguação e comandos universais | ✅ |
| P0 | `toolGateway.ts` (schema → política → aprovação → execução → undo → auditoria → métrica) | ✅ |
| P0 | `policyEngine.ts` + `undoLedger.ts` + `observability.ts` | ✅ |
| P0 | `liveSessionManager.ts` (token efêmero, barge-in, mute, modo, fallback texto) | ✅ |
| P0 | Modo Assistente usando `planMultiAgentExecution` + `agentsList` e expondo `orchestration` | ✅ |
| P1 | Ferramentas `read`/`write` dos estúdios: navegação, criativo, design, app builder, backend, QA, agentes, workflows, conhecimento, mídia, sistema e governança | ✅ |
| P1 | Central de aprovação por ferramenta via `serverState.approvals` (`decideApproval`) | ✅ |
| P1 | Comandos universais + `GET /control-plane/commands/help` | ✅ |
| P2 | `contextService.ts` (snapshot + redaction), `proactivityService.ts` (quiet hours/orçamento) | ✅ |
| P2 | MCP JSON-RPC (`initialize`, `tools/list`, `tools/call`) em `mcpServer.ts` | ✅ |
| P2 | Observabilidade (`metrics.read`, `cost.read`, `trace.read`, `regression.read`) | ✅ |
| P3 | `autonomyGovernor.ts` (promoção por evidência + overrides auditáveis) | ✅ |
| P3 | Desambiguação com continuidade por sessão (`pendingIntentStore.ts`) e idempotência curta para escrita (`idempotency.ts`) | ✅ |
| P3 | Orçamento de latência por capacidade com alerta em `metrics.summary` e explicação amigável de negação | ✅ |
| P3 | Tool-calling nativo do assistente: catálogo do Control Plane vira `FunctionDeclaration` e executa no `toolGateway` (`assistantTools.ts`) | ✅ |
| P3 | Golden set de intenções PT-BR (`goldenIntents.test.ts`) cobrindo comandos, aliases, desambiguação e frases negativas | ✅ |
| P3 | Métricas persistidas em SQLite + exportação por `/control-plane/metrics/export` (`metricsStore.ts`) | ✅ |
| P3 | Cards de aprovação/undo no chat reaproveitando o card do HUD (`source: control_plane`) | ✅ |
| P3 | Scheduler de proatividade (`proactivityScheduler.ts`) com fila, tick automático e endpoints `/proactivity/queue` e `/proactivity/tick` | ✅ |
| P3 | Sumarização de memória longa persistida em SQLite (`memorySummarizer.ts`) injetada no prompt do assistente | ✅ |
| P3 | Transporte WS real do Live (`liveTransport.ts`): sessão, texto, barge-in, mute, modo e stop via `/ws` | ✅ |
| P4 | Streaming de áudio no Live (`live.audio.begin/chunk/end/cancel`): buffer por sessão, limite 8 MB/2 min, transcrição server-side (`audioTranscription.ts`) e evento `live.audio.transcript` | ✅ |
| P4 | Captura PCM16 local (`audio/pcm;rate=16000`) via AudioWorklet, WAV montado no servidor (`liveAudioPcm.ts`) e VAD por RMS sem blobs | ✅ |
| P4 | Parciais do faster-whisper no worker a cada ~500 ms (janela de 8 s) via `live.audio.partial`, sem disparar nuvem | ✅ |
| P4 | TTS local em streaming por sentença (`speechStreamPlayer.ts`, concorrência 2, barge-in limpa a fila) | ✅ |
| P4 | Barge-in automático durante o playback (`bargeInMonitor.ts`): 3 frames RMS de 100 ms, sem enviar o eco do TTS ao STT e desligado sem AEC | ✅ |
| P4 | Cliente/HUD: caminho local `LocalVoiceCapture`, com `MediaRecorder`/`/voice/transcribe` como fallback | ✅ |
| P4 | Worker Python: `faster-whisper` nos requirements e modo offline (`local_files_only`) por padrão | ✅ |
| P4 | WebRTC full-duplex nativo (codecs, jitter buffer, SFU) | ⏭️ descartado para loopback; LiveKit só para acesso remoto |

**Rotas principais:** `/control-plane/capabilities`, `/commands`, `/commands/resolve`,
`/commands/execute`, `/invoke`, `/undo`, `/approvals`, `/live/*`, `/context/*`,
`/proactivity/*`, `/metrics/*` (incluindo `/metrics/export`), `/autonomy`,
`/memory/summaries`, `/memory/summarize` e `/mcp`.

**Integrações:** `GET /agents/tools` agora anexa o manifest ao catálogo legado;
`assistantRouter` só intercepta comandos de Studio quando `route.actionKind === 'chat'`
e a confiança é alta, preservando os replies determinísticos existentes.

**Testes:** `server/control-plane/*.test.ts` (registry, gateway, ponte do assistente,
intenções pendentes, idempotência, tool-calling, métricas e golden set), além de
`npm run typecheck:server`, `server/maestro/assistantRouter.test.ts` e
`server/routes/routes.test.ts`. Os testes do Control Plane já entram em
`npm test`, `npm run test:server` e `npm run test:unit`.

**Tool-calling:** o assistente passa `toolContext` (papel/autonomia da sessão) para
`generateAssistantReply`; o LLM recebe as capacidades como ferramentas e só pode
executar pelo gateway. Capacidades de autoelevação/contenção global
(`kill_switch`, `set_autonomy`, `update_tools`) ficam fora do catálogo do modelo.
Resultados pendentes de aprovação ou negados voltam ao modelo como dados
estruturados, e o streaming emite eventos `tool` (start/done).

**Pendências conscientes:** o transporte WS do Live cobre controle de sessão,
turnos de texto, barge-in, mute, modo e stop via `/ws`, reutilizando o pipeline do
assistente, e o `VoiceLiveHudModal` já usa esse canal como transporte primário de
texto/controle (com `LiveSessionClient` + `useLiveAssistantSession`). O áudio
full-duplex roda **local**: PCM16 16 kHz via AudioWorklet → WAV no servidor →
transcrição final no worker (faster-whisper), com parciais de ~500 ms e TTS Kokoro
em streaming por sentença. Durante o TTS, um monitor PCM16 separado detecta fala
do usuário por RMS e interrompe a resposta sem enviar o eco ao STT; sem AEC
reportado pelo navegador, a interrupção fica no botão/Esc. O caminho HTTP
(`MediaRecorder` + `/voice/transcribe`)
continua como fallback quando AudioWorklet/WS/worker não estão disponíveis. WebRTC
foi descartado para loopback; LiveKit self-hosted só será reavaliado se surgir
acesso remoto/multi-dispositivo. O catálogo de módulos do servidor
(`server/control-plane/studioModules.ts`) espelha o do cliente e deve acompanhar
novos módulos.

### 8.2 Como testar

**1. Verificação estática e suíte automatizada**

```bash
npm install
npm run typecheck:server        # server + control plane
npm run typecheck               # cliente React
npx tsx --test server/control-plane/*.test.ts   # foco no Control Plane
npm run test:server             # regressão de servidor (esperado: 221/221)
npm run test:services           # cliente (inclui liveSessionClient, esperado: 171/171)
```

Os testes do Control Plane cobrem catálogo/registry, política, gateway, undo,
desambiguação, idempotência, tool-calling, golden set PT-BR, métricas, scheduler,
memória longa e transporte Live (incluindo a ação de navegação em `live.reply`).
No cliente, `src/services/assistant/liveSessionClient.test.ts` exercita o
WebSocket com um socket falso: sessão, texto, barge-in, mute, modo, fallback de
áudio, queda de conexão e reabertura após `session_not_found`.

**2. Subir o projeto**

```bash
npm run dev
```

`server.ts` sobe a API e o Vite em `http://localhost:3000`. No boot, o log mostra
um **Bootstrap token** (válido por 15 min, uso único). Troque-o por uma sessão a
partir de loopback:

```bash
curl -i -X POST http://127.0.0.1:3000/api/v1/auth/bootstrap/exchange \
  -H "Content-Type: application/json" \
  -d "{\"token\":\"<BOOTSTRAP_TOKEN>\"}"
```

Guarde o `session_token` retornado. Chamadas `GET` aceitam o cookie
`calmon_session=...`; chamadas de escrita (`POST`) devem usar o header
`x-calmon-session: <SESSION_TOKEN>` (o guard de CSRF exige `Origin` +
`x-csrf-token` quando a autenticação é só por cookie).

**3. Control Plane por HTTP**

```bash
# Catálogo declarativo e ajuda de comandos
curl -H "Cookie: calmon_session=<SESSAO>" \
  http://127.0.0.1:3000/api/v1/control-plane/capabilities
curl -H "Cookie: calmon_session=<SESSAO>" \
  http://127.0.0.1:3000/api/v1/control-plane/commands/help

# Resolver e executar um comando de Studio (campo "text")
curl -X POST -H "x-calmon-session: <SESSION_TOKEN>" -H "Content-Type: application/json" \
  -d "{\"text\":\"Quais módulos existem?\"}" \
  http://127.0.0.1:3000/api/v1/control-plane/commands/execute
```

**3.1 Smoke automatizado ponta a ponta**

O script `scripts/smoke-control-plane.mjs` autentica, exercita HTTP e o WebSocket
do Live e falha com código 1 se algo estiver quebrado:

```bash
# use o Bootstrap token exibido no boot
npm run smoke:control-plane -- --token <BOOTSTRAP_TOKEN>

# ou reutilize uma sessão existente
npm run smoke:control-plane -- --cookie "calmon_session=<SESSAO>"

# ou login por senha
npm run smoke:control-plane -- --username admin --password <SENHA>
```

Ele cobre: `/auth/me`, catálogo de capacidades/comandos, execução de comando read,
escrita reversível + undo, criação/recusa de aprovação, tick de proatividade,
sumarização/listagem de memória longa e o ciclo Live (`start`, `text`, `barge_in`,
`mute`, `mode`, `audio`, `stop`). No turno Live de navegação ("abre o chat"), o
smoke exige `action: { type: "navigate", tab: "chat" }` em `live.reply`. Use
`--skip-ws` ou `--skip-mutating` para recortes; `--timeout <ms>` ajusta a espera
(default 30 s).

**4. Aprovação e undo no chat**

- Peça no assistente uma ação destrutiva (ex.: apagar um projeto) e confirme que
  aparece o card de aprovação no HUD.
- Aprovar/recusar chama `POST /control-plane/approvals/:id/decide`.
- Para uma escrita reversível (ex.: renomear um projeto), o card "Desfazer" chama
  `POST /control-plane/undo/:id` e restaura o estado anterior.

**5. Proatividade**

```bash
curl -H "Cookie: calmon_session=<SESSAO>" \
  http://127.0.0.1:3000/api/v1/control-plane/proactivity/queue
curl -X POST -H "x-calmon-session: <SESSION_TOKEN>" \
  http://127.0.0.1:3000/api/v1/control-plane/proactivity/tick
```

Fora de `NODE_ENV=test`, o scheduler roda sozinho; o `tick` manual força uma
passagem e devolve o que foi enviado/pulado com o motivo.

**6. Memória longa**

```bash
curl -X POST -H "x-calmon-session: <SESSION_TOKEN>" -H "Content-Type: application/json" \
  -d "{\"session_id\":\"minha-sessao\",\"turns\":[{\"role\":\"user\",\"content\":\"planeje o lançamento\"},{\"role\":\"assistant\",\"content\":\"criei o plano\"}]}" \
  http://127.0.0.1:3000/api/v1/control-plane/memory/summarize

curl -H "Cookie: calmon_session=<SESSAO>" \
  http://127.0.0.1:3000/api/v1/control-plane/memory/summaries
```

O resumo é consolidado automaticamente a partir de 8 turnos de histórico e
injetado no prompt do assistente como memória durável da sessão.

**7. Live por WebSocket**

Com uma sessão autenticada, conecte em `ws://localhost:3000/ws` e troque
mensagens JSON:

```jsonc
{ "type": "live.start", "payload": {} }
// resposta: { "type": "live.started", "payload": { "session": { "id": "live_..." } } }

{ "type": "live.text", "payload": { "session_id": "live_...", "prompt": "abre o design studio" } }
// eventos: live.thinking → live.reply (ou live.error)

{ "type": "live.barge_in", "payload": { "session_id": "live_..." } }
{ "type": "live.mute", "payload": { "session_id": "live_...", "muted": true } }
{ "type": "live.mode", "payload": { "session_id": "live_...", "mode": "discreet" } }
{ "type": "live.stop", "payload": { "session_id": "live_..." } }
```

`live.text` reutiliza o pipeline do assistente (mesmo endpoint
`/assistant/command`). A resposta `live.reply` carrega `reply`, `control`,
`disambiguation`, `pendingApproval` e `action`; quando o turno é uma intenção de
navegação falada, `action` vem no mesmo formato de `/voice/converse`
(`{ "type": "navigate", "tab": "chat" }`), então o HUD troca de aba sem duplicar
regras no cliente. `live.audio` responde `live.fallback` apontando para
`/voice/transcribe` e `/voice/tts`, que seguem sendo o caminho de áudio atual.

No cliente React, o transporte é encapsulado em
`src/services/assistant/liveSessionClient.ts` (socket injetável, timeouts,
barge-in e heartbeat) e exposto pelo hook `useLiveAssistantSession`. O HUD usa o
WebSocket como caminho primário de texto/controle e só repete um turno por
`/voice/converse` quando a falha aconteceu comprovadamente antes de o turno
chegar ao pipeline (socket indisponível); queda no meio do turno ou timeout não
disparam fallback para não duplicar ações.

**8. UI**

- **HUD do assistente** (`src/features/assistant/AssistantHudView.tsx`): cards de
  aprovação/undo, trilha de passos e "Parar tudo".
- **Modo Live** (`src/features/companion/VoiceLiveHudModal.tsx`): sessão via
  WebSocket (`liveSessionClient`), legendas, barge-in e modo discrição; o
  gravador + `/voice/transcribe`/`/voice/tts` continua como caminho de áudio e
  fallback de texto quando o WS está indisponível.
- **Central de Aprovações** e **Governança**: autonomia, kill switch e auditoria.

---

## 9. Backlog priorizado

| Prioridade | Item | Esforço | Depende de | Estado |
| :--- | :--- | :--- | :--- | :--- |
| P0 | `commandRegistry` + `intent.classify` | M | — | ✅ |
| P0 | Modo Assistente consumir `planMultiAgentExecution` + `agentsList` | P | — | ✅ |
| P0 | Registry canônico por `role`/`template_id` (handles como alias) | M | — | ✅ |
| P0 | Sessão Live + barge-in + fallback | G | token efêmero | ✅ |
| P0 | `CapabilityManifest` + `toolGateway` | G | — | ✅ |
| P0 | `undoLedger` + auditoria | M | gateway | ✅ |
| P1 | Ferramentas read de todos os estúdios | M | manifest | ✅ |
| P1 | Escritas reversíveis (criativo/design/agentes) | G | gateway | ✅ |
| P1 | Central de aprovação por ferramenta | M | policy | ✅ |
| P1 | Comandos universais + tela de ajuda gerada | P | registry | ✅ |
| P2 | Contexto de tela + redaction | M | consentimento | ✅ |
| P2 | MCP servers dos estúdios | G | gateway | ✅ |
| P2 | Proatividade com orçamento | M | contexto | ✅ |
| P2 | Dashboard de observabilidade | M | instrumentação | ✅ |
| P3 | Autonomia promovida por evidência | G | métricas | ✅ |
| P3 | Tool-calling nativo do assistente no `toolGateway` | G | manifest | ✅ |
| P3 | Golden set de intenções PT-BR | P | registry | ✅ |
| P3 | Métricas persistidas + exportação | M | SQLite | ✅ |
| P3 | Continuidade de desambiguação + idempotência de voz | P | registry | ✅ |
| P3 | Cards de aprovação/undo no chat | P | gateway | ✅ |
| P3 | Scheduler de proatividade (fila + tick) | M | proatividade | ✅ |
| P3 | Memória longa sumarizada e persistida | M | SQLite | ✅ |
| P3 | Transporte WS do Live (texto, barge-in, mute, modo, stop) | M | sessão Live | ✅ |
| P3 | Migrar `VoiceLiveHudModal` para a sessão Live via WS (gravador como fallback) | M | transporte WS | ✅ |
| P3 | `LiveSessionClient` + `useLiveAssistantSession` (socket injetável, heartbeat, fallback seguro) | M | transporte WS | ✅ |
| P4 | Speech-to-speech full-duplex local (PCM16 + faster-whisper + Kokoro em streaming) | G | transporte WS | ✅ |
| P4 | WebRTC / LiveKit self-hosted para acesso remoto | G | transporte WS | ⏭️ só se houver multi-dispositivo |
| P4 | 7 especialistas restantes como templates com handoff (Live, Wake, Contexto, Memória, Proatividade, Agent Ops, Observabilidade) | G | catálogo | ⏳ |

> P = pequeno (≤ 2 dias), M = médio (3–5 dias), G = grande (1–2 semanas), por pessoa.

---

## 10. Riscos e mitigação

| Risco | Prob. | Impacto | Mitigação |
| :--- | :--- | :--- | :--- |
| Latência de voz acima do aceitável | Alta | Alto | S2S nativo, WebRTC, tools assíncronas, fallback texto |
| Falso barge-in (teclado, tosse) | Alta | Médio | 3 frames + limiar RMS + duck antes de stop |
| ASR erra sotaque/nome | Média | Alto | Variantes fonéticas (já existem), confiança, confirmação, edição por texto |
| Agente destrutivo sem aprovação | Baixa | Crítico | Política fora do modelo, deny-by-default, snapshot, kill switch |
| Fadiga de aprovação | Alta | Alto | Aprovar só alto risco; envelope de baixo risco; agrupar pedidos |
| Custo de voz/minuto | Média | Alto | Voz só no canal de voz; modelo de texto para o resto; orçamento por sessão |
| Vazamento de contexto de tela | Média | Crítico | Opt-in, gate local, redaction, sem screenshot em nuvem por padrão |
| Explosão de ferramentas | Alta | Médio | Namespaces, geração a partir do manifest, skills sob demanda |
| Loop/deadlock multi-agente | Média | Alto | Limite de 3 iterações, profundidade 1, detecção de loop, timeout |
| Lock-in de provedor de voz | Média | Médio | Interface de capacidade única, fallback entre provedores |
| "Controle total" virar permissão total | Média | Crítico | Documentar e testar o modelo de envelope; auditoria independente |

---

## 11. Testes de aceitação (exemplos)

```gherkin
Cenário: barge-in interrompe fala
  Dado que o assistente está falando
  Quando o usuário fala "espera"
  Então o áudio para em menos de 150 ms
  E o trecho não ouvido não entra no contexto
  E o assistente responde ao novo turno

Cenário: comando de estúdio com undo
  Dado que o usuário diz "aplica os tokens da marca no Design Studio"
  Quando a confiança é alta e a ação é reversível
  Então a ação executa e o HUD mostra "feito — desfazer"
  Quando o usuário diz "desfaz"
  Então o estado anterior é restaurado
  E o ledger registra as duas operações

Cenário: ação irreversível exige confirmação
  Dado que o usuário diz "apaga o projeto X"
  Então o assistente pergunta o quê, por quê e impacto
  E não executa sem "confirmo"
  E registra quem aprovou

Cenário: baixa confiança desambigua
  Dado que o usuário diz "faz aquele relatório"
  Quando há mais de um relatório possível
  Então o assistente oferece 2–3 opções
  E não executa nada antes da escolha
```

---

## 12. Métricas globais do programa

| Dimensão | Métrica | Meta |
| :--- | :--- | :--- |
| Voz | latência p95 até primeiro áudio | ≤ 1,5 s |
| Voz | comandos concluídos sem repetir | ≥ 90% |
| Voz | falsos barge-in / 10 min | < 1 |
| Intenção | top-1 em comandos canônicos | ≥ 90% |
| Studio | ações de estúdio por voz | ≥ 30 no P2 |
| Controle | escritas com undo disponível | 100% |
| Controle | ações de alto risco auditadas | 100% |
| Agentes | tarefas concluídas no 1º plano | ≥ 85% |
| Agentes | loops/deadlocks | 0 |
| Custo | custo médio por sessão de voz | dentro do teto definido |
| Confiança | taxa de undo/incidente | < 2% |

---

## Anexo A — Mapa de mudanças por arquivo

| Arquivo | Mudança |
| :--- | :--- |
| `src/services/assistant/assistantHudEngine.ts` | Novos estados Live; `resolveLedRingColors` para barge-in/ambiente; `detectModeSwitchIntent` delega ao registry |
| `src/services/voice/voiceCompanion.ts` | `detectWakeWord` mantém variantes; exportar normalização e confiança |
| `src/services/voice/commandRegistry.ts` *(novo)* | Registro único de comandos/slots/risco/confirmação |
| `src/features/assistant/AssistantHudView.tsx` | Estados Live, legendas, cartões de ação, "assumir o controle", "parar tudo" |
| `src/features/companion/VoiceLiveHudModal.tsx` | Usa `LiveSessionClient`/`useLiveAssistantSession`; WS primário para texto/controle, HTTP para áudio e fallback |
| `src/services/assistant/liveSessionClient.ts` *(novo)* | Cliente WS testável: sessão, texto, barge-in, mute, modo, fallback de áudio, heartbeat e reconexão |
| `src/hooks/useLiveAssistantSession.ts` *(novo)* | Hook React com snapshot e métodos estáveis da sessão Live |
| `server/voice/navigationIntent.ts` *(novo)* | Resolução compartilhada de navegação falada entre `/voice/converse` e `live.reply` |
| `server/routes/assistantRouter.ts` | Reutilizar `planMultiAgentExecution` + `agentsList`; `/assistant/live/session`, `/assistant/live/tool`, `/assistant/commands` |
| `server/services/streamOrchestrator.ts` | Fonte única de orquestração: Chat e Assistente usam o mesmo plano; catálogo por `role` |
| `server/maestro/maestroEngine.ts` | Regex → `intent.classify` com fallback; manter `routeMaestroCommand` compatível |
| `server/control-plane/capabilityRegistry.ts` *(novo)* | Manifest de todas as capacidades |
| `server/control-plane/toolGateway.ts` *(novo)* | Validação, política, execução, idempotência, auditoria |
| `server/control-plane/policyEngine.ts` *(novo)* | allow/review/deny por risco e escopo |
| `server/control-plane/undoLedger.ts` *(novo)* | Snapshot/inverse-op/undo |
| `server/studios/*Tools.ts` *(novo)* | Handlers por estúdio ligados ao manifest |
| `server/routes/agentsRouter.ts` | `GET /tools` gerado do manifest |
| `src/services/agents/multiOrchestrator.ts` | Handoff estruturado, orçamento por agente, loop guard |
| `docs/documentacao/frontend/features-telas.md` | Atualizar descrição de assistente/estúdios |

---

## Anexo B — Fontes

### Voz em tempo real
- Fora Soft — *Speech-to-Speech 2026: OpenAI Realtime vs Gemini Live*: https://www.forasoft.com/learn/ai-for-video-engineering/articles-ai/speech-to-speech-realtime-api-gemini-live-seamless
- Google AI Developers Forum — *Hard-Won Patterns for Building Voice Apps with Gemini Live* (mar/2026): https://discuss.ai.google.dev/t/hard-won-patterns-for-building-voice-apps-with-gemini-live-march-2026/128155
- Google/DEV — *How to Build a Real-Time Voice AI Agent with the Gemini Live API*: https://dev.to/googleai/how-to-build-a-real-time-voice-ai-agent-with-the-gemini-live-api-1dhe
- Fora Soft — *OpenAI Realtime API: Production Voice Agents (2026)*: https://www.forasoft.com/blog/article/openai-realtime-api-voice-agent-production-guide-2026
- VideoSDK — *OpenAI Realtime Voice API: Developer Guide 2026*: https://www.videosdk.live/developer-hub/ai/openai-realtime-voice-api
- TECHSY — *OpenAI Realtime API Voice Agent: 7-Step Build*: https://techsy.io/blog/openai-realtime-api-voice-agent
- Deepgram — *Deepgram vs OpenAI Realtime API: Voice agents 2026*: https://deepgram.com/blog/deepgram-voice-agent-api-vs-openai-realtime-api

### UX de voz
- Skyrye Design — *Voice User Interface Design: The 2026 Guide*: https://skyryedesign.com/design/ux-ui/voice-user-interface-design
- Lazarev.agency — *2026 voice UI design guide for AI products*: https://www.lazarev.agency/articles/voice-ui-design
- UX Patterns Guide — *Voice command UX Pattern*: https://uxpatternsguide.com/patterns/voice-command
- Eleken — *Voice UI Design: Best Practices 2026*: https://www.eleken.co/blog-posts/voice-ui-design
- ParallelHQ — *Voice User Interface Design Principles (2026)*: https://www.parallelhq.com/blog/voice-user-interface-vui-design-principles

### Assistentes ambientes
- Skycrumbs — *Ambient AI in 2026*: https://skycrumbs.com/blog/ambient-ai-2026
- Fazm — *Proactive AI Agents and Local Sensing (2026)*: https://fazm.ai/t/proactive-ai-agents-local-sensing
- EasyClaw — *Ambient AI: How Proactive Background Agents Work*: https://easyclaw.com/blog/knowledge/ambient-ai
- Dymesty — *Personal AI Assistant in 2026*: https://dymesty.com/blogs/articles/personal-ai-assistant-2026

### Estúdios agênticos / MCP
- AISquadX — *Figma AI Agent in 2026*: https://www.aisquadx.tech/blog/figma-ai-agent-guide-2026
- TheHuman2AI — *Figma: Agentic workflows and the MCP (Config 2026)*: https://thehuman2ai.com/design/videos/figma-config2026-agentic-workflows-mcp
- IMG.LY — *AI Design Agents in 2026*: https://img.ly/blog/ai-design-agents
- BuildMVPFast — *MCP Explosion: Figma, Slack 2026*: https://www.buildmvpfast.com/blog/mcp-explosion-figma-slack-france-defi-servers-2026

### Computer use
- Fazm — *Best Open Source Computer Use Agents in 2026*: https://fazm.ai/blog/best-open-source-computer-use-agents-2026-local-desktop-control
- Fazm — *How AI Agents Gain OS-Level Control Through Accessibility APIs*: https://fazm.ai/t/ai-desktop-agent-accessibility-api-os-control
- Vercel Labs / explainx — *agent-desktop, computer use via accessibility tree*: https://www.explainx.ai/blog/vercel-agent-desktop-accessibility-tree-computer-use-cli-2026

### Orquestração multi-agente
- Developers Digest — *Multi-Agent Orchestration Patterns (2026)*: https://www.developersdigest.tech/blog/multi-agent-orchestration-patterns
- Digital Applied — *Multi-Agent Orchestration: 5 Patterns That Work in 2026*: https://www.digitalapplied.com/blog/multi-agent-orchestration-5-patterns-that-work
- LangChain — *Choosing the Right Multi-Agent Architecture*: https://www.langchain.com/blog/choosing-the-right-multi-agent-architecture
- ZTABS — *AI Agent Orchestration 2026*: https://ztabs.co/blog/ai-agent-orchestration-multi-agent-systems-2026
- Velocity — *Multi-Agent AI Orchestration in 2026: 7 Patterns*: https://www.velsof.com/ai-agents/multi-agent-ai-orchestration-patterns

### Human-in-the-loop / controle
- Permit.io — *Human-in-the-Loop for AI Agents*: https://www.permit.io/blog/human-in-the-loop-for-ai-agents-best-practices-frameworks-use-cases-and-demo
- pean.dev — *Human-in-the-Loop AI Agents: Approvals and Guardrails*: https://www.pean.dev/blog/human-in-the-loop-ai-agents-approvals-guardrails-safe-actions
- Dawiso — *Human in the Loop vs Human on the Loop*: https://www.dawiso.com/blog-post/human-in-the-loop-vs-human-on-the-loop-ai-agents
- DataKnobs — *HITL: Approval Gates & Audit*: https://www.dataknobs.com/agentic-ai/13-ai-agent-human-in-the-loop.html

---

## Anexo C — Glossário rápido

| Termo | Significado |
| :--- | :--- |
| **S2S** | Speech-to-speech: áudio entra, áudio sai, sem etapa explícita de texto |
| **Barge-in** | Usuário interrompe o assistente e o assistente para |
| **VAD** | Voice Activity Detection: separa fala de silêncio/ruído |
| **Fim de turno semântico** | Modelo decide se a frase terminou, não só o silêncio |
| **Tool plane** | Camada que valida, autoriza e executa ferramentas |
| **Capability Manifest** | Declaração de uma capacidade: schema, risco, política, undo |
| **Undo Ledger** | Registro que permite desfazer ações |
| **Handoff** | Passagem estruturada de trabalho entre agentes |
| **Envelope de autonomia** | Limites dentro dos quais o agente age sem aprovação |
| **MCP** | Model Context Protocol: contrato padrão para expor ferramentas/contexto |
