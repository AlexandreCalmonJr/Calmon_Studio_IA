# Auditoria completa do Frontend — Calmon Studio

**Data:** 05/12/2026  
**Base analisada:** `main` em `759c835048c87983b724631de1a7e9fe07a448a0`  
**Branch de trabalho:** `feat/frontend-comprehensive-ux-2026-12-05`  
**Escopo:** React/TypeScript, roteamento, shell, design system, CSS, navegação, módulos, contratos frontend/API e testes E2E.

> Esta auditoria separa evidência estática, resultados de testes documentados anteriormente e verificações novas. Não declara uma página como aprovada apenas porque o componente existe.

## 1. Inventário confirmado

| Área | Quantidade / estado |
|---|---:|
| Rotas canônicas no SPA | **35** |
| Componentes TSX em `src/features` | **127** |
| Domínios de features | **31** |
| Folhas de estilo em `src/styles` | **7** |
| CSS principal de features | **84 KB** |
| Shell/roteamento central | `src/App.tsx` — aproximadamente 56 KB |
| Teste responsivo em todos os módulos | **140/140 verificações aprovadas** no run 47522967111 (35 rotas × 4 resoluções desktop) |

Os 127 arquivos TSX incluem telas, painéis, drawers, modais e componentes auxiliares; não representam 127 páginas independentes.

### Mapa das 35 páginas

| Grupo | Páginas |
|---|---|
| Principal e comunicação | Assistente, Visão Geral, Chat, Escritório de Agentes, Mobile Companion |
| Produtividade e desenvolvimento | Tarefas, Workflows, Workspace, IDE & Código |
| Inteligência | Agentes, Modelos, Conhecimento, Skills, Arquitetura, Diagnóstico de Hardware, Loja |
| Governança e sistema | Aprovações, Segurança, Uso & Custos, Logs, Controle Remoto, Relatório Executivo, Ajuda, Configurações |
| Estúdios e criação | Backend Studio, QA, Design Studio, Estúdio Criativo, App Builder, Importar GitHub, Estúdio de Pacotes, Hub de Estúdios |
| Ecossistema | Companion, App Android, Brain Server |

## 2. Pontos positivos já existentes

- O roteamento SPA cobre as 35 rotas canônicas e tem teste de ida e volta entre rota e identificador.
- As páginas são carregadas sob demanda com `React.lazy` e `Suspense`.
- Há um `ModuleErrorBoundary` para evitar que uma exceção derrube toda a aplicação.
- Existe uma base compartilhada de tokens de cor, tipografia, espaçamento, raios, estados e temas.
- Há primitivas reutilizáveis de botão, cartão, input, tabs, drawer, skeleton e controles.
- A identidade laranja está representada nos tokens e no shell, sem necessidade de reconstruir a marca.
- Existem testes E2E para rotas, abas e fluxos de módulos.

A auditoria de integração documentada em 05/12/2026 registrou, após as fases 1 e 2, **35 páginas, 134 abas, 138 ações, 0 respostas 4xx/5xx na varredura e 11/11 testes transversais aprovados**. Esse é o último baseline documentado que encontrei; não é resultado de uma nova execução feita nesta branch.

### Baseline de execução responsiva (05/12/2026)

O workflow `Frontend Responsive Quality` executou com sucesso na branch de trabalho, commit `57b71a198deb73e8d4cc297852f71d26f7b1a46b`, run [47522967111](https://github.com/AlexandreCalmonJr/Calmon_Studio_IA/actions/runs/47522967111).

| Verificação | Resultado |
|---|---:|
| Rotas percorridas | 35 |
| Larguras | 1024, 1280, 1440 e 1920 px |
| Verificações | **140** |
| Overflow horizontal | **0** |
| Páginas vazias | **0** |
| Exceções JavaScript | **0** |
| Lint / TypeScript / ESLint a11y | **Aprovado** |
| Testes do roteador | **Aprovado** |
| Build de produção | **Aprovado** |
| Playwright responsivo | **1 teste aprovado** |

A matriz anterior incluía tamanhos mobile e tablet. O escopo foi alterado para desktop por decisão do usuário; os resultados anteriores servem apenas como referência histórica e serão substituídos por uma nova matriz desktop.

## 2.1 Correções e verificações acrescentadas no escopo desktop

| Item | Alteração |
|---|---|
| Título do navegador | Removido o efeito concorrente que sobrescrevia o título do módulo com `<nome do assistente> AI Hub`; o título passa a ser atualizado pelo módulo ativo e pela marca Calmon Studio |
| Controle Remoto | Incluído no catálogo do Launchpad, sob a permissão administrativa, e recebeu título de página explícito |
| Hub de Estúdios | Substituído o cabeçalho montado manualmente pelo `PageHeader` compartilhado; busca, contagem, favoritos e filtros permanecem preservados |
| Notificações | Toasts comuns anunciam estado e mensagens; erros usam anúncio assertivo |
| Estados vazios | Receberam semântica de status e anúncio educado para leitores de ecrã |
| Sidebar desktop | Teste específico de recolher/expandir e medição de largura antes/depois |
| Páginas desktop | Captura individual de cada rota em 1440 px para revisão visual posterior |
| Acessibilidade | Axe/WCAG 2.1 A/AA em todas as 35 rotas; o gate bloqueia violações críticas e graves e guarda relatório por rota |

A nova matriz automatizada cobre as 35 rotas em **1024×768, 1280×800, 1440×900 e 1920×1080** (140 verificações de rota/resolução). A aprovação desta matriz e da nova auditoria WCAG depende do workflow atual; não são contabilizadas como aprovadas antes da conclusão dos jobs.

## 2.2 Inventário visual dos módulos de rota

Varredura estática dos 35 componentes de rota no branch de trabalho:

| Padrão | Resultado | Leitura |
|---|---:|---|
| Componentes com `PageHeader` | **31/35** | Bom nível de reaproveitamento do cabeçalho |
| Telas com cabeçalho próprio de tela cheia | **3/35** | Assistente, Chat e Workflows; manter composição própria |
| Painel com hero/status especializado | **1/35** | Brain Server; preservar informação operacional e alinhar depois com tokens |
| Componentes com `jarvis-page-shell` | **20/35** | Os restantes usam wrappers próprios, modos fullscreen ou layout interno |
| Referências à família antiga `.btn` nos arquivos de rota | **~340** | Principal dívida para unificar estados, alturas e espaçamento |
| Uso direto dos novos componentes `Button`/`IconButton` | **4 referências**, concentradas na Visão Geral | Migração do Design System ainda não foi propagada |

Os componentes sem `jarvis-page-shell` incluem superfícies de tela cheia (Assistente, Chat, Workflows), páginas com composição interna (Learning, Settings, Skills e Store) e páginas a revisar quanto à largura/alinhamento (Architecture, Models, Pack Studio, Creative Studio, App Builder, GitHub Import e Studios Hub). O Hub de Estúdios recebeu o `PageHeader` compartilhado nesta branch; seu contêiner ainda é próprio, com largura de conteúdo menor.

### Ordem sugerida para migrar botões e superfícies

1. **Núcleo diário:** Tarefas, Agentes, Workspace, Aprovações, Modelos e Uso.
2. **Engenharia e inteligência:** IDE, Arquitetura, Conhecimento, Skills, Workflows e Brain Server.
3. **Estúdios e ecossistema:** Backend, QA, Design, Criativo, App Builder, GitHub, Android e Companion.
4. **Governança e utilitários:** Segurança, Logs, Relatório Executivo, Controle Remoto, Loja, Configurações e Learning.

Cada módulo deve migrar para `Button`, `IconButton`, `Input`, `Tabs`, `Card`, `EmptyState` e `ErrorBanner` quando compatível, com teste específico antes de remover classes antigas. Não fazer substituição em massa de `.btn` ou `.glass-panel`.

## 3. Achados prioritários

### P1 — Responsividade sem cobertura automatizada suficiente

Os testes de navegação existentes exercitam a aplicação principalmente em desktop: 1366×860 e 1440×900. Não encontrei uma matriz automatizada equivalente para mobile, tablet, laptop e desktop.

**Ação iniciada:** foi criado `tests/e2e/frontend-responsive.spec.ts`, cobrindo cada uma das 35 rotas em quatro larguras (390, 768, 1024 e 1440 px), verificando conteúdo vazio, exceções e overflow horizontal. São **140 verificações de rota/tamanho**. A aprovação depende de executar o Playwright.

### P1 — E2E não é gate do pipeline desktop

O workflow `.github/workflows/build-desktop.yml` executa typecheck, testes Node, build e empacotamento, mas não executa `npm run test:e2e`. Assim, uma regressão visual ou de navegação pode passar pelo pipeline de release se os testes unitários continuarem verdes.

**Ação recomendada:** incluir um job de Chromium para os smoke tests E2E no pull request e exigir que ele passe antes de publicar uma release.

### P1 — Controles com aparência de segurança sem correspondência funcional completa

A auditoria de integração documenta que o catálogo de conectores ainda mantém parte do estado no `localStorage`; o token introduzido na UI não é enviado ao backend, apesar de a interface comunicar credenciais criptografadas. Isso precisa ser corrigido na tela e no contrato, ou a mensagem deve ser alterada até a persistência segura estar ligada.

Outros pontos documentados que precisam ser triados:
- `HybridGatewayConfig` existe, mas não está apresentado na superfície esperada de Modelos.
- Estado/controle do Cyber Shield precisa de superfície clara e persistente na Central de Segurança.
- O endpoint de erros do cliente não recebe eventos dos error boundaries.
- O Controle Remoto recebe dados móveis, mas a tela não apresenta todos os dados de bateria/notificações recebidos.

### P1 — Isolamento multiutilizador é uma dependência do frontend

O backend continua a expor coleções globais em alguns domínios. Foram confirmados padrões globais em Workspace, Knowledge e Integrations; há também estado compartilhado em Workflows/Office. A UI pode parecer personalizada por conta, mas isso não substitui autorização e filtro por proprietário no servidor.

**Impacto:** dados, arquivos, conectores ou fluxos de uma conta local podem aparecer para outra conta da mesma instalação. Antes de promover o modo multiutilizador, os módulos afetados precisam de `owner_user_id` no backend e testes com duas contas. O frontend deve limpar/recarregar os dados ao alternar de conta.

### P2 — Camadas de estilo paralelas

Há uma coexistência de classes legadas (`.btn`, `.glass-panel`, `.jarvis-*`) e primitivas novas (`.ds-btn`, `.ds-card`, `.ds-control`). Isso permite que páginas novas e antigas apresentem diferenças de altura, densidade, estados de foco e aparência.

**Ação:** adotar os componentes do design system como padrão e migrar módulo por módulo; não aplicar uma substituição global cega.

### P2 — Folha de estilos de features concentrada

`src/styles/features.css` concentra aproximadamente 84 KB de regras específicas. Isso dificulta localizar o estilo dono de cada página e aumenta o risco de regressões por cascata.

**Ação:** decompor em folhas por domínio (overview, chat, agents, workspace, models, security, studios etc.), manter tokens globais num único lugar e remover regras duplicadas somente após comparação visual e regressão.

### P2 — Shell e composição de páginas concentrados

`src/App.tsx` concentra o registro lazy, labels, permissões e a seleção condicional de dezenas de módulos. O arquivo não precisa ser reescrito de uma vez, mas o mapa de módulos, os metadados de navegação e os gates de permissão devem ser extraídos para estruturas tipadas e testáveis.

### P2 — Endpoints sem superfície de UI

A auditoria frontend/backend encontrou 82 rotas backend sem chamada da UI após triagem, incluindo rotas internas e de infraestrutura, e 13 funções exportadas de API sem consumidor. Isso **não** significa que todas estejam quebradas: muitas são APIs internas, webhooks ou operações deliberadamente sem tela.

**Ação:** classificar cada uma em três grupos: (1) deve ter tela/ação; (2) API interna, deve permanecer sem UI e ser documentada; (3) legado, deve ser removido após confirmação de consumidores externos. Não criar botões só para consumir endpoints.

## 4. Escopo atualizado: desktop primeiro

Nesta etapa, a matriz de responsividade e os critérios de aceite ficam limitados a desktop: 1024×768, 1280×800, 1440×900 e 1920×1080. A navegação mobile e a gaveta em smartphone ficam fora do escopo atual. A correção mobile que chegou a ser experimentada nesta branch foi removida, para não misturar trabalho ainda não priorizado.

## 5. Regras de design e UX para a revisão

1. Preservar laranja, tipografia, temas existentes e linguagem visual do Calmon Studio.
2. Não impor estética futurista, neon, vidro pesado ou animações gratuitas.
3. Padronizar cabeçalhos, breadcrumb, descrição, ações primárias/secundárias e largura de conteúdo.
4. Padronizar estados de carregamento, vazio, erro, offline, sem permissão e sucesso.
5. Cada ação visível deve ter resultado real, feedback, estado disabled/loading e tratamento de erro.
6. Nenhuma lista, aba ou botão deve parecer conectado quando não possui operação real.
7. Layout deve ser utilizável em 390, 768, 1024 e 1440 px, sem overflow horizontal da página.
8. Respeitar teclado, foco visível, labels, contraste e `prefers-reduced-motion`.
9. Não migrar ou remover APIs/funcionalidades sem identificar consumidores e atualizar testes.

## 6. Sequência de execução por fase

| Fase | Entrega | Critério de aceite |
|---|---|---|
| 0 — Baseline | Inventário de rotas, componentes, chamadas e estados | Lista de 35 rotas e relatório E2E reproduzível |
| 1 — Shell | Sidebar, TopBar, Launchpad, Dock, navegação, header e layout base | Mesma hierarquia visual e navegação em desktop/tablet/mobile |
| 2 — Primitivas | Button, Input, Card, Tabs, Drawer, EmptyState, ErrorBanner, Skeleton | Sem duplicação visual e estados acessíveis |
| 3 — Módulos centrais | Overview, Assistente, Chat, Tarefas, Workflows, Workspace | Fluxos primários E2E completos |
| 4 — Inteligência | Agents, Models, Knowledge, Skills, Store, Architecture, Advisor | Cada controle conectado à API e com feedback |
| 5 — Governança/sistema | Approvals, Security, Usage, Logs, Settings, Remote, Learning | Gates e permissões coerentes com backend |
| 6 — Estúdios/ecossistema | Backend, QA, Design, Creative, App Builder, GitHub, Android, Brain, Companion | Abas, ações, exportações e erros testados |
| 7 — Fechamento | Responsividade, acessibilidade, contratos mortos, build e regressão | 0 páginas vazias, 0 exceções, 0 overflow horizontal, 0 5xx inesperado e contratos documentados |

## 7. Critério de conclusão global

O frontend só deve ser considerado concluído quando:
- as 35 rotas e todas as abas visíveis forem percorridas;
- os fluxos principais de cada módulo tiverem teste de sucesso e falha;
- as quatro resoluções desktop testadas não apresentarem overflow de página;
- botões, links, filtros, menus e formulários tiverem ação comprovada;
- telas vazias, loading, offline, erro e falta de permissão estiverem padronizados;
- os contratos sem consumidor estiverem classificados, sem falsos botões;
- typecheck, lint, build, unitários e E2E estiverem verdes;
- o relatório final apontar explicitamente qualquer item ainda bloqueado.

## 8. Limitações desta etapa

A árvore e os arquivos do repositório foram inspecionados via GitHub. O ambiente desta execução não conseguiu clonar o repositório porque não resolveu `github.com`; portanto, não foi possível executar localmente npm, Vite ou Playwright nesta etapa. O teste responsivo foi adicionado à branch, mas seu status permanece **pendente** até execução em ambiente com dependências e browser instalados.

Nenhuma alteração foi feita diretamente na `main`.
