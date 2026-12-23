//! Daemon 24/7 do agendador (`PersistentSchedulerService` do Node).
//!
//! O estado em memória é o mesmo `getDaemonStatus()` do Express:
//! `running`, `interval_ms`, `started_at`, `last_tick_at`, `tick_count`,
//! `due_executed_count`, `in_flight_jobs` e `last_error`. O `in_flight_jobs`
//! vem do conjunto de execuções do processo ([`crate::routes::brain`]), que já
//! é a trava anti-duplicação do tick e do disparo manual.
//!
//! O loop mora em `routes::brain` (é ele que executa as rotinas); este módulo
//! guarda só o estado compartilhado entre as rotas e o loop, o clamp do
//! intervalo (2 s..5 min, como o Node) e a geração que encerra a tarefa antiga
//! quando o toggle desliga ou religa o daemon.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};

use super::clock::{format_iso_ms, system_now_ms};

/// `startDaemon(30_000)` do `brainRouter.ts`.
pub const DEFAULT_INTERVAL_MS: u64 = 30_000;
/// `Math.max(2_000, ...)` do Node.
pub const MIN_INTERVAL_MS: u64 = 2_000;
/// `Math.min(300_000, ...)` do Node.
pub const MAX_INTERVAL_MS: u64 = 300_000;

#[derive(Default)]
struct Inner {
    running: bool,
    interval_ms: u64,
    started_at: Option<String>,
    last_tick_at: Option<String>,
    tick_count: u64,
    due_executed_count: u64,
    last_error: Option<String>,
}

/// Estado do daemon 24/7 compartilhado pelo processo.
pub struct SchedulerDaemon {
    inner: Mutex<Inner>,
    /// Incrementada a cada start/stop: o loop só continua se a geração for a
    /// dele (equivale ao `clearInterval` do Node para a tarefa antiga).
    generation: AtomicU64,
}

impl Default for SchedulerDaemon {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner {
                interval_ms: DEFAULT_INTERVAL_MS,
                ..Inner::default()
            }),
            generation: AtomicU64::new(0),
        }
    }
}

impl std::fmt::Debug for SchedulerDaemon {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let inner = self.lock();
        f.debug_struct("SchedulerDaemon")
            .field("running", &inner.running)
            .field("interval_ms", &inner.interval_ms)
            .field("tick_count", &inner.tick_count)
            .finish_non_exhaustive()
    }
}

impl SchedulerDaemon {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// `startDaemon(intervalMs)`: clampa o intervalo e não reinicia um daemon
    /// já rodando. Devolve `true` quando ESTA chamada iniciou o loop.
    pub fn start(&self, interval_ms: u64) -> bool {
        let safe = interval_ms.clamp(MIN_INTERVAL_MS, MAX_INTERVAL_MS);
        let mut inner = self.lock();
        if inner.running {
            return false;
        }
        inner.running = true;
        inner.interval_ms = safe;
        inner.started_at = Some(format_iso_ms(system_now_ms()));
        inner.last_error = None;
        self.generation.fetch_add(1, Ordering::SeqCst);
        true
    }

    /// `stopDaemon()`. Devolve `true` quando havia um daemon rodando.
    pub fn stop(&self) -> bool {
        let mut inner = self.lock();
        let was_running = inner.running;
        inner.running = false;
        self.generation.fetch_add(1, Ordering::SeqCst);
        was_running
    }

    pub fn is_running(&self) -> bool {
        self.lock().running
    }

    pub fn interval_ms(&self) -> u64 {
        self.lock().interval_ms
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// O loop desta geração ainda é o dono e continua ligado.
    pub fn is_current(&self, generation: u64) -> bool {
        if self.generation.load(Ordering::SeqCst) != generation {
            return false;
        }
        self.lock().running
    }

    /// Início de um ciclo (`tickDueJobs` incrementa antes de executar).
    pub fn begin_tick(&self) {
        let mut inner = self.lock();
        inner.tick_count += 1;
        inner.last_tick_at = Some(format_iso_ms(system_now_ms()));
    }

    /// Fim de um ciclo: soma as execuções e guarda o último erro (o Node só
    /// sobrescreve `lastError` quando há erro; sucesso não limpa).
    pub fn finish_tick(&self, executed: u64, last_error: Option<String>) {
        let mut inner = self.lock();
        inner.due_executed_count += executed;
        if let Some(error) = last_error {
            inner.last_error = Some(error);
        }
    }

    /// `getDaemonStatus()` (+ o tamanho do conjunto de execuções do processo).
    pub fn status_json(&self, in_flight_jobs: usize) -> Value {
        let inner = self.lock();
        json!({
            "running": inner.running,
            "interval_ms": inner.interval_ms,
            "started_at": inner.started_at,
            "last_tick_at": inner.last_tick_at,
            "tick_count": inner.tick_count,
            "due_executed_count": inner.due_executed_count,
            "in_flight_jobs": in_flight_jobs,
            "last_error": inner.last_error,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_clampa_intervalo_e_nao_reinicia() {
        let daemon = SchedulerDaemon::new();
        assert!(!daemon.is_running());
        assert!(daemon.start(1));
        assert_eq!(daemon.interval_ms(), MIN_INTERVAL_MS);
        let generation = daemon.generation();
        assert!(!daemon.start(60_000));
        assert_eq!(daemon.interval_ms(), MIN_INTERVAL_MS);
        assert_eq!(daemon.generation(), generation);
        assert!(daemon.is_current(generation));
        assert!(daemon.stop());
        assert!(!daemon.is_running());
        assert!(!daemon.is_current(generation));
        assert!(!daemon.stop());
        assert!(daemon.start(999_999));
        assert_eq!(daemon.interval_ms(), MAX_INTERVAL_MS);
    }

    #[test]
    fn status_e_contadores_no_formato_do_node() {
        let daemon = SchedulerDaemon::new();
        let status = daemon.status_json(2);
        assert_eq!(status["running"], false);
        assert_eq!(status["interval_ms"], 30_000);
        assert_eq!(status["in_flight_jobs"], 2);
        assert!(status.get("note").is_none());
        daemon.start(30_000);
        daemon.begin_tick();
        daemon.finish_tick(3, Some("falhou".to_owned()));
        daemon.begin_tick();
        daemon.finish_tick(1, None);
        let status = daemon.status_json(0);
        assert_eq!(status["tick_count"], 2);
        assert_eq!(status["due_executed_count"], 4);
        // Sucesso não limpa o último erro (como o Node).
        assert_eq!(status["last_error"], "falhou");
        assert!(status["started_at"].is_string());
        assert!(status["last_tick_at"].is_string());
    }
}
