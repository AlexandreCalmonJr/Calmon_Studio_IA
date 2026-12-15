//! Alocação de portas loopback livres para o sidecar Node.

use std::io;
use std::net::{Ipv4Addr, TcpListener};

/// Reserva uma porta efêmera em `127.0.0.1` e a libera em seguida.
///
/// A porta pode ser reutilizada por outro processo entre o bind e o uso real;
/// por isso o sidecar é iniciado imediatamente após a escolha e a readiness
/// falha de forma explícita se a porta for perdida.
pub fn find_free_port() -> io::Result<u16> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
}

/// Verifica se a porta loopback ainda pode ser ligada neste instante.
#[cfg(test)]
pub fn is_loopback_port_available(port: u16) -> bool {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ephemeral_port_is_loopback_and_bindable() {
        let port = find_free_port().expect("porta efêmera");
        assert_ne!(port, 0);
        assert!(
            is_loopback_port_available(port),
            "porta {port} deveria estar livre logo após a escolha"
        );
    }

    #[test]
    fn occupied_port_is_reported_unavailable() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("listener");
        let port = listener.local_addr().unwrap().port();
        assert!(!is_loopback_port_available(port));
    }
}
