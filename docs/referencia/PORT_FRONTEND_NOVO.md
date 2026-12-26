# Port do frontend antigo para o novo (`frontend-server/`)

## Estado operacional

`frontend-server/` é o frontend principal do produto. Os comandos de dev e build
e o shell Tauri usam esta árvore. O inventário abaixo continua sendo o mapa de
paridade e as áreas marcadas como parciais seguem como pendências funcionais.
`src/` ainda contém módulos compartilhados usados pelo backend, contratos e
testes; sua remoção completa depende de extrair esses módulos para uma camada
independente. A UI antiga não é mais a superfície empacotada.

Status do inventário comparando `src/router.ts` + `src/features/` com as páginas do `frontend-server/`.
Decisão de escopo registrada em 17/12/2026.

## Portado

| Antigo | Novo |
|---|---|
| Chat | AI Studio (`ChatWorkspace`) |
| Overview | Visão Geral |
| Workspace | Projetos |
| Tasks | Tarefas |
| Workflows | Fluxos |
| Agents | Agentes (+ Agentes & API) |
| Knowledge | Conhecimento |
| Store | Loja Unificada |
| Creative Studio | Estúdio de Mídias |
| Pack Studio | Estúdio de Pacotes |
| Settings | Configurações (18 seções) |
| About | Configurações › Sobre & Atualizações |
| Server Logs | Configurações › Auditoria & Logs |
| Approvals | Aprovações (nav Governança) |
| Skills | Skills (nav Inteligência) |
| Execution History | Execuções (nav Trabalho) |
| Storage | unificado em Configurações › Armazenamento & Backups |
| Office | Escritório (nav Inteligência; estações por departamento + Mesa Redonda; canvas isométrico não portado) |
| Files | Arquivos (nav Trabalho; Estúdio de Código: explorador + abas + editor com highlighting + preview por URL/console instrumentado + terminal do sandbox + status bar) |

## Parcial

- **Mobile / Companion**: pareamento e instruções do Android em Configurações › Celular & Mobile; shell do companion descartado.
- **Models / Hardware Advisor**: Configurações › Hardware & Modelos + Chaves & Provedores.
- **Security**: Configurações › Segurança (Cyber Shield, Sentinela/cofre, segurança local).
- **Brain Server / Services / Monitoring**: consolidados em Configurações › Servidor & Cérebro (somente leitura: saúde, recursos, sidecar, métricas de runtime, infraestrutura banco/fila/storage/sandbox, worker Python e MCP). Escritas do painel antigo (agendador, canais, execução no sandbox) ficaram fora por serem outro assunto.
- **Architecture**: Configurações › Arquitetura (análise estrutural sob clique).
- **Usage**: telemetria básica em Planos & Faturamento.
- **Learning**: Ajuda & Guias.

## Fila restante

Todos os itens decididos foram portados ou descartados. O port está encerrado; novas entradas só com nova decisão de escopo.

## Descartado (não portar)

Decisão do Alexandre em 17/12/2026:

- Coding / IDE & Terminal (a superfície de IDE vive em Arquivos; o terminal de agente do Code Studio não foi portado)
- Studios de dev (Backend Studio, Quality Studio, Design Studio)
- App Builder
- Ops Center
- Remote (controle remoto)
- Mobile companion shell
- Studios Hub
- Executive Report
- Usage Analytics
- Git & GitHub Import

> Ao mexer em `INTEGRATIONS_CATALOG`, menus ou rotas, refletir estes descartes em vez de manter entradas apontando para páginas que não serão portadas.
