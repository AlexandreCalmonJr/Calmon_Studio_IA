# Frontend: Telas e Módulos de Domínio (`src/features/`)

| Pasta | Arquivos | Escopo Funcional |
| :--- | :--- | :--- |
| `agents/` | `AgentCenterView.tsx`, `AgentCreatorModal.tsx`, `AgentDetailModal.tsx`, `AgentActionsModal.tsx`, `AgentSkillsModal.tsx`, `AgentRouteModal.tsx`, `AgentCoreInspectorModal.tsx`, `AgentSchemaModeView.tsx`, `AgentPlayground.tsx`, `AgentTemplateStoreGrid.tsx`, `AgentTemplatePreviewModal.tsx` | Central de agentes, criação, inspeção de núcleo (`SOUL`/`MEMORY`), templates e playground. |
| `approvals/` | `ApprovalCenter.tsx` | Central de aprovação humana para ações sensíveis. |
| `architecture/` | `ArchitectureAgentView.tsx` | Análise arquitetural real do repositório. |
| `assistant/` | `AssistantHudView.tsx`, `HolographicCoreC.tsx`, `ExcelGenUiCard.tsx`, `MusicPlayerCard.tsx` | HUD do Assistente/Maestro, núcleo holográfico, GenUI e player de música. |
| `auth/` | `AuthGate.tsx` | Login local, cadastro, bootstrap admin, Google Auth e pareamento QR. |
| `brain/` | `BrainServerHubView.tsx`, `BrainDualModePanel.tsx`, `BrainFilesAndApiPanel.tsx`, `BrainInfraRuntimePanel.tsx`, `BrainMcpPanel.tsx`, `BrainMemoryPanel.tsx`, `BrainPythonLanesPanel.tsx`, `BrainUpdatesPanel.tsx` | Gestão do Cérebro dual-mode, memória Markdown, MCP, infra e lanes Python. |
| `chat/` | `ChatMaster.tsx`, `ChatInput.tsx`, `MessageBubble.tsx`, `MarkdownMessage.tsx`, `markdownParser.ts`, `ArtifactCanvas.tsx`, `AgentRunWorkspacePanel.tsx`, `ChatHistoryDrawer.tsx`, `ChatSessionSettingsDrawer.tsx`, `CitationInspectorDrawer.tsx`, `CompareSplitView.tsx`, `OpenBotChatHeader.tsx`, `OpenBotConversationRail.tsx`, `ChatProjectModal.tsx`, `StudioProjectModal.tsx`, `PromptLibraryModal.tsx` | Chat principal com streaming SSE, Canvas de artefatos, comparação split, projetos RAG e biblioteca de prompts. |
| `coding/` | `CodingAgentView.tsx`, `IdeWorkspacePanel.tsx` | Agente de código e IDE integrada com diff/checkpoints. |
| `companion/` | `CompanionHubView.tsx`, `CompanionOfflineTab.tsx`, `VoiceLiveHudModal.tsx`, `VoiceCalibrationModal.tsx` | Companion, calibração de voz e modo offline. |
| `executive/` | `ExecutiveReportView.tsx` | Relatórios executivos de produtividade e projetos. |
| `github/` | `GitHubImporterView.tsx` | Inspeção e importação de repositórios GitHub como skills/agentes/conhecimento. |
| `hardware/` | `HardwareAdvisorView.tsx`, `HardwareSpecsCards.tsx`, `InstalledModelsEvaluation.tsx`, `OllamaPerformancePanel.tsx` | Diagnóstico de CPU/RAM/GPU e recomendações de modelos locais. |
| `knowledge/` | `KnowledgeVaultView.tsx`, `BrainMapPanel.tsx`, `DocumentListGrid.tsx`, `DocumentModals.tsx`, `KnowledgeSearchBar.tsx`, `AssistantFederationPanel.tsx` | Segundo Cérebro, mapa mental, documentos e federação de assistentes. |
| `learning/` | `LearningCenterView.tsx`, `GuidedTour.tsx` | Central de aprendizado e tour guiado. |
| `logs/` | `ServerLogsView.tsx`, `TerminalLogConsole.tsx`, `ModelMetricsCards.tsx`, `InferenceHistoryTable.tsx` | Logs do servidor em tempo real, métricas e histórico de inferências. |
| `mobile/` | `AndroidMobileHubView.tsx`, `MobileCompanionShell.tsx` | Hub Android (pareamento/APK) e shell mobile companion. |
| `models/` | `ModelManagerView.tsx`, `ModelStatusHero.tsx`, `KeyVaultManager.tsx`, `HybridGatewayConfig.tsx`, `HardwareAdvisorPanel.tsx`, `HuggingFaceHubSection.tsx`, `LocalModelsGrid.tsx`, `ModelArenaPanel.tsx`, `ModelQualityPanel.tsx`, `ProviderDiagnosticsPanel.tsx`, `AgentRecommendationTable.tsx` | Gestor de modelos, cofre de chaves, arena, Hugging Face e diagnósticos. |
| `notebooks/` | `NotebookWorkspaceView.tsx` | Cadernos de pesquisa com fontes, citações e entregáveis. |
| `office/` | `AgentOfficeView.tsx`, `AgentOfficeCanvas.tsx` | Escritório 2D interativo dos agentes em tempo real. |
| `overview/` | `Overview.tsx`, `ModelUsageCharts.tsx` | Painel inicial com KPIs e gráficos Recharts. |
| `remote/` | `RemoteControlView.tsx` | Controle remoto do host (mídia, trackpad, apps, sistema). |
| `security/` | `SecurityCenterView.tsx`, `SentinelSocSection.tsx`, `ContainmentAuditSection.tsx`, `DevSecOpsSection.tsx`, `PermissionsMatrixSection.tsx` | Centro de segurança, SOC Sentinel, kill switch, auditoria e matriz de permissões. |
| `settings/` | `SettingsView.tsx`, `ThirdPartyApiKeysCard.tsx`, `ProviderConnectionHealthStrip.tsx`, `ProviderModelSelector.tsx`, `AgentModelRecommendationsPanel.tsx`, `GovernancePrivacyPanel.tsx`, `PythonSidecarCard.tsx`, `UnifiedVoiceCatalogPanel.tsx` | Configurações gerais, provedores, saúde de conexão, privacidade, voz e sidecar Python. |
| `skills/` | `SkillsManagerView.tsx`, `SkillsCatalogPanel.tsx`, `IntegrationsHubPanel.tsx`, `SkillCard.tsx`, `CreateSkillModal.tsx`, `SkillAgentModal.tsx`, `SkillDetailsModal.tsx` | Gestão de skills e hub de integrações. |
| `store/` | `PackStoreView.tsx`, `PackStudioAdminView.tsx`, `PackStudioUpdatesPanel.tsx`, `StoreAppIcon.tsx` | Loja unificada de pacotes, Pack Studio Admin e atualizações. |
| `studio/` | `AppBuilderView.tsx`, `CreativeMediaStudioView.tsx` | Construtor de apps Android/Windows e estúdio criativo (imagens, vídeo, planilhas). |
| `studios/` | `StudiosHubView.tsx`, `DesignStudioView.tsx`, `QualityStudioView.tsx`, `BackendStudioView.tsx`, `backend/MockServerSection.tsx`, `backend/SqlPlaygroundSection.tsx` | Hub de estúdios, Design/WCAG, QA, Mock Server e SQL Playground. |
| `tasks/` | `TaskManagerView.tsx` | Gerenciador de tarefas e execuções. |
| `usage/` | `UsageAnalyticsView.tsx`, `TeamQuotasSection.tsx` | Analytics de consumo/custo e cotas de equipe. |
| `workflows/` | `WorkflowCanvasView.tsx` | Editor visual de fluxos multi-agente. |
| `workspace/` | `ProjectWorkspaceView.tsx`, `ProjectCard.tsx`, `ProjectActionsModal.tsx`, `ProjectMemoryModal.tsx`, `ImportFolderModal.tsx`, `FileViewerModal.tsx`, `WebhooksModal.tsx` | Projetos do workspace, arquivos, memória de projeto e webhooks. |

