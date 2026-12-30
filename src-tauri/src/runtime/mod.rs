//! Runtime local do backend embarcado no shell Tauri.
//!
//! - `ports`: escolha de portas loopback livres (nunca porta fixa sem checagem)
//!   e porta interna do frontdoor distinta da pública.
//! - `sidecar`: ciclo de vida do backend gerenciado, incluindo o caminho
//!   Rust nativo opt-in e o modo de compatibilidade atual, além de ambiente e logs.
//! - `health`: probe HTTP de readiness (`GET /readyz`) com backoff.
//! - `python`: resolução do runtime Python empacotado (ADR-007) e das
//!   variáveis injetadas no Node.
//! - `update`: política pura do updater assinado (config habilitada, versão e
//!   manifest), sem I/O.

pub mod health;
pub mod ports;
pub mod python;
pub mod sidecar;
pub mod update;
