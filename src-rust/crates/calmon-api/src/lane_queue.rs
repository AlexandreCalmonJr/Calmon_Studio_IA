//! Filas seriais por sessão + escritor único, portada de
//! `server/brain/sessionLaneQueue.ts` (classe `SessionLaneQueue`).
//!
//! Origem Node: `server/brain/sessionLaneQueue.ts`. Cadeia portada:
//! `sessionLaneQueue.ts` (fila) → `server/infra/queueAdapter.ts` (modo
//! `sqlite_durable`) e `server/brain/brainRouter.ts`
//! (`laneQueue.setPersistCallback((job) => store.recordLaneJob(job))`) → esta
//! `SessionLaneQueue` em Rust.
//!
//! Mesmo contrato: uma fila serial por sessão (FIFO), sessões diferentes em
//! paralelo, funil global de escritor único para jobs `exclusive_write`,
//! contadores e snapshot no formato do Node. Sem estado global: cada
//! `SessionLaneQueue` tem as próprias lanes e o próprio funil.
//!
//! ## Diferenças declaradas
//!
//! - **Persistência injetada**: `set_persist_callback` recebe um
//!   `Fn(&SessionLaneJob)`; o store (`recordLaneJob`) fica fora deste módulo,
//!   como no Node, onde o `brainRouter.ts` liga a fila ao store.
//! - **`summarize` recebe `&T`** (e é `Fn`): em Rust o resumo é gerado por
//!   empréstimo, sem consumir o resultado que volta ao chamador (o Node chama
//!   o callback uma única vez com o valor).
//! - **Falha da task**: `enqueue` devolve
//!   `Err(LaneTaskError { job, message })` com o job `failed` já persistido; o
//!   Node relança o erro original (o job só é visível no callback).
//! - **Pânico da task** é capturado e vira job `failed` (mesmo caminho de uma
//!   exceção no Node); a fila continua com o próximo job.
//! - **Cortes de texto** (ids, resumo de 260, erro de 300) usam
//!   `slice_utf16`/`is_js_whitespace` do crate, com a semântica de
//!   `String.prototype.slice`/`trim` do JS (o Node pode deixar um surrogate
//!   solto; aqui o par é descartado inteiro).
//! - **Timestamps** ISO 8601 UTC com milissegundos gerados localmente
//!   (`SystemTime`), sem dependência de data.
//! - `exclusive_write` continua com default `true`; o funil é um
//!   `tokio::sync::Mutex` justo (FIFO), equivalente à cadeia de promises.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use futures_util::FutureExt;
use serde::{Deserialize, Serialize};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

use crate::control_plane::domains::text::{is_js_whitespace, slice_utf16};

/// Status de um job de lane (mesma união de `SessionLaneJobModel.status`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LaneJobStatus {
    Pending,
    Running,
    Completed,
    Failed,
}

/// Mesmo shape de `SessionLaneJobModel` (colunas de `session_lane_jobs`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionLaneJob {
    pub id: String,
    pub session_id: String,
    pub workspace_slug: String,
    pub job_type: String,
    pub status: LaneJobStatus,
    pub duration_ms: u64,
    pub summary: String,
    pub error_message: Option<String>,
    pub created_at: String,
    pub finished_at: Option<String>,
}

/// Uma lane no snapshot (`{ session_id, depth, running }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaneSnapshotEntry {
    pub session_id: String,
    pub depth: usize,
    pub running: bool,
}

/// Snapshot da fila (mesmo formato de `LaneSnapshot` no Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaneSnapshot {
    pub active_lanes: usize,
    pub pending_jobs: usize,
    pub total_executed: u64,
    pub lanes: Vec<LaneSnapshotEntry>,
}

/// Resultado de um job concluído com sucesso.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaneJobOutcome<T> {
    pub job: SessionLaneJob,
    pub result: T,
}

/// Falha de um job: o job `failed` (já passado ao callback de persistência) e
/// a mensagem completa do erro.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaneTaskError {
    pub job: SessionLaneJob,
    pub message: String,
}

impl fmt::Display for LaneTaskError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for LaneTaskError {}

type JobDone<T> = Result<LaneJobOutcome<T>, LaneTaskError>;
type PersistCallback = Arc<dyn Fn(&SessionLaneJob) + Send + Sync>;
type BoxedJob = Pin<Box<dyn Future<Output = ()> + Send>>;

/// Metadados imutáveis de um job (equivalentes ao cabeçalho de
/// `SessionLaneJobModel` no momento do enqueue).
#[derive(Debug, Clone)]
struct JobMeta {
    id: String,
    session_id: String,
    workspace_slug: String,
    job_type: String,
    created_at: String,
}

impl JobMeta {
    /// Erro sintético quando o worker some sem responder (runtime desligando).
    fn worker_closed_error(&self) -> LaneTaskError {
        let message = "worker da lane encerrou sem responder ao job.".to_owned();
        LaneTaskError {
            job: failed_job(self, 1, &message),
            message,
        }
    }
}

/// Opções de `enqueue`, equivalentes ao objeto do Node.
///
/// ```ignore
/// queue.enqueue(
///     LaneJobOptions::new("sess-1", "sync", || async { Ok::<_, String>(42) })
///         .with_workspace_slug("meu-workspace")
///         .with_summarize(|value| format!("valor={value}")),
/// );
/// ```
pub struct LaneJobOptions<T, F> {
    session_id: String,
    workspace_slug: String,
    job_type: String,
    exclusive_write: bool,
    task: F,
    summarize: Option<Arc<dyn Fn(&T) -> String + Send + Sync>>,
}

impl<T, F> LaneJobOptions<T, F> {
    /// `exclusiveWrite !== false` no Node: default `true`.
    pub fn new(session_id: impl Into<String>, job_type: impl Into<String>, task: F) -> Self {
        Self {
            session_id: session_id.into(),
            workspace_slug: "default".to_owned(),
            job_type: job_type.into(),
            exclusive_write: true,
            task,
            summarize: None,
        }
    }

    pub fn with_workspace_slug(mut self, workspace_slug: impl Into<String>) -> Self {
        self.workspace_slug = workspace_slug.into();
        self
    }

    pub fn with_exclusive_write(mut self, exclusive_write: bool) -> Self {
        self.exclusive_write = exclusive_write;
        self
    }

    pub fn with_summarize(
        mut self,
        summarize: impl Fn(&T) -> String + Send + Sync + 'static,
    ) -> Self {
        self.summarize = Some(Arc::new(summarize));
        self
    }
}

/// Handle do job: um future que resolve `{ job, result }` ou rejeita com
/// `LaneTaskError` (o `Promise` do Node).
pub struct LaneJobHandle<T> {
    receiver: oneshot::Receiver<JobDone<T>>,
    meta: JobMeta,
}

impl<T> Future for LaneJobHandle<T> {
    type Output = JobDone<T>;

    fn poll(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Self::Output> {
        let this = self.get_mut();
        match Pin::new(&mut this.receiver).poll(context) {
            Poll::Ready(Ok(done)) => Poll::Ready(done),
            Poll::Ready(Err(_)) => Poll::Ready(Err(this.meta.worker_closed_error())),
            Poll::Pending => Poll::Pending,
        }
    }
}

/// Fila serial por sessão com funil de escritor único (equivalente à
/// instância de `SessionLaneQueue` no Node). Clone compartilha a mesma fila.
#[derive(Clone)]
pub struct SessionLaneQueue {
    inner: Arc<Inner>,
}

struct Inner {
    /// Estado das lanes: segura o lock só para mexer na fila/contadores.
    state: Mutex<State>,
    /// Funil global de escritor único (jobs `exclusive_write`).
    writer: AsyncMutex<()>,
    /// Callback de persistência (equivale a `onPersist`).
    persist: Mutex<Option<PersistCallback>>,
}

#[derive(Default)]
struct State {
    lanes: HashMap<String, Lane>,
    /// Ordem de criação das lanes (o `Map` do JS preserva inserção).
    next_seq: u64,
    /// Identidade dos workers (uma lane pode ter worker trocado).
    next_worker: u64,
    total_executed: u64,
}

struct Lane {
    seq: u64,
    /// Jobs enfileirados + o que está rodando (o `laneCounts` do Node).
    depth: usize,
    queue: VecDeque<BoxedJob>,
    /// Worker atual; `None` quando ninguém está drenando a lane.
    worker: Option<u64>,
}

impl SessionLaneQueue {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Inner {
                state: Mutex::new(State::default()),
                writer: AsyncMutex::new(()),
                persist: Mutex::new(None),
            }),
        }
    }

    /// `setPersistCallback`: recebe cada job finalizado (sucesso ou falha).
    pub fn set_persist_callback(&self, callback: impl Fn(&SessionLaneJob) + Send + Sync + 'static) {
        *lock(&self.inner.persist) = Some(Arc::new(callback));
    }

    /// Enfileira a task na lane da sessão. O job entra na fila já nesta
    /// chamada (como no Node); o future devolvido espera o resultado.
    ///
    /// Precisa ser chamado dentro de um runtime Tokio (os workers são
    /// `tokio::spawn`).
    pub fn enqueue<T, F, Fut, E>(&self, options: LaneJobOptions<T, F>) -> LaneJobHandle<T>
    where
        T: Send + 'static,
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Result<T, E>> + Send + 'static,
        E: fmt::Display + Send + 'static,
    {
        let LaneJobOptions {
            session_id,
            workspace_slug,
            job_type,
            exclusive_write,
            task,
            summarize,
        } = options;

        let session_id = normalize_id(&session_id, "global", 80);
        let workspace_slug = normalize_id(&workspace_slug, "default", 48);
        let job_type = normalize_id(&job_type, "task", 64);
        let meta = JobMeta {
            id: generate_job_id(),
            session_id: session_id.clone(),
            workspace_slug,
            job_type,
            created_at: now_iso(),
        };

        let (completion, receiver) = oneshot::channel();
        let job = build_job(
            self.inner.clone(),
            meta.clone(),
            exclusive_write,
            task,
            summarize,
            completion,
        );
        self.push_job(session_id, job);

        LaneJobHandle { receiver, meta }
    }

    /// Snapshot no mesmo formato do Node (lanes na ordem de criação).
    pub fn get_snapshot(&self) -> LaneSnapshot {
        let state = lock(&self.inner.state);
        let mut entries: Vec<(u64, LaneSnapshotEntry)> = state
            .lanes
            .iter()
            .map(|(session_id, lane)| {
                (
                    lane.seq,
                    LaneSnapshotEntry {
                        session_id: session_id.clone(),
                        depth: lane.depth,
                        running: lane.depth > 0,
                    },
                )
            })
            .collect();
        entries.sort_by_key(|(seq, _)| *seq);
        let lanes: Vec<LaneSnapshotEntry> = entries.into_iter().map(|(_, entry)| entry).collect();
        LaneSnapshot {
            active_lanes: lanes.len(),
            pending_jobs: lanes.iter().map(|lane| lane.depth).sum(),
            total_executed: state.total_executed,
            lanes,
        }
    }

    fn push_job(&self, session_id: String, job: BoxedJob) {
        let worker_id = {
            let mut state = lock(&self.inner.state);
            // Só nasce worker se a lane não tiver um drenando.
            let worker_id = match state.lanes.get(&session_id) {
                Some(lane) if lane.worker.is_some() => None,
                _ => {
                    let id = state.next_worker;
                    state.next_worker += 1;
                    Some(id)
                }
            };
            let seq = if state.lanes.contains_key(&session_id) {
                None
            } else {
                let seq = state.next_seq;
                state.next_seq += 1;
                Some(seq)
            };
            let lane = state
                .lanes
                .entry(session_id.clone())
                .or_insert_with(|| Lane {
                    seq: seq.unwrap_or_default(),
                    depth: 0,
                    queue: VecDeque::new(),
                    worker: None,
                });
            if worker_id.is_some() {
                lane.worker = worker_id;
            }
            lane.depth += 1;
            lane.queue.push_back(job);
            worker_id
        };

        if let Some(worker_id) = worker_id {
            tokio::spawn(run_lane(self.inner.clone(), session_id, worker_id));
        }
    }
}

impl Default for SessionLaneQueue {
    fn default() -> Self {
        Self::new()
    }
}

/// Drena uma lane: um job por vez, FIFO. Encerra quando a fila esvazia.
async fn run_lane(inner: Arc<Inner>, session_id: String, worker_id: u64) {
    loop {
        let next = {
            let mut state = lock(&inner.state);
            let Some(lane) = state.lanes.get_mut(&session_id) else {
                return;
            };
            if lane.worker != Some(worker_id) {
                // A lane foi recriada por outro enqueue enquanto este worker
                // encerrava: sair sem disputar a fila mantém uma tarefa por vez.
                return;
            }
            let Some(job) = lane.queue.pop_front() else {
                lane.worker = None;
                if lane.depth == 0 {
                    state.lanes.remove(&session_id);
                }
                return;
            };
            job
        };

        // Um pânico em qualquer ponto do job não derruba a lane.
        if AssertUnwindSafe(next).catch_unwind().await.is_err() {
            // Caminho anormal (pânico fora dos tratados): repara os contadores
            // para o próximo job não ficar preso atrás de um depth fantasma.
            let mut state = lock(&inner.state);
            if let Some(lane) = state.lanes.get_mut(&session_id) {
                lane.depth = lane.depth.saturating_sub(1);
                if lane.depth == 0 {
                    state.lanes.remove(&session_id);
                }
            }
        }
    }
}

/// Monta o future type-erased de um job: executa a task (sob o funil quando
/// `exclusive_write`), constrói o job, persiste e responde pelo canal.
fn build_job<T, F, Fut, E>(
    inner: Arc<Inner>,
    meta: JobMeta,
    exclusive_write: bool,
    task: F,
    summarize: Option<Arc<dyn Fn(&T) -> String + Send + Sync>>,
    completion: oneshot::Sender<JobDone<T>>,
) -> BoxedJob
where
    T: Send + 'static,
    F: FnOnce() -> Fut + Send + 'static,
    Fut: Future<Output = Result<T, E>> + Send + 'static,
    E: fmt::Display + Send + 'static,
{
    Box::pin(async move {
        let started = Instant::now();

        // Funil de escritor único do SQLite: o guard fica até depois da
        // persistência e é liberado mesmo em falha/pânico.
        let writer_guard = if exclusive_write {
            Some(inner.writer.lock().await)
        } else {
            None
        };

        // Task + summarize dentro do mesmo catch: pânico vira job failed.
        let executed = AssertUnwindSafe(async {
            let result = task().await?;
            let summary = match summarize.as_ref() {
                Some(summarize) => Some(slice_utf16(&summarize(&result), 260)),
                None => None,
            };
            Ok::<_, E>((result, summary))
        })
        .catch_unwind()
        .await;

        let done = match executed {
            Ok(Ok((result, summary))) => {
                let duration_ms = elapsed_ms(started);
                let summary = summary.unwrap_or_else(|| {
                    format!("{} concluído em {} ms.", meta.job_type, duration_ms)
                });
                let job = finished_job(&meta, LaneJobStatus::Completed, duration_ms, summary, None);
                finish_job(&inner, &job);
                Ok(LaneJobOutcome { job, result })
            }
            Ok(Err(error)) => {
                let duration_ms = elapsed_ms(started);
                let message = display_message(&error);
                let job = failed_job(&meta, duration_ms, &message);
                finish_job(&inner, &job);
                Err(LaneTaskError { job, message })
            }
            Err(payload) => {
                let duration_ms = elapsed_ms(started);
                let message = panic_message(payload);
                tracing::error!(
                    target: "calmon_api::lane_queue",
                    session_id = %meta.session_id,
                    job_type = %meta.job_type,
                    "task da lane entrou em pânico: {message}"
                );
                let job = failed_job(&meta, duration_ms, &message);
                finish_job(&inner, &job);
                Err(LaneTaskError { job, message })
            }
        };

        drop(writer_guard);
        // Sem interesse no resultado: o job roda mesmo sem ninguém esperando.
        let _ = completion.send(done);
    })
}

/// Contadores + persistência de um job finalizado.
///
/// Ordem do Node dentro do job: `totalExecuted += 1`, persistência e, só
/// depois, a limpeza do `laneCounts` (um microtask depois do promise). Um
/// callback que tire snapshot no meio vê o mesmo que no Node.
fn finish_job(inner: &Inner, job: &SessionLaneJob) {
    {
        let mut state = lock(&inner.state);
        state.total_executed += 1;
    }

    let callback = lock(&inner.persist).clone();
    if let Some(callback) = callback {
        // Falha na persistência de telemetria não quebra a resposta da tarefa.
        let _ = std::panic::catch_unwind(AssertUnwindSafe(|| callback(job)));
    }

    {
        let mut state = lock(&inner.state);
        if let Some(lane) = state.lanes.get_mut(&job.session_id) {
            lane.depth = lane.depth.saturating_sub(1);
            if lane.depth == 0 {
                state.lanes.remove(&job.session_id);
            }
        }
    }
}

fn finished_job(
    meta: &JobMeta,
    status: LaneJobStatus,
    duration_ms: u64,
    summary: String,
    error_message: Option<String>,
) -> SessionLaneJob {
    SessionLaneJob {
        id: meta.id.clone(),
        session_id: meta.session_id.clone(),
        workspace_slug: meta.workspace_slug.clone(),
        job_type: meta.job_type.clone(),
        status,
        duration_ms,
        summary,
        error_message,
        created_at: meta.created_at.clone(),
        finished_at: Some(now_iso()),
    }
}

fn failed_job(meta: &JobMeta, duration_ms: u64, message: &str) -> SessionLaneJob {
    finished_job(
        meta,
        LaneJobStatus::Failed,
        duration_ms,
        format!("Falha em {}", meta.job_type),
        Some(slice_utf16(message, 300)),
    )
}

/// `String(trim).slice(0, max) || fallback`, com o `trim` do JS.
fn normalize_id(value: &str, fallback: &str, max_units: usize) -> String {
    let trimmed = value.trim_matches(is_js_whitespace);
    let sliced = slice_utf16(trimmed, max_units);
    if sliced.is_empty() {
        fallback.to_owned()
    } else {
        sliced
    }
}

/// `String(err?.message || 'Erro interno na execução da fila.')`.
fn display_message(error: &impl fmt::Display) -> String {
    let message = error.to_string();
    if message.is_empty() {
        "Erro interno na execução da fila.".to_owned()
    } else {
        message
    }
}

fn panic_message(payload: Box<dyn std::any::Any + Send>) -> String {
    let payload = payload.as_ref();
    if let Some(message) = payload.downcast_ref::<&str>() {
        (*message).to_owned()
    } else if let Some(message) = payload.downcast_ref::<String>() {
        message.clone()
    } else {
        "pânico na execução da fila.".to_owned()
    }
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis())
        .unwrap_or(u64::MAX)
        .max(1)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0)
}

/// `new Date().toISOString()`: `YYYY-MM-DDTHH:mm:ss.sssZ` (mesmo algoritmo de
/// `routes/auth.rs`, aqui local para não acoplar a um módulo de rotas).
fn now_iso() -> String {
    let millis = i64::try_from(now_ms()).unwrap_or(i64::MAX);
    iso_from_ms(millis)
}

fn iso_from_ms(ms: i64) -> String {
    let seconds = ms.div_euclid(1_000);
    let millis = ms.rem_euclid(1_000);
    let days = seconds.div_euclid(86_400);
    let second_of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        second_of_day / 3_600,
        (second_of_day % 3_600) / 60,
        second_of_day % 60,
    )
}

/// Algoritmo civil de Howard Hinnant (`days` desde 1970-01-01).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = (z - era * 146_097) as u64; // [0, 146096]
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era as i64 + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let mp = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

/// `lane_<millis em base36>_<4 hex>` (mesmo formato do Node).
fn generate_job_id() -> String {
    let mut random = [0u8; 2];
    let _ = getrandom::getrandom(&mut random);
    format!(
        "lane_{}_{:02x}{:02x}",
        base36(now_ms()),
        random[0],
        random[1]
    )
}

fn base36(mut value: u128) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut digits = Vec::new();
    while value > 0 {
        digits.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    digits.reverse();
    String::from_utf8(digits).unwrap_or_else(|_| "0".to_owned())
}

impl std::fmt::Debug for SessionLaneQueue {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("SessionLaneQueue")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tokio::sync::Barrier;

    #[test]
    fn iso_from_ms_reproduz_to_iso_string() {
        assert_eq!(iso_from_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_from_ms(1_700_000_000_123), "2023-11-14T22:13:20.123Z");
    }

    #[test]
    fn normaliza_ids_como_o_node() {
        assert_eq!(normalize_id("  ", "global", 80), "global");
        assert_eq!(normalize_id(" sess-1 ", "global", 80), "sess-1");
        assert_eq!(normalize_id("😀abcdef", "", 2), "😀");
    }

    #[tokio::test]
    async fn fifo_por_sessao_e_uma_tarefa_por_vez() {
        let queue = SessionLaneQueue::new();
        let order = Arc::new(Mutex::new(Vec::new()));
        let concurrent = Arc::new(AtomicUsize::new(0));
        let max_concurrent = Arc::new(AtomicUsize::new(0));

        let mut handles = Vec::new();
        for value in 0..3u32 {
            let order = order.clone();
            let concurrent = concurrent.clone();
            let max_concurrent = max_concurrent.clone();
            let handle = queue.enqueue(LaneJobOptions::new("sess-fifo", "task", move || {
                let order = order.clone();
                let concurrent = concurrent.clone();
                let max_concurrent = max_concurrent.clone();
                async move {
                    let now = concurrent.fetch_add(1, Ordering::SeqCst) + 1;
                    max_concurrent.fetch_max(now, Ordering::SeqCst);
                    order.lock().unwrap().push(value);
                    // Ponto de troca: se houvesse paralelismo, intercalaria.
                    tokio::task::yield_now().await;
                    order.lock().unwrap().push(value);
                    concurrent.fetch_sub(1, Ordering::SeqCst);
                    Ok::<_, String>(value)
                }
            }));
            handles.push(handle);
        }

        for handle in handles {
            assert!(handle.await.expect("job concluído").job.status == LaneJobStatus::Completed);
        }

        assert_eq!(*order.lock().unwrap(), vec![0, 0, 1, 1, 2, 2]);
        assert_eq!(max_concurrent.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn sessoes_diferentes_rodam_em_paralelo() {
        let queue = SessionLaneQueue::new();
        let barrier = Arc::new(Barrier::new(2));

        let mut handles = Vec::new();
        for session in ["sess-a", "sess-b"] {
            let barrier = barrier.clone();
            handles.push(
                queue.enqueue(
                    LaneJobOptions::new(session, "task", move || {
                        let barrier = barrier.clone();
                        async move {
                            // Só libera com as duas lanes rodando ao mesmo tempo.
                            let _ = barrier.wait().await;
                            Ok::<_, String>(session)
                        }
                    })
                    .with_exclusive_write(false),
                ),
            );
        }

        // join! polla os dois handles juntos; timeout evita travar o teste.
        let mut first = handles.remove(0);
        let mut second = handles.remove(0);
        let (first, second) = tokio::join!(
            tokio::time::timeout(Duration::from_secs(5), &mut first),
            tokio::time::timeout(Duration::from_secs(5), &mut second),
        );
        assert_eq!(first.unwrap().unwrap().result, "sess-a");
        assert_eq!(second.unwrap().unwrap().result, "sess-b");
    }

    #[tokio::test]
    async fn snapshot_conta_lanes_e_jobs() {
        let queue = SessionLaneQueue::new();
        let gate = Arc::new(tokio::sync::Notify::new());
        let started = Arc::new(tokio::sync::Notify::new());

        let first = queue.enqueue(LaneJobOptions::new("sess-snap", "job_longo", {
            let gate = gate.clone();
            let started = started.clone();
            move || {
                let gate = gate.clone();
                let started = started.clone();
                async move {
                    started.notify_one();
                    gate.notified().await;
                    Ok::<_, String>(())
                }
            }
        }));
        let second = queue.enqueue(LaneJobOptions::new("sess-snap", "job_curto", || async {
            Ok::<_, String>(())
        }));

        started.notified().await;
        let snapshot = queue.get_snapshot();
        assert_eq!(snapshot.active_lanes, 1);
        assert_eq!(snapshot.pending_jobs, 2);
        assert_eq!(snapshot.total_executed, 0);
        assert_eq!(
            snapshot.lanes,
            vec![LaneSnapshotEntry {
                session_id: "sess-snap".to_owned(),
                depth: 2,
                running: true,
            }]
        );

        gate.notify_one();
        first.await.unwrap();
        second.await.unwrap();

        let snapshot = queue.get_snapshot();
        assert_eq!(snapshot.active_lanes, 0);
        assert_eq!(snapshot.pending_jobs, 0);
        assert_eq!(snapshot.total_executed, 2);
        assert!(snapshot.lanes.is_empty());
    }

    #[tokio::test]
    async fn job_com_erro_vira_failed_e_a_fila_continua() {
        let queue = SessionLaneQueue::new();

        let failed = queue.enqueue(LaneJobOptions::new("sess-erro", "job_ruim", || async {
            Err::<(), _>("boom")
        }));
        let error = failed.await.expect_err("task com erro rejeita");
        assert_eq!(error.job.status, LaneJobStatus::Failed);
        assert_eq!(error.job.summary, "Falha em job_ruim");
        assert_eq!(error.job.error_message.as_deref(), Some("boom"));
        assert_eq!(error.message, "boom");
        assert!(error.job.finished_at.is_some());

        // O erro do job anterior não pode travar a mesma lane.
        let next = queue.enqueue(LaneJobOptions::new("sess-erro", "job_bom", || async {
            Ok::<_, String>(7)
        }));
        assert_eq!(next.await.unwrap().result, 7);
        assert_eq!(queue.get_snapshot().total_executed, 2);
    }

    #[tokio::test]
    async fn persist_callback_recebe_o_job_e_summarize_e_respeitado() {
        let queue = SessionLaneQueue::new();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let recorded_in_callback = recorded.clone();
        queue.set_persist_callback(move |job| {
            recorded_in_callback.lock().unwrap().push(job.clone());
        });

        let outcome = queue
            .enqueue(
                LaneJobOptions::new("sess-persist", "job_resumo", || async {
                    Ok::<_, String>(42u32)
                })
                .with_workspace_slug("workspace-x")
                .with_summarize(|value| format!("valor={value}")),
            )
            .await
            .unwrap();
        assert_eq!(outcome.result, 42);
        assert_eq!(outcome.job.summary, "valor=42");

        // Sem summarize, o resumo padrão é `<jobType> concluído em <n> ms.`.
        let default_summary = queue
            .enqueue(LaneJobOptions::new(
                "sess-persist",
                "job_padrao",
                || async { Ok::<_, String>(()) },
            ))
            .await
            .unwrap();
        assert!(default_summary
            .job
            .summary
            .starts_with("job_padrao concluído em "));

        let recorded = recorded.lock().unwrap();
        assert_eq!(recorded.len(), 2);
        let job = &recorded[0];
        assert!(job.id.starts_with("lane_"));
        assert_eq!(job.session_id, "sess-persist");
        assert_eq!(job.workspace_slug, "workspace-x");
        assert_eq!(job.job_type, "job_resumo");
        assert_eq!(job.status, LaneJobStatus::Completed);
        assert!(job.duration_ms >= 1);
        assert!(job.error_message.is_none());
        assert!(job.created_at.ends_with('Z'));
        assert!(job
            .finished_at
            .as_deref()
            .unwrap_or_default()
            .ends_with('Z'));
        assert_eq!(recorded[1].status, LaneJobStatus::Completed);
    }
}
