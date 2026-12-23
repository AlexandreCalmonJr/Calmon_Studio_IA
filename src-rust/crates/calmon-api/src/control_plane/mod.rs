//! Control plane em Rust (ADR-017, fatia 3).
//!
//! Contraparte de `server/control-plane/`. Estado atual:
//!
//! - `registry` (3a): catálogo de capabilities a partir do manifesto do Node,
//!   nomes de ferramenta e declarações neutras;
//! - `policy` (3b): política determinística, sem estado global;
//! - `hash`, `approvals`, `undo`, `audit` (3c): aprovação humana com TTL e uso
//!   único, ledger de undo e auditoria;
//! - `schema`, `gateway`, `executor` (3d): validação do input, o único caminho
//!   de execução de capacidades e o adapter do loop de ferramentas;
//! - `domains` (3e): handlers reais dos primeiros domínios migrados
//!   (`studio.navigation`, `studio.system`, `context` e `memory`);
//! - `clock`: relógio e fonte de ids injetáveis, usados por todas as fatias.
//!
//! Nenhum handler de capacidade é executado fora do gateway.

pub mod agent_tool_policy;
pub mod approvals;
pub mod architecture;
pub mod artifact_engine;
pub mod artifact_storage;
pub mod assistant_bridge;
pub mod assistant_llm;
pub mod assistant_loop;
pub mod assistant_metrics;
pub mod audit;
pub mod auth_sessions;
pub mod automation_executor;
pub mod brain_bundle;
pub mod brain_infra;
pub mod chat_guard;
pub mod clock;
pub mod commands;
pub mod domains;
pub mod dpapi;
pub mod durable_runs;
pub mod executor;
pub mod gateway;
pub mod hash;
pub mod ide_proposal;
pub mod live_transport;
pub mod maestro_engine;
pub mod mcp;
pub mod mcp_supervisor;
pub mod model_routing;
pub mod observability;
pub mod offline_brain;
pub mod orchestration;
pub mod password_hash;
pub mod policy;
pub mod presentation_export;
pub mod python_supervisor;
pub mod realtime;
pub mod redaction;
pub mod registry;
pub mod sandbox;
pub mod scheduler_daemon;
pub mod schema;
pub mod turn_context;
pub mod types;
pub mod undo;
pub mod workflow_runs;
pub mod zip;
