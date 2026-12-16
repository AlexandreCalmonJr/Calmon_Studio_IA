//! Runtime local do backend embarcado no shell Tauri.
//!
//! - `ports`: escolha de portas loopback livres (nunca porta fixa sem checagem)
//!   e porta interna do frontdoor distinta da pública.
//! - `sidecar`: ciclo de vida dos processos (Node/Express e, com
//!   `CALMON_AXUM_FRONTDOOR=1`, Axum na porta pública), ambiente e logs.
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
