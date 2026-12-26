# Plano de Testes por Página e Aba

> **Produto:** Calmon Studio (desktop) — frontend novo (`frontend-server/`), backend Rust/Axum, worker Python e shell Tauri 2.
> **Versão do plano:** 2.0
> **Data:** 2026-12-26
> **Base de levantamento:** `frontend-server/src/App.tsx`, `SidebarNav.tsx` e páginas; `docs/referencia/ARCHITECTURE.md`; `docs/referencia/ADR-017-BACKEND-RUST.md`; `src-rust/crates/calmon-api/src/control_plane/orchestration.rs`; `frontend-server/src/lib/assistantTabs.ts`; `frontend-server/src/hooks/useLiveMode.ts`; `services/python-worker/`; `src-tauri/`.
> **Escopo:** todas as páginas da navegação, abas internas, modais e estados relevantes (vazio, carregando, erro, sucesso), no **app desktop**. **Não há escopo mobile:** o produto é desktop (Tauri 2), com janela mínima de 960×640.

---

## 1. Objetivo

Validar cada página e cada aba sob três dimensões:

1. **Funcionalidade / QA** — o que a tela faz, com dados reais, falhas e limites.
2. **UX (Experiência)** — se o fluxo é compreensível, eficiente, acessível e recuperável.
3. **UI / Design / Layout** — se a interface está consistente, alinhada e legível em todos os estados e larguras.

Além das três dimensões, a camada de plataforma (frontend → Axum → Express fallback → worker Python → shell Tauri) é validada dentro de **Funcionalidade/QA**, pelos checks `PF` da seção 5.4 e pelos subsistemas transversais 7.30–7.34.

O plano é **executável**: cada aba tem o banco padrão de perguntas aplicado + itens específicos daquela tela.

---

## 2. Como usar

1. Escolha uma página/aba da seção 7.
2. Execute o **banco padrão** (seção 5) **inteiro** para aquela aba.
3. Execute os **itens específicos** listados para a aba.
4. Registre cada resultado no formato da seção 6.
5. Use a matriz de prioridade (seção 9) para ordenar a execução.

> Regra de conflito: quando o item específico e o item genérico apontarem comportamentos diferentes, **vale o item específico** (ele foi derivado do código da tela).

> **Artefatos de execução:** `PLANO_EXECUCAO.xlsx` (Leia-me, Resumo, Execucao, Base_por_Aba, Release_Gate, Bugs), `PLANO_EXECUCAO.csv` e `CHECKLIST_EXECUCAO.md`, gerados por `node scripts/qa/build-execution-sheet.mjs`. A triagem define um **Release Gate** de 74 casos P0 (de 471 P0 base); o restante vira P1 de regressão e a prioridade base fica preservada na planilha.

---

## 3. Ambiente e dados de teste

### 3.1 Ambientes mínimos

| Ambiente | Uso | Observações |
|---|---|---|
| App desktop Tauri 2 · Windows (WebView2) | Execução principal | Release empacotado; janela padrão 1360×860 e mínima 960×640 |
| App desktop Tauri 2 · macOS (WKWebView) | Compatibilidade | Quando houver build mantido |
| App desktop Tauri 2 · Linux (WebKitGTK) | Compatibilidade | Quando houver build mantido |
| Dev web em navegador (`:5174`) | Depuração | Chrome/Edge e Firefox; não substitui o WebView do Tauri |
| Topologia frontdoor | Caminho de produção | Axum público (`:3000`) + Express interno (`:3001`) como fallback |
| Worker Python (`:8001`) | Serviços auxiliares | RAG, embeddings, TTS/STT, artefatos, símbolos, hardware, jobs |
| Gateway Go (`:8080`, opcional) | Stack Docker | Proxy/crawler; validar quando habilitado |
| Backend offline/lento | Resiliência | Simular queda de Axum, Express, worker e provedor; 500, timeout e latência |

> **Desktop apenas:** não há teste em navegador mobile, touch ou breakpoints de celular. A janela pode ser redimensionada até o mínimo de 960×640, e é isso que substitui os antigos casos "mobile".

### 3.2 Massa de dados

- **Usuário A:** administrador, com workspace próprio.
- **Usuário B:** operador, com agente próprio e sem acesso a dados do A.
- Pelo menos **1 agente global** e **2 agentes próprios**.
- **1 projeto ativo** e **1 projeto arquivado**, com arquivos e histórico Git.
- **1 conversa antiga** e **1 aba de chat aberta**.
- **1 skill ativa**, **1 inativa**, **1 prompt** com variáveis e **1 favorito**.
- **1 documento de conhecimento** de cada grupo (Manual, Política, Arquivo).
- **1 integração conectada** e **1 desconectada** (Loja).
- **1 modelo local** e **1 modelo externo** disponíveis no seletor.
- **1 tarefa pendente**, **1 concluída**, **1 execução** com detalhe.
- **1 pedido de aprovação** pendente e **1 já decidido**.
- **1 fluxo salvo** e **1 modelo de fluxo**.
- **1 mídia** e **1 vídeo** gerados.
- **1 backup** existente.
- Arquivo grande (> 2 MB) e arquivo com nome/acentos especiais.
- **Runtime de IA** configurado (provedor OpenAI-compatible ou modelo local) e um caso **sem runtime**.
- **1 agente com `delegation_targets`** e `max_delegation_depth` > 0, além de um agente sem alvos.
- **Catálogo de agentes** com Maestro, especialistas de orquestração e agentes por departamento (para Mesa Redonda).
- **1 sessão Live** ativa e **1 intenção pendente** (ex.: confirmação de ação) para testar TTL.
- **Token interno do worker** configurado (`INTERNAL_WORKER_TOKEN` ou arquivo em `.calmon-brain/python-worker/.worker-token`).
- **Worker com fila ocupada** (job `voice_transcribe`/`rag_ingest`/`code_symbols` em execução).
- **Flags do backend** ligadas e desligadas: `CALMON_RUST_ASSISTANT_LOOP`, `CALMON_RUST_WRITES`, `CALMON_AXUM_FRONTDOOR`.

### 3.3 Estados a forçar em toda aba

`carregando`, `vazio`, `erro de rede`, `erro de validação`, `sucesso`, `sem permissão`, `dados parciais`, `texto muito longo`, `lista muito longa`, `backend lento`.

---

## 4. Convenções

### 4.1 Identificadores

- `F#` = pergunta padrão de Funcionalidade/QA
- `U#` = pergunta padrão de UX
- `D#` = pergunta padrão de UI/Design/Layout
- `CFG-xx` = seção de Configurações
- `PF#` = check da camada de plataforma (seção 5.4)
- `P0/P1/P2` = prioridade de execução

### 4.2 Status de execução

| Status | Significado |
|---|---|
| ⬜ Não testado | Ainda não executado |
| ✅ Passou | Comportamento conforme esperado |
| ❌ Falhou | Divergência registrada com evidência |
| ⚠️ Parcial | Funciona com ressalva de UX/UI |
| ⛔ Bloqueado | Dependência externa impede o teste |
| ➖ N/A | Não se aplica àquela aba |

### 4.3 Severidade do defeito

| Severidade | Critério | Exemplo |
|---|---|---|
| **S0 — Bloqueador** | Impede usar a página/aba | Tela branca, login impossível |
| **S1 — Crítico** | Quebra o fluxo principal ou perde dados | Salvar não persiste, exclusão sem confirmação |
| **S2 — Maior** | Funciona, mas com erro relevante | Filtro combinado erra resultado, mensagem de erro confusa |
| **S3 — Menor** | Incômodo com contorno | Foco fora de ordem, texto truncado |
| **S4 — Cosmético** | Apenas visual | Espaçamento, ícone desalinhado |

---

## 5. Banco de perguntas padrão

> Execute **todas** as perguntas abaixo em **cada aba**, salvo quando a aba marcar `N/A` explicitamente.

### 5.1 Funcionalidade / QA

| ID | Pergunta | Resultado esperado | Prioridade |
|---|---|---|---|
| **F1** | A ação principal da aba funciona de ponta a ponta (caminho feliz)? | Resultado correto, sem erro no console, refletido na tela e no backend | P0 |
| **F2** | Estados de **carregando**, **vazio** e **erro** são tratados sem travar a aba? | Cada estado tem UI própria e a aba se recupera ao voltar o backend | P0 |
| **F3** | Os dados **persistem** após recarregar (F5), navegar para outra página e voltar? | Mesmo estado/dados, sem duplicar nem perder | P0 |
| **F4** | Validações impedem entrada inválida (obrigatório, formato, tamanho, limite)? | Bloqueia com mensagem clara no campo e no envio | P0 |
| **F5** | Ações destrutivas pedem confirmação e respeitam **cancelar**? | Nada é apagado ao cancelar; confirmação descreve o impacto | P0 |
| **F6** | Permissões/limites/plano são respeitados (usuário B não vê dado do A)? | 403/estado "sem permissão" claro, sem vazar conteúdo | P0 |
| **F7** | Duplo clique / envio repetido não duplica nem quebra o estado? | Botão desabilita ou a operação é idempotente | P1 |
| **F8** | Duas ações simultâneas (ou duas abas do app) mantêm consistência? | Sem sobrescrita silenciosa; conflito é avisado | P2 |
| **F9** | Backend offline, lento ou retornando 500 gera timeout e mensagem amigável? | Erro tratado, botão "tentar de novo", sem tela branca | P0 |
| **F10** | Filtros, busca, ordenação e paginação combinam corretamente e limpam corretamente? | Interseção correta; "limpar" volta ao estado inicial | P1 |
| **F11** | Os contratos de API batem com o backend (payload, status, formato de erro)? | Sem `undefined`, sem erro de parse, mensagens coerentes | P1 |
| **F12** | A ação principal continua disponível com a janela no tamanho mínimo (960×640)? | Mesma funcionalidade, sem esconder CTA vital; scroll acessível | P1 |

### 5.2 UX (Experiência)

| ID | Pergunta | Resultado esperado | Prioridade |
|---|---|---|---|
| **U1** | Em até 5 s o usuário entende **onde está** e **qual é a ação principal**? | Título, contexto e CTA evidentes | P0 |
| **U2** | O fluxo principal exige o mínimo de passos e oferece atalhos/defaults úteis? | Sem etapas redundantes; Enter envia, Esc cancela | P1 |
| **U3** | Há feedback imediato (loading, disabled, progresso, sucesso/erro)? | Nenhuma ação fica "muda" por mais de 300 ms | P0 |
| **U4** | O estado vazio orienta o próximo passo (não é beco sem saída)? | Texto + CTA de saída | P1 |
| **U5** | Erros são acionáveis (o que aconteceu + o que fazer), sem jargão técnico? | Mensagem humana, sem stack trace cru | P0 |
| **U6** | Navegação por teclado funciona: Tab/Shift+Tab, Enter, Esc, foco visível e foco preso em modal? | Ordem lógica; Esc fecha modal; foco volta ao gatilho | P0 |
| **U7** | Leitor de tela entende a aba (landmarks, roles, `aria-label`, anúncios dinâmicos)? | Aba e mudanças de estado são anunciadas | P1 |
| **U8** | Textos são claros, consistentes e em português; nada truncado de forma enganosa? | Mesmo termo para o mesmo conceito | P2 |
| **U9** | Contraste e tamanho de alvo de toque atendem WCAG AA (≥ 4.5:1 texto, ≥ 44 px toque)? | Legível em uso real | P1 |
| **U10** | Há prevenção de perda de dados (rascunho, aviso ao sair com alterações, undo)? | Nada digitado se perde sem aviso | P0 |
| **U11** | Em janela estreita (960 px) o conteúdo se reorganiza sem corte e modais continuam usáveis? | Sem scroll horizontal involuntário; modal rola; sidebar recolhe | P1 |

### 5.3 UI / Design / Layout

| ID | Pergunta | Resultado esperado | Prioridade |
|---|---|---|---|
| **D1** | A aba usa o design system (cores, tipografia, espaçamento, raio, componentes `ui/`)? | Sem botão/input "custom" fora do padrão | P1 |
| **D2** | Grid, alinhamento e espaçamento estão corretos e a densidade é adequada? | Sem elementos "pulando" 1–2 px | P2 |
| **D3** | Todos os estados visuais existem: hover, focus, active, disabled, loading, erro, selecionado? | Cada estado visualmente distinguível | P1 |
| **D4** | Hierarquia tipográfica e agrupamento por proximidade estão corretos? | Título > subtítulo > corpo > legenda | P2 |
| **D5** | Ícones são coerentes, significativos e alinhados ao texto? | Mesmo ícone para a mesma ação | P3 |
| **D6** | Textos longos não quebram o layout (truncate/ellipsis/wrap correto)? | Sem sobreposição ou overflow | P1 |
| **D7** | Tema claro/escuro (quando suportado) mantém legibilidade de todos os elementos? | Sem texto invisível ou contraste insuficiente | P1 |
| **D8** | Modais/drawers têm overlay, foco preso, scroll lock e fechamento previsível? | Fundo não interage; Esc/clique fora conforme padrão | P1 |
| **D9** | Tabelas têm cabeçalhos, alinhamento, overflow horizontal e linhas vazias corretas? | Sem coluna esmagada | P1 |
| **D10** | Imagens/mídias têm proporção correta, fallback e texto alternativo? | Sem "quebrado" visual | P2 |

### 5.4 Camada de plataforma (PF)

> Checks de arquitetura: executar em toda página que atravessa o backend, e sempre no início/fim de cada ciclo de regressão. Eles são **QA**, não uma nova dimensão.

| ID | Pergunta | Resultado esperado | Prioridade |
|---|---|---|---|
| **PF1** | O frontend novo fala com o **Axum** (porta pública `:3000`) e não com o Express direto, exceto domínios declarados como fallback? | Requisição correta, sem chamada dupla | P0 |
| **PF2** | Quando o domínio ainda está adiado no Rust, o **fallback Express** (`:3001`) responde de forma transparente? | Mesmo contrato e mesma UX; usuário não percebe quem respondeu | P0 |
| **PF3** | Com as flags ligadas e desligadas (`CALMON_RUST_ASSISTANT_LOOP`, `CALMON_RUST_WRITES`, `CALMON_AXUM_FRONTDOOR`) o resultado observável é o mesmo? | Sem divergência silenciosa; diferenças declaradas documentadas | P0 |
| **PF4** | Os contratos **Node ↔ Rust** batem (campos, status, formato de erro) para o mesmo endpoint? | Sem `undefined`, sem 500 indevido, mesma semântica | P0 |
| **PF5** | Escritas no Rust respeitam **lease/epoch** sob concorrência? | Sem corrupção; `writer_busy`/`stale_epoch` viram erro claro e recuperável | P1 |
| **PF6** | Com o **worker Python** offline, lento ou sem token, a página degrada sem tela branca? | Fallback ou aviso explícito; 401/503 claro | P0 |
| **PF7** | Jobs assíncronos do worker (`voice_transcribe`, `rag_ingest`, `code_symbols`) seguem criar → status → concluído/erro? | Progresso e resultado corretos; fila longa não trava a UI | P1 |
| **PF8** | O shell **Tauri** abre a janela, carrega o frontend empacotado e inicia o backend na porta correta? | App abre pronto para uso | P0 |
| **PF9** | No desktop, fechar a janela esconde para a bandeja e "sair" encerra? Abrir uma segunda instância foca a existente? | Comportamento igual ao documentado | P0 |
| **PF10** | Comandos nativos (abrir arquivo/pasta, clipboard, notificação, teclas de mídia, volume) respeitam allowlist? | Caminho fora da allowlist é negado com erro amigável | P0 |
| **PF11** | Updater: verificar, baixar e reiniciar aplica a versão nova; pacote inválido é recusado? | Sem brick; assinatura/checksum validados | P1 |
| **PF12** | Spotlight: atalho global abre/fecha, URL sincronizada e não rouba foco inesperadamente? | Janela correta, sem duplicar | P1 |
| **PF13** | Persistência no **SQLite WAL** (`.calmon-brain/brain.db`): dados sobrevivem ao reinício e backup/restore são íntegros? | Sem perda nem corrupção | P0 |
| **PF14** | Segredos nunca aparecem em log/console; sessão/cookie do desktop e CSP do WebView estão corretos? | Nenhum segredo exposto | P0 |

---

## 6. Template de registro de caso

```md
### [ID do caso] · Página / Aba · Dimensão

- **Pergunta base:** F# / U# / D#
- **Prioridade:** P0 | P1 | P2
- **Pré-condição:** ...
- **Dados:** ...
- **Passos:**
  1. ...
  2. ...
- **Resultado esperado:** ...
- **Resultado obtido:** ...
- **Status:** ⬜ ✅ ❌ ⚠️ ⛔ ➖
- **Severidade:** S0 | S1 | S2 | S3 | S4
- **Evidência:** print/vídeo/log/URL
- **Observação:** ...
```

Sugestão de nomenclatura: `PT-<Página>-<Aba>-<Dimensão>-<NN>` → ex.: `PT-PROJETOS-ATIVOS-F01`.

---

## 7. Páginas e abas

> **Regra de aplicação:** para cada aba abaixo, execute o banco padrão inteiro (F1–F12, U1–U11, D1–D10) + os itens específicos.
> **Base comum:** toda página autenticada também deve passar por: sidebar (item ativo, recolher/expandir, navegação), tema claro/escuro, refresh profundo (F5) e permissão de usuário B.

### 7.1 Autenticação (Login / AuthGate)

**Arquivos:** `AuthGate.tsx`, `LoginPage.tsx`
**Entrada:** primeira visita sem sessão ou sessão expirada.
**Abas/regiões:** formulário de login; estados de erro; carregamento de sessão.

**Funcionalidade / QA**
- F1 · Login com credenciais válidas abre o app; inválidas mostram erro sem vazar qual campo errou.
- F4 · Campos vazios, espaços, e-mail inválido e senha curta são bloqueados com mensagem.
- F5 · Sair da conta encerra a sessão de verdade (voltar no histórico não reabre).
- F6 · Usuário sem permissão não acessa rota protegida por URL direta.
- F7 · Enter repetido no formulário não dispara logins duplicados.
- F9 · Backend de autenticação offline mostra erro amigável e mantém o formulário preenchido.
- F3 · Sessão persiste após recarregar; expira conforme o tempo configurado.

**UX**
- U1 · Fica claro o que fazer no primeiro uso (login vs. criar conta/primeiro setup).
- U3 · Botão mostra loading enquanto autentica.
- U5 · "Usuário ou senha inválidos" é acionável; erro 429 explica espera.
- U6 · Tab percorre campos → botão; Enter envia; foco inicial no primeiro campo.
- U9 · Campos têm labels visíveis (não só placeholder).
- U10 · Senha digitada não se perde ao errar.

**UI / Design / Layout**
- D1 · Inputs/botões seguem o design system.
- D3 · Hover/focus/disabled/erro do botão existem.
- D6 · Mensagens longas de erro não estouram o card.
- D8 · Se houver modal de recuperação, foco e Esc funcionam.

**Riscos:** mensagem de erro que revela se o usuário existe; rate limit não tratado.

---

### 7.2 Setup Wizard (primeiro uso)

**Arquivo:** `SetupWizardPage.tsx`
**Entrada:** `showSetup` no `App.tsx`.
**Abas/regiões:** etapas do assistente; ações "ir para o Studio" (`onFinishToStudio`) e "abrir Configurações" (`onGoToSettings`).

**Funcionalidade / QA**
- F1 · Concluir todas as etapas leva ao AI Studio sem reabrir o wizard.
- F3 · Recarregar no meio do wizard não perde as escolhas já feitas.
- F4 · Etapa obrigatória não avança sem preenchimento; voltar permite corrigir.
- F6 · Escolhas de segurança local são aplicadas (senha/segredo) e não ficam em texto puro.
- F9 · Falha ao salvar uma etapa mantém o usuário nela, com mensagem.

**UX**
- U1 · Progresso de etapa visível (x de y) e o que falta.
- U2 · Permitir pular etapas opcionais e voltar.
- U3 · Loading por etapa; sucesso antes de redirecionar.
- U5 · Erros dizem qual etapa falhou e o que fazer.
- U6 · Esc não abandona o wizard sem confirmação.
- U10 · Sair no meio pede confirmação.

**UI / Design / Layout**
- D2 · Etapas alinhadas e sem salto de layout entre passos.
- D3 · Botão "voltar/avançar" com estados corretos.
- D6 · Textos de ajuda longos com scroll, não corte.
- D2 · Em telas pequenas, as etapas empilham sem corte.

---

### 7.3 AI Studio (Chat)

**Arquivos:** `ChatWorkspace.tsx`, `StudioDrawer.tsx`, `MarkdownMessage.tsx`, `PreviewPanel.tsx` (quando aberto)
**Entrada:** sidebar → AI Studio.
**Abas/regiões:**
- **Abas de conversa** (dinâmicas, criadas/fechadas, persistidas em `localStorage`).
- **Painel de mensagens** (markdown, citações, artefato, agente usado).
- **Composer** (texto, anexos, modelo, busca web, ferramentas, nível de pensamento, prompt de sistema, projeto).
- **Coluna de contexto** (`StudioDrawer`): **Conversas** · **Agentes** · **Projetos**.
- Controles de streaming: parar geração e "tentar de novo".

**Funcionalidade / QA**
- F1 · Enviar mensagem cria mensagem do usuário + resposta do assistente em streaming; título da aba vira trecho do primeiro prompt.
- F1 · Parar geração interrompe só a aba ativa; a outra aba continua.
- F1 · "Tentar de novo" refaz a última resposta (fork da sessão) sem duplicar o histórico anterior.
- F3 · Fechar/reabrir o app restaura abas, aba ativa e mensagens salvas.
- F3 · Fechar uma aba remove do workspace e não deixa sessão órfã visível.
- F4 · Enviar vazio ou só espaços não faz nada; anexo inválido/grande é rejeitado.
- F6 · Projeto/agente de outro usuário não aparece para selecionar.
- F7 · Enter repetido durante streaming não abre duas gerações na mesma aba.
- F9 · Falha da API mostra `⚠️ mensagem` na bolha e libera o composer.
- F10 · Busca da coluna de contexto filtra conversas/agentes/projetos corretamente.
- F11 · Anexos, modelo, projeto e prompt de sistema chegam ao backend no payload certo.
- F12 · Com a janela em 960×640, o drawer fecha e a conversa continua utilizável.
- F1 · O plano multiagente exibido (modo, agentes invocados, passos) corresponde ao que o backend executou.
- F1 · Agentes secundários (até 3) rodam antes da inferência principal e seus pareceres aparecem no contexto/resposta.
- F1 · Delegação a subagente: o agente primário transfere para um `delegation_target`, a profundidade máxima é respeitada e a resposta final identifica o subagente.
- F1 · Orçamento de iterações: avisos de convergência e de esgotamento aparecem no momento certo e a execução para no limite (`max_steps`).
- F1 · Eventos SSE (`run_started`, `run_step`, `run_artifact`, `status`, `token`, `tool_output`, `meta`, `run_completed`, `done`, `error`) são consumidos em ordem, sem duplicar texto.
- F1 · Modo Mesa Redonda no chat renderiza turnos e veredito quando aplicável.
- F9 · Delegação em ciclo, agente inexistente ou profundidade excedida falha com erro claro, sem loop infinito.
- F6 · Agente fora do catálogo/permissão não é invocado.

**UX**
- U1 · A aba ativa e o agente/modelo em uso são evidentes.
- U2 · Enter envia, Shift+Enter quebra linha; nova aba em um clique.
- U3 · Indicador de "digitando"/streaming; botão de parar no lugar do enviar; etapa/agente atual visível durante a orquestração.
- U4 · Primeira conversa vazia traz sugestões ou orientação.
- U5 · Erro de modelo sem chave explica onde configurar; orçamento esgotado explica o limite e o que fazer.
- U6 · Abas navegáveis por teclado; Esc fecha o drawer; foco volta ao composer.
- U8 · Markdown (tabelas, código, links) renderiza legível; título de aba truncado corretamente; nomes de agentes/etapas em português claro.
- U10 · Rascunho digitado não se perde ao trocar de aba.

**UI / Design / Layout**
- D1 · Bolhas, composer e drawer seguem o design system.
- D3 · Abas ativa/inativa/hover, botão streaming, anexos têm estados.
- D6 · Código longo rola dentro da bolha; texto não estoura a largura.
- D7 · Tema escuro mantém contraste do markdown.
- D8 · Drawer tem scroll próprio e não empurra o composer.
- D10 · Anexos mostram miniatura/nome e fallback.

**Riscos:** perda de histórico ao fechar aba; streaming preso; sessão trocada ao regenerar.

---

### 7.4 Modo Live

**Arquivo:** `LiveModePage.tsx`
**Entrada:** sidebar → Modo Live (tela cheia).
**Abas/regiões:** orbe central; modos **Live → Discrição → Foco**; entrada por texto; microfone e nível; captura de câmera/tela; logs; configurações de voz; sessão; recursos do sistema; clima.

**Funcionalidade / QA**
- F1 · Enviar texto inicia um turno do assistente; interromper encerra o turno.
- F1 · Alternar modo (Live/Discrição/Foco) muda o comportamento exibido.
- F2 · Sem microfone disponível, a tela continua usável por texto.
- F4 · Captura de câmera/tela sem permissão mostra erro claro e não quebra.
- F3 · Preferências de voz/microfone persistem após sair e voltar.
- F6 · Pedido de permissão de microfone/câmera respeita a escolha do usuário.
- F9 · Backend de voz offline mantém o modo texto; sem tela branca.
- F7 · Segurar/soltar o microfone repetidamente não duplica turnos.
- F1 · Intenção reconhecida (`get_weather`, `get_news`, `play_media`, `control_media`, `identify_media`, `calculate`, `convert_units`, `control_device`, `check_device_status`, `run_routine`, `trigger_scene`) executa a ação correta.
- F1 · Intenção desconhecida ou ambígua continua como conversa normal em texto, sem quebrar a sessão.
- F1 · Ação de navegação (`reply.action.tab`) abre a página mapeada em `assistantTabs.ts`; aba desconhecida é ignorada e a resposta em texto continua.
- F1 · Intenção pendente: o assistente pergunta o dado que falta, aceita a resposta, completa a ação e limpa a pendência; após TTL (2 min) ou 2 tentativas, expira com mensagem.
- F1 · Notificação de intenção (`assistant_intent_notifications`) aparece, pode ser marcada como lida e some da lista.
- F1 · Barge-in: falar durante a resposta interrompe a fala/geração; o evento `live.interrupted` para o áudio sem travar o turno.
- F1 · Wake word abre a sessão e envia o comando capturado uma única vez.
- F1 · VAD: a pausa configurável encerra o turno após silêncio; a espera máxima evita escuta infinita.
- F1 · Transporte PCM quando suportado; fallback para Web Speech quando não.
- F1 · Mutar/desmutar microfone reflete no nível e no log.
- F9 · Queda do WebSocket da sessão reconecta ou mostra estado e permite sair sem travar.

**UX**
- U1 · Fica claro se o assistente está ouvindo, pensando ou falando.
- U2 · Esc volta ao AI Studio; atalhos de captura visíveis por tooltip.
- U3 · Feedback de gravação e de nível do microfone.
- U5 · Erros de permissão dizem como reabilitar no navegador/sistema.
- U6 · Toda ação por teclado; foco visível no orbe e no campo de texto.
- U10 · Rascunho de texto não se perde ao abrir logs/configurações.

**UI / Design / Layout**
- D2 · Orbe centralizado em todas as resoluções.
- D3 · Estados do orbe (ouvindo/falando/pensando) distinguíveis.
- D6 · Tooltips não saem da tela.
- D7 · Fundo e orbe legíveis nos dois temas.
- D8 · Painéis de logs/configurações fecham por Esc e clique fora.

**Riscos:** barge-in acidental, microfone preso após erro, intenção ambígua executando ação errada, pendência expirada sem feedback. O detalhamento do subsistema está em **7.31**.

---

### 7.5 Visão Geral

**Arquivo:** `OverviewPage.tsx`
**Entrada:** sidebar → Visão Geral.
**Abas/regiões:** cards de snapshot, busca de atividades, projetos, histórico de 7 dias, avisos de falha por fonte.

**Funcionalidade / QA**
- F1 · Cada card carrega a fonte certa e mostra números coerentes com o backend.
- F2 · Falha de uma fonte isolada mostra alerta daquela fonte e mantém as demais.
- F3 · Após criar um projeto em Projetos, a Visão Geral reflete na volta.
- F10 · Busca de atividades filtra e "sem resultado" difere de "sem atividade".
- F1 · CTA "Criar projeto" abre o modal em Projetos (via `autoCreateOpen`).
- F9 · Backend inteiro offline mostra os erros por fonte sem travar.

**UX**
- U1 · A ação principal (criar projeto / continuar trabalho) é evidente.
- U3 · Skeleton/loading por card, não página inteira.
- U4 · Estados vazios de projeto e de histórico orientam o próximo passo.
- U8 · Números formatados (datas, contagens) em pt-BR.

**UI / Design / Layout**
- D2 · Grid dos cards alinhado em 1280 px e 960 px.
- D3 · Hover nos cards clicáveis.
- D6 · Valores grandes não estouram o card.
- D9 · Se houver tabela de atividades, overflow horizontal correto.

---

### 7.6 Projetos

**Arquivo:** `ProjectsPage.tsx` (+ `lib/projects.ts`)
**Entrada:** sidebar → Projetos.
**Abas:** **Todos** · **Ativos** · **Arquivados**.
**Regiões:** busca, filtro por tipo, modo lista/grade, detalhe do projeto, modais criar/importar/excluir.

**Funcionalidade / QA**
- F1 · Criar projeto pelo modal adiciona na lista e abre o detalhe.
- F1 · Importar projeto aceita formato válido e rejeita inválido.
- F1 · Exportar ZIP baixa o arquivo do projeto correto.
- F1 · Abrir pasta funciona no desktop e degrada no web.
- F5 · Excluir pede confirmação; cancelar mantém o projeto e seus arquivos.
- F10 · Busca + tipo + aba (Todos/Ativos/Arquivados) combinam corretamente.
- F10 · Trocar de aba não perde o texto de busca (ou limpa de forma consistente).
- F3 · O estado criado/arquivado persiste após F5.
- F6 · Projeto de outro usuário não aparece nem por URL.
- F7 · Duplo clique em criar não cria dois projetos.

**UX**
- U2 · Criar projeto em ≤ 2 passos, com defaults.
- U3 · Botão criar desabilita durante o salvamento.
- U4 · Lista vazia por aba diferencia "nenhum projeto" de "nenhum com esse filtro".
- U5 · Erro de importação diz o que está errado no arquivo.
- U10 · Fechar o modal de criação com dados preenchidos pede confirmação.
- U11 · Tabela/grade se reorganiza na janela mínima (960 px) sem corte.

**UI / Design / Layout**
- D1 · Chips de aba compartilham o mesmo componente.
- D3 · Estado selecionado do projeto e da aba.
- D6 · Nome longo de projeto com ellipsis + tooltip.
- D9 · Tabela com colunas alinhadas e overflow horizontal.

---

### 7.7 Arquivos

**Arquivos:** `FilesStudioPage.tsx` → `FilesPage.tsx`, `FileExplorer.tsx`, `FileTree.tsx`, `FileEditor.tsx`, `IdeTabs.tsx`, `PreviewPanel.tsx`, `SandboxTerminal.tsx`
**Entrada:** sidebar → Arquivos.
**Abas/modos:** **IDE** · **Explorador**.
**Regiões da IDE:** árvore de arquivos, abas de arquivo abertas (+ novo), editor com gutter/caret, painel **Visualização** · **Console**, terminal do sandbox.
**Regiões do Explorador:** arquivos locais, tabela, inspetor.

**Funcionalidade / QA**
- F1 · Abrir arquivo pela árvore cria aba; editar e salvar persiste no backend.
- F1 · Fechar aba com alterações não salvas pede confirmação.
- F1 · "Novo arquivo" valida nome e cria no caminho correto.
- F1 · Executar comando no terminal do sandbox mostra stdout/stderr e código de saída.
- F2 · Preview indisponível mostra estado claro; Console continua funcionando.
- F3 · Projeto selecionado persiste ao trocar IDE ↔ Explorador.
- F4 · Nome de arquivo inválido/duplicado é bloqueado.
- F9 · Backend offline mostra indicador e impede ações que dependem dele.
- F10 · Seleção de projeto filtra a árvore/arquivos correta.
- PF7 · Indexação de símbolos (`/code/symbols`) roda pelo worker Python quando disponível; offline mostra aviso e o editor continua.
- PF5 · Salvar arquivo sob lease ocupado (`writer_busy`) mostra erro recuperável e preserva o buffer.
- F12 · Na janela mínima (960×640), editor e terminal continuam acessíveis (com aviso se o layout exigir).

**UX**
- U1 · Projeto, arquivo ativo e painel ativo são evidentes.
- U3 · Indicador de salvando/salvo e de comando em execução.
- U5 · Erro de leitura/escrita mostra caminho e motivo.
- U6 · Ctrl+S salva; Ctrl+W fecha; foco no editor não vaza para a árvore.
- U10 · Buffer do editor sobrevive a trocar de aba e voltar.

**UI / Design / Layout**
- D6 · Nome longo de arquivo na aba com ellipsis.
- D9 · Tabela do Explorador com overflow horizontal.
- D3 · Aba ativa/dirty/salva visualmente distintas.
- D7 · Cores de sintaxe legíveis no tema escuro.

---

### 7.8 Tarefas

**Arquivos:** `TasksStudioPage.tsx` → `TasksPage.tsx` + `ExecutionsPage.tsx`
**Entrada:** sidebar → Tarefas.
**Abas:** **Tarefas** · **Execuções**.
**Sub-abas de Tarefas:** **Todas** · **Em andamento** · **Concluídas**.

**Funcionalidade / QA**
- F1 · Criar tarefa aparece na sub-aba certa; concluir move para Concluídas.
- F1 · Reabrir tarefa concluída volta para Em andamento.
- F5 · Excluir tarefa confirma e remove de todas as sub-abas.
- F10 · Sub-abas contam e filtram corretamente após criar/concluir.
- F10 · Filtro por intenção (`ALL` + intenções detectadas) combina com status e busca; o rótulo é humanizado.
- U8 · Intenção exibida em português legível, não como chave crua (`deep_research` → "Pesquisa profunda").
- F3 · Estado persiste após F5.
- F1 · Execução abre o detalhe com logs e status reais.
- F9 · Falha de carregamento mostra erro e retry, sem lista falsa.

**UX**
- U3 · Ação em andamento desabilita o item.
- U4 · Vazio de cada sub-aba explica como criar/concluir.
- U5 · Erro de execução mostra motivo resumido + detalhe.
- U8 · Badge de status consistente entre lista e detalhe.

**UI / Design / Layout**
- D3 · Badges de status com contraste AA.
- D9 · Lista/tabela de execuções com colunas alinhadas.
- D6 · Título de tarefa longa com wrap/ellipsis coerente.

---

### 7.9 Aprovações

**Arquivo:** `ApprovalsPage.tsx`
**Entrada:** sidebar → Aprovações.
**Regiões:** lista de pedidos, decisão (aprovar/rejeitar), execução da ação aprovada, avisos.

**Funcionalidade / QA**
- F1 · Aprovar e rejeitar registram decisão e atualizam a lista.
- F1 · Executar ação aprovada só aparece quando permitido e conclui com aviso.
- F5 · Decisão irreversível (ou execução) pede confirmação.
- F6 · Quem não tem permissão (`canDecide=false`) vê os pedidos em modo leitura.
- F7 · Duplo clique em aprovar não decide duas vezes.
- F9 · Falha na decisão mantém o pedido pendente e mostra erro.
- F2 · Sem pedidos mostra estado vazio, não erro.

**UX**
- U1 · Fica claro o que está sendo aprovado (ação, agente, risco).
- U3 · Botão em loading durante decisão; aviso de sucesso some sozinho.
- U5 · Erro de permissão explica quem pode aprovar.
- U10 · Rejeitar não apaga o pedido sem confirmação.

**UI / Design / Layout**
- D3 · Aprovar/rejeitar distinguíveis por cor + texto (não só cor).
- D9 · Detalhes longos do pedido com scroll, não corte.

---

### 7.10 Fluxos

**Arquivo:** `FlowsPage.tsx`
**Entrada:** sidebar → Fluxos.
**Abas do drawer:** **Meus Fluxos** · **Modelos** · **Histórico**.
**Regiões:** busca, criar fluxo, canvas com zoom, configuração de nó, detalhe de execução, aviso de salvo.

**Funcionalidade / QA**
- F1 · Criar fluxo cria um canvas editável e o salva.
- F1 · Executar fluxo gera execução no Histórico com status.
- F1 · Arrastar/conectar nós e salvar persiste a estrutura.
- F1 · Gerar fluxo por texto/template cria nós coerentes e não sobrescreve o atual sem aviso.
- F5 · Excluir fluxo pede confirmação e remove do Histórico relacionado.
- F10 · Busca do drawer filtra as três abas corretamente.
- F3 · Abrir outro fluxo e voltar mantém o último selecionado.
- F9 · Falha ao salvar mantém alterações locais e permite retry.

**UX**
- U1 · Fluxo selecionado, nó selecionado e aba do drawer são evidentes.
- U3 · Indicadores de "salvando/salvo", execução em andamento e erro.
- U4 · Cada aba tem vazio próprio ("nenhum fluxo", "nenhum modelo", "nenhuma execução").
- U5 · Erro de execução mostra nó/etapa que falhou.
- U6 · Zoom/pan por teclado e Esc fecha configuração do nó.
- U10 · Trocar de fluxo com alterações não salvas avisa.

**UI / Design / Layout**
- D2 · Canvas não corta nós na borda; zoom mantém legibilidade.
- D3 · Nó selecionado/ativo/erro visualmente distintos.
- D6 · Rótulo longo de nó com truncate.
- D8 · Drawer de configuração não cobre o nó selecionado de forma cega.

---

### 7.11 Agentes

**Arquivo:** `AgentsPage.tsx`
**Entrada:** sidebar → Agentes.
**Abas:** **Todos** · **Meus Agentes** · **Modelos**.
**Regiões:** busca, criação, cards por categoria, edição.

**Funcionalidade / QA**
- F1 · Criar agente abre o editor e, ao salvar, aparece em "Meus Agentes".
- F1 · Editar agente próprio carrega dados atuais e salva alterações.
- F6 · Agente global aparece como somente leitura (ou com edição bloqueada).
- F10 · Aba + busca + categoria combinam corretamente.
- F2 · Catálogo indisponível mostra alerta e mantém a página.
- F3 · Filtro/aba persistem ao voltar da edição? (comportamento deve ser definido e consistente)

**UX**
- U1 · Diferença entre "meu agente" e "modelo/global" evidente.
- U4 · Vazio de "Meus Agentes" leva à criação.
- U5 · Erro do catálogo explica se é backend ou permissão.
- U8 · Nomes de categoria consistentes (Orquestração, Segurança, etc.).

**UI / Design / Layout**
- D3 · Card hover/selecionado e badge de origem.
- D6 · Nome/descrição longa com ellipsis.
- D2 · Grid de cards alinhado na janela mínima (960 px) e sem colunas esmagadas.

---

### 7.12 Editar Agente

**Arquivo:** `EditAgentPage.tsx`
**Entrada:** Agentes → criar/editar.
**Regiões:** seletor de agente do catálogo, informações básicas, prompt de sistema, bases de conhecimento vinculadas, permissões de ferramentas, modelo, ações salvar/excluir, modais de referência e criação.

**Funcionalidade / QA**
- F1 · Salvar persiste todos os campos (nome, papel, prompt, ferramentas, bases).
- F1 · Vincular/desvincular base atualiza a lista na hora e após F5.
- F1 · Visualizar referência carrega conteúdo correto e fecha.
- F5 · Excluir especialista confirma e some das listas.
- F4 · Prompt/ferramenta duplicada ou vazia é bloqueada.
- F3 · Sair sem salvar e voltar não aplica mudanças.
- F9 · Falha ao carregar catálogo mantém a tela utilizável.
- F6 · Agente global não pode ser apagado/editado por usuário comum.
- F1 · `orchestration_mode` do agente (**direct**, **react**, **plan_execute_verify** (padrão), **plan_critique_blueprint**) salva e é exibido no agente; não confundir com os modos do plano de chat (7.30).
- F1 · `max_steps` e `max_delegation_depth` aceitam limites válidos (0 usa o padrão 12/2) e são aplicados na execução do chat.
- F1 · `delegation_targets` (subagentes) podem ser adicionados/removidos e só agentes válidos entram na lista.
- F4 · Alvo de delegação inexistente, duplicado ou cíclico é rejeitado ou avisado antes de salvar.
- F6 · Não é possível delegar para um agente que o usuário não pode acessar.

**UX**
- U1 · Fica claro o agente em edição e o que mudou.
- U3 · Botão salvar desabilita e mostra "salvo" no sucesso.
- U5 · Erro de validação aponta o campo.
- U10 · Navegar para fora com alterações pede confirmação.

**UI / Design / Layout**
- D2 · Seções de formulário com espaçamento uniforme.
- D6 · Textarea de prompt cresce sem estourar.
- D8 · Modais de referência com scroll e largura correta na janela mínima (960×640).

---

### 7.13 Skills

**Arquivo:** `SkillsPage.tsx` (+ `SkillEditorModal.tsx`, `SkillCard.tsx`)
**Entrada:** sidebar → Skills.
**Regiões:** busca, filtros (domínio, status, agente), lista de skills, modo Ponytail, editor de skill.

**Funcionalidade / QA**
- F1 · Ativar/desativar skill persiste e reflete no filtro de status.
- F1 · Criar/editar skill pelo editor salva e atualiza a lista.
- F5 · Excluir skill confirma e some dos agentes vinculados.
- F10 · Busca + domínio + status + agente combinam corretamente.
- F1 · Modo Ponytail salva o nível escolhido e mostra nota de confirmação.
- F2 · Catálogo indisponível mostra alerta; filtro vazio mostra vazio próprio.
- F9 · Falha ao salvar mantém o modal aberto com o conteúdo.

**UX**
- U3 · Toggle em loading; nota de sucesso discreta.
- U4 · Vazio com filtros oferece "limpar filtros".
- U5 · Erro diz se foi rede ou validação.
- U10 · Fechar editor com alterações pede confirmação.

**UI / Design / Layout**
- D3 · Toggle on/off/disabled e card ativo/inativo.
- D6 · Descrição longa truncada nos cards.
- D8 · Modal do editor com scroll interno e rodapé fixo.

---

### 7.14 Conhecimento

**Arquivos:** `KnowledgeStudioPage.tsx` → `KnowledgePage.tsx`, `MemoryRagPage.tsx`, `BrainSchemaCard.tsx`, `BrainPortabilityCard.tsx`
**Entrada:** sidebar → Conhecimento.
**Abas:** **Documentos** · **Memória & RAG** · **Ontologia**.
**Sub-abas de Documentos:** **Todos** · **Manuais** · **Políticas** · **Arquivos**.

**Funcionalidade / QA**
- F1 · Upload de arquivo de texto indexa e aparece no grupo certo; formatos suportados são aceitos e os demais rejeitados.
- F1 · Upload por pasta/caminho valida e indexa; erro de pasta não cria documento fantasma.
- F5 · Excluir documento confirma e remove do grupo/contagem.
- F10 · Aba + categoria + busca combinam corretamente.
- F3 · Documento enviado persiste após F5.
- F4 · Arquivo grande (> limite) e tipo inválido são bloqueados com mensagem.
- F1 · Salvar memória/edit RAG e portabilidade do cérebro exportam/importam corretamente.
- F9 · Backend de indexação offline mantém a lista e avisa.
- F1 · Ingestão de documentos usa o worker Python quando online (`/rag/ingest` ou job `rag_ingest`); quando offline, o fallback declarado funciona sem duplicar documentos.
- F1 · Consulta RAG retorna resposta com fontes/citações coerentes com os documentos indexados.
- F1 · Extração de fatos (`/rag/extract-facts`) não corrompe o grafo nem perde documentos.
- F9 · Worker sem token interno responde 401/503 e a UI explica a configuração.
- PF7 · Job `rag_ingest` mostra progresso e conclui/erro na fila sem bloquear a página.

**UX**
- U3 · Progresso de upload/indexação, não só spinner genérico.
- U4 · Vazio por aba sugere o primeiro upload.
- U5 · Erro de indexação explica o motivo (tamanho, formato, backend).
- U10 · Upload interrompido não deixa item "pela metade".

**UI / Design / Layout**
- D9 · Tabela/lista de documentos com colunas e overflow.
- D3 · Chips de grupo ativos com contraste.
- D6 · Nome longo de arquivo com ellipsis.

---

### 7.15 Loja & Integrações

**Arquivos:** `StoreIntegrationsPage.tsx` → `StorePage.tsx`, `IntegrationMcpPage.tsx`, `McpServersCard.tsx`, `ProviderKeysPanel.tsx`, `SecurityKeysPanel.tsx`
**Entrada:** sidebar → Loja & Integrações.
**Abas:** **Loja** · **Integrações & MCP**.
**Sub-abas da Loja:** categorias dinâmicas dos conectores + **Todos** + **Ativos**; filtro de status e busca.
**Regiões:** conectar/configurar conector, OAuth, token, agentes permitidos, context sets (criar/excluir/agentes), feedback.

**Funcionalidade / QA**
- F1 · Conectar conector com token válido muda para conectado; inválido mostra erro.
- F1 · OAuth inicia, espera callback e atualiza status sem refresh manual.
- F1 · Criar context set vincula agentes e aparece na lista; excluir confirma.
- F10 · Categoria + "Ativos" + status + busca combinam corretamente.
- F5 · Desconectar/remover credencial pede confirmação.
- F6 · Chaves são mascaradas e nunca aparecem completas na UI.
- F3 · Estado conectado persiste após F5.
- F9 · Erro de rede no OAuth não trava a tela em "aguardando" para sempre.
- F1 · Servidor MCP adicionado em Integrações aparece e pode ser testado/removido.

**UX**
- U3 · "Aguardando autorização…" com cancelar.
- U4 · Loja vazia orienta a adicionar conector.
- U5 · Erro de OAuth distingue client ID/secret inválido de permissão negada.
- U10 · Fechar o modal durante o OAuth cancela a espera.

**UI / Design / Layout**
- D3 · Status conectado/desconectado por texto + cor.
- D6 · Nome de conector longo não quebra o chip.
- D8 · Modal de configuração com abas internas roláveis na janela mínima (960×640).

---

### 7.16 Escritório

**Arquivo:** `OfficePage.tsx`
**Entrada:** sidebar → Escritório.
**Filtros:** chips por departamento (**Comando Central**, **Engenharia & Código**, **Design & Artefatos**, **Fluxos & DevOps**, **Dados & Pesquisa**, **Segurança Shield**) + "Todos".
**Regiões:** cards por departamento, modal de detalhe do agente.

**Funcionalidade / QA**
- F1 · Clicar em um agente abre o detalhe com dados corretos.
- F1 · Mesa Redonda: informar um tema inicia a deliberação com participantes do catálogo (até 6) e retorna turnos, veredito e action items.
- F1 · O veredito aparece em "recentes" e é persistido no Cérebro.
- F9 · Sem runtime de IA, a Mesa Redonda falha com erro claro (502) e não finge sucesso.
- F10 · Chip de departamento filtra a lista e as contagens batem.
- F2 · Sem agentes/erro de carregamento mostram estados distintos.
- F3 · Filtro selecionado persiste ao abrir/fechar detalhe.
- F6 · Agentes de outro usuário não aparecem.

**UX**
- U1 · "Escritório" como metáfora fica clara; contagem por chip ajuda.
- U4 · Vazio de um departamento não some sem explicação.
- U6 · Chips e cards navegáveis por teclado.

**UI / Design / Layout**
- D3 · Chip ativo/inativo e card hover.
- D2 · Grid de departamentos alinhado em 1/2/3 colunas.
- D6 · Nome/papel do agente truncado.

---

### 7.17 Estúdio de Mídias

**Arquivo:** `MediaStudioPage.tsx` (+ `PythonRuntimeCard.tsx`, `StorageOverviewCard.tsx`)
**Entrada:** sidebar → Estúdio de Mídias.
**Regiões:** prompt, proporção, modelo, resolução, referência, gerar, galeria, seleção de mídia, ações (baixar, tela cheia, regenerar, variações), histórico, configurações avançadas, artefatos Python.

**Funcionalidade / QA**
- F1 · Gerar imagem cria item na galeria com os parâmetros escolhidos.
- F1 · Regenerar/variações só para imagem; para vídeo o botão fica desabilitado com motivo.
- F1 · Baixar salva o arquivo correto; tela cheia abre/fecha.
- F5 · Excluir mídia confirma e remove da galeria/histórico.
- F4 · Prompt vazio bloqueia; referência inválida é rejeitada.
- F2 · Sem provedor configurado mostra aviso e CTA para configurar.
- F9 · Falha da geração mantém o prompt e permite tentar de novo.
- F3 · Galeria/histórico persistem após F5.
- F1 · Artefatos determinísticos do worker Python (planilha, PDF, imagem, animação, vídeo, gráfico, dashboard, notebook, documento) são gerados, baixados e abertos corretamente.
- F1 · `GET /artifacts/capabilities` reflete o que o worker oferece; biblioteca ausente responde 503 e a UI esconde/desabilita a opção com motivo.
- PF7 · Renderizações longas aparecem com progresso e podem ser canceladas/sair da tela sem travar.

**UX**
- U3 · Progresso da geração visível; botão desabilitado durante.
- U4 · Galeria vazia explica como gerar a primeira mídia.
- U5 · Erro diz se é provedor, cota ou prompt.
- U10 · Trocar de mídia selecionada não perde o prompt digitado.

**UI / Design / Layout**
- D10 · Miniaturas com proporção correta e fallback.
- D2 · Painel de controles e galeria equilibrados em 1280 px.
- D8 · Modal de tela cheia fecha por Esc e clique fora.

---

### 7.18 Estúdio de Vídeo

**Arquivo:** `VideoStudioPage.tsx`
**Entrada:** sidebar → Estúdio de Vídeo.
**Regiões:** prompt, proporção, duração, resolução, modelo, referência, movimento/enquadramento/fps, gerar, lista de jobs, player (play, seek, volume, zoom, tela cheia), hardware advisor.

**Funcionalidade / QA**
- F1 · Gerar vídeo cria job, atualiza status e permite reproduzir quando pronto.
- F1 · Player reproduz, pausa, busca e ajusta volume/zoom.
- F5 · Excluir vídeo confirma e remove do job selecionado.
- F4 · Prompt vazio ou referência inválida bloqueiam.
- F2 · Movimento/enquadramento/fps sem suporte ficam desabilitados com tooltip (não fingem funcionar).
- F9 · Falha de job mostra status de erro e permite reenviar.
- F3 · Lista de vídeos persiste após F5.
- F10 · Selecionar job muda player e metadados corretamente.

**UX**
- U3 · Fila/geração com status e tempo estimado.
- U4 · Vazio orienta a gerar o primeiro vídeo.
- U5 · Erro diferencia provedor sem chave, cota e prompt inválido.
- U6 · Player com controles acessíveis por teclado.

**UI / Design / Layout**
- D10 · Player mantém proporção 16:9/9:16 sem distorcer.
- D3 · Controles do player com hover/focus/disabled.
- D6 · Nome de job longo truncado na lista.

---

### 7.19 Estúdio de Apresentações

**Arquivo:** `PresentationStudioPage.tsx`
**Entrada:** sidebar → Estúdio de Apresentações.
**Abas do painel:** **Roteiro** · **Layout** · **Estilos**.
**Modos de visualização:** grade · colunas · lista.
**Modais:** nova apresentação, editar slide, exportar, modo apresentação.

**Funcionalidade / QA**
- F1 · Criar apresentação gera deck e slide inicial.
- F1 · Editar título/bullets do slide salva e reflete no preview.
- F1 · Exportar gera o formato escolhido; modo apresentação navega slides.
- F1 · Pedido de ajuste à IA altera o roteiro sem perder o anterior (ou com undo).
- F10 · Aba do painel + modo de visualização mantêm o slide selecionado.
- F5 · Excluir slide/deck confirma.
- F9 · Falha de IA mantém o roteiro atual e mostra erro.
- F3 · Deck e aba do painel persistem na volta.

**UX**
- U3 · Geração por IA com loading no slide afetado.
- U4 · Vazio de apresentações com CTA claro.
- U5 · Erro de exportação diz formato/disco.
- U10 · Editar slide e fechar sem salvar avisa.

**UI / Design / Layout**
- D2 · Preview do slide mantém proporção no painel e no modo apresentação.
- D3 · Slide selecionado distinto na grade/lista/colunas.
- D6 · Título longo de slide não estoura o card.

---

### 7.20 Estúdio de Voz e Áudio

**Arquivo:** `VoiceAudioStudioPage.tsx`
**Entrada:** sidebar → Estúdio de Voz e Áudio.
**Regiões:** motores/modelos locais, voz ativa e catálogo, texto de teste/TTS, microfone e monitoramento, gravação/transcrição, histórico de transcrições (modal), perfis de voz, configurações de ativação por palavra.

**Funcionalidade / QA**
- F1 · Sintetizar texto reproduz áudio com a voz selecionada.
- F1 · Catálogo de vozes abre, filtra e aplica a voz escolhida.
- F1 · Gravar do microfone transcreve e adiciona ao histórico.
- F1 · Abrir uma transcrição mostra o texto completo e fecha.
- F4 · Texto vazio bloqueia TTS; microfone negado mostra erro claro.
- F3 · Voz ativa e preferências de ativação persistem após F5.
- F5 · Excluir perfil/transcrição confirma (se existir).
- F9 · Motor indisponível mantém a tela e explica o que instalar/configurar.
- F1 · TTS local via worker Python (Kokoro/Piper) sintetiza quando disponível; sem motor responde 503 e a UI usa fallback (Edge Neural/Web Speech) declarado.
- F1 · Transcrição via worker (`/voice/transcribe`) funciona com áudio válido; formato inválido é rejeitado.
- F1 · Jobs de transcrição longos aparecem na fila (`/jobs/stats`, `/jobs/{id}`) e retornam resultado/erro corretamente.
- F9 · Worker ocupado (semáforo cheio) mostra "tente novamente/fallback" em vez de travar.

**UX**
- U3 · Estados: carregando motores, sintetizando, gravando, transcrevendo.
- U5 · Erro de permissão de microfone é acionável.
- U6 · Botão de gravar acessível por teclado com estado "gravando" anunciado.
- U10 · Parar gravação sem transcrever não perde o áudio sem aviso.

**UI / Design / Layout**
- D3 · Botão gravar/parar com estados claros.
- D2 · Nível de áudio anima sem "tremer" o layout.
- D8 · Modais de catálogo e transcrição roláveis na janela mínima (960×640).

---

### 7.21 Estúdio de Aplicativos

**Arquivo:** `AppBuilderPage.tsx`
**Entrada:** sidebar → Estúdio de Aplicativos.
**Abas de estrutura:** **Arquivos** · **Campos** · **Dados** (contagens).
**Regiões:** plataforma (**Android**, **Windows**, **Ambos**), descrição, gerar, lista de apps, preview, exportar, excluir, resumo.

**Funcionalidade / QA**
- F1 · Gerar a partir da descrição cria app e estrutura (arquivos, campos, dados).
- F1 · Trocas de aba de estrutura mostram a tabela/lista correta.
- F1 · Exportar gera o pacote da plataforma escolhida; excluir confirma.
- F4 · Descrição vazia/curta demais bloqueia.
- F2 · Nenhum app gerado mostra vazio com CTA; erro de geração não apaga o anterior.
- F3 · App selecionado persiste após F5.
- F9 · Falha de geração por backend mostra mensagem e mantém a descrição.

**UX**
- U3 · Geração com loading e preview atualizando quando pronto.
- U4 · Vazio explica o que a descrição precisa ter.
- U5 · Erro diz se foi modelo, permissão ou descrição.
- U10 · Trocar de app não perde a descrição digitada.

**UI / Design / Layout**
- D2 · Preview iframe não estoura o card.
- D9 · Tabelas de arquivos/campos/dados com overflow.
- D3 · Aba de estrutura ativa e contagens visíveis.

---

### 7.22 Backend Studio

**Arquivo:** `BackendStudioPage.tsx` (+ `SandboxTerminal.tsx`, `RuntimeMetricsCard.tsx`, `InfraDiagnosticsCard.tsx`, `PythonRuntimeCard.tsx`)
**Entrada:** sidebar → Backend Studio.
**Abas:** **Entidades** · **Rotas** · **Runtime**.

**Funcionalidade / QA**
- F1 · Entidades: inspecionar banco mostra tabelas, colunas e SQL; trocar tabela atualiza o schema.
- F1 · Executar SQL mostra resultado com colunas corretas e erros de sintaxe tratados.
- F1 · Aplicar rascunho DDL cria cópia do banco e nunca altera o original (aviso explícito).
- F1 · Rotas listam contratos (método, caminho, status) coerentes com o backend.
- F1 · Runtime mostra saúde, sidecar, métricas e diagnósticos do sandbox.
- F1 · Terminal do sandbox executa comando e mostra saída/erro.
- PF7 · Índice de símbolos do projeto via worker Python quando online; offline não quebra a aba.
- PF5 · Aplicar DDL sob lease ocupado mostra `writer_busy`/erro claro e não deixa banco pela metade.
- PF13 · A origem do banco permanece read-only; a cópia `draft_*.db` é descartável.
- F6 · SQL perigoso (DROP/DELETE) tem confirmação/aviso e respeita permissão.
- F9 · Banco ausente/sidecar offline mostram erro por card sem derrubar a página.

**UX**
- U1 · Seção ativa e banco selecionado evidentes.
- U3 · Query em execução com loading e botão desabilitado.
- U5 · Erro de SQL mostra mensagem do banco + trecho relevante.
- U10 · Trocar de banco com SQL digitado avisa.

**UI / Design / Layout**
- D9 · Tabela de resultado com overflow horizontal e células formatadas.
- D6 · SQL longo em bloco com scroll, não estoura.
- D3 · Abas e cards de runtime com estado ok/erro/offline.

---

### 7.23 Estúdio de Pacotes

**Arquivo:** `PackagesStudioPage.tsx`
**Entrada:** sidebar → Estúdio de Pacotes.
**Abas:** **Todos** · **Ativos** · **Arquivados**.
**Regiões:** busca, novo kit, detalhe do kit (cores, fontes, itens), adicionar item, exportar.

**Funcionalidade / QA**
- F1 · Criar kit de marca adiciona na aba correta.
- F1 · Adicionar item (cor/fonte/asset) reflete no detalhe e na contagem.
- F1 · Exportar gera o pacote com os itens atuais.
- F5 · Excluir/arquivar kit confirma e move entre abas.
- F10 · Aba + busca filtram corretamente.
- F4 · HEX inválido e nome vazio são bloqueados.
- F3 · Itens do kit persistem após F5.

**UX**
- U3 · Botão salvar/adicionar com loading.
- U4 · Vazio de aba com CTA de criar.
- U5 · Erro de exportação explica o destino/disco.
- U10 · Fechar modal com item preenchido pede confirmação.

**UI / Design / Layout**
- D3 · Swatch de cor com contraste do HEX.
- D9 · Lista de itens com colunas alinhadas.
- D8 · Modal de kit rola na janela mínima (960×640).

---

### 7.24 Git & Repositórios

**Arquivo:** `GitRepositoriesPage.tsx`
**Entrada:** sidebar → Git & Repositórios.
**Abas:** **Histórico Git** · **Importar do GitHub** · **Checkpoints**.
**Regiões:** seletor de projeto, lista de commits, importação (URL + modo agente/skill/RAG), checkpoints.

**Funcionalidade / QA**
- F1 · Selecionar projeto carrega commits corretos com data/autor.
- F1 · Importar repositório válido cria o artefato escolhido; inválido mostra erro.
- F1 · Checkpoint listado pode ser restaurado com confirmação.
- F10 · Trocar de aba mantém o projeto selecionado.
- F2 · Projeto sem Git mostra vazio, não erro.
- F9 · Repositório privado sem acesso mostra 401/403 claro.
- F5 · Restaurar checkpoint é destrutivo e avisa o que será sobrescrito.

**UX**
- U3 · Importação com progresso e resultado.
- U4 · Sem projeto orienta a criar/abrir um em Projetos.
- U5 · Erro de clone diferencia URL, rede e autenticação.
- U10 · Restaurar checkpoint exige confirmação explícita.

**UI / Design / Layout**
- D9 · Lista de commits com hash/scroll horizontal correto.
- D6 · Mensagem de commit longa truncada.

---

### 7.25 Configurações

**Arquivo:** `SettingsPage.tsx` + páginas embutidas
**Entrada:** sidebar → Configurações.
**Abas/seções (23):** agrupadas em:
- **Geral & Conta:** Geral · Perfil & Conta · Preferências · Atalhos & Comandos
- **IA & Agentes:** Assistente & Live · Agentes & API
- **Modelos & Hardware:** Hardware & Modelos · Chaves & Provedores · Planos & Faturamento
- **Segurança & Dados:** Segurança · Permissões & Privacidade · Uso do computador · Canais de Notificação · Notificações & Alertas · Armazenamento & Backups · Auditoria & Logs
- **Sistema & Dispositivos:** Monitoramento · Relatórios & Métricas · Agendador & Automações · Celular & Mobile · Servidor & Cérebro · Arquitetura · Sobre & Atualizações

**Shell (vale para todas as seções)**
- F1 · Trocar de seção carrega a página certa sem recarregar o app.
- F3 · A seção selecionada sobrevive a F5 (ou volta para "Geral" de forma consistente e documentada).
- F10 · A busca/navegação lateral encontra a seção certa.
- U1 · Seção ativa destacada; título no topo do conteúdo.
- U11 · Na janela mínima (960 px), o seletor de seção (`settings-section-mobile`) é funcional e substitui a navegação lateral.
- D2 · Conteúdo centralizado na largura máxima sem "esticar" no ultrawide.

**Configurações · Geral**
- F1 · Alterar campos gerais salva e persiste após F5.
- F4 · Campo inválido é bloqueado com mensagem.
- U10 · Sair com alteração não salva avisa (ou há salvar explícito).
- D1 · Inputs e labels alinhados ao design system.

**Perfil & Conta**
- F1 · Editar nome/avatar/e-mail salva.
- F1 · Troca de senha valida senha atual, confirmação e força mínima.
- F6 · Dados de conta não aparecem para outro usuário.
- U5 · Erro de senha atual incorreta é claro e não apaga os campos.
- D8 · Modal de confirmação de senha acessível.

**Preferências**
- F1 · Tema (**Claro (Alabastro)**, **Escuro**, **Sistema**) aplica na hora e persiste.
- F1 · Modo de interação do agente (**Automático (Agente)**, **Interativo**, **Assistido**) salva.
- F1 · Toggle de armazenar histórico/artefatos respeita o valor salvo.
- D7 · Todas as combinações de tema mantêm contraste.
- U3 · Aplicação do tema sem "flash" de tela errada.

**Atalhos & Comandos**
- Abas internas: **Todos** · **Atalhos de Teclado** · **Comandos Rápidos (/)** · **Presets de Workspace** · **Gatilhos Personalizados**.
- F1 · Cada aba lista o conteúdo certo; atalho exibido realmente funciona no app.
- F10 · Busca/filtro da aba filtra corretamente.
- U6 · Presets e gatilhos podem ser aplicados por teclado.
- D9 · Tabela de atalhos com tecla legível (`Ctrl + K`).

**Assistente & Live**
- F1 · Preferências de voz, microfone e ativação salvam e refletem no Modo Live.
- F4 · Dispositivo de microfone inexistente volta ao padrão sem quebrar.
- U5 · Erro de permissão de áudio explicado.
- D3 · Slider/toggle com estados corretos.

**Agentes & API**
- F1 · Chaves/API do painel salvam, mascaram e podem ser testadas/removidas.
- F6 · Segredo nunca aparece completo após salvar.
- F5 · Remover chave pede confirmação.
- U3 · Teste de conexão com resultado ok/erro.

**Hardware & Modelos**
- F1 · Métricas de hardware carregam e atualizam sem travar a aba.
- F2 · Sensor indisponível mostra `N/A` em vez de zero falso.
- F1 · Download/gerenciamento de modelo reflete progresso e conclusão.
- U3 · Progresso de download com cancelar.
- D3 · Gráficos/barras legíveis no tema escuro.

**Chaves & Provedores**
- F1 · Adicionar/remover provedor e chave persiste.
- F6 · Chave mascarada; nunca logada.
- F4 · Chave vazia ou formato inválido bloqueada.
- U5 · Erro de provedor sem chave explica onde configurar.

**Planos & Faturamento**
- F1 · Plano atual, uso e limites coerentes com a conta.
- F2 · Backend de billing offline não derruba a página.
- F6 · Dados de cobrança visíveis só ao dono.
- U5 · Ação indisponível no plano explica o porquê.

**Segurança**
- F1 · Configurar segurança local/senha aplica e exige na próxima entrada.
- F5 · Desligar segurança exige senha/confirmação.
- F6 · Sessões ativas listadas e revogáveis.
- U5 · Senha fraca explicada com regra concreta.

**Permissões & Privacidade**
- F1 · Toggles de permissão salvam e afetam o comportamento real.
- F6 · Negar permissão bloqueia a funcionalidade correspondente com aviso.
- U10 · Revogar acesso tem confirmação.
- D3 · Toggle ligado/desligado acessível (não só cor).

**Uso do computador**
- F1 · Iniciar/encerrar automação de computador funciona e mostra estado.
- F6 · Requer permissão explícita; negar impede a ação.
- F9 · Sem o serviço, mostra erro e mantém a tela.
- U3 · Estado "controlado por IA" sempre visível e interrompível.

**Canais de Notificação**
- F1 · Adicionar/remover canal (e-mail, webhook, etc.) persiste.
- F4 · Endpoint inválido é bloqueado.
- F1 · Enviar teste gera resultado por canal.
- F6 · Credenciais de canal são mascaradas.

**Notificações & Alertas**
- Abas: **Todos** · **Alertas do Sistema** · **Downloads de Modelos** · **Fluxos Concluídos** · **Avisos de Segurança** · **Lidas**.
- F1 · Cada aba mostra só a categoria certa; marcar como lida move para Lidas.
- F1 · "Marcar todas" e limpar respeitam confirmação.
- F10 · Contadores das abas atualizam após marcar lida.
- U4 · Aba vazia explica que não há notificações da categoria.
- D3 · Badge de não lida distinto por texto/cor.

**Armazenamento & Backups**
- F1 · Criar backup produz arquivo listado; restaurar exige confirmação.
- F5 · Excluir backup confirma.
- F9 · Backup com disco cheio mostra erro e não deixa arquivo corrompido.
- U3 · Progresso de backup/restauração.
- U10 · Restaurar avisa que dados atuais serão substituídos.

**Auditoria & Logs**
- F1 · Eventos listados com data, ator e ação; filtros funcionam.
- F10 · Período + tipo + busca combinam.
- F1 · Exportar logs gera arquivo coerente com o filtro.
- U8 · Detalhe técnico disponível, mas resumo humano em primeiro plano.

**Sobre & Atualizações**
- F1 · Versão exibida bate com o build; verificar atualização mostra resultado.
- F2 · Offline mostra "sem conexão", não erro cru.
- U5 · Atualização disponível explica como aplicar.

**Celular & Mobile** ➖ Fora de escopo
- A seção existe no código, mas o produto é desktop. Não testar pareamento mobile neste plano.
- Se ela continuar visível no desktop: F2 · a aba não quebra quando o serviço de pareamento está offline; U4 · o estado explica que o recurso é para o app mobile (se permanecer).

**Servidor & Cérebro**
- F1 · Status do servidor e do cérebro carregam dados reais.
- F2 · Serviço offline mostra estado claro por serviço.
- F5 · Reiniciar/parar serviço pede confirmação.
- U10 · Ação de reinício avisa sobre indisponibilidade temporária.
- PF1/PF2 · Exibe a porta pública (Axum) e o fallback Express sem confundir o usuário.
- PF6 · Mostra worker Python (online/offline/token) e a fila de jobs.
- PF5 · Erro de lease (`writer_busy`/`stale_epoch`) aparece como estado recuperável, não como tela de erro genérica.

**Arquitetura**
- F1 · Diagrama/estrutura reflete os componentes reais.
- D2 · Diagrama legível e com scroll na janela mínima (960 px).
- U8 · Termos técnicos explicados.

**Monitoramento**
- F1 · Métricas carregam e atualizam; filtros de período funcionam.
- F2 · Backend de métricas offline não quebra a aba.
- D3 · Gráficos com contraste no tema escuro.

**Relatórios & Métricas**
- F1 · Relatório de uso bate com os dados do período; exportação gera arquivo.
- F10 · Período + tipo filtram corretamente.
- U4 · Período sem dados mostra vazio, não zero enganoso.

**Agendador & Automações**
- Abas: **Todos** · **Cron / Periódicos** · **Baseados em Eventos** · **Inativos**.
- F1 · Criar job agenda e aparece na aba certa; pausar move para Inativos.
- F5 · Excluir job confirma.
- F4 · Expressão cron inválida bloqueia com explicação.
- F10 · Abas contam/filtram corretamente.
- F9 · Falha ao criar mantém os campos preenchidos.

---

### 7.26 Ajuda & Guias

**Arquivo:** `HelpPage.tsx`
**Entrada:** sidebar → Ajuda & Guias.
**Regiões:** busca, lista de tópicos, conteúdo do artigo, salvar/imprimir/compartilhar, bookmark.

**Funcionalidade / QA**
- F1 · Buscar filtra tópicos; abrir um tópico mostra o conteúdo correto.
- F1 · Salvar/imprimir/compartilhar executa a ação (ou mostra fallback quando indisponível).
- F10 · Busca sem resultado mostra vazio próprio e "limpar".
- F3 · Tópico favoritado persiste.
- F9 · Falha de impressão/compartilhamento mostra erro sem quebrar.

**UX**
- U1 · Busca é o primeiro elemento; artigo selecionado evidente.
- U4 · Vazio de busca sugere termo genérico.
- U8 · Conteúdo legível, com links internos funcionando.
- U10 · Compartilhar copia link e confirma.

**UI / Design / Layout**
- D6 · Código/tabelas no artigo com scroll próprio.
- D2 · Largura de leitura confortável em 1360 px e em 960 px.
- D3 · Bookmark salvo/não salvo distinguível.

---

### 7.27 Biblioteca de Prompts

**Arquivo:** `PromptsLibraryPage.tsx`
**Entrada:** sidebar → Biblioteca de Prompts.
**Abas/segmentos:** **Todos** · **Favoritos** · **Com variáveis**.
**Regiões:** busca, filtro de categoria, cards, copiar, favoritar, novo prompt, editor, versões, excluir.

**Funcionalidade / QA**
- F1 · Criar prompt valida e aparece na lista; editar cria nova versão.
- F1 · Copiar prompt coloca o conteúdo certo no clipboard e confirma.
- F1 · Favoritar alterna e reflete no segmento Favoritos.
- F10 · Segmento + categoria + busca combinam corretamente.
- F5 · Excluir prompt confirma e remove.
- F4 · Título/conteúdo vazios bloqueiam; variáveis mal formadas são apontadas.
- F9 · Falha ao carregar mostra erro com retry; falha ao salvar mantém o editor.
- F3 · Versões listadas batem com o histórico e podem ser visualizadas.

**UX**
- U3 · Copiado com feedback temporário.
- U4 · Vazio por segmento diferencia "nenhum favorito" de "biblioteca vazia".
- U5 · Erro de versão/conflito explica o que fazer.
- U10 · Fechar editor com alterações pede confirmação.

**UI / Design / Layout**
- D6 · Preview do prompt truncado com "abrir".
- D3 · Estrela de favorito com estado claro.
- D8 · Editor com rodapé fixo e corpo rolável.

---

### 7.28 Comparar Modelos

**Arquivo:** `CompareModelsPage.tsx`
**Entrada:** sidebar (item presente no código) → Comparar Modelos.
**Regiões:** prompt, seletor esquerdo/direito, executar, resultados lado a lado, copiar por lado, anexo.

**Funcionalidade / QA**
- F1 · Executar com prompt e dois modelos gera duas respostas no mesmo pedido.
- F1 · Copiar de cada lado copia a resposta daquele modelo.
- F4 · Prompt vazio bloqueia; mesmo modelo nos dois lados é permitido ou bloqueado com aviso (definir).
- F9 · Falha de um lado mostra erro naquele card e mantém o outro.
- F2 · Sem modelos disponíveis mostra estado vazio/configuração.

**UX**
- U3 · Loading por lado, não só global.
- U5 · Erro por modelo identifica qual modelo falhou.
- U8 · Metadados (modelo usado, tempo) legíveis.
- U10 · Trocar de prompt não apaga resultados sem aviso.

**UI / Design / Layout**
- D2 · Dois cards equilibrados em 1280 px; empilham em 960 px.
- D6 · Código longo rola dentro do card.
- D3 · Lado esquerdo/direito visualmente distinguíveis sem depender só de cor.

---

### 7.29 Workspace de Artefatos

**Arquivo:** `ArtifactsWorkspacePage.tsx`
**Entrada:** sidebar (item presente no código) → Workspace de Artefatos.
**Abas do artefato:** **Documento** · **Código (TypeScript)** · **Visualização**.
**Regiões:** chat lateral, edição do documento, snippet de código, visualização do componente, copiar.

**Funcionalidade / QA**
- F1 · Trocar de aba mostra o conteúdo certo do mesmo artefato.
- F1 · Copiar código copia o snippet atual e confirma.
- F1 · Enviar mensagem no chat lateral atualiza o artefato (se aplicável) ou responde de forma coerente.
- F4 · Mensagem vazia não envia.
- F9 · Falha do chat mostra erro e mantém o artefato.
- F3 · Aba selecionada e conteúdo persistem ao voltar.

**UX**
- U3 · Copiado com feedback; chat com streaming.
- U4 · Visualização vazia explica o que é.
- U8 · Código com syntax highlight legível.
- U10 · Edição do documento não se perde ao trocar de aba.

**UI / Design / Layout**
- D2 · Split documento/chat equilibrado; o chat vira drawer na janela mínima (960 px).
- D6 · Código com scroll horizontal.
- D7 · Código legível no tema escuro.

### 7.30 Orquestração multiagente e subagentes

**Base:** `src-rust/crates/calmon-api/src/control_plane/orchestration.rs`, `routes/chat.rs`, `routes/workflows.rs`, `RoundtableCard.tsx`, `AgentRuntimePanels.tsx`, `EditAgentPage.tsx`, `lib/agentEditor.ts`.
**Conceitos:** Maestro como dono da sessão, agentes invocados por `@handle`/nome, secundários (até 3), orçamento de iterações, profundidade de delegação e recitação de progresso.

**Modos de orquestração (`OrchestrationMode`)**

| Modo | O que faz | O que validar |
|---|---|---|
| `single` | Uma inferência | Nenhum secundário; resposta direta |
| `sequential` | Especialistas em sequência | Ordem dos pareceres; contexto acumulado |
| `parallel` | Especialistas em paralelo | Concorrência; um falhar não derruba os outros |
| `roundtable` | Mesa Redonda | Turnos, veredito e `action_items` |
| `deep_research` | Pesquisa profunda multi-etapas | Passos encadeados; orçamento; fontes |

**Regiões/abas afetadas:** plano no chat, badges de agente/etapa, notas dos secundários, card da Mesa Redonda (Escritório), painel de runtime do agente, editor de agente (campos de orquestração), detalhe de execução em Tarefas.

**Funcionalidade / QA**
- F1 · Cada modo é acionável e resulta no número certo de inferências: `single` = 1; `sequential` = N em ordem; `parallel` = N concorrentes; `roundtable` = turnos; `deep_research` = passos encadeados.
- F1 · Menção `@agente` e nome próprio (≥ 3 caracteres) invocam o agente certo; o Maestro é pulado no casamento por nome.
- F1 · Sessão dedicada `agent_<role>`/`agent-<role>` fixa o dono da sessão e ele entra como primário.
- F1 · Secundários: no máximo 3, nunca o primário, e os pareceres entram no contexto da inferência principal.
- F1 · As 11 intenções do Maestro são reconhecidas e resolvidas por ele antes de delegar (ver 7.31).
- F1 · Delegação: o handoff incrementa a profundidade; no máximo, nova delegação é recusada com aviso; ao terminar, a profundidade volta ao valor anterior.
- F1 · Orçamento: `max_steps` (padrão 12), tokens e profundidade encerram a execução; avisos de convergência/esgotamento aparecem nos limiares.
- F1 · Recitação de progresso aparece em tarefa longa, reforça o objetivo e não duplica.
- F1 · Mesa Redonda: tema, participantes do catálogo (até 6, com fallback embutido), turnos, veredito e action items; sem runtime → 502 claro.
- F1 · Workflow com nó `agent` executa pelo runtime e grava `workflow_runs` + memória.
- F9 · Falha de um secundário não derruba o primário (ou segue a política declarada) e é visível.
- F6 · Agente fora do catálogo/permissão não é invocado.
- PF4 · Plano, passos e eventos SSE têm o mesmo contrato no Node e no Rust.
- PF5 · A escrita do turno/run sob lease não corrompe a sessão.

**UX**
- U1 · Modo, agentes envolvidos e etapa atual são legíveis.
- U3 · Streaming por agente/etapa; parar cancela todos os trabalhos da aba.
- U5 · Erro de orçamento/profundidade explica o limite e o que fazer.
- U10 · Fechar a aba durante uma orquestração avisa antes de perder o trabalho.

**UI / Design / Layout**
- D3 · Badges de modo/agente com estado ativo, concluído e erro.
- D6 · Nomes longos de agente truncados sem esconder o papel.
- D9 · Turnos da Mesa Redonda legíveis e com autor identificado.

**Casos de borda:** catálogo vazio (Maestro embutido); prompt ambíguo; menção a agente inexistente; delegação para si mesmo; `max_delegation_depth = 0`; catálogo com 100+ agentes; provider timeout no meio da mesa redonda.

---

### 7.31 Modo Live: intents, voz e interrupção

**Base:** `LiveModePage.tsx`, `useLiveMode.ts`, `useWakeWordListener.ts`, `lib/assistantTabs.ts`, `assistant_bridge.rs`, `orchestration.rs`.
**Camadas:** captura (PCM/Web Speech) → VAD → transcrição → classificação de intenção → ação (ferramenta, navegação ou pendência) → saída de voz; barge-in interrompe a saída.

**Intenções do Maestro (`MAESTRO_OWNED_INTENTS`)**

| Intenção | Exemplo de pedido | Efeito esperado |
|---|---|---|
| `get_weather` | "Como está o tempo hoje?" | Clima atual do painel/local |
| `get_news` | "Quais as notícias de agora?" | Resumo de notícias |
| `play_media` | "Toque minha playlist" | Inicia mídia |
| `control_media` | "Pause", "próxima faixa" | Controla reprodução |
| `identify_media` | "Que música é essa?" | Identifica mídia |
| `calculate` | "Quanto é 12% de 480?" | Cálculo determinístico |
| `convert_units` | "Converta 10 milhas para km" | Conversão correta |
| `control_device` | "Aumente o volume" | Ação no dispositivo (permitida) |
| `check_device_status` | "Como está a bateria?" | Status do dispositivo |
| `run_routine` | "Rode minha rotina da manhã" | Executa rotina |
| `trigger_scene` | "Ative a cena foco" | Dispara cena |

**Navegação por intenção (`reply.action.tab` → `assistantTabs.ts`):** `chat`→AI Studio; `workspace`→Projetos; `tasks`→Tarefas; `approvals`→Aprovações; `workflows`→Fluxos; `agents`→Agentes; `skills`→Skills; `knowledge`→Conhecimento; `store`→Loja; `office`→Escritório; `media_studio`→Mídias; `video_studio`→Vídeo; `presentation_studio`→Apresentações; `voice_studio`→Voz; `pack_studio`→Pacotes; `app_builder`→App Builder; `backend_studio`→Backend Studio; `git`/`github_import`→Git; `files`/`coding`→Arquivos; `settings`/`models`/`advisor`/`security`/`server_logs`/`storage`/`about`/`brain_server`/`mobile_companion`/`remote`/`android_app`→Configurações; `learning`→Ajuda; `monitoring`/`executions`/`usage`→Visão Geral; `ops`→Fluxos; `assistant`/`companion`→Modo Live.
**Aba desconhecida:** ignorada; a resposta em texto continua.

**Pendências (`PendingIntentStore`):** TTL de **2 minutos**, máximo de **2 tentativas**, preenchimento de slots (`resolve_pending_value`), limpeza ao completar ou expirar.
**Notificações de intenção:** tabela `assistant_intent_notifications` (kind, title, body, status, delivered_at).

**Funcionalidade / QA**
- F1 · Cada uma das 11 intenções executa a ação certa e só a certa.
- F1 · Intenção desconhecida/ambígua vira conversa normal, sem quebrar a sessão.
- F1 · Navegação abre a página mapeada; aba desconhecida é ignorada e o texto continua.
- F1 · Pendência: pergunta o dado faltante, aceita a resposta, completa a ação e limpa; expira em 2 min/2 tentativas com mensagem.
- F1 · Notificação de intenção aparece, marca como lida e some.
- F1 · Barge-in interrompe fala/geração; `live.interrupted` para o áudio e o turno continua consistente.
- F1 · Wake word abre a sessão e envia o comando capturado uma única vez.
- F1 · VAD encerra o turno após a pausa configurada; espera máxima evita escuta infinita.
- F1 · PCM quando suportado; fallback Web Speech quando não.
- F1 · Mute/desmute reflete no nível e no log.
- F1 · Cartão de prévia de música passa por pendente → em execução → aprovado/rejeitado/erro.
- F4 · Microfone/câmera negados mostram erro específico e não derrubam a tela.
- F3 · Preferências (pausa do VAD, wake word, dispositivo) persistem.
- F9 · Queda do WebSocket reconecta ou mostra estado; sair não trava.
- PF6 · Worker de voz/transcrição offline mantém o texto e o fallback.

**UX**
- U1 · Estado ouvindo/pensando/falando e a intenção reconhecida são visíveis.
- U3 · Feedback imediato ao falar, interromper, mutar e capturar.
- U5 · Erro de permissão diz como reabilitar no sistema (não "no navegador", já que é desktop).
- U6 · Interromper e sair acessíveis por teclado; Esc volta ao AI Studio.
- U10 · Rascunho e configurações abertas não se perdem.

**UI / Design / Layout**
- D3 · Orbe e botão de interromper com estados distinguíveis.
- D6 · Tooltips e logs não saem da janela.
- D7 · Orbe e textos legíveis nos dois temas.
- D8 · Painéis de logs/voz fecham por Esc e clique fora.

**Casos de borda:** dispositivo de áudio desconectado durante a fala; barge-in falso positivo; duas intenções em uma frase; intenção que exige confirmação; pendência expirada enquanto o usuário digita; sessão abandonada aberta.

---

### 7.32 Worker Python (RAG, voz, artefatos e jobs)

**Base:** `services/python-worker/` (FastAPI + Uvicorn). **Porta:** `:8001`.
**Autenticação:** token interno (`X-Worker-Token`, de `INTERNAL_WORKER_TOKEN` ou `.calmon-brain/python-worker/.worker-token`).

**Superfície da API**

| Grupo | Endpoints |
|---|---|
| Saúde | `GET /health` |
| RAG | `POST /rag/ingest`, `POST /rag/query`, `POST /rag/extract-facts`, `POST /openclaw/sync` |
| Embeddings | `POST /embeddings` |
| Voz | `POST /tts`, `POST /voice/transcribe` |
| Hardware | `GET /hardware/scan` |
| Código | `POST /code/symbols` |
| Artefatos/render | `GET /artifacts/capabilities`, `POST /artifacts/spreadsheet`, `/artifacts/slides`, `/artifacts/pdf`, `/artifacts/notebook`, `/artifacts/dashboard`, `/artifacts/document`, `POST /render/image`, `/render/animation`, `/render/video`, `/render/chart` |
| Jobs | `GET /jobs/stats`, `POST /jobs`, `GET /jobs/{job_id}` |

**Funcionalidade / QA**
- F1 · `GET /health` responde ok quando o worker está de pé.
- F1 · Ingestão e consulta RAG retornam resultado coerente com o documento; `source_ref`/`content` obrigatórios (422 quando faltam).
- F1 · `extract-facts` e `openclaw/sync` não corrompem o grafo/estado.
- F1 · Embeddings retornam vetores no formato esperado, com fallback determinístico quando o modelo ONNX não está disponível.
- F1 · TTS sintetiza quando há motor; sem motor → 503 com mensagem de fallback.
- F1 · Transcrição aceita áudio válido e rejeita formato inválido; semáforo cheio → 503 "tente novamente".
- F1 · `hardware/scan` retorna dados do host e não expõe segredos.
- F1 · `code/symbols` indexa o projeto confinado e respeita `max_files`.
- F1 · Cada gerador de artefato produz arquivo válido e abrível; `capabilities` reflete as bibliotecas instaladas; ausente → 503.
- F1 · Jobs: `POST /jobs` (202) → `GET /jobs/{id}` (queued/running/completed/failed, progresso e resultado/erro) → `GET /jobs/stats` atualiza contadores.
- F4 · Tipo de job inválido é rejeitado (`voice_transcribe`, `rag_ingest`, `code_symbols` são os aceitos).
- F6 · Chamada sem token ou com token errado → 401/403; nunca vaza conteúdo.
- F9 · Worker offline/timeout: o frontend degrada com aviso/fallback, sem tela branca.
- PF7 · Job longo não bloqueia a UI; sair da página e voltar mantém o status.

**UX**
- U3 · `PythonRuntimeCard` mostra online/offline, capacidades e jobs em andamento.
- U5 · Erro diferencia token, biblioteca ausente, fila cheia e payload inválido.
- U4 · Sem worker, o card explica o que continua funcionando (fallbacks).

**UI / Design / Layout**
- D3 · Estados online/offline/ocupado com texto + cor.
- D9 · Tabela de jobs com status, progresso e horário alinhados.

**Casos de borda:** payload gigante; texto com emojis/acentos; áudio longo; duas requisições de TTS simultâneas; worker reiniciado no meio de um job; disco cheio ao gerar artefato; modelo ONNX ausente.

---

### 7.33 Shell desktop (Tauri)

**Base:** `src-tauri/` (Tauri 2), janela **main**, bandeja, spotlight, updater e comandos nativos.
**Janela:** padrão 1360×860; mínima 960×640.

**Funcionalidade / QA**
- PF8 · O app abre, carrega o frontend empacotado (`dist/`) e inicializa o backend na porta correta.
- PF9 · Fechar a janela esconde para a bandeja; "sair" encerra de verdade; segunda instância foca a existente.
- F1 · Bandeja: mostrar/ocultar, verificar atualização e sair funcionam.
- F1 · Spotlight: atalho global abre/fecha, URL sincronizada e foco correto.
- PF11 · Updater: verificar, baixar, instalar e reiniciar aplica a versão nova; pacote inválido é recusado; offline mostra erro.
- F1 · Notificação nativa aparece com permissão e clicar leva ao lugar certo.
- PF10 · Abrir arquivo/app permitido, revelar no Explorer, abrir arquivo validado e ler clipboard respeitam a allowlist; caminho fora da lista é negado com erro claro.
- F1 · Volume do sistema, teclas de mídia e ducking de áudio funcionam quando o sistema suporta.
- F1 · Manutenção (Windows): atualização com UAC, instalação via winget e bloqueio de estação mostram resultado/erro.
- F9 · Backend não inicia: a janela mostra estado de erro acionável, não tela branca.
- F6 · Capabilities/permissões impedem execução arbitrária de shell/comandos não declarados.
- PF14 · Nenhum segredo em log/console; CSP do WebView configurado.

**UX**
- U1 · Tela inicial indica quando o backend está subindo.
- U3 · Loading de inicialização/atualização com progresso.
- U5 · Erros nativos traduzidos ("não foi possível abrir o arquivo", "permissão negada").
- U6 · Atalhos globais não capturam teclado dentro de campos de texto.
- U10 · Fechar durante operação crítica pede confirmação ou não perde dados.

**UI / Design / Layout**
- D3 · Estados do tray/update visíveis.
- D2 · Layout correto em 1360×860, 1024×768 e 960×640; high-DPI sem borrão.
- D7 · Tema claro/escuro do app não conflita com a barra de título nativa.
- D8 · Janelas/modal nativos com foco correto.

**Casos de borda:** segunda instância com argumentos; fechar durante streaming; matar o backend; update enquanto uma tarefa roda; arquivo com caminho UNC/permissão negada; WebView sem permissão de microfone.

---

### 7.34 Backend Rust/Axum e fallback Express

**Base:** `src-rust/crates/calmon-api`, `docs/referencia/ADR-017-BACKEND-RUST.md`, `docs/referencia/ARCHITECTURE.md`.

**Topologia atual**

| Processo | Porta | Papel |
|---|---|---|
| Frontend novo (`frontend-server`) | `5174` (dev) | UI servida no desktop a partir de `dist/` |
| Axum (`calmon-api`) | `3000` pública | Porta pública em dev e no runtime Tauri |
| Express (`server.ts`) | `3001` interna | Fallback para domínios ainda não migrados |
| Worker Python | `8001` | RAG, voz, artefatos, símbolos, hardware, jobs |
| Gateway Go (opcional) | `8080` | Proxy/crawler na stack Docker |
| SQLite WAL | `.calmon-brain/brain.db` | Persistência local |

**Flags e controles:** `CALMON_AXUM_FRONTDOOR`, `CALMON_RUST_ASSISTANT_LOOP`, `CALMON_RUST_WRITES`, `X-Calmon-Kill-Switch`, quarentena/pausa por agente (quando no Node).

**Funcionalidade / QA**
- PF1 · Requisições do frontend vão para o Axum público; não há chamada dupla a Axum + Express.
- PF2 · Domínio adiado no Rust cai no Express interno com o mesmo contrato e a mesma UX; o usuário não percebe a diferença.
- PF3 · Ligar/desligar cada flag produz o mesmo resultado observável (ou a diferença declarada é documentada e visível).
- PF4 · Contratos Node ↔ Rust: mesmos campos, status e formato de erro (usar os golden files e os scripts `contract:*`).
- PF5 · Escritas sob lease: concorrência não corrompe; lease ocupado → 503 `writer_busy`; epoch antigo → 409 `stale_epoch`; coordenador → 503 `writer_lease_error`; SQLite → 500.
- PF13 · SQLite WAL: dados sobrevivem ao reinício; backup/restore íntegros; banco ocupado não trava a UI.
- F1 · SSE do chat entrega `run_started`, `run_step`, `run_artifact`, `status`, `token`, `tool_output`, `meta`, `run_completed`, `done` e `error` em ordem; keepalive de logs (`: ping` a cada 20 s) não vaza lixo para a UI.
- F6 · Auth/sessão, cota/rate limit e Kill Switch são respeitados; 401/403/429 com mensagem clara.
- F9 · Headers grandes (`X-Calmon-Chat-Tasks`, `X-Calmon-Tasks-List`): ausente → 503 para o proxy cair no Express; inválido/acima do teto → 400; nunca truncar silenciosamente.
- F9 · Axum fora: a UI mostra erro acionável. Express fora: domínios adiados falham com mensagem clara. Ambos fora: sem tela branca.
- F9 · Provedor lento/timeout: stream falha com erro tratado e o turno não fica preso.
- PF14 · Logs não contêm prompt completo, chave ou token; erros internos não vazam stack para a UI.

**UX**
- U5 · Mensagens distinguem "sem permissão", "limite atingido", "serviço ocupado" e "falha interna".
- U3 · Loading/streaming/retry visíveis em toda chamada longa.
- U4 · Modo degradado (Express/worker offline) é explicado, não escondido.

**UI / Design / Layout**
- D3 · Indicadores de backend/sidecar com estado textual e cor.
- D9 · Tabelas de logs/execuções com overflow e colunas alinhadas.

**Casos de borda:** duas janelas escrevendo ao mesmo tempo; matar o worker no meio de um job; disco cheio; banco em WAL com checkpoint; flag trocada com o app aberto; proxy com header omitido.

---

## 8. Anexo A — Checklist transversal (rodar em todas as páginas)

### A.1 Acessibilidade
- Navegação completa por teclado sem "armadilha" de foco.
- Foco visível em todos os controles.
- `aria-label` em botões só com ícone; `role`/`aria-selected` nas abas.
- Modais: foco preso, Esc fecha, foco volta ao gatilho.
- Contraste AA em texto normal, grande e ícones informativos.
- Leitores de tela: NVDA (Windows) e VoiceOver (macOS) nos fluxos P0.
- Zoom 200% sem perda de conteúdo.

### A.2 Responsividade (desktop)
- Janela padrão **1360×860** e também **1280×800**, **1024×768** e o mínimo **960×640**.
- Tabelas: overflow horizontal controlado, sem quebrar a página.
- Sidebar: recolhível e funcional na largura mínima.
- Modais: largura máxima, scroll interno, rodapé acessível.
- Textos longos: truncate/ellipsis sem esconder informação essencial.
- High-DPI (125%/150%) sem borrão.
- **Sem breakpoints de celular:** não testar 390/360 px, touch ou orientação mobile.

### A.3 Tema e consistência
- Claro (Alabastro), Escuro e Sistema.
- Nenhum elemento "hardcoded" com cor de um tema.
- Componentes iguais com comportamento igual entre páginas.

### A.4 Resiliência
- Axum offline, Express offline, worker Python offline, provedor de IA offline.
- 500, timeout e resposta lenta em cada um desses componentes.
- Flags ligadas/desligadas (`CALMON_AXUM_FRONTDOOR`, `CALMON_RUST_ASSISTANT_LOOP`, `CALMON_RUST_WRITES`).
- Lease ocupado / epoch antigo / banco ocupado.
- Sem permissão (403) e não autenticado (401).
- Sessão expirada durante uma ação.
- Reconexão: a página se recupera sem F5.

### A.5 Performance percebida
- Ações < 300 ms com feedback imediato.
- Listas grandes (100+ itens) com scroll fluido.
- Sem tela branca em nenhuma aba.

### A.6 Segurança de dados
- Segredos mascarados.
- Dados do usuário A não vazam para B.
- Ações destrutivas confirmadas.
- Nenhum dado sensível em log/console.

---

## 9. Matriz de prioridade

| Prioridade | Áreas |
|---|---|
| **P0** | Login/AuthGate · Setup Wizard · AI Studio (enviar/parar/regenerar + orquestração/SSE) · Projetos (criar/excluir) · Arquivos (abrir/salvar) · Aprovações (decidir) · Configurações shell + Segurança/Chaves/Servidor · Loja (conectar) · Conhecimento (upload/RAG) · Fluxos (executar) · Agentes/Editar Agente (salvar + orquestração/delegação) · Backups (criar/restaurar) · Shell Tauri (abrir/atualizar/sair) · Backend Rust/Axum + fallback Express · Worker Python (health/token) |
| **P1** | Modo Live/intents · Visão Geral · Tarefas/Execuções · Escritório/Mesa Redonda · Estúdios (Mídias, Vídeo, Apresentações, Voz, Aplicativos, Pacotes) · Backend Studio · Git · Prompts · Comparar Modelos · Artefatos · Agendador · Notificações · Atalhos · Jobs do worker · Spotlight · Updater |
| **P2** | Ajustes cosméticos (D2–D5), textos secundários, estados raros de concorrência |

---

## 10. Critérios de saída

1. 100% das seções marcadas **P0** executadas no **app desktop (Tauri)** nas larguras 1360 e 960.
2. Nenhum defeito **S0** ou **S1** aberto.
3. Defeitos **S2** com plano/aceite registrado.
4. Checks de plataforma (`PF`) executados com as flags ligadas e desligadas, registrando a combinação usada.
5. Cobertura mínima dos subsistemas: os 5 modos de orquestração, as 11 intenções do Maestro, pendência expirada, worker Python offline e fallback Express.
6. Cobertura mínima de acessibilidade: teclado, contraste e leitor de tela nos fluxos P0.
7. Todos os casos com evidência (print/vídeo/log) anexada.
8. Reteste dos defeitos corrigidos registrado na mesma planilha.

---

## 11. Riscos e observações

- **Três processos:** frontend novo → Axum público → Express interno de fallback → worker Python. Um erro pode ser mascarado pelo fallback; registrar **quem respondeu** (porta/log) em cada falha.
- **Flags:** o resultado muda conforme `CALMON_AXUM_FRONTDOOR`, `CALMON_RUST_ASSISTANT_LOOP` e `CALMON_RUST_WRITES`; anexar a combinação ao caso.
- **Token do worker:** sem `INTERNAL_WORKER_TOKEN` (ou arquivo de token), vários testes viram 401/503 sem ser bug de tela.
- **Orquestração não determinística:** o modelo varia; validar contrato, estrutura (modo, agentes, passos, limites) e efeitos, não texto exato. Usar prompts fixos por caso.
- **Modo Live depende de hardware:** microfone, caixa de som e permissões do sistema variam por máquina; registrar o dispositivo usado.
- **WebView diffs:** WebView2 (Windows), WKWebView (macOS) e WebKitGTK (Linux) podem divergir em áudio, clipboard, foco e atalhos.
- **Sem mobile:** a seção "Celular & Mobile" das Configurações é fora de escopo; não abrir casos de celular por engano.
- **Updater:** o `pubkey` do updater no `tauri.conf.json` precisa estar configurado para o teste de atualização valer.
- **Abas dinâmicas:** no AI Studio as abas são criadas em runtime; cobrir 0, 1, 5 e 10+ abas, com uma em streaming.
- **Configurações:** é a página mais densa (23 seções); executar primeiro o shell e depois agrupar seções por área para não perder rastreabilidade.
- **Permissões:** muitos painéis dependem de papel/plano; sem massa de usuário A/B vários itens F6 viram "bloqueado".
- **Backend instável:** os erros por card são esperados; distinguir "erro tratado" de "erro engolido".
- **Terminal/editor:** comportamento pode ser limitado por design em janelas pequenas; registrar como N/A justificado, não como falha.
- **Este plano foi derivado do código** e das rotas atuais; se uma tela ganhar novas abas ou um domínio migrar de Express para Axum, atualize a seção correspondente e a matriz.

---

*Fim do plano.*
