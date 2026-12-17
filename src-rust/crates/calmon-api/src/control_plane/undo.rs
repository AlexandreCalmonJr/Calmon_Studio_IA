//! Ledger de undo em memória, limitado a 100 entradas (fatia 3c do ADR-017).
//!
//! Porte de `server/control-plane/undoLedger.ts`. Cada escrita reversível
//! registra a operação inversa; o histórico serve para "desfazer" por voz, para
//! a trilha de passos da UI e para auditoria.
//!
//! Contrato:
//!
//! - mais novo primeiro (o `unshift` do Node), com teto de [`MAX_ENTRIES`];
//! - sem estado global: o ledger é um valor comum, criado por quem chama (o
//!   array `ledger` do Node vira o campo interno deste tipo);
//! - a ação de undo é tipada ([`UndoAction`]); onde o Node aceita
//!   `() => Promise<void> | void`, o chamador Rust envolve o corpo em
//!   `async move { ... }` e devolve `Ok(())` ou `Err(mensagem)`;
//! - a ação é `Fn` (não `FnOnce`) e o ledger a executa no máximo uma vez por
//!   entrada: sucesso grava `undone_at`, falha devolve a mensagem e deixa a
//!   entrada desfazível de novo (retry), exatamente como `performUndo`;
//! - ids e `created_at` vêm de [`Clock`]/[`IdSource`] injetados no registro;
//!   `undone_at` usa o [`SystemClock`] porque `performUndo` no Node lê
//!   `nowIso()` direto. [`UndoLedger::perform_with_clock`] existe para os
//!   testes que precisam do carimbo determinístico.

use std::fmt;
use std::future::Future;
use std::pin::Pin;

use serde::{Deserialize, Serialize};

use crate::control_plane::clock::{Clock, IdSource, SystemClock};
use crate::control_plane::types::UndoEntryView;

/// Teto do ledger em memória (mesmo `MAX_ENTRIES` do Node).
pub const MAX_ENTRIES: usize = 100;

/// Futuro devolvido por uma ação de undo.
pub type UndoFuture = Pin<Box<dyn Future<Output = Result<(), String>> + Send>>;

/// Ação inversa de uma escrita reversível.
///
/// Equivale a `() => Promise<void> | void` do Node: o chamador captura o que
/// precisar e devolve `Ok(())` no sucesso ou `Err(mensagem)` na falha. Como o
/// tipo é `Fn`, a implementação deve ser idempotente o bastante para tolerar
/// uma eventual reexecução após falha — o ledger só garante que uma entrada
/// desfeita com sucesso (`undone_at` preenchido) nunca chama a ação de novo.
pub type UndoAction = Box<dyn Fn() -> UndoFuture + Send + Sync>;

/// Resultado de um undo (`{ ok, entry?, error? }` de `performUndo`/`undoLatest`).
///
/// `entry` acompanha a falha quando a entrada existe (`already_undone` e erro
/// da ação); `undo_not_found` e `undo_empty` vêm sem entrada, como no Node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoOutcome {
    /// `true` somente quando a ação rodou e `undone_at` foi gravado.
    pub ok: bool,
    /// Estado da entrada no momento do resultado.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry: Option<UndoEntryView>,
    /// Código (`undo_not_found`, `already_undone`, `undo_empty`, `undo_failed`)
    /// ou mensagem devolvida pela ação.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl UndoOutcome {
    /// Falha sem entrada (entrada inexistente ou ledger vazio).
    fn failure(code: &str) -> Self {
        Self {
            ok: false,
            entry: None,
            error: Some(code.to_owned()),
        }
    }
}

/// Entrada interna: a visão pública mais a ação que não sai do ledger.
struct LedgerEntry {
    view: UndoEntryView,
    action: UndoAction,
}

/// Ledger de undo em memória, mais novo primeiro.
pub struct UndoLedger {
    entries: Vec<LedgerEntry>,
    limit: usize,
}

impl UndoLedger {
    /// Ledger com o teto do Node ([`MAX_ENTRIES`]).
    pub fn new() -> Self {
        Self::with_limit(MAX_ENTRIES)
    }

    /// Ledger com teto próprio (testes e composições menores).
    ///
    /// `limit == 0` descarta toda entrada registrada, como `MAX_ENTRIES = 0`
    /// faria no Node.
    pub fn with_limit(limit: usize) -> Self {
        Self {
            entries: Vec::new(),
            limit,
        }
    }

    /// Registra uma ação inversa e devolve a entrada criada.
    ///
    /// Id no formato do Node (`undo_<base36(ms)>_<6 hex>`) e `created_at` do
    /// relógio injetado; a entrada entra na frente e o excedente é cortado.
    pub fn register(
        &mut self,
        capability_id: &str,
        actor: &str,
        label: &str,
        action: UndoAction,
        clock: &dyn Clock,
        ids: &dyn IdSource,
    ) -> UndoEntryView {
        let view = UndoEntryView {
            id: ids.make_id("undo", clock.now_ms(), 3),
            capability_id: capability_id.to_owned(),
            actor: actor.to_owned(),
            label: label.to_owned(),
            created_at: clock.now_iso(),
            undone_at: None,
        };
        // A visão devolvida é a da entrada recém-criada, mesmo quando o teto a
        // descarta (`with_limit(0)`), como o objeto devolvido por
        // `registerUndo` antes do corte no Node.
        self.entries.insert(
            0,
            LedgerEntry {
                view: view.clone(),
                action,
            },
        );
        if self.entries.len() > self.limit {
            self.entries.truncate(self.limit);
        }
        view
    }

    /// Até `limit` entradas, mais novo primeiro (`slice(0, max(0, limit))`).
    pub fn list(&self, limit: usize) -> Vec<UndoEntryView> {
        self.entries
            .iter()
            .take(limit)
            .map(|entry| entry.view.clone())
            .collect()
    }

    /// Entrada pelo id, ou `None` quando não existe (`getUndo`).
    pub fn get(&self, id: &str) -> Option<UndoEntryView> {
        self.entries
            .iter()
            .find(|entry| entry.view.id == id)
            .map(|entry| entry.view.clone())
    }

    /// Quantidade de entradas guardadas.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// `true` quando não há entradas.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Esvazia o ledger (`clearUndoLedger`).
    pub fn clear(&mut self) {
        self.entries.clear();
    }

    /// Desfaz a entrada `id` com o [`SystemClock`] carimbando `undone_at`.
    pub async fn perform(&mut self, id: &str) -> UndoOutcome {
        self.perform_with_clock(id, &SystemClock).await
    }

    /// Desfaz a entrada `id` carimbando `undone_at` com `clock`.
    ///
    /// Erros: `undo_not_found` (id desconhecido), `already_undone` (entrada já
    /// desfeita, devolvida intacta) e a mensagem da ação (ou `undo_failed`
    /// quando ela vem vazia). Em falha da ação a entrada continua desfazível,
    /// como no Node.
    pub async fn perform_with_clock(&mut self, id: &str, clock: &dyn Clock) -> UndoOutcome {
        let index = match self.entries.iter().position(|entry| entry.view.id == id) {
            Some(index) => index,
            None => return UndoOutcome::failure("undo_not_found"),
        };
        let Some(entry) = self.entries.get(index) else {
            return UndoOutcome::failure("undo_not_found");
        };
        if entry.view.undone_at.is_some() {
            return UndoOutcome {
                ok: false,
                entry: Some(entry.view.clone()),
                error: Some("already_undone".to_owned()),
            };
        }

        // A ação roda antes de qualquer mutação: o empréstimo termina quando o
        // futuro é criado e o `await` não segura o ledger.
        let future = (entry.action)();
        let result = future.await;

        match result {
            Ok(()) => {
                let undone_at = clock.now_iso();
                let Some(entry) = self.entries.get_mut(index) else {
                    return UndoOutcome::failure("undo_not_found");
                };
                entry.view.undone_at = Some(undone_at);
                UndoOutcome {
                    ok: true,
                    entry: Some(entry.view.clone()),
                    error: None,
                }
            }
            Err(message) => {
                let error = if message.trim().is_empty() {
                    "undo_failed".to_owned()
                } else {
                    message
                };
                UndoOutcome {
                    ok: false,
                    entry: self.entries.get(index).map(|entry| entry.view.clone()),
                    error: Some(error),
                }
            }
        }
    }

    /// Desfaz a entrada mais recente ainda não desfeita (`undoLatest`).
    pub async fn latest(&mut self) -> UndoOutcome {
        self.latest_with_clock(&SystemClock).await
    }

    /// Como [`UndoLedger::latest`], com `clock` carimbando `undone_at`.
    ///
    /// Ledger vazio ou só com entradas desfeitas devolve `undo_empty`.
    pub async fn latest_with_clock(&mut self, clock: &dyn Clock) -> UndoOutcome {
        let id = self
            .entries
            .iter()
            .find(|entry| entry.view.undone_at.is_none())
            .map(|entry| entry.view.id.clone());
        match id {
            Some(id) => self.perform_with_clock(&id, clock).await,
            None => UndoOutcome::failure("undo_empty"),
        }
    }
}

impl Default for UndoLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Debug for UndoLedger {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("UndoLedger")
            .field("len", &self.entries.len())
            .field("limit", &self.limit)
            .finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};

    /// 1_700_000_000_000 em base 36 é `loyw3v28`; ISO correspondente abaixo.
    const NOW_MS: i64 = 1_700_000_000_000;
    const NOW_ISO: &str = "2023-11-14T22:13:20.000Z";

    fn ok_action(calls: Arc<AtomicUsize>) -> UndoAction {
        Box::new(move || -> UndoFuture {
            let calls = Arc::clone(&calls);
            Box::pin(async move {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok::<(), String>(())
            })
        })
    }

    fn action_com_erro_vazio() -> UndoAction {
        Box::new(|| -> UndoFuture { Box::pin(async { Err::<(), String>(String::new()) }) })
    }

    fn action_que_falha_uma_vez(calls: Arc<AtomicUsize>) -> UndoAction {
        Box::new(move || -> UndoFuture {
            let calls = Arc::clone(&calls);
            Box::pin(async move {
                let attempt = calls.fetch_add(1, Ordering::SeqCst) + 1;
                if attempt == 1 {
                    Err("disco ocupado".to_owned())
                } else {
                    Ok(())
                }
            })
        })
    }

    fn register_simples(
        ledger: &mut UndoLedger,
        clock: &FixedClock,
        ids: &SequentialIdSource,
        label: &str,
    ) -> UndoEntryView {
        ledger.register(
            "studio.design.apply",
            "ana",
            label,
            ok_action(Arc::new(AtomicUsize::new(0))),
            clock,
            ids,
        )
    }

    #[test]
    fn registra_no_topo_com_id_do_node() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut ledger = UndoLedger::new();

        let primeiro = register_simples(&mut ledger, &clock, &ids, "primeiro");
        let segundo = register_simples(&mut ledger, &clock, &ids, "segundo");

        assert_eq!(primeiro.id, "undo_loyw3v28_000000");
        assert_eq!(segundo.id, "undo_loyw3v28_000001");
        assert_eq!(primeiro.created_at, NOW_ISO);
        assert_eq!(primeiro.undone_at, None);
        assert_eq!(primeiro.capability_id, "studio.design.apply");
        assert_eq!(primeiro.actor, "ana");
        assert_eq!(ledger.len(), 2);
        assert!(!ledger.is_empty());

        // Mais novo primeiro.
        let lista = ledger.list(10);
        assert_eq!(lista.len(), 2);
        assert_eq!(lista[0].id, segundo.id);
        assert_eq!(lista[1].id, primeiro.id);
    }

    #[test]
    fn teto_de_cem_entradas() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut ledger = UndoLedger::new();

        for index in 0..MAX_ENTRIES + 5 {
            register_simples(&mut ledger, &clock, &ids, &format!("passo {index}"));
        }

        assert_eq!(ledger.len(), MAX_ENTRIES);
        let lista = ledger.list(MAX_ENTRIES);
        assert_eq!(lista.len(), MAX_ENTRIES);
        assert_eq!(lista[0].label, format!("passo {}", MAX_ENTRIES + 4));
        assert_eq!(lista[MAX_ENTRIES - 1].label, "passo 5");
    }

    #[test]
    fn with_limit_menor_corta_o_excedente() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut ledger = UndoLedger::with_limit(2);

        for index in 0..3 {
            register_simples(&mut ledger, &clock, &ids, &format!("passo {index}"));
        }

        assert_eq!(ledger.len(), 2);
        assert_eq!(ledger.list(2)[0].label, "passo 2");
        assert_eq!(ledger.list(2)[1].label, "passo 1");
    }

    #[test]
    fn list_respeita_o_limite() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut ledger = UndoLedger::new();
        register_simples(&mut ledger, &clock, &ids, "a");
        register_simples(&mut ledger, &clock, &ids, "b");
        register_simples(&mut ledger, &clock, &ids, "c");

        assert!(ledger.list(0).is_empty());
        assert_eq!(ledger.list(2).len(), 2);
        assert_eq!(ledger.list(2)[0].label, "c");
        assert_eq!(ledger.list(usize::MAX).len(), 3);
    }

    #[test]
    fn get_por_id() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut ledger = UndoLedger::new();
        let entry = register_simples(&mut ledger, &clock, &ids, "único");

        assert_eq!(ledger.get(&entry.id), Some(entry));
        assert_eq!(ledger.get("undo_inexistente"), None);
    }

    #[tokio::test]
    async fn perform_feliz_marca_undone_at_uma_vez_so() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let calls = Arc::new(AtomicUsize::new(0));
        let mut ledger = UndoLedger::new();
        let entry = ledger.register(
            "studio.design.apply",
            "ana",
            "aplicar tema",
            ok_action(Arc::clone(&calls)),
            &clock,
            &ids,
        );

        let outcome = ledger.perform_with_clock(&entry.id, &clock).await;
        assert!(outcome.ok);
        assert_eq!(outcome.error, None);
        let undone = outcome.entry.unwrap_or_else(|| entry.clone());
        assert_eq!(undone.undone_at.as_deref(), Some(NOW_ISO));
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Segunda tentativa: nem chama a ação de novo.
        let again = ledger.perform_with_clock(&entry.id, &clock).await;
        assert!(!again.ok);
        assert_eq!(again.error.as_deref(), Some("already_undone"));
        assert_eq!(
            again.entry.and_then(|item| item.undone_at).as_deref(),
            Some(NOW_ISO)
        );
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn perform_usa_o_relogio_do_sistema_por_padrao() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut ledger = UndoLedger::new();
        let entry = register_simples(&mut ledger, &clock, &ids, "sem relógio injetado");

        let outcome = ledger.perform(&entry.id).await;
        assert!(outcome.ok);
        let undone_at = outcome.entry.and_then(|item| item.undone_at);
        assert!(undone_at.as_deref().is_some_and(|text| text.ends_with('Z')));
    }

    #[tokio::test]
    async fn perform_de_id_desconhecido_devolve_undo_not_found() {
        let mut ledger = UndoLedger::new();
        let outcome = ledger.perform("undo_ausente").await;
        assert!(!outcome.ok);
        assert_eq!(outcome.error.as_deref(), Some("undo_not_found"));
        assert_eq!(outcome.entry, None);
    }

    #[tokio::test]
    async fn falha_da_acao_mantem_desfazivel_para_retry() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let calls = Arc::new(AtomicUsize::new(0));
        let mut ledger = UndoLedger::new();
        let entry = ledger.register(
            "studio.design.apply",
            "ana",
            "instável",
            action_que_falha_uma_vez(Arc::clone(&calls)),
            &clock,
            &ids,
        );

        let first = ledger.perform_with_clock(&entry.id, &clock).await;
        assert!(!first.ok);
        assert_eq!(first.error.as_deref(), Some("disco ocupado"));
        let pending = first.entry.unwrap_or_else(|| entry.clone());
        assert_eq!(pending.undone_at, None);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Retry: agora a ação funciona e só então `undone_at` é gravado.
        let retry = ledger.perform_with_clock(&entry.id, &clock).await;
        assert!(retry.ok);
        assert_eq!(
            retry.entry.and_then(|item| item.undone_at).as_deref(),
            Some(NOW_ISO)
        );
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn mensagem_vazia_vira_undo_failed() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut ledger = UndoLedger::new();
        let entry = ledger.register(
            "studio.design.apply",
            "ana",
            "erro vazio",
            action_com_erro_vazio(),
            &clock,
            &ids,
        );

        let outcome = ledger.perform_with_clock(&entry.id, &clock).await;
        assert!(!outcome.ok);
        assert_eq!(outcome.error.as_deref(), Some("undo_failed"));
        assert_eq!(outcome.entry.and_then(|item| item.undone_at), None);
    }

    #[tokio::test]
    async fn latest_desfaz_a_primeira_pendente_e_depois_esvazia() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut ledger = UndoLedger::new();
        register_simples(&mut ledger, &clock, &ids, "a");
        let segundo = register_simples(&mut ledger, &clock, &ids, "b");
        let terceiro = register_simples(&mut ledger, &clock, &ids, "c");

        let first = ledger.latest_with_clock(&clock).await;
        assert!(first.ok);
        assert_eq!(
            first.entry.map(|item| item.id).as_deref(),
            Some(terceiro.id.as_str())
        );

        let second = ledger.latest_with_clock(&clock).await;
        assert!(second.ok);
        assert_eq!(
            second.entry.map(|item| item.id).as_deref(),
            Some(segundo.id.as_str())
        );

        let third = ledger.latest_with_clock(&clock).await;
        assert!(third.ok);

        // Todas desfeitas: `undo_empty`, sem entrada.
        let empty = ledger.latest_with_clock(&clock).await;
        assert!(!empty.ok);
        assert_eq!(empty.error.as_deref(), Some("undo_empty"));
        assert_eq!(empty.entry, None);
        assert_eq!(ledger.len(), 3);
    }

    #[tokio::test]
    async fn latest_em_ledger_vazio_devolve_undo_empty() {
        let mut ledger = UndoLedger::new();
        let outcome = ledger.latest().await;
        assert!(!outcome.ok);
        assert_eq!(outcome.error.as_deref(), Some("undo_empty"));
        assert_eq!(outcome.entry, None);
    }

    #[test]
    fn clear_esvazia_o_ledger() {
        let clock = FixedClock::new(NOW_MS);
        let ids = SequentialIdSource::new(0);
        let mut ledger = UndoLedger::new();
        register_simples(&mut ledger, &clock, &ids, "a");
        register_simples(&mut ledger, &clock, &ids, "b");

        ledger.clear();

        assert!(ledger.is_empty());
        assert_eq!(ledger.len(), 0);
        assert!(ledger.list(10).is_empty());
    }
}
