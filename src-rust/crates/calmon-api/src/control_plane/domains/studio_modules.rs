//! Catálogo de módulos do Studio no servidor (fatia 3e do ADR-017).
//!
//! Porte direto de `server/control-plane/studioModules.ts`, que espelha
//! `src/services/system/navigationShell.ts` sem importar código de DOM. A lista
//! é a fonte única dos ids válidos para `studio.navigation.*`.

/// Módulo navegável do Studio.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StudioModule {
    /// Id canônico aceito por `studio.navigation.open`.
    pub id: &'static str,
    /// Rótulo exibido ao usuário.
    pub label: &'static str,
    /// Grupo da barra lateral (`groupId` no JSON do Node).
    pub group_id: &'static str,
}

/// Catálogo completo, na mesma ordem do Node.
pub const STUDIO_MODULES: [StudioModule; 32] = [
    StudioModule {
        id: "overview",
        label: "Visão Geral",
        group_id: "principal",
    },
    StudioModule {
        id: "chat",
        label: "Chat e Conversas",
        group_id: "principal",
    },
    StudioModule {
        id: "creative_studio",
        label: "Estúdio Criativo",
        group_id: "principal",
    },
    StudioModule {
        id: "office",
        label: "Escritório Isométrico",
        group_id: "principal",
    },
    StudioModule {
        id: "tasks",
        label: "Tarefas",
        group_id: "principal",
    },
    StudioModule {
        id: "workflows",
        label: "Monitor de Fluxos",
        group_id: "principal",
    },
    StudioModule {
        id: "agents",
        label: "Central de Agentes",
        group_id: "intelligence",
    },
    StudioModule {
        id: "models",
        label: "Modelos & Hardware",
        group_id: "intelligence",
    },
    StudioModule {
        id: "knowledge",
        label: "Habilidades & Conhecimentos",
        group_id: "intelligence",
    },
    StudioModule {
        id: "skills",
        label: "Catálogo de Habilidades",
        group_id: "intelligence",
    },
    StudioModule {
        id: "studios_hub",
        label: "Hub de Estúdios",
        group_id: "engineering",
    },
    StudioModule {
        id: "workspace",
        label: "Projetos",
        group_id: "engineering",
    },
    StudioModule {
        id: "coding",
        label: "IDE & Código",
        group_id: "engineering",
    },
    StudioModule {
        id: "architecture",
        label: "Agente de Arquitetura",
        group_id: "engineering",
    },
    StudioModule {
        id: "app_builder",
        label: "Construtor de Apps",
        group_id: "engineering",
    },
    StudioModule {
        id: "github_import",
        label: "Importar GitHub",
        group_id: "engineering",
    },
    StudioModule {
        id: "android_app",
        label: "App Mobile Android",
        group_id: "engineering",
    },
    StudioModule {
        id: "brain_server",
        label: "Cérebros & Servidor",
        group_id: "engineering",
    },
    StudioModule {
        id: "companion",
        label: "Voz & Companion",
        group_id: "engineering",
    },
    StudioModule {
        id: "advisor",
        label: "Diagnóstico de Hardware",
        group_id: "engineering",
    },
    StudioModule {
        id: "security",
        label: "Sentinela & Segurança",
        group_id: "governance",
    },
    StudioModule {
        id: "approvals",
        label: "Aprovações",
        group_id: "governance",
    },
    StudioModule {
        id: "usage",
        label: "Uso & Custos",
        group_id: "governance",
    },
    StudioModule {
        id: "backend_studio",
        label: "Backend Studio",
        group_id: "governance",
    },
    StudioModule {
        id: "quality",
        label: "Qualidade QA",
        group_id: "governance",
    },
    StudioModule {
        id: "design",
        label: "Design Studio",
        group_id: "governance",
    },
    StudioModule {
        id: "executive_report",
        label: "Relatório ROI",
        group_id: "governance",
    },
    StudioModule {
        id: "server_logs",
        label: "Logs do Servidor",
        group_id: "governance",
    },
    StudioModule {
        id: "store",
        label: "Loja Unificada",
        group_id: "system",
    },
    StudioModule {
        id: "pack_studio",
        label: "Estúdio de Pacotes",
        group_id: "system",
    },
    StudioModule {
        id: "learning",
        label: "Ajuda & Guias",
        group_id: "system",
    },
    StudioModule {
        id: "settings",
        label: "Configurações",
        group_id: "system",
    },
];

/// Módulo pelo id, se existir (`getStudioModule` do Node).
pub fn get(id: &str) -> Option<&'static StudioModule> {
    STUDIO_MODULES.iter().find(|module| module.id == id)
}

/// `true` se o id é um módulo válido (`VALID_STUDIO_MODULE_IDS`).
pub fn is_valid(id: &str) -> bool {
    get(id).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogo_tem_32_modulos_unicos() {
        assert_eq!(STUDIO_MODULES.len(), 32);
        let mut ids = STUDIO_MODULES
            .iter()
            .map(|module| module.id)
            .collect::<Vec<_>>();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), 32);
        assert_eq!(
            get("design").map(|module| module.label),
            Some("Design Studio")
        );
        assert!(!is_valid("nao_existe"));
    }
}
