//! Guardas de segurança aplicadas antes de qualquer efeito colateral nativo.
//!
//! - [`ipc_guard`]: só a janela principal pode invocar os comandos nativos.
//! - [`path_guard`]: caminhos absolutos, existentes, sem traversal/symlink
//!   escapando e confinados a raízes permitidas.

pub mod ipc_guard;
pub mod path_guard;
