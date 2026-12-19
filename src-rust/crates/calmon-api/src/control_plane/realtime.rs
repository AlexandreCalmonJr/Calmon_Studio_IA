//! Barramento em tempo real do Axum (clientes WS, broadcast e alvo).
//!
//! Origem Node: `realtimeClients`, `broadcastRealtimeEvent` e
//! `sendRealtimeEventToTarget` em `server/state/telemetryLogger.ts`, usados
//! pelo `/ws` de `server.ts:3691-3835` (registro no `connection`, remoção no
//! `close`). A cadeia portada é `frontdoor/ws_protocol.rs` (codec de frames) →
//! `frontdoor/ws.rs` (servidor nativo) → este hub (registro e entrega).
//!
//! O quadro entregue é o mesmo do Node: `{ type, payload, timestamp }`, com
//! `timestamp` em ISO-8601 UTC (`new Date().toISOString()`).
//!
//! Diferenças declaradas:
//! - cada cliente é `{ id, username, session_id, canal mpsc de envio }` em vez
//!   do `Set<WebSocket>` do Node; o id vem de um contador interno do hub;
//! - a revalidação de sessão a cada entrega (`setRealtimeClientValidator` do
//!   Node) fica com o chamador: o hub não lê o SQLite nem fecha sockets;
//! - `broadcast`/`send_to_target` devolvem a contagem de entregas (o Node não
//!   devolve nada), útil para testes e telemetria;
//! - sem estado global: o hub é um campo do `AppState`;
//! - nenhum log de conteúdo: o hub não registra quadros nem payloads.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tokio::sync::mpsc;

/// Identidade observável de um cliente conectado (sem o canal de envio).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RealtimeClientInfo {
    pub id: u64,
    pub username: Option<String>,
    pub session_id: Option<String>,
}

/// Alvo de `send_to_target`: a sessão declarada vence o usuário (regra do Node).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RealtimeTarget {
    pub session_id: Option<String>,
    pub username: Option<String>,
}

struct RegisteredClient {
    info: RealtimeClientInfo,
    sender: mpsc::UnboundedSender<String>,
}

/// Barramento de clientes WebSocket do processo, seguro para uso concorrente.
///
/// Cada entrega serializa o quadro uma vez e escreve no canal do cliente; o
/// canal é consumido pela tarefa de escrita do `/ws`. Clientes com o canal
/// fechado são removidos na próxima entrega.
pub struct RealtimeHub {
    clients: Mutex<HashMap<u64, RegisteredClient>>,
    next_id: AtomicU64,
}

impl Default for RealtimeHub {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Debug for RealtimeHub {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RealtimeHub")
            .field("clients", &self.client_count())
            .finish()
    }
}

impl RealtimeHub {
    pub fn new() -> Self {
        Self {
            clients: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<u64, RegisteredClient>> {
        // Um panic em outra tarefa não pode derrubar o barramento inteiro.
        self.clients
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Registra um cliente e devolve o id atribuído. O canal recebe quadros
    /// JSON já serializados (`{type, payload, timestamp}`).
    pub fn register(
        &self,
        username: Option<String>,
        session_id: Option<String>,
        sender: mpsc::UnboundedSender<String>,
    ) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        self.lock().insert(
            id,
            RegisteredClient {
                info: RealtimeClientInfo {
                    id,
                    username,
                    session_id,
                },
                sender,
            },
        );
        id
    }

    /// Remove o cliente. `false` quando o id já não estava registrado.
    pub fn unregister(&self, id: u64) -> bool {
        self.lock().remove(&id).is_some()
    }

    pub fn client_count(&self) -> usize {
        self.lock().len()
    }

    /// Cópia ordenada por id da identidade dos clientes registrados.
    pub fn clients_snapshot(&self) -> Vec<RealtimeClientInfo> {
        let mut snapshot: Vec<RealtimeClientInfo> =
            self.lock().values().map(|client| client.info.clone()).collect();
        snapshot.sort_by_key(|info| info.id);
        snapshot
    }

    /// Entrega o quadro a todos os clientes. Devolve quantos canais aceitaram.
    pub fn broadcast(&self, event_type: &str, payload: Value) -> usize {
        self.deliver(None, event_type, &payload)
    }

    /// Entrega o quadro só aos clientes que casam com o alvo (mesma regra do
    /// `sendRealtimeEventToTarget`: sessão declarada vence usuário).
    pub fn send_to_target(
        &self,
        target: &RealtimeTarget,
        event_type: &str,
        payload: Value,
    ) -> usize {
        self.deliver(Some(target), event_type, &payload)
    }

    fn deliver(
        &self,
        target: Option<&RealtimeTarget>,
        event_type: &str,
        payload: &Value,
    ) -> usize {
        let frame = realtime_frame(event_type, payload);
        let mut clients = self.lock();
        let mut closed = Vec::new();
        let mut delivered = 0;
        for (id, client) in clients.iter() {
            if let Some(target) = target {
                if !target_matches(target, &client.info) {
                    continue;
                }
            }
            match client.sender.send(frame.clone()) {
                Ok(()) => delivered += 1,
                Err(_) => closed.push(*id),
            }
        }
        for id in closed {
            clients.remove(&id);
        }
        delivered
    }
}

fn target_matches(target: &RealtimeTarget, info: &RealtimeClientInfo) -> bool {
    if let Some(session_id) = target
        .session_id
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        return info.session_id.as_deref() == Some(session_id);
    }
    match target
        .username
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        Some(username) => info.username.as_deref() == Some(username),
        None => false,
    }
}

/// Quadro do contrato realtime: `{ type, payload, timestamp }`.
fn realtime_frame(event_type: &str, payload: &Value) -> String {
    json!({
        "type": event_type,
        "payload": payload,
        "timestamp": now_iso8601(),
    })
    .to_string()
}

/// Instante atual em ISO-8601 UTC com milissegundos, igual ao
/// `new Date().toISOString()` do Node.
pub(crate) fn now_iso8601() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0);
    iso8601_from_millis(millis)
}

/// Formata milissegundos desde a epoch em `YYYY-MM-DDTHH:MM:SS.mmmZ`.
fn iso8601_from_millis(millis: i64) -> String {
    let seconds = millis.div_euclid(1000);
    let millis_part = millis.rem_euclid(1000);
    let days = seconds.div_euclid(86_400);
    let second_of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = second_of_day / 3_600;
    let minute = (second_of_day % 3_600) / 60;
    let second = second_of_day % 60;
    format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis_part:03}Z"
    )
}

/// Data civil (ano, mês, dia) a partir dos dias desde 1970-01-01.
///
/// Algoritmo `civil_from_days` de Howard Hinnant (público domínio), deslocado
/// para a epoch Unix; sem dependência de crate de data/hora.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097; // [0, 146096]
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_prime + 2) / 5 + 1) as u32;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    } as u32;
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp_iso_8601_igual_ao_to_iso_string() {
        assert_eq!(iso8601_from_millis(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            iso8601_from_millis(1_700_000_000_000),
            "2023-11-14T22:13:20.000Z"
        );
        assert_eq!(
            iso8601_from_millis(1_700_000_000_123),
            "2023-11-14T22:13:20.123Z"
        );
        // 29 de fevereiro de 2024 (ano bissexto) e um instante antes da epoch.
        assert_eq!(
            iso8601_from_millis(1_709_251_199_999),
            "2024-02-29T23:59:59.999Z"
        );
        assert_eq!(iso8601_from_millis(-1), "1969-12-31T23:59:59.999Z");
    }

    #[tokio::test]
    async fn broadcast_entrega_a_todos_e_snapshot_reflete_registro() {
        let hub = RealtimeHub::new();
        let (tx_a, mut rx_a) = mpsc::unbounded_channel();
        let (tx_b, mut rx_b) = mpsc::unbounded_channel();
        let id_a = hub.register(Some("ana".into()), Some("sess-a".into()), tx_a);
        let id_b = hub.register(Some("beto".into()), Some("sess-b".into()), tx_b);

        assert_eq!(hub.broadcast("workflow_progress", json!({"run": "r1"})), 2);
        for rx in [&mut rx_a, &mut rx_b] {
            let frame: Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
            assert_eq!(frame["type"], "workflow_progress");
            assert_eq!(frame["payload"]["run"], "r1");
            assert!(frame["timestamp"].as_str().unwrap().ends_with('Z'));
        }

        let snapshot = hub.clients_snapshot();
        assert_eq!(snapshot.len(), 2);
        assert_eq!(snapshot[0].id, id_a);
        assert_eq!(snapshot[0].username.as_deref(), Some("ana"));
        assert_eq!(snapshot[1].id, id_b);

        assert!(hub.unregister(id_a));
        assert!(!hub.unregister(id_a));
        assert_eq!(hub.client_count(), 1);
    }

    #[tokio::test]
    async fn send_to_target_casa_sessao_ou_usuario_como_o_node() {
        let hub = RealtimeHub::new();
        let (tx_a, mut rx_a) = mpsc::unbounded_channel();
        let (tx_b, mut rx_b) = mpsc::unbounded_channel();
        hub.register(Some("ana".into()), Some("sess-a".into()), tx_a);
        hub.register(Some("beto".into()), Some("sess-b".into()), tx_b);

        // Sessão declarada vence o usuário: só o cliente da sessão recebe.
        let delivered = hub.send_to_target(
            &RealtimeTarget {
                session_id: Some("sess-b".into()),
                username: Some("ana".into()),
            },
            "alvo",
            json!({"n": 1}),
        );
        assert_eq!(delivered, 1);
        assert!(rx_b.recv().await.is_some());
        assert!(rx_a.try_recv().is_err());

        // Sem sessão, casa pelo username.
        let delivered = hub.send_to_target(
            &RealtimeTarget {
                session_id: None,
                username: Some("ana".into()),
            },
            "alvo_usuario",
            json!({}),
        );
        assert_eq!(delivered, 1);
        let frame: Value = serde_json::from_str(&rx_a.recv().await.unwrap()).unwrap();
        assert_eq!(frame["type"], "alvo_usuario");

        // Alvo vazio não casa com ninguém.
        assert_eq!(
            hub.send_to_target(&RealtimeTarget::default(), "x", json!({})),
            0
        );
    }

    #[tokio::test]
    async fn canal_fechado_remove_o_cliente_na_proxima_entrega() {
        let hub = RealtimeHub::new();
        let (tx, rx) = mpsc::unbounded_channel();
        hub.register(None, None, tx);
        drop(rx);

        assert_eq!(hub.broadcast("evento", json!({})), 0);
        assert_eq!(hub.client_count(), 0);
    }
}
