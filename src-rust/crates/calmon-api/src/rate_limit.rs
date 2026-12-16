//! Janela fixa em memória, espelhando `serverRateLimit` de
//! `server/security/rateLimiter.ts` (usada por `expressRateLimit`).
//!
//! Um bucket por `rota::chave`; a primeira requisição abre a janela
//! (`reset_at = agora + janela`), requisições até `limit` incrementam e, a
//! partir daí, a resposta é recusada com `retry_after_ms` até o reset. É o
//! mesmo comportamento do limitador do Express, dono único da rota até a
//! migração; com a rota no Axum, o Axum passa a ser o dono do bucket.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// Resultado de uma checagem (mesmos campos de `RateLimitResult`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Decision {
    pub allowed: bool,
    pub retry_after_ms: u64,
}

#[derive(Debug, Clone, Copy)]
struct Bucket {
    count: u32,
    reset_at_ms: u128,
}

/// Buckets em memória do processo Axum.
#[derive(Debug, Default)]
pub struct RateLimiter {
    buckets: Mutex<HashMap<String, Bucket>>,
}

impl RateLimiter {
    pub fn new() -> Self {
        Self::default()
    }

    /// `serverRateLimit(route, key, limit, windowMs)`.
    pub fn check(&self, route: &str, key: &str, limit: u32, window_ms: u64) -> Decision {
        let now = now_ms();
        let map_key = format!("{route}::{key}");
        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Limpeza oportunista: o Express tem um timer; aqui basta não crescer.
        if buckets.len() > 1024 {
            buckets.retain(|_, bucket| now <= bucket.reset_at_ms);
        }
        match buckets.get_mut(&map_key) {
            None => {
                buckets.insert(
                    map_key,
                    Bucket {
                        count: 1,
                        reset_at_ms: now + u128::from(window_ms),
                    },
                );
                Decision {
                    allowed: true,
                    retry_after_ms: 0,
                }
            }
            Some(bucket) if now > bucket.reset_at_ms => {
                bucket.count = 1;
                bucket.reset_at_ms = now + u128::from(window_ms);
                Decision {
                    allowed: true,
                    retry_after_ms: 0,
                }
            }
            Some(bucket) if bucket.count >= limit => Decision {
                allowed: false,
                retry_after_ms: (bucket.reset_at_ms - now) as u64,
            },
            Some(bucket) => {
                bucket.count += 1;
                Decision {
                    allowed: true,
                    retry_after_ms: 0,
                }
            }
        }
    }
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::RateLimiter;

    #[test]
    fn janela_fixa_permite_o_limite_e_recusa_depois() {
        let limiter = RateLimiter::new();
        for _ in 0..20 {
            assert!(limiter.check("remote/upload", "sess-1", 20, 60_000).allowed);
        }
        let refused = limiter.check("remote/upload", "sess-1", 20, 60_000);
        assert!(!refused.allowed);
        assert!(refused.retry_after_ms > 0 && refused.retry_after_ms <= 60_000);
        // Outra chave tem o próprio bucket.
        assert!(limiter.check("remote/upload", "sess-2", 20, 60_000).allowed);
    }

    #[test]
    fn janela_expirada_reinicia_o_contador() {
        let limiter = RateLimiter::new();
        for _ in 0..2 {
            assert!(limiter.check("route", "key", 2, 1).allowed);
        }
        assert!(!limiter.check("route", "key", 2, 1).allowed);
        std::thread::sleep(std::time::Duration::from_millis(5));
        assert!(limiter.check("route", "key", 2, 1).allowed);
    }
}
