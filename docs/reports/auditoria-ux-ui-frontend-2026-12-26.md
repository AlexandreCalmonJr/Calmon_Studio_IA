# Auditoria de UX, UI, uso e acessibilidade — frontend principal

**Data:** 26/12/2026  
**Escopo pedido:** Modo Live → AI Studio → Trabalho → Inteligência → Estúdios → Desenvolvimento → Configurações.  
**Frontend analisado:** `frontend-server/`.

## Limite da validação nesta máquina

O servidor integrado iniciou: o frontend respondeu `200` em `http://127.0.0.1:5174/` e o health do Axum respondeu `200`. A consulta a recursos sem sessão respondeu `401`, esperado para uma chamada não autenticada.

Não consegui abrir uma janela de navegador neste ambiente Android. O Playwright instalado encerra com `Unsupported platform: android`. Portanto, **não fiz inspeção visual real, navegação por mouse/teclado no navegador, captura de screenshots nem execução do axe**. O conteúdo abaixo combina inspeção estática dos componentes, dos estados e dos fluxos com o inventário dos testes E2E já existentes. Os testes listados são cobertura prevista no repositório, não resultados desta rodada.

O worker Python também tentou iniciar durante `npm run dev`, mas o Python deste ambiente não tem `uvicorn`. Isso não mede o pacote Windows.

## Resumo executivo

Encontrei três problemas de uso que devem ser corrigidos antes de chamar as configurações de confiáveis:

1. A opção **“Armazenar histórico e artefatos”** grava uma preferência local, mas o AI Studio continua persistindo abas, mensagens e vínculos de sessão em `localStorage` independentemente dela.
2. Várias preferências de comportamento são salvas, mas não são lidas por nenhuma outra parte do frontend. O controle muda e a confirmação diz que salvou, mas o produto não muda de comportamento.
3. A navegação comunica estado ativo apenas pela aparência; os botões das seções principais não expõem a página ativa às tecnologias assistivas.

Também encontrei pontos de acessibilidade nos componentes de abas, uma indicação “Live” fixa mesmo sem sessão ativa e navegação sem URL persistente. O frontend tem uma boa base de testes de fluxo, mas eles precisam ser executados em navegador desktop para confirmar UI, acessibilidade e comportamento real.

## Achados detalhados

### A-01 — Preferência de histórico não controla o armazenamento

**Prioridade:** P1 — privacidade e confiança  
**Onde:** `frontend-server/src/components/GeneralSettingsPanel.tsx` e `frontend-server/src/App.tsx`.

O switch “Armazenar histórico e artefatos de projetos” grava `storeHistory` em `calmon_new_ui_general`. A busca no frontend não encontra consumidor dessa chave fora do painel. Em paralelo, `App.tsx` sempre grava `tabs`, mensagens e sessões em `calmon_new_ui_chat_workspace_v1` quando o estado muda.

**Efeito para a pessoa:** desligar a opção não impede que conversas e dados de abas sejam persistidos. A interface promete um controle de privacidade que não controla o comportamento anunciado.

**O que fazer:** ligar essa preferência ao mecanismo de persistência do AI Studio; ao desligar, interromper novas gravações e limpar os dados persistidos sob esse recurso, com explicação antes de apagar dados existentes. Atualizar o teste para verificar os dois estados após recarregar a aplicação.

### A-02 — Preferências de comportamento são salvas, mas não aplicadas

**Prioridade:** P1 — controle funcional enganoso  
**Onde:** `frontend-server/src/components/PreferencesPanel.tsx`.

`alertApprovals`, `alertFailures`, `alertLongTasks`, `autoScroll`, `saveDrafts` e `showReasoning` só são lidos e escritos pelo próprio painel. Não encontrei consumidores em AI Studio, notificações ou execução. Por exemplo, “Rolagem automática” não altera o comportamento de rolagem; “Salvar rascunhos” não salva o texto do composer; “Mostrar raciocínio” não controla a exibição de raciocínio.

**O que fazer:** implementar cada preferência ponta a ponta e cobrir sua consequência, ou remover/desabilitar o controle até a função existir. O status “salvas automaticamente” deve indicar apenas persistência, não sugerir que a função foi aplicada.

### A-03 — Preferências gerais também não afetam o restante da aplicação

**Prioridade:** P2 — consistência  
**Onde:** `frontend-server/src/components/GeneralSettingsPanel.tsx`.

Idioma, densidade, tamanho de texto e modo de execução persistem no navegador, mas não encontrei leitura desses valores fora do componente. O campo de tema deixa claro que o tema escuro ainda não está disponível, o que é bom; os outros controles parecem efetivos, embora atualmente só mudem o valor salvo.

**O que fazer:** conectar os valores ao tema, escala tipográfica, layout e configuração global de execução; se ainda forem só protótipos, trocar por estado “em breve” ou removê-los do fluxo utilizável.

### A-04 — Sidebar não expõe qual seção está ativa

**Prioridade:** P2 — acessibilidade  
**Onde:** `frontend-server/src/components/SidebarNav.tsx`, componente `ItemList` e listas Trabalho/Inteligência.

O item ativo recebe fundo, peso de fonte e um ponto decorativo, mas o botão não recebe `aria-current`, `aria-pressed` nem outra indicação semântica de estado. A indicação visual não é suficiente para leitor de tela.

**O que fazer:** aplicar `aria-current="page"` ao item de navegação ativo e preservar um foco visível. Nomear semanticamente os grupos como regiões de navegação ou ligar os títulos às listas.

### A-05 — Abas têm semântica parcial, mas não o padrão completo de teclado

**Prioridade:** P2 — acessibilidade  
**Onde:** `frontend-server/src/components/ui/Tabs.tsx` e abas customizadas em páginas de estúdio.

O componente define `tablist`, `tab` e `aria-selected`, mas não associa cada aba a um `tabpanel`, não gerencia `tabIndex` e não implementa navegação por setas. Isso deixa a navegação de teclado mais longa e a relação entre aba e painel menos clara para tecnologia assistiva. Algumas páginas implementam abas fora do componente compartilhado, então também precisam ser verificadas.

**O que fazer:** usar um padrão consistente: setas para trocar a aba, `Home`/`End` quando apropriado, foco roving e relações `aria-controls`/`aria-labelledby` com o painel. Validar o foco e o estado selecionado com teclado e leitor de tela.

### A-06 — O indicador “Live” da sidebar não reflete o estado da sessão

**Prioridade:** P2 — feedback de estado  
**Onde:** `frontend-server/src/components/SidebarNav.tsx`, atalho Modo Live.

O botão mostra permanentemente um ponto verde e o texto “Live”, inclusive antes de abrir o Modo Live e sem uma sessão ativa. A tela Live, por outro lado, possui estados de conexão, erro e escuta.

**O que fazer:** trocar o selo fixo por um rótulo neutro (“Abrir”) ou conectá-lo ao estado real da sessão. Diferenciar visualmente conectado, conectando, erro e encerrado, sem depender só de cor.

### A-07 — O Modo Live bloqueia seleção de texto

**Prioridade:** P3 — usabilidade  
**Onde:** `frontend-server/src/components/LiveModePage.tsx`, container de raiz com `select-none`.

A regra cobre a tela toda, inclusive mensagens, transcrições e logs. Isso dificulta selecionar/copiar uma resposta ou um erro para compartilhar e diagnosticar.

**O que fazer:** remover a regra global e aplicá-la somente ao orbe e aos elementos decorativos que não devem ser selecionáveis.

### A-08 — Navegação principal não acompanha URL nem restaura a seção

**Prioridade:** P2 — orientação e retorno ao fluxo  
**Onde:** `frontend-server/src/App.tsx`.

`activeNav` começa sempre em `ai-studio` e a troca de página é estado local. Não encontrei rota ou serialização da seção ativa na URL. Atualizar a página ou abrir um link não restaura a seção; voltar/avançar do navegador também não representa a navegação lateral.

**O que fazer:** criar rotas/deep links para as páginas principais, ou persistir e restaurar a seção ativa com histórico de navegação. Se a decisão for manter SPA sem URL, incluir ao menos restauração explícita da última área e uma forma clara de voltar.

## Percurso por área

| Área/página | O que o código e a cobertura existente contemplam | Observação desta auditoria |
|---|---|---|
| **Modo Live** | Sessão websocket, mute, modos Live/Discrição/Foco, mensagem de texto, logs, voz, câmera, captura de tela, barge-in, saída e navegação para ajustes. Spec existente: `frontend-live-mode.spec.ts`. | Os estados de conexão e erro estão descritos na UI. Achados A-06 e A-07. Os testes não foram executados aqui. |
| **AI Studio** | Sugestões, composer, envio/resposta, anexos de imagem, remoção de anexo, várias abas e contexto lateral. Spec existente: `frontend-server-chat.spec.ts`; restauração de abas está em `App.tsx`. | A persistência de conversas entra em conflito com o switch de privacidade A-01. Preferências de rascunho e rolagem não estão conectadas (A-02). |
| **Trabalho — Visão Geral** | KPIs, várias fontes de API, atualização, exportação JSON e atalho para criar projeto. Spec existente cobre esses caminhos. | O código prevê erros por fonte; falta confirmar no navegador se falha parcial fica compreensível e se o estado de carregamento não desloca os controles. |
| **Trabalho — Projetos** | Busca, filtros, visualização, selecionar projeto, abrir pasta, prévia, exportação ZIP e criação/importação. Specs existentes em `frontend-server-work-pages.spec.ts` e `frontend-server-work.spec.ts`. | Fluxos principais têm cobertura escrita. Faltam execução visual e conferência de estados vazios/erro em viewport menor. |
| **Trabalho — Arquivos** | IDE e Explorador, edição, salvamento, abas de arquivo, preview, console/terminal. Spec existente cobre os fluxos de IDE e explorador. | `FilesStudioPage` troca os painéis por estado local; ao alternar, o painel anterior desmonta. Validar se isso descarta seleção/estado que a pessoa espera preservar. |
| **Trabalho — Tarefas e Execuções** | Filtros, delegação, exclusão, métricas e detalhe de execução; duas subabas. Spec existente cobre ações principais. | O componente compartilhado de abas deixa pontos de teclado descritos em A-05. |
| **Trabalho — Aprovações** | Lista de pedidos e ações de aprovar/recusar em teste existente. | A mudança de estado e a confirmação após decisão precisam de verificação visual real; não foi possível observar feedback ou recuperação de falha. |
| **Trabalho — Fluxos** | Hub, edição, agenda, execução, exclusão e agendador em spec existente. | A auditoria estática não confirmou uso por teclado no canvas/edição visual. Incluir teste de foco, atalhos, alternativa não drag-and-drop e prevenção de perda de alterações. |
| **Inteligência — Agentes** | Busca, filtros/abas, quota e atualização; spec existente. | Ações principais têm cobertura escrita; sem navegador não foi possível verificar densidade da lista, leitura de status e foco após abrir editor. |
| **Inteligência — Skills** | Criação, detalhe, ativação, vínculo, busca/filtro, importação e exclusão em spec existente. | Confirmar no teste visual que operações destrutivas pedem contexto e que o resultado é anunciado como status. |
| **Inteligência — Conhecimento** | Documentos, memória/RAG e Ontologia como subáreas; CRUD, filtros, upload e sidecar têm specs. | Ontologia depende de serviço opcional e pode ficar indisponível. A tela tem estado de erro no código; verificar se explica recuperação e pré-requisitos. |
| **Inteligência — Loja** | Busca, categorias/abas, situação de instalação e conectar/desconectar. Spec existente. | A troca de aba usa padrão compartilhado, sujeito a A-05. Verificar se falha de instalação preserva contexto e apresenta causa acionável. |
| **Estúdios — Escritório** | Estado do escritório e agentes carregados; spec existente verifica a tela. | Sem interação de alto impacto na spec além de carregar a área; validar cada ação e estado vazio manualmente. |
| **Estúdios — Mídias** | Galeria, histórico e configurações avançadas; spec própria. | A spec cobre navegação básica, não geração completa. Validar cancelamento, progresso, tamanho de arquivo e recuperação de job. |
| **Estúdios — Vídeo** | Carregamento e bloqueio de geração sem prompt; spec própria. | É uma validação de entrada inicial, não do ciclo completo de geração, falha e retomada. |
| **Estúdios — Apresentações** | Lista de decks e aba Layout; spec existente. | Gerar/editar/exportar apresentação não está coberto pela interação segura do teste atual. |
| **Estúdios — Voz e Áudio** | Catálogo de engines, modal de voz e painéis; spec existente. | Catálogo e abertura/fechamento têm cobertura. Não confirma captura real, permissões, playback nem falha de dispositivo. |
| **Desenvolvimento — Aplicativos** | Lista, presets, scaffold, estrutura e exportação ZIP. Há smoke geral, mas não uma spec dedicada da criação completa. | Validar criação real, prevenção de duplo envio, progresso, cancelamento e exportação após erro. O app-builder também oferece alvo Android; confirmar que isso é intencional para projetos gerados, apesar do Calmon desktop-only. |
| **Desenvolvimento — Backend Studio** | Bancos e console SQL de inspeção/consulta; spec de estúdios faz consulta de leitura. | É uma superfície sensível: validar visualmente a restrição de escrita e clareza do escopo de cada consulta. |
| **Desenvolvimento — Pacotes** | Brand kits carregados; spec geral confirma a página. | Cobertura de carregamento apenas; testar aplicar, duplicar, exportar e estados de falha se estiverem disponíveis na UI. |
| **Desenvolvimento — Git & Repositórios** | Seleção de projeto, histórico e abas Histórico/Importar/Checkpoints no código. | Não encontrei spec dedicada da página no conjunto consultado. Priorizar importação, erro de autenticação Git, repositório inválido e confirmação de rollback. |
| **Configurações — 25 seções** | Geral, Perfil, Preferências, Atalhos, Assistente & Live, Agentes & API, Hardware, Provedores, Faturamento, Segurança, Permissões, Uso do computador, Canais, Alertas, Integrações, MCP, Armazenamento, Auditoria, Monitoramento, Métricas, Agendador, Mobile, Servidor, Arquitetura e Sobre. Spec existente percorre seções e outras ações. | Menu desktop marca a seção com `aria-current`; seletor mobile tem label. As preferências de Geral e Preferências incluem os controles inertes de A-01 a A-03. Visual e contraste não foram medidos. |

## Cobertura automatizada existente — não executada nesta rodada

Há specs voltadas ao frontend novo para Modo Live, AI Studio, Trabalho, Fluxos/Agendador, Inteligência, estúdios, configurações e smoke geral. A spec `frontend-server-smoke.spec.ts` percorre páginas e verifica exceção JS/overflow horizontal. A spec de configurações percorre as 25 seções e valida APIs/marcadores. Essas specs são uma boa base para regressão funcional.

Não encontrei, no conjunto do frontend novo consultado, uma execução visual automatizada de axe que cubra todas essas páginas. A spec `frontend-responsive.spec.ts` importa o router de `src/` (frontend antigo), então não deve ser tratada como prova de responsividade do `frontend-server/`.

## Próxima rodada recomendada em desktop

1. Executar Playwright do frontend novo com Chromium disponível e preservar trace/screenshot de falhas.
2. Percorrer o roteiro completo em 1440×900 e em 1024×768; repetir navegação e configurações em 390×844.
3. Rodar axe em cada página/subaba, não apenas no shell inicial.
4. Testar teclado sem mouse: sidebar, tabs, dialogs, canvas de Fluxos, composer, modais e estados de streaming.
5. Testar cenários de erro: backend indisponível, timeout, sessão expirada, serviço opcional offline, envio repetido, cancelamento e voltar após falha.
6. Corrigir A-01/A-02 antes de expor preferências de histórico/privacidade como controles efetivos.
