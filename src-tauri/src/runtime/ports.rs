//! Alocação de portas loopback livres para os processos do backend local.

use std::io;
use std::net::{Ipv4Addr, TcpListener};

/// Quantas vezes tentamos sortear uma porta interna antes de desistir.
#[cfg(test)]
const DISTINCT_PORT_ATTEMPTS: usize = 8;

/// Reserva uma porta efêmera em `127.0.0.1` e a libera em seguida.
///
/// A porta pode ser reutilizada por outro processo entre o bind e o uso real;
/// por isso o backend é iniciado imediatamente após a escolha e a readiness
/// falha de forma explícita se a porta for perdida.
pub fn find_free_port() -> io::Result<u16> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
}

/// Sorteia portas até achar uma diferente da pública e não nula.
///
/// Fase 4b: no modo frontdoor o Axum fica na porta pública e o Express na
/// interna; as duas não podem coincidir (colisão de bind). O sorteio pode
/// repetir, por isso há um teto de tentativas com erro explícito.
#[cfg(test)]
pub fn pick_distinct_port(
    public_port: u16,
    mut pick: impl FnMut() -> io::Result<u16>,
) -> io::Result<u16> {
    for _ in 0..DISTINCT_PORT_ATTEMPTS {
        let port = pick()?;
        if port != 0 && port != public_port {
            return Ok(port);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AddrInUse,
        format!(
            "não foi possível sortear uma porta interna distinta da pública {public_port} em {DISTINCT_PORT_ATTEMPTS} tentativas"
        ),
    ))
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

    #[test]
    fn distinct_port_skips_public_and_zero() {
        let mut picks = [8080u16, 0, 8080, 9090].into_iter();
        let port = pick_distinct_port(8080, || Ok(picks.next().unwrap())).unwrap();
        assert_eq!(port, 9090);
    }

    #[test]
    fn distinct_port_gives_up_after_repeated_collisions() {
        let error = pick_distinct_port(8080, || Ok(8080)).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AddrInUse);
        assert!(error.to_string().contains("8080"));
    }

    #[test]
    fn distinct_port_propagates_picker_errors() {
        let error = pick_distinct_port(8080, || {
            Err(io::Error::new(io::ErrorKind::PermissionDenied, "sem porta"))
        })
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
    }
}
