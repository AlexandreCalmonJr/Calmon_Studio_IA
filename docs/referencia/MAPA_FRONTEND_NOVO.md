# Mapa — frontend antigo (`src/`) × frontend novo (`frontend-server/`)

Revisão de 18/12/2026 contra a árvore atual do `frontend-server`
(32 entradas de navegação + 18 seções de Configurações).

Legenda: **✓ completa** (a antiga pode ser aposentada após integração) ·
**◐ parcial** (cobre parte, faltam itens) · **✗ sem substituta** · **↪ dissolver**.

| # | Antigo | No novo | Status |
|---|---|---|---|
| 1 | `chat` (AI Studio) | AI Studio (`ChatWorkspace`) | ✓ |
| 2 | `overview` | Visão Geral | ✓ |
| 3 | `workspace` | Projetos | ✓ |
| 4 | `tasks` | Tarefas | ✓ |
| 5 | `coding` (+terminal) | Arquivos (IDE: abas, editor, preview, terminal sandbox) | ✓ |
| 6 | `agents` | Agentes + Editar Agente | ✓ |
| 7 | `skills` | Skills | ✓ |
| 8 | `knowledge` | Conhecimento + Memória & RAG | ✓ |
| 9 | `models` | Configurações › Hardware & Modelos | ✓ |
| 10 | `advisor` | Configurações › Hardware & Modelos | ✓ |
| 11 | `approvals` | Aprovações (governança) | ✓ |
| 12 | `security` | Configurações › Segurança | ✓ |
| 13 | `server_logs` | Configurações › Auditoria & Logs / Servidor & Cérebro | ✓ |
| 14 | `executions` | Execuções + Auditoria & Logs | ✓ |
| 15 | `workflows` | Fluxos + Agendador & Automações | ✓ |
| 16 | `usage` | Relatórios & Métricas | ✓ |
| 17 | `store` | Loja Unificada | ✓ |
| 18 | `pack_studio` | Estúdio de Pacotes | ✓ |
| 19 | `creative_studio` | Estúdio de Mídias + Vídeo + Apresentações | ✓ |
| 20 | `office` | Escritório | ✓ |
| 21 | `files` | Arquivos (IDE) + Gestor de Ficheiros | ✓ |
| 22 | `settings` | Configurações | ✓ |
| 23 | `brain_server` | Integrações & MCP + Configurações › Servidor & Cérebro | ✓ |
| 24 | `storage` | Configurações › Armazenamento & Backups | ✓ |
| 25 | `about` | Configurações › Sobre & Atualizações | ✓ |
| 26 | `assistant` (HUD) | Modo Live + AI Studio | ◐ falta voz real e atalhos do HUD |
| 27 | `mobile_companion` | Configurações › Celular & Mobile | ◐ shell próprio do celular segue no antigo |
| 28 | `companion` | Modo Live + Assistente & Live + Integrações | ◐ |
| 29 | `remote` | Configurações › Celular & Mobile | ◐ |
| 30 | `android_app` | Configurações › Celular & Mobile | ◐ |
| 31 | `learning` | Ajuda & Guias | ◐ conteúdo real |
| 32 | `executive_report` | Relatórios & Métricas | ◐ ROI executivo |
| 33 | `architecture` | Configurações › Arquitetura (+ card na Home) | ◐ |
| 34 | `ops` | Agendador + Permissões & Privacidade + Notificações | ◐ control plane/conectores |
| 35 | `monitoring` | Relatórios & Métricas + Servidor & Cérebro | ◐ falta o agregador de saúde |
| 36 | `services` | Configurações › Servidor & Cérebro | ◐ |
| 37 | `backend_studio` | Backend Studio (novo) | ✓ |
| 38 | `quality` | Estúdio de Pacotes (decisão) | ↪ |
| 39 | `design` | Estúdio de Pacotes (decisão) | ↪ |
| 40 | `app_builder` | — | ✗ |
| 41 | `github_import` | Git & Repositórios (aba importar) | ✓ |
| 42 | `git` | Git & Repositórios (novo) | ✓ |
| 43 | `studios_hub` | navegação cobre | ↪ |

## Placar
- **28 ✓** · **11 ◐** · **1 ✗** · **3 ↪**

## Próximas prioridades
1. **Assistente/HUD**: fechar o Modo Live com voz real para aposentar a antiga.
2. **Monitoring**: agregador de saúde (hoje espalhado em Relatórios + Servidor & Cérebro).
3. **app_builder**: último módulo sem substituta.
