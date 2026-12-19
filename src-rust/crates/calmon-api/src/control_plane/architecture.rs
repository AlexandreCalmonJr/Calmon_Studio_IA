//! Análise de arquitetura do projeto (`server/brain/architectureAnalyzer.ts`).
//!
//! Porte de `analyzeProjectArchitecture`: varre a árvore do projeto a partir de
//! uma raiz injetada, classifica cada arquivo em uma camada, agrega diretórios
//! de dois níveis, detecta padrões de projeto por marcadores reais, mede os
//! pilares da arquitetura poliglota e emite sugestões concretas.
//!
//! # Cadeia portada
//!
//! 1. `walkWorkspace` (varredura):
//!    - profundidade máxima de 6 níveis a partir da raiz;
//!    - limite de 5.000 arquivos;
//!    - ignores fixos (`node_modules`, `.git`, `dist`, `target`, ...);
//!    - diretórios ocultos são pulados, mas arquivos ocultos continuam
//!      entrando (exceto o diretório `.env.example`, que é preservado);
//!    - symlinks não são seguidos (o `Dirent` do Node também não os trata
//!      como arquivo nem diretório);
//!    - contagem de linhas só para extensões de código e arquivos com até
//!      512 KiB (`text.split('\n').length`, com 0 para conteúdo vazio).
//! 2. `classifyLayer`: teste (`.test.[tj]sx?` ou `tests/`), features de
//!    frontend, compartilhados, serviços de domínio, backend, documentação e
//!    configuração, e o núcleo de frontend como default.
//! 3. Agregações: estatísticas por camada (contagem, linhas, percentual e
//!    amostras), diretórios de até dois níveis (máximo de 14, com até 5
//!    extensões) e os 8 maiores arquivos de código.
//! 4. Detecção de padrões: frontend fatiado por feature, motores de domínio
//!    puros, pacotes modulares, núcleo de agente isolado, persistência
//!    SQLite local-first e cofre de credenciais no servidor.
//! 5. Pilares poliglotas e sugestões, incluindo a modularização de
//!    `server.ts`/`src/index.css` acima dos limiares do Node e a cobertura de
//!    testes dos motores sem `.test.ts`.
//!
//! # Diferenças declaradas
//!
//! - **Separadores de caminho**: o relatório usa sempre `/` (o Node normaliza
//!   com `path.relative(...).split(path.sep).join('/')`); no Rust os
//!   componentes do `Path` do Windows são unidos com `/`.
//! - **Ordem de leitura do diretório**: o Node usa a ordem do `readdirSync`
//!   (dependente do sistema de arquivos, sem ordenação); aqui as entradas são
//!   ordenadas por nome antes da varredura, para determinismo. Isso só muda
//!   qual arquivo entra nos cortes (5.000 arquivos, amostras de 4, 8 maiores)
//!   quando há empate de contagem ou limite atingido.
//! - **Raiz inexistente ou que não é diretório**: o Node engole o erro do
//!   `readdirSync` e devolve um relatório vazio com o nome da raiz; aqui a
//!   assinatura é `Result` e esse caso vira `Err` com a raiz formatada.
//! - **Data**: `analyzedAt` é injetado em [`analyze_project_architecture_at`]
//!   (o núcleo não lê relógio); a conveniência [`analyze_project_architecture`]
//!   usa o relógio do sistema apenas para preencher esse campo, como
//!   `new Date().toISOString()`.
//! - **Nomes não-UTF-8**: viram texto lossy (`U+FFFD` no lugar dos bytes
//!   inválidos), como a decodificação UTF-8 do Node faria.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::control_plane::clock::{format_iso_ms, system_now_ms};

/// Diretórios ignorados pela varredura (mesmo conjunto do Node).
const IGNORED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "dist",
    "dist-server",
    "build",
    "release",
    "target",
    ".cargo",
    "android",
    ".playwright-cli",
    ".calmon-brain",
    ".aistudio",
    ".vite",
    "coverage",
    ".next",
];

/// Extensões contadas como código (em minúsculas).
const CODE_EXTENSIONS: &[&str] = &[
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".sql", ".css",
];

/// Limite de arquivos coletados na varredura (`MAX_SCAN_FILES` do Node).
pub const MAX_SCAN_FILES: usize = 5000;

/// Profundidade máxima de diretórios visitados (`MAX_SCAN_DEPTH` do Node).
pub const MAX_SCAN_DEPTH: usize = 6;

/// Tamanho máximo de arquivo lido para contar linhas (`MAX_LINE_COUNT_FILE_BYTES`).
pub const MAX_LINE_COUNT_FILE_BYTES: u64 = 512 * 1024;

/// Caminho do repositório central do cérebro SQLite.
const SQLITE_BRAIN_PATH: &str = "server/brain/sqliteBrainStore.ts";

/// Caminho do motor de provedores (cofre de credenciais).
const PROVIDER_ENGINE_PATH: &str = "server/providers/providerEngine.ts";

/// Caminho do motor de pacotes modulares.
const PACK_ENGINE_PATH: &str = "src/services/store/modulePackEngine.ts";

/// Caminho do núcleo isolado de agentes.
const AGENT_CORE_PATH: &str = "src/services/agents/agentCoreEngine.ts";

/// Estatística de uma camada arquitetural (`ArchitectureLayerStat` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchitectureLayerStat {
    /// Identificador da camada (`frontend_features`, `backend_brain`, ...).
    pub id: String,
    /// Rótulo legível.
    pub label: String,
    /// Descrição do papel da camada.
    pub description: String,
    /// Arquivos classificados nesta camada.
    pub file_count: u64,
    /// Soma das linhas contadas nos arquivos da camada.
    pub line_count: u64,
    /// Participação no total de arquivos varridos, arredondada.
    pub share_pct: u32,
    /// Até 4 caminhos de exemplo, na ordem da varredura.
    pub sample_paths: Vec<String>,
}

/// Categoria de um padrão de projeto detectado.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PatternCategory {
    /// Interface / frontend.
    Frontend,
    /// Servidor / backend.
    Backend,
    /// Persistência.
    Persistence,
    /// Agentes.
    Agents,
    /// Segurança.
    Security,
}

/// Confiança de um padrão detectado (`alta` ou `media`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Confidence {
    /// Evidência forte.
    Alta,
    /// Evidência parcial.
    Media,
}

/// Padrão de projeto detectado (`DetectedDesignPattern` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedDesignPattern {
    /// Identificador estável.
    pub id: String,
    /// Nome do padrão.
    pub name: String,
    /// Categoria.
    pub category: PatternCategory,
    /// Confiança da detecção.
    pub confidence: Confidence,
    /// Resumo em português.
    pub summary: String,
    /// Caminhos que comprovam o padrão.
    pub evidence_paths: Vec<String>,
}

/// Severidade de uma sugestão.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SuggestionSeverity {
    /// Prioridade alta.
    Alta,
    /// Prioridade média.
    Media,
    /// Prioridade baixa.
    Baixa,
}

/// Camada alvo de uma sugestão.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SuggestionLayer {
    /// Backend.
    Backend,
    /// Frontend.
    Frontend,
    /// Módulos e pacotes.
    ModulosPacotes,
    /// Arquitetura poliglota.
    Poliglota,
    /// Testes.
    Testes,
}

/// Sugestão concreta de evolução (`ArchitectureSuggestion` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchitectureSuggestion {
    /// Identificador estável.
    pub id: String,
    /// Título curto com números já formatados em pt-BR.
    pub title: String,
    /// Severidade.
    pub severity: SuggestionSeverity,
    /// Camada alvo.
    pub layer: SuggestionLayer,
    /// Justificativa.
    pub rationale: String,
    /// Passos de ação.
    pub action_steps: Vec<String>,
    /// Caminhos alvo.
    pub target_paths: Vec<String>,
}

/// Status de um pilar da arquitetura poliglota.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PillarStatus {
    /// Em uso no workspace.
    Ativo,
    /// Contrato pronto, implementação pendente.
    Preparado,
    /// Ainda não iniciado.
    Planejado,
}

/// Pilar da arquitetura poliglota (`PolyglotPillarStatus` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolyglotPillarStatus {
    /// Identificador estável.
    pub id: String,
    /// Nome do pilar.
    pub name: String,
    /// Runtime / stack.
    pub runtime: String,
    /// Status medido a partir do workspace.
    pub status: PillarStatus,
    /// Detalhe descritivo.
    pub detail: String,
}

/// Diretório agregado de até dois níveis (`ArchitectureDirectoryNode` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchitectureDirectoryNode {
    /// Caminho relativo posix ou `(raiz)`.
    pub path: String,
    /// Arquivos no diretório (incluindo subárvores contadas no nível do pai).
    pub file_count: u64,
    /// Até 5 extensões distintas, na ordem de primeira aparição.
    pub extensions: Vec<String>,
}

/// Um dos maiores arquivos de código do projeto.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargestFile {
    /// Caminho relativo posix.
    pub path: String,
    /// Linhas contadas (0 quando não é código ou passa do limite de leitura).
    pub lines: u64,
    /// Tamanho em bytes.
    pub bytes: u64,
}

/// Relatório completo de arquitetura (`ProjectArchitectureReport` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchitectureReport {
    /// Instante ISO-8601 UTC da análise.
    pub analyzed_at: String,
    /// Nome do diretório raiz.
    pub root_name: String,
    /// Todos os arquivos varridos.
    pub total_files: u64,
    /// Arquivos com extensão de código.
    pub total_code_files: u64,
    /// Arquivos de teste (`.test.[tj]sx?`).
    pub total_test_files: u64,
    /// Soma das linhas dos arquivos de código.
    pub total_lines: u64,
    /// Até 8 maiores arquivos de código, por linhas.
    pub largest_files: Vec<LargestFile>,
    /// Estatísticas por camada, da maior para a menor.
    pub layers: Vec<ArchitectureLayerStat>,
    /// Diretórios agregados, no máximo 14, ordenados por contagem.
    pub directories: Vec<ArchitectureDirectoryNode>,
    /// Padrões de projeto detectados.
    pub patterns: Vec<DetectedDesignPattern>,
    /// Pilares da arquitetura poliglota.
    pub polyglot_pillars: Vec<PolyglotPillarStatus>,
    /// Sugestões concretas.
    pub suggestions: Vec<ArchitectureSuggestion>,
}

/// Arquivo coletado pela varredura.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ScannedFile {
    /// Caminho relativo posix.
    rel_path: String,
    /// Extensão em minúsculas, com ponto (ou vazio).
    ext: String,
    /// Tamanho em bytes.
    bytes: u64,
    /// Linhas contadas (0 fora das extensões de código ou acima do limite).
    lines: u64,
}

/// Metadados das camadas, na ordem do objeto do Node.
const LAYER_META: &[(&str, &str, &str)] = &[
    (
        "frontend_features",
        "Features de Interface (SPA)",
        "Módulos funcionais por domínio em src/features/* (Loja, Agentes, Chat, Estúdios).",
    ),
    (
        "frontend_shared",
        "Navegação & Componentes Compartilhados",
        "Shell, PrimaryRail, modais reutilizáveis, contextos e hooks globais.",
    ),
    (
        "domain_services",
        "Motores Puros & Serviços de Domínio",
        "Regras desacopladas (Pack Engine, Agent Core Engine, Health Metrics, API clients).",
    ),
    (
        "backend_brain",
        "Servidor Express & Cérebro SQLite",
        "API REST/WS, persistência SQLite WAL, cofres AES-256 e workspaces isolados.",
    ),
    (
        "tests",
        "Testes Automatizados (node:test)",
        "Testes determinísticos para lógica de domínio e persistência em disco.",
    ),
    (
        "docs_config",
        "Documentação & Configuração",
        "Manifestos, guias arquiteturais (ARCHITECTURE.md), Docker e build.",
    ),
    (
        "frontend_core",
        "Núcleo da Aplicação & Estilos",
        "Ponto de entrada React, roteador History API e design system Obsidian Studio.",
    ),
];

/// Analisa a arquitetura do projeto usando o relógio do sistema para
/// `analyzedAt` (`new Date().toISOString()` do Node).
///
/// Para um relatório determinístico, prefira
/// [`analyze_project_architecture_at`] com o instante injetado.
pub fn analyze_project_architecture(root: &Path) -> Result<ArchitectureReport, String> {
    analyze_project_architecture_at(root, &format_iso_ms(system_now_ms()))
}

/// Núcleo puro da análise: a raiz e o instante ISO-8601 são injetados.
///
/// Devolve `Err` quando a raiz não existe ou não é um diretório. O restante da
/// varredura ignora diretórios e arquivos ilegíveis, como o Node.
pub fn analyze_project_architecture_at(
    root: &Path,
    analyzed_at: &str,
) -> Result<ArchitectureReport, String> {
    let resolved_root = resolve_root(root)?;
    let scanned = walk_workspace(&resolved_root);
    let rel_set: HashSet<&str> = scanned.iter().map(|file| file.rel_path.as_str()).collect();

    let code_files: Vec<&ScannedFile> = scanned
        .iter()
        .filter(|file| CODE_EXTENSIONS.contains(&file.ext.as_str()))
        .collect();
    let test_files: Vec<&ScannedFile> = scanned
        .iter()
        .filter(|file| is_test_path(&file.rel_path))
        .collect();
    let total_lines: u64 = code_files.iter().map(|file| file.lines).sum();

    // Contagem por camada, com os metadados na ordem fixa do Node.
    let mut layer_buckets: HashMap<&str, Vec<&ScannedFile>> = HashMap::new();
    for file in &scanned {
        layer_buckets
            .entry(classify_layer(&file.rel_path))
            .or_default()
            .push(file);
    }

    let mut layers: Vec<ArchitectureLayerStat> = LAYER_META
        .iter()
        .map(|(id, label, description)| {
            let bucket = layer_buckets.get(id).map(Vec::as_slice).unwrap_or(&[]);
            ArchitectureLayerStat {
                id: (*id).to_owned(),
                label: (*label).to_owned(),
                description: (*description).to_owned(),
                file_count: bucket.len() as u64,
                line_count: bucket.iter().map(|file| file.lines).sum(),
                share_pct: if scanned.is_empty() {
                    0
                } else {
                    ((bucket.len() as f64 / scanned.len() as f64) * 100.0).round() as u32
                },
                sample_paths: bucket
                    .iter()
                    .take(4)
                    .map(|file| file.rel_path.clone())
                    .collect(),
            }
        })
        .filter(|layer| layer.file_count > 0)
        .collect();
    // `sort` do JS é estável: empates mantêm a ordem de LAYER_META.
    layers.sort_by(|left, right| right.file_count.cmp(&left.file_count));

    // Diretórios de até 2 níveis, na ordem de primeira aparição.
    let mut dir_map: Vec<(String, DirectoryAggregate)> = Vec::new();
    for file in &scanned {
        let parts: Vec<&str> = file.rel_path.split('/').collect();
        let dir_key = if parts.len() <= 1 {
            "(raiz)".to_owned()
        } else {
            let take = std::cmp::min(2, parts.len() - 1);
            parts[..take].join("/")
        };
        let position = dir_map.iter().position(|(key, _)| key == &dir_key);
        let aggregate = match position {
            Some(index) => &mut dir_map[index].1,
            None => {
                dir_map.push((
                    dir_key,
                    DirectoryAggregate {
                        count: 0,
                        extensions: Vec::new(),
                    },
                ));
                &mut dir_map.last_mut().expect("acabou de inserir o diretório").1
            }
        };
        aggregate.count += 1;
        if !file.ext.is_empty() && !aggregate.extensions.contains(&file.ext) {
            aggregate.extensions.push(file.ext.clone());
        }
    }

    let mut directories: Vec<ArchitectureDirectoryNode> = dir_map
        .into_iter()
        .map(|(dir_path, info)| ArchitectureDirectoryNode {
            path: dir_path,
            file_count: info.count,
            extensions: info.extensions.into_iter().take(5).collect(),
        })
        .collect();
    directories.sort_by(|left, right| right.file_count.cmp(&left.file_count));
    directories.truncate(14);

    // 8 maiores arquivos de código, por linhas (empate: ordem da varredura).
    let mut code_by_lines: Vec<&ScannedFile> = code_files.clone();
    code_by_lines.sort_by(|left, right| right.lines.cmp(&left.lines));
    let largest_files: Vec<LargestFile> = code_by_lines
        .iter()
        .take(8)
        .map(|file| LargestFile {
            path: file.rel_path.clone(),
            lines: file.lines,
            bytes: file.bytes,
        })
        .collect();

    // Detecção real de padrões de projeto.
    let mut patterns: Vec<DetectedDesignPattern> = Vec::new();

    let mut feature_dirs: Vec<String> = Vec::new();
    for file in &scanned {
        if let Some(rest) = file.rel_path.strip_prefix("src/features/") {
            if let Some(domain) = rest.split('/').next() {
                if !domain.is_empty() && !feature_dirs.iter().any(|existing| existing == domain) {
                    feature_dirs.push(domain.to_owned());
                }
            }
        }
    }
    if feature_dirs.len() >= 3 {
        patterns.push(DetectedDesignPattern {
            id: "feature_sliced_ui".to_owned(),
            name: "Feature-Sliced Frontend Architecture".to_owned(),
            category: PatternCategory::Frontend,
            confidence: Confidence::Alta,
            summary: format!(
                "Interface particionada em {} domínios independentes carregados sob demanda (lazy routes).",
                feature_dirs.len()
            ),
            evidence_paths: feature_dirs
                .iter()
                .take(5)
                .map(|domain| format!("src/features/{domain}/"))
                .collect(),
        });
    }

    let engine_files: Vec<&ScannedFile> = scanned
        .iter()
        .filter(|file| file.rel_path.ends_with("Engine.ts") && !file.rel_path.contains(".test."))
        .collect();
    if !engine_files.is_empty() {
        patterns.push(DetectedDesignPattern {
            id: "pure_domain_engines".to_owned(),
            name: "Domain Engine Decoupling (Lógica Pura)".to_owned(),
            category: PatternCategory::Frontend,
            confidence: Confidence::Alta,
            summary: format!(
                "{} motores TypeScript puros desacoplam regras de negócio da camada de componentes React.",
                engine_files.len()
            ),
            evidence_paths: engine_files
                .iter()
                .take(5)
                .map(|file| file.rel_path.clone())
                .collect(),
        });
    }

    if rel_set.contains(PACK_ENGINE_PATH) {
        patterns.push(DetectedDesignPattern {
            id: "modular_pack_plugin".to_owned(),
            name: "Modular Capability Pack System (Plugin-Like)".to_owned(),
            category: PatternCategory::Agents,
            confidence: Confidence::Alta,
            summary: "Módulos da sidebar, agentes especialistas, skills e trilhas de estudo são empacotados e instalados sob demanda.".to_owned(),
            evidence_paths: vec![
                PACK_ENGINE_PATH.to_owned(),
                "src/features/store/PackStoreView.tsx".to_owned(),
            ],
        });
    }

    if rel_set.contains(AGENT_CORE_PATH) {
        patterns.push(DetectedDesignPattern {
            id: "isolated_agent_core".to_owned(),
            name: "Isolated Agent Core Schema (SOUL / MEMORY / MCP)".to_owned(),
            category: PatternCategory::Agents,
            confidence: Confidence::Alta,
            summary: "Cada agente mantém núcleo próprio com loop de orquestração, provedor/fallback, orçamento diário e arquivos Markdown isolados.".to_owned(),
            evidence_paths: vec![
                AGENT_CORE_PATH.to_owned(),
                "src/features/agents/AgentCoreInspectorModal.tsx".to_owned(),
            ],
        });
    }

    if rel_set.contains(SQLITE_BRAIN_PATH) {
        patterns.push(DetectedDesignPattern {
            id: "local_first_sqlite_repo".to_owned(),
            name: "Repository Pattern + Local-First SQLite WAL".to_owned(),
            category: PatternCategory::Persistence,
            confidence: Confidence::Alta,
            summary: "Camada de persistência centralizada com WAL, queries parametrizadas, FTS5 e backups consistentes via VACUUM INTO.".to_owned(),
            evidence_paths: vec![
                SQLITE_BRAIN_PATH.to_owned(),
                "server/brain/models.ts".to_owned(),
                "server/brain/workspaceMemoryStore.ts".to_owned(),
            ],
        });
    }

    if rel_set.contains(PROVIDER_ENGINE_PATH) {
        patterns.push(DetectedDesignPattern {
            id: "server_side_secret_proxy".to_owned(),
            name: "Server-Side Credential Vault & API Proxy".to_owned(),
            category: PatternCategory::Security,
            confidence: Confidence::Alta,
            summary: "Chaves de provedores externos ficam cifradas no servidor com AES-256-GCM e jamais são expostas em texto claro ao cliente.".to_owned(),
            evidence_paths: vec![
                PROVIDER_ENGINE_PATH.to_owned(),
                "server/providers/hybridAiEngine.ts".to_owned(),
            ],
        });
    }

    // Pilares da arquitetura poliglota.
    let has_python = scanned.iter().any(|file| file.ext == ".py");
    let has_go = scanned.iter().any(|file| file.ext == ".go");
    let has_docker = scanned.iter().any(|file| {
        let lower = file.rel_path.to_ascii_lowercase();
        lower.contains("dockerfile") || lower.contains("docker-compose")
    });

    let polyglot_pillars: Vec<PolyglotPillarStatus> = vec![
        PolyglotPillarStatus {
            id: "ts_gateway".to_owned(),
            name: "Gateway & Orquestrador Web (Node.js + TypeScript)".to_owned(),
            runtime: "Node.js 22 + Express + React 19".to_owned(),
            status: PillarStatus::Ativo,
            detail: format!(
                "{} arquivos de código ativos com roteamento SPA, API REST /api/v1/* e núcleos individuais.",
                code_files.len()
            ),
        },
        PolyglotPillarStatus {
            id: "sqlite_wal_brain".to_owned(),
            name: "Cérebro Local-First (SQLite WAL + FTS5 + Vetores)".to_owned(),
            runtime: "node:sqlite WAL".to_owned(),
            status: if rel_set.contains(SQLITE_BRAIN_PATH) {
                PillarStatus::Ativo
            } else {
                PillarStatus::Planejado
            },
            detail: "Persistência transacional para pacotes, núcleos de agentes, cofres cifrados e workspaces isolados.".to_owned(),
        },
        PolyglotPillarStatus {
            id: "postgres_cloud_adapter".to_owned(),
            name: "Adaptador Nuvem Multi-Tenant (Postgres / Supabase)".to_owned(),
            runtime: "PostgreSQL + pgvector".to_owned(),
            status: if has_docker {
                PillarStatus::Preparado
            } else {
                PillarStatus::Planejado
            },
            detail: "Contratos com PKs TEXT e timestamps ISO-8601 prontos para espelhar `installed_packs`, `custom_packs` e `agent_cores` na nuvem.".to_owned(),
        },
        PolyglotPillarStatus {
            id: "polyglot_workers".to_owned(),
            name: "Workers Especializados (Python IA / Go Runtime)".to_owned(),
            runtime: "Python 3.11 / Go 1.22".to_owned(),
            status: if has_python || has_go {
                PillarStatus::Ativo
            } else {
                PillarStatus::Preparado
            },
            detail: if has_python || has_go {
                "Arquivos de runtime auxiliar detectados no workspace para pipelines pesados.".to_owned()
            } else {
                "Fronteira de contrato pronta via MCP/HTTP para acoplar workers Python (RAG/embeddings) ou Go (agentes concorrentes).".to_owned()
            },
        },
    ];

    // Sugestões concretas baseadas em evidência real do código.
    let mut suggestions: Vec<ArchitectureSuggestion> = Vec::new();

    let server_file = code_files.iter().find(|file| file.rel_path == "server.ts");
    if let Some(server_file) = server_file {
        if server_file.lines > 1200 {
            suggestions.push(ArchitectureSuggestion {
                id: "split_server_routers".to_owned(),
                title: format!(
                    "Modularizar server.ts ({} linhas) em Express Routers por pacote",
                    format_pt_br(server_file.lines)
                ),
                severity: SuggestionSeverity::Alta,
                layer: SuggestionLayer::Backend,
                rationale: "O arquivo server.ts concentra autenticação, agentes, pacotes, chat, provedores e fluxos em um único módulo, elevando o acoplamento e dificultando deploy independente.".to_owned(),
                action_steps: vec![
                    "Extrair rotas para `server/routes/packs.ts`, `server/routes/agents.ts`, `server/routes/auth.ts` e `server/routes/providers.ts`.".to_owned(),
                    "Vincular cada router a um manifesto de pacote para carregar apenas rotas dos pacotes ativos.".to_owned(),
                    "Compartilhar middlewares (`requireAuth`, `requireAdminOrDeveloper`) em `server/middleware/auth.ts`.".to_owned(),
                ],
                target_paths: vec!["server.ts".to_owned()],
            });
        }
    }

    let css_file = code_files
        .iter()
        .find(|file| file.rel_path == "src/index.css");
    if let Some(css_file) = css_file {
        if css_file.lines > 1500 {
            suggestions.push(ArchitectureSuggestion {
                id: "split_css_layers".to_owned(),
                title: format!(
                    "Particionar src/index.css ({} linhas) em tokens, componentes e módulos",
                    format_pt_br(css_file.lines)
                ),
                severity: SuggestionSeverity::Media,
                layer: SuggestionLayer::Frontend,
                rationale: "Uma folha global única dificulta manutenção e aumenta risco de efeitos colaterais entre telas.".to_owned(),
                action_steps: vec![
                    "Separar `:root` tokens em `src/styles/tokens.css` e primitivos (`.btn`, `.calmon-input`, modais) em `src/styles/primitives.css`.".to_owned(),
                    "Co-localizar folhas específicas de pacotes (ex.: Loja, Agente de Arquitetura) sob `src/styles/modules/`.".to_owned(),
                ],
                target_paths: vec!["src/index.css".to_owned()],
            });
        }
    }

    suggestions.push(ArchitectureSuggestion {
        id: "pack_runtime_manifest".to_owned(),
        title: "Alinhar manifesto de pacotes com Lazy Bundles + Permissões MCP por Agente".to_owned(),
        severity: SuggestionSeverity::Media,
        layer: SuggestionLayer::ModulosPacotes,
        rationale: "Hoje os pacotes já controlam sidebar, agentes e trilhas de estudo; o próximo salto é cada pacote declarar também seu conjunto de rotas de backend e contratos de schema.".to_owned(),
        action_steps: vec![
            "Usar o Estúdio de Pacotes (Dev/Admin) para versionar pacotes customizados em `custom_packs` com exportação JSON.".to_owned(),
            "Permitir que o executor de chat leia diretamente `agent_cores` (`orchestration_mode`, `SOUL.md`, `daily_budget_usd`) a cada invocação.".to_owned(),
        ],
        target_paths: vec![
            PACK_ENGINE_PATH.to_owned(),
            AGENT_CORE_PATH.to_owned(),
        ],
    });

    suggestions.push(ArchitectureSuggestion {
        id: "polyglot_storage_interface".to_owned(),
        title: "Introduzir interface `BrainRepository` para alternar SQLite Local ↔ Postgres/Supabase".to_owned(),
        severity: SuggestionSeverity::Media,
        layer: SuggestionLayer::Poliglota,
        rationale: "Seguindo o plano poliglota, isolar a assinatura de repositório permite rodar 100% offline em SQLite WAL e sincronizar com Supabase/Cloud SQL em produção sem alterar a API.".to_owned(),
        action_steps: vec![
            "Extrair a interface TypeScript `BrainRepository` a partir de `LocalSqliteBrainStore`.".to_owned(),
            "Implementar adaptador Postgres reutilizando exatamente os mesmos contratos de `installed_packs`, `custom_packs` e `agent_cores`.".to_owned(),
        ],
        target_paths: vec![
            SQLITE_BRAIN_PATH.to_owned(),
            "server/brain/models.ts".to_owned(),
        ],
    });

    let engine_without_test: Vec<&ScannedFile> = engine_files
        .iter()
        .copied()
        .filter(|engine| {
            let expected_test = engine
                .rel_path
                .strip_suffix(".ts")
                .map(|stem| format!("{stem}.test.ts"));
            match expected_test {
                Some(test_path) => !rel_set.contains(test_path.as_str()),
                None => true,
            }
        })
        .collect();
    if !engine_without_test.is_empty() {
        suggestions.push(ArchitectureSuggestion {
            id: "increase_engine_test_coverage".to_owned(),
            title: format!(
                "Expandir testes unitários nos motores de domínio ({} sem arquivo .test.ts)",
                engine_without_test.len()
            ),
            severity: SuggestionSeverity::Baixa,
            layer: SuggestionLayer::Testes,
            rationale: "Motores puros sem testes unitários podem sofrer regressões silenciosas durante evoluções rápidas de pacotes.".to_owned(),
            action_steps: vec![
                "Criar testes determinísticos `node:test` para os motores prioritários sem cobertura.".to_owned(),
                "Executar a suíte completa antes de publicar novos pacotes no Estúdio Dev/Admin.".to_owned(),
            ],
            target_paths: engine_without_test
                .iter()
                .take(5)
                .map(|file| file.rel_path.clone())
                .collect(),
        });
    }

    Ok(ArchitectureReport {
        analyzed_at: analyzed_at.to_owned(),
        root_name: resolved_root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        total_files: scanned.len() as u64,
        total_code_files: code_files.len() as u64,
        total_test_files: test_files.len() as u64,
        total_lines,
        largest_files,
        layers,
        directories,
        patterns,
        polyglot_pillars,
        suggestions,
    })
}

/// Agregação de um diretório antes de virar nó do relatório.
struct DirectoryAggregate {
    /// Arquivos contabilizados.
    count: u64,
    /// Extensões na ordem de primeira aparição.
    extensions: Vec<String>,
}

/// Resolve a raiz como `path.resolve` (sem resolver symlinks) e valida que é
/// um diretório existente.
fn resolve_root(root: &Path) -> Result<PathBuf, String> {
    let absolute = if root.is_absolute() {
        root.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|error| format!("não foi possível resolver a raiz relativa: {error}"))?
            .join(root)
    };
    let resolved = normalize_lexically(&absolute);
    if !resolved.is_dir() {
        return Err(format!(
            "raiz do projeto não encontrada ou não é um diretório: {}",
            resolved.display()
        ));
    }
    Ok(resolved)
}

/// Normaliza `.` e `..` lexicamente, sem tocar no sistema de arquivos.
fn normalize_lexically(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    normalized.push(component.as_os_str());
                }
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

/// Varre a raiz com os limites e ignores do Node.
fn walk_workspace(root: &Path) -> Vec<ScannedFile> {
    let mut files = Vec::new();
    visit_directory(root, root, 0, &mut files);
    files
}

/// Visita um diretório recursivamente.
fn visit_directory(root: &Path, current_dir: &Path, depth: usize, files: &mut Vec<ScannedFile>) {
    if depth > MAX_SCAN_DEPTH || files.len() >= MAX_SCAN_FILES {
        return;
    }
    let read_dir = match fs::read_dir(current_dir) {
        Ok(read_dir) => read_dir,
        // Diretório ilegível é ignorado, como o `catch` do Node.
        Err(_) => return,
    };
    let mut entries: Vec<fs::DirEntry> = read_dir.filter_map(Result::ok).collect();
    // Diferença declarada: o Node usa a ordem do SO; aqui é determinística.
    entries.sort_by(|left, right| left.file_name().cmp(&right.file_name()));

    for entry in entries {
        if files.len() >= MAX_SCAN_FILES {
            break;
        }
        let name = entry.file_name();
        let name_text = name.to_string_lossy();
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(_) => continue,
        };
        // Diretórios ocultos são pulados; `.env.example` é preservado e
        // arquivos ocultos continuam entrando (regra exata do Node).
        if name_text.as_ref().starts_with('.')
            && name_text.as_ref() != ".env.example"
            && file_type.is_dir()
        {
            continue;
        }
        if file_type.is_dir() {
            if IGNORED_DIRS
                .iter()
                .any(|ignored| name_text.as_ref() == *ignored)
            {
                continue;
            }
            let next_dir = entry.path();
            if !is_inside(root, &next_dir) {
                continue;
            }
            visit_directory(root, &next_dir, depth + 1, files);
        } else if file_type.is_file() {
            let full_path = entry.path();
            if !is_inside(root, &full_path) {
                continue;
            }
            let rel_path = relative_posix(root, &full_path);
            let ext = node_extname(&name_text).to_lowercase();
            let mut bytes: u64 = 0;
            let mut lines: u64 = 0;
            if let Ok(metadata) = entry.metadata() {
                bytes = metadata.len();
                if CODE_EXTENSIONS.contains(&ext.as_str()) && bytes <= MAX_LINE_COUNT_FILE_BYTES {
                    if let Ok(content) = fs::read(&full_path) {
                        lines = if content.is_empty() {
                            0
                        } else {
                            content.iter().filter(|byte| **byte == b'\n').count() as u64 + 1
                        };
                    }
                }
            }
            files.push(ScannedFile {
                rel_path,
                ext,
                bytes,
                lines,
            });
        }
    }
}

/// Confinamento à raiz (o Node compara com `resolvedRoot + path.sep`).
fn is_inside(root: &Path, candidate: &Path) -> bool {
    candidate != root && candidate.starts_with(root)
}

/// Caminho relativo posix, como `path.relative(...).split(sep).join('/')`.
fn relative_posix(root: &Path, full: &Path) -> String {
    let relative = full.strip_prefix(root).unwrap_or(full);
    let mut out = String::new();
    for component in relative.components() {
        if !out.is_empty() {
            out.push('/');
        }
        out.push_str(&component.as_os_str().to_string_lossy());
    }
    out
}

/// `path.extname` do Node, sem separadores no nome.
fn node_extname(name: &str) -> String {
    if name == "." || name == ".." {
        return String::new();
    }
    match name.rfind('.') {
        None | Some(0) => String::new(),
        Some(index) => name[index..].to_owned(),
    }
}

/// `classifyLayer(relPath)` do Node, na mesma ordem de checagens.
fn classify_layer(rel_path: &str) -> &'static str {
    if is_test_path(rel_path) || rel_path.starts_with("tests/") {
        return "tests";
    }
    if rel_path.starts_with("src/features/") {
        return "frontend_features";
    }
    if rel_path.starts_with("src/shared/")
        || rel_path.starts_with("src/context/")
        || rel_path.starts_with("src/hooks/")
    {
        return "frontend_shared";
    }
    if rel_path.starts_with("src/services/") {
        return "domain_services";
    }
    if rel_path.starts_with("server/") || rel_path == "server.ts" {
        return "backend_brain";
    }
    if rel_path.ends_with(".md")
        || rel_path.ends_with(".json")
        || rel_path.ends_with(".yml")
        || rel_path.ends_with(".yaml")
    {
        return "docs_config";
    }
    "frontend_core"
}

/// `/\.test\.[tj]sx?$/` do Node.
fn is_test_path(path: &str) -> bool {
    [".test.ts", ".test.tsx", ".test.js", ".test.jsx"]
        .iter()
        .any(|suffix| path.ends_with(suffix))
}

/// Agrupamento de milhares do `toLocaleString('pt-BR')` para inteiros.
fn format_pt_br(value: u64) -> String {
    if value == 0 {
        return "0".to_owned();
    }
    let mut groups = Vec::new();
    let mut remaining = value;
    while remaining > 0 {
        groups.push(remaining % 1000);
        remaining /= 1000;
    }
    let mut out = String::new();
    for (index, group) in groups.iter().rev().enumerate() {
        if index > 0 {
            out.push('.');
        }
        if index == 0 {
            out.push_str(&group.to_string());
        } else {
            out.push_str(&format!("{group:03}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::tempdir;

    use super::*;

    const FIXED_AT: &str = "2026-12-19T12:00:00.000Z";

    /// Escreve um arquivo de fixture, criando os diretórios pais.
    fn write_file(root: &Path, rel: &str, content: &str) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("criar diretórios da fixture");
        }
        fs::write(&path, content).expect("escrever arquivo da fixture");
    }

    /// Analisa com o instante fixo.
    fn analyze(root: &Path) -> ArchitectureReport {
        analyze_project_architecture_at(root, FIXED_AT).expect("relatório de arquitetura")
    }

    #[test]
    fn conta_arquivos_por_linguagem_e_camadas() {
        let dir = tempdir().expect("tempdir");
        let root = dir.path();
        write_file(root, "main.ts", "a\nb\nc");
        write_file(root, "app.tsx", "a");
        write_file(root, "util.js", "a\n");
        write_file(root, "comp.jsx", "");
        write_file(root, "mod.mjs", "x\n");
        write_file(root, "legacy.cjs", "x");
        write_file(root, "worker.py", "p\nq");
        write_file(root, "runtime.go", "g");
        write_file(root, "schema.sql", "s\n");
        write_file(root, "style.css", "c");
        write_file(root, "logic.test.ts", "t\n");
        write_file(root, "README.md", "# doc\n");
        write_file(root, "config.json", "{}\n");
        write_file(root, "notes.txt", "n\n");
        write_file(root, "main.rs", "fn main() {}\n");
        write_file(root, "server.ts", "s\n");

        let report = analyze(root);

        assert_eq!(report.analyzed_at, FIXED_AT);
        assert_eq!(
            report.root_name,
            root.file_name()
                .expect("nome da raiz")
                .to_string_lossy()
                .into_owned()
        );
        assert_eq!(report.total_files, 16);
        assert_eq!(report.total_code_files, 12);
        assert_eq!(report.total_test_files, 1);
        assert_eq!(report.total_lines, 19);

        let layer_ids: Vec<&str> = report
            .layers
            .iter()
            .map(|layer| layer.id.as_str())
            .collect();
        assert_eq!(
            layer_ids,
            ["frontend_core", "docs_config", "backend_brain", "tests"]
        );
        assert_eq!(report.layers[0].file_count, 12);
        assert_eq!(report.layers[0].line_count, 15);
        assert_eq!(report.layers[0].share_pct, 75);
        assert_eq!(report.layers[1].share_pct, 13);
        assert_eq!(report.layers[2].share_pct, 6);
        assert_eq!(report.layers[3].share_pct, 6);
        assert_eq!(report.layers[2].sample_paths, ["server.ts"]);

        assert_eq!(report.largest_files.len(), 8);
        assert_eq!(report.largest_files[0].path, "main.ts");
        assert_eq!(report.largest_files[0].lines, 3);
        assert_eq!(report.largest_files[0].bytes, 5);
        assert_eq!(report.largest_files[1].path, "logic.test.ts");
        assert_eq!(report.largest_files[7].path, "app.tsx");

        assert_eq!(report.directories.len(), 1);
        assert_eq!(report.directories[0].path, "(raiz)");
        assert_eq!(report.directories[0].file_count, 16);
        assert_eq!(report.directories[0].extensions.len(), 5);

        assert!(report.patterns.is_empty());
        let suggestion_ids: Vec<&str> = report
            .suggestions
            .iter()
            .map(|suggestion| suggestion.id.as_str())
            .collect();
        assert_eq!(
            suggestion_ids,
            ["pack_runtime_manifest", "polyglot_storage_interface"]
        );
        assert_eq!(report.polyglot_pillars[0].status, PillarStatus::Ativo);
        assert_eq!(report.polyglot_pillars[1].status, PillarStatus::Planejado);
        assert_eq!(report.polyglot_pillars[2].status, PillarStatus::Planejado);
        assert_eq!(report.polyglot_pillars[3].status, PillarStatus::Ativo);
    }

    #[test]
    fn ignora_diretorios_do_node_e_ocultos() {
        let dir = tempdir().expect("tempdir");
        let root = dir.path();
        write_file(root, "keep.ts", "k\n");
        write_file(root, "sub/keep2.ts", "k\n");
        write_file(root, ".gitignore", "node_modules\n");
        write_file(root, ".env.example", "PORT=1\n");
        write_file(root, "node_modules/hidden.ts", "x\n");
        write_file(root, ".git/config.ts", "x\n");
        write_file(root, "dist/a.ts", "x\n");
        write_file(root, "target/b.ts", "x\n");
        write_file(root, ".hidden/c.ts", "x\n");

        let report = analyze(root);

        // Só os arquivos visíveis (e os arquivos ocultos no nível do arquivo).
        assert_eq!(report.total_files, 4);
        assert_eq!(report.total_code_files, 2);
        assert_eq!(report.total_lines, 4);
        assert_eq!(report.directories.len(), 2);
        assert_eq!(report.directories[0].path, "(raiz)");
        assert_eq!(report.directories[0].file_count, 3);
        assert_eq!(report.directories[1].path, "sub");
        assert_eq!(report.layers[0].id, "frontend_core");
        assert_eq!(report.layers[0].file_count, 4);
    }

    #[test]
    fn respeita_a_profundidade_maxima() {
        let dir = tempdir().expect("tempdir");
        let root = dir.path();
        let mut segment = String::new();
        for level in 1..=MAX_SCAN_DEPTH + 1 {
            segment.push_str(&format!("d{level}/"));
            write_file(root, &format!("{segment}f.ts"), "x\n");
        }

        let report = analyze(root);

        assert_eq!(report.total_files, MAX_SCAN_DEPTH as u64);
        assert_eq!(report.layers[0].file_count, MAX_SCAN_DEPTH as u64);
        // A chave de diretório tem no máximo 2 níveis: "d1" e "d1/d2".
        assert_eq!(report.directories.len(), 2);
        assert!(report.directories.iter().any(|node| node.path == "d1"));
        assert!(report.directories.iter().any(|node| node.path == "d1/d2"));
        assert!(!report
            .directories
            .iter()
            .any(|node| node.path.contains("d7")));
    }

    #[test]
    fn limita_a_contagem_de_linhas_por_tamanho() {
        let dir = tempdir().expect("tempdir");
        let root = dir.path();
        write_file(root, "small.ts", "a\nb");
        // Acima do limite: bytes contam, linhas ficam em 0.
        fs::write(
            root.join("big.ts"),
            vec![b'a'; (MAX_LINE_COUNT_FILE_BYTES + 1) as usize],
        )
        .expect("big.ts");
        // Exatamente no limite: ainda conta linhas (<= no Node).
        fs::write(
            root.join("exact.ts"),
            vec![b'a'; MAX_LINE_COUNT_FILE_BYTES as usize],
        )
        .expect("exact.ts");

        let report = analyze(root);

        assert_eq!(report.total_code_files, 3);
        assert_eq!(report.total_lines, 3);
        let big = report
            .largest_files
            .iter()
            .find(|file| file.path == "big.ts")
            .expect("big.ts no relatório");
        assert_eq!(big.lines, 0);
        assert_eq!(big.bytes, MAX_LINE_COUNT_FILE_BYTES + 1);
        let exact = report
            .largest_files
            .iter()
            .find(|file| file.path == "exact.ts")
            .expect("exact.ts no relatório");
        assert_eq!(exact.lines, 1);
        assert_eq!(exact.bytes, MAX_LINE_COUNT_FILE_BYTES);
    }

    #[test]
    fn detecta_padroes_pilares_e_sugestoes_por_marcadores() {
        let dir = tempdir().expect("tempdir");
        let root = dir.path();
        write_file(root, "Dockerfile", "FROM node:22\n");
        write_file(root, "worker.py", "print(1)\n");
        write_file(root, "runtime.go", "package main\n");
        write_file(root, "src/features/store/A.tsx", "a\n");
        write_file(root, "src/features/agents/B.tsx", "b\n");
        write_file(root, "src/features/chat/C.tsx", "c\n");
        write_file(root, "src/services/store/modulePackEngine.ts", "x\n");
        write_file(root, "src/services/agents/agentCoreEngine.ts", "x\n");
        write_file(root, "src/services/foo/FooEngine.ts", "x\n");
        write_file(root, "src/services/foo/FooEngine.test.ts", "x\n");
        write_file(root, "server/brain/sqliteBrainStore.ts", "x\n");
        write_file(root, "server/providers/providerEngine.ts", "x\n");

        let report = analyze(root);

        let pattern_ids: Vec<&str> = report
            .patterns
            .iter()
            .map(|pattern| pattern.id.as_str())
            .collect();
        assert_eq!(
            pattern_ids,
            [
                "feature_sliced_ui",
                "pure_domain_engines",
                "modular_pack_plugin",
                "isolated_agent_core",
                "local_first_sqlite_repo",
                "server_side_secret_proxy"
            ]
        );
        assert_eq!(
            report.patterns[0].summary,
            "Interface particionada em 3 domínios independentes carregados sob demanda (lazy routes)."
        );
        assert_eq!(
            report.patterns[1].summary,
            "4 motores TypeScript puros desacoplam regras de negócio da camada de componentes React."
        );
        assert_eq!(report.patterns[0].category, PatternCategory::Frontend);
        assert_eq!(report.patterns[2].category, PatternCategory::Agents);
        assert_eq!(report.patterns[4].category, PatternCategory::Persistence);
        assert_eq!(report.patterns[5].category, PatternCategory::Security);

        assert_eq!(report.polyglot_pillars[1].status, PillarStatus::Ativo);
        assert_eq!(report.polyglot_pillars[2].status, PillarStatus::Preparado);
        assert_eq!(report.polyglot_pillars[3].status, PillarStatus::Ativo);
        assert_eq!(
            report.polyglot_pillars[3].detail,
            "Arquivos de runtime auxiliar detectados no workspace para pipelines pesados."
        );

        let suggestion_ids: Vec<&str> = report
            .suggestions
            .iter()
            .map(|suggestion| suggestion.id.as_str())
            .collect();
        assert_eq!(
            suggestion_ids,
            [
                "pack_runtime_manifest",
                "polyglot_storage_interface",
                "increase_engine_test_coverage"
            ]
        );
        let coverage = report.suggestions.last().expect("sugestão de cobertura");
        assert_eq!(
            coverage.title,
            "Expandir testes unitários nos motores de domínio (3 sem arquivo .test.ts)"
        );
        assert_eq!(
            coverage.target_paths,
            [
                "server/providers/providerEngine.ts",
                "src/services/agents/agentCoreEngine.ts",
                "src/services/store/modulePackEngine.ts"
            ]
        );
    }

    #[test]
    fn sugere_divisao_de_arquivos_grandes_com_numero_pt_br() {
        let dir = tempdir().expect("tempdir");
        let root = dir.path();
        write_file(root, "server.ts", &("x\n".repeat(1200) + "x"));
        write_file(root, "src/index.css", &("x\n".repeat(1500) + "x"));

        let report = analyze(root);

        let suggestion_ids: Vec<&str> = report
            .suggestions
            .iter()
            .map(|suggestion| suggestion.id.as_str())
            .collect();
        assert_eq!(
            suggestion_ids,
            [
                "split_server_routers",
                "split_css_layers",
                "pack_runtime_manifest",
                "polyglot_storage_interface"
            ]
        );
        assert_eq!(
            report.suggestions[0].title,
            "Modularizar server.ts (1.201 linhas) em Express Routers por pacote"
        );
        assert_eq!(
            report.suggestions[1].title,
            "Particionar src/index.css (1.501 linhas) em tokens, componentes e módulos"
        );
        assert_eq!(report.suggestions[0].severity, SuggestionSeverity::Alta);
        assert_eq!(report.suggestions[1].severity, SuggestionSeverity::Media);

        // Limiar: exatamente 1200 linhas não sugere.
        let dir_below = tempdir().expect("tempdir");
        write_file(dir_below.path(), "server.ts", &("x\n".repeat(1199) + "x"));
        let below = analyze(dir_below.path());
        assert!(!below
            .suggestions
            .iter()
            .any(|suggestion| suggestion.id == "split_server_routers"));
    }

    #[test]
    fn raiz_inexistente_e_arquivo_sao_erro() {
        let dir = tempdir().expect("tempdir");
        let missing = dir.path().join("nao-existe");
        let error = analyze_project_architecture_at(&missing, FIXED_AT)
            .expect_err("raiz inexistente deve falhar");
        assert!(error.contains("não encontrada"), "{error}");

        let file = dir.path().join("arquivo.txt");
        fs::write(&file, "x").expect("arquivo");
        let error =
            analyze_project_architecture_at(&file, FIXED_AT).expect_err("arquivo não é raiz");
        assert!(error.contains("não é um diretório"), "{error}");
    }

    #[test]
    fn conveniencia_usa_o_relogio_do_sistema() {
        let dir = tempdir().expect("tempdir");
        write_file(dir.path(), "a.ts", "x");
        let report = analyze_project_architecture(dir.path()).expect("relatório");
        assert_eq!(report.analyzed_at.len(), 24);
        assert!(report.analyzed_at.ends_with('Z'));
    }

    #[test]
    fn extname_reproduz_o_node() {
        assert_eq!(node_extname(".env.example"), ".example");
        assert_eq!(node_extname("Dockerfile"), "");
        assert_eq!(node_extname(".gitignore"), "");
        assert_eq!(node_extname("index.tsx"), ".tsx");
        assert_eq!(node_extname("index."), ".");
        assert_eq!(node_extname("."), "");
        assert_eq!(node_extname(".."), "");
    }

    #[test]
    fn formata_milhares_em_pt_br() {
        assert_eq!(format_pt_br(0), "0");
        assert_eq!(format_pt_br(999), "999");
        assert_eq!(format_pt_br(1000), "1.000");
        assert_eq!(format_pt_br(1201), "1.201");
        assert_eq!(format_pt_br(1_234_567), "1.234.567");
    }

    #[test]
    fn serializa_com_os_nomes_de_campo_do_node() {
        let dir = tempdir().expect("tempdir");
        write_file(dir.path(), "a.ts", "x\n");
        write_file(dir.path(), "src/services/store/modulePackEngine.ts", "x\n");
        let report = analyze(dir.path());

        let json = serde_json::to_string(&report).expect("json");
        assert!(json.starts_with("{\"analyzedAt\":"), "{json}");
        for key in [
            "\"rootName\"",
            "\"totalFiles\"",
            "\"totalCodeFiles\"",
            "\"totalTestFiles\"",
            "\"totalLines\"",
            "\"largestFiles\"",
            "\"layers\"",
            "\"directories\"",
            "\"patterns\"",
            "\"polyglotPillars\"",
            "\"suggestions\"",
            "\"sharePct\"",
            "\"evidencePaths\"",
            "\"actionSteps\"",
            "\"targetPaths\"",
            "\"status\"",
        ] {
            assert!(json.contains(key), "campo ausente: {key}");
        }
        assert!(!json.contains("analyzed_at"));
        // Rótulos dos enums iguais aos literais do Node.
        assert!(json.contains("\"category\":\"agents\""), "{json}");
        assert!(json.contains("\"confidence\":\"alta\""), "{json}");
        assert!(json.contains("\"layer\":\"modulos_pacotes\""), "{json}");
        assert!(json.contains("\"severity\":\"media\""), "{json}");
        assert!(json.contains("\"status\":\"ativo\""), "{json}");

        let roundtrip: ArchitectureReport = serde_json::from_str(&json).expect("roundtrip");
        assert_eq!(roundtrip, report);
    }
}
