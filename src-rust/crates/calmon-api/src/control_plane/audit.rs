//! Auditoria em memória limitada a 2.000 entradas (fatia 3c do ADR-017).
//!
//! Porte de `recordAuditEntry` de `server/state/serverState.ts`:
//!
//! - mais novo primeiro (o `unshift` do Node), teto de
//!   [`MAX_MEMORY_AUDIT_LOGS`];
//! - `timestamp` informado ou agora; `status` padrão `"recorded"`; `severity`
//!   padrão `"info"`; `action`, `operation` e `resource` preservados como
//!   vieram, inclusive ausentes;
//! - id `aud_<base36(ms)>_<4 hex>`;
//! - o [`AuditSink`] recebe `action = action || operation || "system_event"` e
//!   `resource = resource || action`, a mesma regra do `store.appendAuditLog`;
//! - strings vazias contam como ausentes, porque o Node usa `||` (falsy).
//!
//! A persistência real (SQLite, namespace `audit_logs`) entra na fatia 3d/3e,
//! sob o lease de escrita; aqui existe apenas o teto em memória e o
//! [`AuditSink`] como ponto de extensão, sem abrir conexão nem tocar disco.
//! Nada de conteúdo sensível em log: `details` é repassado sem inspeção, como
//! no Node, e o chamador é quem decide o que gravar.

use std::sync::{Mutex, MutexGuard};

use crate::control_plane::clock::{Clock, IdSource};
use crate::control_plane::types::{AuditEntryInput, AuditRecord};

/// Teto da memória de auditoria (mesmo `MAX_MEMORY_AUDIT_LOGS` do Node).
pub const MAX_MEMORY_AUDIT_LOGS: usize = 2_000;

/// Destino externo de auditoria (`store.appendAuditLog` do Node).
///
/// A fatia 3c não liga SQLite: implementações reais (o `audit_logs` do
/// `calmon-storage`) entram na 3d/3e, sob o lease de escrita. O trait só
/// descreve o contrato síncrono do Node.
pub trait AuditSink: Send + Sync {
    /// Anexa uma linha já normalizada pelos fallbacks de [`AuditLog`].
    fn append(&self, action: &str, actor: &str, resource: &str, detail: &str);
}

/// Linha entregue a um [`AuditSink`] (mesmo formato de `appendAuditLog`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditSinkEntry {
    /// `action || operation || "system_event"`.
    pub action: String,
    /// Ator original da entrada.
    pub actor: String,
    /// `resource || action`.
    pub resource: String,
    /// Detalhe original da entrada.
    pub detail: String,
}

/// [`AuditSink`] em memória para testes.
#[derive(Debug, Default)]
pub struct MemoryAuditSink {
    entries: Mutex<Vec<AuditSinkEntry>>,
}

impl MemoryAuditSink {
    /// Sink vazio.
    pub fn new() -> Self {
        Self::default()
    }

    /// Cópia das linhas recebidas, na ordem de chegada.
    pub fn entries(&self) -> Vec<AuditSinkEntry> {
        self.guard().clone()
    }

    /// Quantidade de linhas recebidas.
    pub fn len(&self) -> usize {
        self.guard().len()
    }

    /// `true` quando nenhuma linha foi recebida.
    pub fn is_empty(&self) -> bool {
        self.guard().is_empty()
    }

    /// Esvazia o sink.
    pub fn clear(&self) {
        self.guard().clear();
    }

    /// Trava tolerando envenenamento: a auditoria não pode sumir por um panic
    /// de outro teste/thread.
    fn guard(&self) -> MutexGuard<'_, Vec<AuditSinkEntry>> {
        match self.entries.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }
}

impl AuditSink for MemoryAuditSink {
    fn append(&self, action: &str, actor: &str, resource: &str, detail: &str) {
        self.guard().push(AuditSinkEntry {
            action: action.to_owned(),
            actor: actor.to_owned(),
            resource: resource.to_owned(),
            detail: detail.to_owned(),
        });
    }
}

/// Log de auditoria em memória, mais novo primeiro.
#[derive(Debug, Clone)]
pub struct AuditLog {
    records: Vec<AuditRecord>,
    limit: usize,
}

impl AuditLog {
    /// Log com o teto do Node ([`MAX_MEMORY_AUDIT_LOGS`]).
    pub fn new() -> Self {
        Self::with_limit(MAX_MEMORY_AUDIT_LOGS)
    }

    /// Log com teto próprio (testes e composições menores).
    ///
    /// `limit == 0` descarta toda entrada, como `MAX_MEMORY_AUDIT_LOGS = 0`
    /// faria no Node.
    pub fn with_limit(limit: usize) -> Self {
        Self {
            records: Vec::new(),
            limit,
        }
    }

    /// Registra a entrada sem destino externo.
    pub fn record(
        &mut self,
        entry: AuditEntryInput,
        clock: &dyn Clock,
        ids: &dyn IdSource,
    ) -> AuditRecord {
        self.record_with_sink(entry, clock, ids, None)
    }

    /// Registra a entrada e, quando houver `sink`, a anexa com os fallbacks do
    /// Node.
    ///
    /// O registro em memória mantém `action`/`operation`/`resource` originais;
    /// os fallbacks valem só para o sink, como em `recordAuditEntry`.
    pub fn record_with_sink(
        &mut self,
        entry: AuditEntryInput,
        clock: &dyn Clock,
        ids: &dyn IdSource,
        sink: Option<&dyn AuditSink>,
    ) -> AuditRecord {
        let AuditEntryInput {
            timestamp,
            actor,
            action,
            operation,
            resource,
            status,
            severity,
            details,
        } = entry;

        let sink_action = first_non_empty(&[action.as_deref(), operation.as_deref()])
            .unwrap_or("system_event")
            .to_owned();
        let sink_resource = first_non_empty(&[resource.as_deref()])
            .map(str::to_owned)
            .unwrap_or_else(|| sink_action.clone());

        let record = AuditRecord {
            id: ids.make_id("aud", clock.now_ms(), 2),
            timestamp: first_non_empty(&[timestamp.as_deref()])
                .map(str::to_owned)
                .unwrap_or_else(|| clock.now_iso()),
            actor,
            action,
            operation,
            resource,
            status: first_non_empty(&[status.as_deref()])
                .unwrap_or("recorded")
                .to_owned(),
            severity: first_non_empty(&[severity.as_deref()])
                .unwrap_or("info")
                .to_owned(),
            details,
        };

        self.records.insert(0, record.clone());
        if self.records.len() > self.limit {
            self.records.truncate(self.limit);
        }

        if let Some(sink) = sink {
            sink.append(&sink_action, &record.actor, &sink_resource, &record.details);
        }

        record
    }

    /// Até `limit` registros, mais novo primeiro (`slice(0, max(0, limit))`).
    pub fn list(&self, limit: usize) -> Vec<AuditRecord> {
        self.records.iter().take(limit).cloned().collect()
    }

    /// Quantidade de registros guardados.
    pub fn len(&self) -> usize {
        self.records.len()
    }

    /// `true` quando não há registros.
    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }

    /// Esvazia a memória de auditoria.
    pub fn clear(&mut self) {
        self.records.clear();
    }
}

impl Default for AuditLog {
    fn default() -> Self {
        Self::new()
    }
}

/// Primeiro valor presente e não vazio, como o `||` do Node.
fn first_non_empty<'a>(values: &[Option<&'a str>]) -> Option<&'a str> {
    values
        .iter()
        .flatten()
        .copied()
        .find(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};

    /// 1_700_000_000_000 em base 36 é `loyw3v28`; ISO correspondente abaixo.
    const NOW_MS: i64 = 1_700_000_000_000;
    const NOW_ISO: &str = "2023-11-14T22:13:20.000Z";

    fn entrada(actor: &str, details: &str) -> AuditEntryInput {
        AuditEntryInput {
            actor: actor.to_owned(),
            details: details.to_owned(),
            ..AuditEntryInput::default()
        }
    }

    #[test]
    fn defaults_seguem_o_node() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut log = AuditLog::new();

        let record = log.record(entrada("ana", "sem campos opcionais"), &clock, &ids);

        assert_eq!(record.status, "recorded");
        assert_eq!(record.severity, "info");
        assert_eq!(record.timestamp, NOW_ISO);
        assert_eq!(record.id, "aud_loyw3v28_0000");
        assert_eq!(record.actor, "ana");
        assert_eq!(record.details, "sem campos opcionais");
        assert_eq!(record.action, None);
        assert_eq!(record.operation, None);
        assert_eq!(record.resource, None);
        assert_eq!(log.len(), 1);
        assert!(!log.is_empty());
        assert_eq!(log.list(1), vec![record]);
    }

    #[test]
    fn timestamp_e_status_informados_prevalecem() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(1);
        let mut log = AuditLog::new();
        let mut entry = entrada("ana", "detalhe");
        entry.timestamp = Some("2024-01-01T00:00:00.000Z".to_owned());
        entry.status = Some("failed".to_owned());
        entry.severity = Some("warn".to_owned());

        let record = log.record(entry, &clock, &ids);

        assert_eq!(record.timestamp, "2024-01-01T00:00:00.000Z");
        assert_eq!(record.status, "failed");
        assert_eq!(record.severity, "warn");
        // A sequência começou em 1: id com 4 dígitos hex.
        assert_eq!(record.id, "aud_loyw3v28_0001");
    }

    #[test]
    fn string_vazia_conta_como_ausente() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut log = AuditLog::new();
        let mut entry = entrada("ana", "detalhe");
        entry.timestamp = Some(String::new());
        entry.status = Some(String::new());
        entry.severity = Some(String::new());

        let record = log.record(entry, &clock, &ids);

        assert_eq!(record.timestamp, NOW_ISO);
        assert_eq!(record.status, "recorded");
        assert_eq!(record.severity, "info");
    }

    #[test]
    fn action_e_operation_ficam_preservadas_no_registro() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut log = AuditLog::new();
        let mut entry = entrada("ana", "detalhe");
        entry.action = Some("files.write".to_owned());
        entry.operation = Some("fs.write".to_owned());
        entry.resource = Some("C:/tmp/a.txt".to_owned());

        let record = log.record(entry, &clock, &ids);

        assert_eq!(record.action.as_deref(), Some("files.write"));
        assert_eq!(record.operation.as_deref(), Some("fs.write"));
        assert_eq!(record.resource.as_deref(), Some("C:/tmp/a.txt"));
    }

    #[test]
    fn sink_recebe_action_e_resource_com_os_fallbacks_do_node() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut log = AuditLog::new();
        let sink = MemoryAuditSink::new();

        // action presente vence; resource ausente cai para a action.
        let mut first = entrada("ana", "um");
        first.action = Some("files.write".to_owned());
        first.operation = Some("fs.write".to_owned());
        log.record_with_sink(first, &clock, &ids, Some(&sink as &dyn AuditSink));

        // action ausente cai para operation; resource presente prevalece.
        let mut second = entrada("bia", "dois");
        second.operation = Some("fs.write".to_owned());
        second.resource = Some("C:/tmp/b.txt".to_owned());
        log.record_with_sink(second, &clock, &ids, Some(&sink as &dyn AuditSink));

        // Sem action nem operation: `system_event`, também como resource.
        let third = entrada("caio", "três");
        log.record_with_sink(third, &clock, &ids, Some(&sink as &dyn AuditSink));

        // action vazia é falsy no Node: cai para operation.
        let mut fourth = entrada("dora", "quatro");
        fourth.action = Some(String::new());
        fourth.operation = Some("fs.read".to_owned());
        log.record_with_sink(fourth, &clock, &ids, Some(&sink as &dyn AuditSink));

        assert_eq!(
            sink.entries(),
            vec![
                AuditSinkEntry {
                    action: "files.write".to_owned(),
                    actor: "ana".to_owned(),
                    resource: "files.write".to_owned(),
                    detail: "um".to_owned(),
                },
                AuditSinkEntry {
                    action: "fs.write".to_owned(),
                    actor: "bia".to_owned(),
                    resource: "C:/tmp/b.txt".to_owned(),
                    detail: "dois".to_owned(),
                },
                AuditSinkEntry {
                    action: "system_event".to_owned(),
                    actor: "caio".to_owned(),
                    resource: "system_event".to_owned(),
                    detail: "três".to_owned(),
                },
                AuditSinkEntry {
                    action: "fs.read".to_owned(),
                    actor: "dora".to_owned(),
                    resource: "fs.read".to_owned(),
                    detail: "quatro".to_owned(),
                },
            ]
        );
        // O registro em memória mantém a action vazia como veio.
        let records = log.list(1);
        assert_eq!(records[0].action.as_deref(), Some(""));
        assert_eq!(records[0].operation.as_deref(), Some("fs.read"));
    }

    #[test]
    fn sem_sink_o_registro_continua_igual() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut log = AuditLog::new();

        let record = log.record_with_sink(entrada("ana", "x"), &clock, &ids, None);

        assert_eq!(record.action, None);
        assert_eq!(log.list(5), vec![record]);
    }

    #[test]
    fn teto_de_duas_mil_entradas() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut log = AuditLog::new();

        for index in 0..MAX_MEMORY_AUDIT_LOGS + 5 {
            log.record(entrada("ana", &format!("evento {index}")), &clock, &ids);
        }

        assert_eq!(log.len(), MAX_MEMORY_AUDIT_LOGS);
        let lista = log.list(MAX_MEMORY_AUDIT_LOGS);
        assert_eq!(lista.len(), MAX_MEMORY_AUDIT_LOGS);
        assert_eq!(
            lista[0].details,
            format!("evento {}", MAX_MEMORY_AUDIT_LOGS + 4)
        );
        assert_eq!(lista[MAX_MEMORY_AUDIT_LOGS - 1].details, "evento 5");
    }

    #[test]
    fn with_limit_menor_corta_o_excedente() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut log = AuditLog::with_limit(2);

        for index in 0..3 {
            log.record(entrada("ana", &format!("evento {index}")), &clock, &ids);
        }

        assert_eq!(log.len(), 2);
        assert_eq!(log.list(2)[0].details, "evento 2");
        assert_eq!(log.list(2)[1].details, "evento 1");
    }

    #[test]
    fn list_respeita_o_limite_e_a_ordem() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut log = AuditLog::new();
        log.record(entrada("ana", "primeiro"), &clock, &ids);
        log.record(entrada("ana", "segundo"), &clock, &ids);
        log.record(entrada("ana", "terceiro"), &clock, &ids);

        assert!(log.list(0).is_empty());
        let dois = log.list(2);
        assert_eq!(dois.len(), 2);
        assert_eq!(dois[0].details, "terceiro");
        assert_eq!(dois[1].details, "segundo");
        assert_eq!(log.list(usize::MAX).len(), 3);
    }

    #[test]
    fn clear_esvazia_o_log() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut log = AuditLog::new();
        log.record(entrada("ana", "a"), &clock, &ids);
        log.record(entrada("ana", "b"), &clock, &ids);

        log.clear();

        assert!(log.is_empty());
        assert_eq!(log.len(), 0);
        assert!(log.list(10).is_empty());
    }
}
