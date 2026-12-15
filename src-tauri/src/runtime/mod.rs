//! Runtime local do backend Node embarcado no shell Tauri.
//!
//! - `ports`: escolha de porta loopback livre (nunca porta fixa sem checagem).
//! - `sidecar`: ciclo de vida do processo Node, ambiente e logs.
//! - `health`: probe HTTP de readiness (`GET /readyz`) com backoff.

pub mod health;
pub mod ports;
pub mod sidecar;
