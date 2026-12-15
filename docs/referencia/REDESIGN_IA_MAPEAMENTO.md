# Redesign de IA — mapeamento dos 23 módulos-alvo (Fase 1)

Escopo: 36 entradas em `TAB_PATHS` (`src/router.ts:8-45`) e 32 diretórios em `src/features/`.
Status: **existe** (página própria), **parcial** (só fragmentos/embutida), **criar** (sem página), **renomear/agrupar**.
Nada aqui altera rotas: é auditoria de leitura.

## 1. Módulos-alvo → base atual

| # | Módulo-alvo | Rota/tab atual | Componente (arquivo) | Status |
|---|---|---|---|---|
| 1 | Overview | `/overview` · overview | `features/overview/Overview.tsx` (`App.tsx:1044`) | existe |
| 2 | AI Studio | `/chat` · chat + `/assistente` · assistant | `ChatMaster.tsx` e `AssistantHudView.tsx` (`App.tsx:937,1199`) | parcial — duas superfícies concorrentes, decidir qual é o AI Studio |
| 3 | Projects | `/workspace` · workspace | `ProjectWorkspaceView.tsx` (`App.tsx:1112`) | existe — renomear "Projetos & Biblioteca" |
| 4 | Files | sem rota | `workspace/FileViewerModal.tsx`, `notebooks/NotebookWorkspaceView.tsx` (dentro de `/knowledge`), endpoints `server/routes/workspaceRouter.ts:191-228` | criar |
| 5 | Agents | `/agents` | `agents/AgentCenterView.tsx` (`App.tsx:1127`) | existe |
| 6 | Models | `/models` | `SettingsView(providers)` → `settings/sections/ModelsAndBehaviorSection.tsx:240` → `models/ModelManagerView.tsx` (`App.tsx:1139`) | parcial — é a mesma tela de Settings > Provedores |
| 7 | Workflows | `/workflows` | `workflows/WorkflowCanvasView.tsx` (`App.tsx:1057`) | existe |
| 8 | Knowledge & RAG | `/knowledge` | `knowledge/KnowledgeVault.tsx` com abas Documentos/RAG, Cérebro, Notebooks, Assistentes (`KnowledgeVaultView.tsx:300-380`) | existe — renomear |
| 9 | Code Studio | `/coding` | `coding/CodingAgentView.tsx` (`App.tsx:1056`) | existe — renomear "IDE & Código" |
| 10 | Terminal | sem rota | superfície `terminal` em `CodingAgentView.tsx:146,586-593`; `logs/TerminalLogConsole.tsx` | criar (extrair sub-rota) |
| 11 | Git & Repositories | sem rota | `github/GitHubImporterView.tsx` (`/github-import`), `GET /workspace/projects/:id/git-history` (`workspaceRouter.ts:296`), `IdeWorkspacePanel.tsx:370` | criar/agrupar |
| 12 | Execution History | sem rota | checkpoints `IdeWorkspacePanel.tsx:488-520`, histórico `CodingAgentView`, `ops/OpsLiveSessionsPanel.tsx`, `logs/InferenceHistoryTable.tsx` | criar |
| 13 | Monitoring | sem rota | saúde em Overview (`/system/health`, `/system/metrics`, `/system/resources`), `usage/UsageAnalyticsView.tsx`, `logs/ModelMetricsCards.tsx`, `ops/OpsOverviewPanel.tsx` | criar (agregador) |
| 14 | Services | `/brain-server` | `brain/BrainServerHubView.tsx` (abas multi_brain/infra/mcp/python em `:83-92`) + Settings > Servidor (`App.tsx:1186`) | parcial — renomear de "Cérebros & Servidor" |
| 15 | Logs | `/logs` | `logs/ServerLogsView.tsx` (`App.tsx:1157`) | existe — remover duplicata em Settings |
| 16 | Approvals | `/approvals` | `approvals/ApprovalCenter.tsx` (`App.tsx:1104`) | existe |
| 17 | General | `/settings` → general | `settings/sections/GeneralAndAccountSection.tsx` (`SettingsView.tsx:135`) | existe |
| 18 | AI Providers | `/settings` → providers (e `/models`) | `ModelsAndBehaviorSection.tsx` (`SettingsView.tsx:155`) | existe — unificar com `/models` |
| 19 | Integrations | `/settings` → integrations | `settings/sections/IntegrationsSection.tsx` (`SettingsView.tsx:139`) | existe |
| 20 | Security & Privacy | `/settings` → security + local_security (e `/security`) | `SecurityCenterView.tsx`, `LocalSecuritySection.tsx` (`SettingsView.tsx:149,167`) | existe — consolidar |
| 21 | Storage & Backup | `/settings` → server (backup) | `ServerAndSystemSection.tsx:113-128,467-473`; `POST /system/backup` (`systemRouter.ts:354`) | parcial — criar subpágina |
| 22 | Appearance | `/settings` → appearance | `settings/sections/AppearanceSection.tsx` (`SettingsView.tsx:136`) | existe |
| 23 | About | `/settings` → updates | `ServerAndSystemSection.tsx:163-199` (versão v3.0.1) | parcial — criar página Sobre |

**Contagem: 14 com página própria, 9 parciais/sem página, 0 totalmente ausentes.**

## 2. Features/páginas fora dos 23 → onde vivem

| Feature/rota | Evidência | Destino proposto |
|---|---|---|
| `assistant` + `chat` | `App.tsx:937,1199` | AI Studio (modos HUD/Chat) |
| `office` | `AgentOfficeView.tsx` | Agents > Escritório |
| `skills` | `SkillsManagerView.tsx` | Agents > Habilidades (catálogo também aparece em Knowledge) |
| `architecture` | `ArchitectureAgentView.tsx` | Agents > Arquitetura |
| `creative_studio` | `CreativeMediaStudioView.tsx` | AI Studio > Criativo |
| `app_builder` | `AppBuilderView.tsx` | Development > Code Studio |
| `github_import` | `GitHubImporterView.tsx` | Development > Git & Repositories |
| `backend_studio`, `quality`, `design` | `features/studios/*` | Development > Studios |
| `advisor` + dir `hardware` | `HardwareAdvisorView.tsx` | Settings > AI Providers > Hardware |
| `companion`, `remote`, `android_app`, `mobile_companion` | `CompanionHubView.tsx`, `RemoteControlView.tsx`, `AndroidMobileHubView.tsx`, `MobileCompanionShell.tsx` | Settings > Integrations/Dispositivos; `mobile_companion` mantém rota oculta (shell próprio, `App.tsx:1448-1467`) |
| `brain_server` | `BrainServerHubView.tsx` | System > Services |
| `server_logs` | `ServerLogsView.tsx` | System > Logs |
| `usage`, `executive_report` | `UsageAnalyticsView.tsx`, `ExecutiveReportView.tsx` | System > Monitoring |
| `security` | `SecurityCenterView.tsx` | Settings > Security & Privacy |
| `store`, `pack_studio` | `PackStoreView.tsx`, `PackStudioAdminView.tsx` | Settings > Loja/Extensões (ou rota oculta) |
| `studios_hub` | `StudiosHubView.tsx` | dissolver: duplica a navegação |
| `ops` | `OpsCenterView.tsx` | System > Monitoring/Services (admin) |
| `learning` | `LearningCenterView.tsx` | Settings > About/Ajuda |
| dir `notebooks` (sem rota) | usado em `KnowledgeVaultView.tsx:376` | Files |
| `auth` | `AuthGate.tsx` | infraestrutura (não é página) |

## 3. Duplicatas e desconectados

1. **`/models` = `/settings` > Provedores**: a mesma `SettingsView` com `initialSubTab="providers"` (`App.tsx:1139-1148` vs `1166-1174`). Os módulos-alvo "Models" e "AI Providers" não têm base independente hoje.
2. **Views embutidas em Settings**: `security` → `SecurityCenterView`, `server_logs` → `ServerLogsView`, `usage` → `UsageAnalyticsView`, `architecture` → `ArchitectureAgentView` (`SettingsView.tsx:69,346-393`), além de `security`/`logs` como rotas próprias (`App.tsx:1150-1157`).
3. **Rotas que apenas redirecionam para sub-telas de Settings**: `models`→providers, `companion`→voice, `android_app`→mobile, `brain_server`→server, `usage`→server_logs (`SettingsView.tsx:79-86`).
4. **Duas UIs de hardware**: `HardwareAdvisorView` (`/advisor`) vs `HardwareAdvisorPanel` dentro de `ModelManagerView` (`models/ModelManagerView.tsx:296,340`).
5. **Duas IAs centrais**: `ChatMaster` (`/chat`) vs `AssistantHudView` (`/assistente`), mais o orbe (`PrimaryRail.tsx:360`).
6. **Cinco fontes de navegação paralelas**: grupos da `PrimaryRail` (`PrimaryRail.tsx:240-277`), catálogo do Launchpad (`navigationShell.ts:78-493`), Hub de Estúdios (`StudiosHubView.tsx:27-52`), favoritos do Dock (`navigationShell.ts:497-502`) e Command Palette (`CommandPalette.tsx:225-384`). Elas divergem: `models`, `skills`, `advisor`, `remote` são `launchpadOnly`; `security`, `usage`, `logs`, `architecture`, `companion`, `android_app`, `brain_server`, `ops` não aparecem na sidebar expandida.
7. **Identidade em dois lugares**: `UserProfileModal` (`App.tsx:74-76,1356-1376`) vs Settings > Perfil (`GeneralAndAccountSection.tsx:224`).
8. **Modal/ConfirmDialog re-exportados** por `components/ui/index.ts:82-84` (duplicação transitória com `shared/common`).
9. **GuidedTour não foi removido**: o arquivo existe (`src/shared/common/GuidedTour.tsx`) e segue montado (`App.tsx:60-62,1331-1340`) — o brief pressupõe o contrário.
10. **Ambiguidade de "mobile"**: `/mobile-companion` (shell) vs `/android-app` (alias `mobile` em `router.ts:115`) vs Settings > Celular (`MobileSection.tsx`).
11. **Modais candidatos a página**: `UserProfileModal` (já tem página), `workspace/WebhooksModal.tsx` (→ Settings > Integrações; endpoints `/system/webhooks` em `systemRouter.ts:389-408`), `workspace/ProjectMemoryModal.tsx` (→ detalhe do projeto), `chat/PromptLibraryModal.tsx` (→ AI Studio > Prompts). Drawers (`CitationInspectorDrawer`, `ChatSessionSettingsDrawer`) podem continuar drawers.

## 4. IA proposta (sidebar)

```text
WORKSPACE
- Overview            /overview              LayoutDashboard   existe
- AI Studio           /ai-studio             Sparkles          criar (absorve chat + assistant)
- Projects            /projects              FolderKanban      renomear (/workspace → alias)
- Files               /files                 FolderOpen        criar
ARTIFICIAL INTELLIGENCE
- Agents              /agents                Bot               existe
- Models              /models                Cpu               existe (separar de AI Providers)
- Workflows           /workflows             Workflow          existe
- Knowledge & RAG     /knowledge             BookOpen          renomear
DEVELOPMENT
- Code Studio         /coding                Code2             renomear
- Terminal            /coding/terminal       Terminal          criar (sub-rota)
- Git & Repositories  /git                   GitBranch         criar
- Execution History   /executions            History           criar
SYSTEM
- Monitoring          /monitoring            Activity          criar
- Services            /services              Server            renomear (/brain-server → alias)
- Logs                /logs                  ScrollText        existe
- Approvals           /approvals             CheckSquare       existe
SETTINGS
- General             /settings              Settings          existe
- AI Providers        /settings/providers    Cpu               existe (recebe /models)
- Integrations        /settings/integrations Plug              existe
- Security & Privacy  /settings/security     ShieldCheck       existe (consolida /security)
- Storage & Backup    /settings/storage      HardDrive         criar
- Appearance          /settings/appearance   Palette           existe
- About               /settings/about        Info              criar
```

Decisão pendente de produto: o que "AI Studio" e "Files" significam (ver linhas 2 e 4 da tabela 1). Sem isso, ambas ficam como consolidação de telas existentes, não como telas novas.

## 5. Pendências de contrato antes de renomear rotas

1. **IDs de módulo/pacote**: `GET /packs` devolve `unlocked_tabs` a partir de `CORE_ALWAYS_VISIBLE_TABS` + `pack.tabs` (`server/routes/packsRouter.ts:295-296`; `src/services/store/modulePackEngine.ts:90-104,122-142,160-511`). Renomear tab quebra pacotes oficiais, pacotes custom persistidos (`server/brain/repos/packsRepo.ts:142`) e `isTabUnlockedByPacks`.
2. **Preferências de Estúdios**: `GET/POST /studios/preferences*` gravam `module_id` (`server/routes/studioExtensionsRouter.ts:662-681`; `server/brain/repos/studioExtensionsRepo.ts:1118-1186`). Precisa de migração ou alias.
3. **Catálogo espelhado no servidor**: `STUDIO_MODULES`/`VALID_STUDIO_MODULE_IDS` (`server/control-plane/studioModules.ts:13-48`) validam `nav.open` (`server/control-plane/capabilities/navigation.ts:81-111`). Tem de mudar junto e passar nos testes.
4. **Roteador do Maestro**: aliases de linguagem natural → `module_id` (`server/control-plane/commandRegistry.ts:102,654`; `server/control-plane/assistantBridge.ts:177,303`) e intents dourados (`goldenIntents.test.ts:20-22`).
5. **Permissões por tab**: mapa em `App.tsx:354-383` (`chat:read`, `system:read`, `approvals:read`…), alimentado por `/auth/me`. Cada rota nova precisa de permissão definida.
6. **Compatibilidade de URL**: `TAB_PATHS` + `PATH_TABS` + formato legado `?tab=` (`router.ts:8-45,47-135,143-155`); manter aliases e redirecionar com `replaceState` para não quebrar bookmarks/PWA.
7. **Estado local por tab**: `calmon_dock_favorites_v1`, `calmon_sidebar_pinned_v1`, grupos expandidos (`navigationShell.ts:507-510`; `PrimaryRail.tsx:154`) e chaves de sessão do Coding (`calmon_coding_*`).
8. **Contratos de Monitoring/Storage**: `/system/health`, `/system/metrics`, `/system/resources`, `/system/server-logs`, `/system/backup` (`server/routes/systemRouter.ts:64,92,147,329,354`).
9. **Git & Execution History**: `/workspace/projects/:id/git-history` e `/ide/checkpoints/:id/restore` (`server/routes/workspaceRouter.ts:296,613`), além do stream de histórico do Coding.
10. **Approvals**: `GET /approvals` e `POST /approvals/:id/decide` (`systemRouter.ts:462-484`) e badge de pendentes (`App.tsx:668`).
11. **Response shapes consumidos**: `installed_pack_ids`/`custom_packs` (`App.tsx:466-500`) e `POST /packs/:id/install` (`server/routes/packsRouter.ts:387`).

Fora de escopo desta fase: mudanças de código, migrações e commits.
