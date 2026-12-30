//! Métricas do assistente (`server/security/assistantMetrics.ts`).
//!
//! O Node guarda os contadores em variáveis de módulo; aqui eles vivem numa
//! instância [`AssistantMetrics`] compartilhada pelo `AppState` (Arc +
//! Mutex), sem estado global. O snapshot e o texto Prometheus mantêm os
//! mesmos nomes de campo, rótulos e formato do Node.
//!
//! Além do contrato do Node (comandos por status, duração p50/p95, rate
//! limit e streams ativos), a instância acumula contadores internos de
//! tokens, chamadas de ferramenta e erros usados pela instrumentação das
//! rotas. Eles não entram no snapshot para preservar o formato do Node e
//! são lidos pelos acessores do módulo.

use std::collections::VecDeque;
use std::sync::Mutex;

use serde_json::{json, Map, Value};

/// Amostras de duração mantidas (os últimos 500 comandos, como no Node).
const MAX_SAMPLES: usize = 500;

/// Contador preservando a ordem de inserção das chaves (objetos do JS).
#[derive(Debug, Default, Clone)]
struct OrderedCounter {
    entries: Vec<(String, u64)>,
}

impl OrderedCounter {
    fn bump(&mut self, key: &str) {
        match self.entries.iter_mut().find(|(known, _)| known == key) {
            Some((_, total)) => *total = total.saturating_add(1),
            None => self.entries.push((key.to_owned(), 1)),
        }
    }

    fn to_json(&self) -> Value {
        let mut map = Map::new();
        for (key, total) in &self.entries {
            map.insert(key.clone(), json!(total));
        }
        Value::Object(map)
    }
}

/// Estado interno sob o mutex.
#[derive(Debug, Default)]
struct MetricsInner {
    command_total: OrderedCounter,
    rate_limited_total: OrderedCounter,
    durations: VecDeque<f64>,
    stream_active: u64,
    /// Contadores internos (fora do snapshot do Node).
    tokens_total: u64,
    tool_calls_total: OrderedCounter,
    errors_total: OrderedCounter,
    inference_samples: VecDeque<InferenceSample>,
}

/// Amostra de execução sem prompt, resposta ou credenciais.
#[derive(Debug, Clone)]
struct InferenceSample {
    model: String,
    latency_ms: f64,
    success: bool,
    fallback: bool,
}

/// Registro de métricas do assistente (substitui as variáveis do módulo Node).
#[derive(Debug, Default)]
pub struct AssistantMetrics {
    inner: Mutex<MetricsInner>,
}

impl AssistantMetrics {
    pub fn new() -> Self {
        Self::default()
    }

    /// Executa `op` com o estado travado; envenenamento do mutex não derruba a
    /// requisição (métrica é acessória, como o `try/catch` do Node).
    fn with<R>(&self, op: impl FnOnce(&mut MetricsInner) -> R) -> R {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        op(&mut guard)
    }

    /// `recordAssistantCommand`: conta por status e guarda a duração válida.
    pub fn record_command(&self, status: &str, duration_ms: f64) {
        let status = if status.is_empty() { "error" } else { status };
        self.with(|inner| {
            inner.command_total.bump(status);
            if !duration_ms.is_finite() || duration_ms < 0.0 {
                return;
            }
            inner.durations.push_back(duration_ms);
            while inner.durations.len() > MAX_SAMPLES {
                inner.durations.pop_front();
            }
        });
    }

    /// `recordAssistantRateLimited`.
    pub fn record_rate_limited(&self, route: &str) {
        let route = if route.is_empty() { "assistant" } else { route };
        self.with(|inner| inner.rate_limited_total.bump(route));
    }

    /// `assistantStreamStarted`.
    pub fn stream_started(&self) {
        self.with(|inner| inner.stream_active = inner.stream_active.saturating_add(1));
    }

    /// `assistantStreamEnded` (o gauge nunca fica negativo).
    pub fn stream_ended(&self) {
        self.with(|inner| inner.stream_active = inner.stream_active.saturating_sub(1));
    }

    /// Deltas de token entregues pelo loop do assistente.
    pub fn record_tokens(&self, tokens: u64) {
        self.with(|inner| inner.tokens_total = inner.tokens_total.saturating_add(tokens));
    }

    /// Chamada de ferramenta por nome.
    pub fn record_tool_call(&self, tool: &str) {
        self.with(|inner| inner.tool_calls_total.bump(tool));
    }

    /// Registra telemetria agregável sem conteúdo do usuário ou segredo.
    pub fn record_inference(
        &self,
        model: &str,
        latency_ms: f64,
        success: bool,
        fallback: bool,
    ) {
        let model = model.trim();
        if model.is_empty() || !latency_ms.is_finite() || latency_ms < 0.0 {
            return;
        }
        self.with(|inner| {
            inner.inference_samples.push_back(InferenceSample {
                model: model.chars().take(160).collect(),
                latency_ms,
                success,
                fallback,
            });
            while inner.inference_samples.len() > MAX_SAMPLES {
                inner.inference_samples.pop_front();
            }
        });
    }

    /// Snapshot de telemetria por modelo, limitado às últimas 500 execuções.
    pub fn provider_snapshot(&self) -> Value {
        self.with(|inner| {
            let mut by_model: std::collections::BTreeMap<String, Vec<&InferenceSample>> =
                std::collections::BTreeMap::new();
            for sample in &inner.inference_samples {
                by_model.entry(sample.model.clone()).or_default().push(sample);
            }
            let models = by_model.into_iter().map(|(model, samples)| {
                let mut latencies = samples.iter().map(|sample| sample.latency_ms).collect::<Vec<_>>();
                latencies.sort_by(|left, right| left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal));
                let requests = samples.len() as u64;
                let failures = samples.iter().filter(|sample| !sample.success).count() as u64;
                let fallbacks = samples.iter().filter(|sample| sample.fallback).count() as u64;
                (model, json!({
                    "requests": requests,
                    "failures": failures,
                    "fallbacks": fallbacks,
                    "latency_ms": {
                        "p50": percentile(&latencies, 0.5),
                        "p95": percentile(&latencies, 0.95),
                    }
                }))
            }).collect::<Map<String, Value>>();
            json!({
                "sample_count": inner.inference_samples.len(),
                "fallback_total": inner.inference_samples.iter().filter(|sample| sample.fallback).count(),
                "models": models,
            })
        })
    }

    /// Erro por origem (`tool:<nome>`, `assistant_loop` ou rota).
    pub fn record_error(&self, source: &str) {
        self.with(|inner| inner.errors_total.bump(source));
    }

    /// `snapshotAssistantMetrics`: mesmos campos, tipos e ordem do Node.
    pub fn snapshot(&self) -> Value {
        self.with(|inner| {
            let mut sorted = inner.durations.iter().copied().collect::<Vec<_>>();
            sorted.sort_by(|left, right| {
                left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal)
            });
            json!({
                "commandTotal": inner.command_total.to_json(),
                "commandDurationMs": {
                    "count": sorted.len(),
                    "p50": percentile(&sorted, 0.5),
                    "p95": percentile(&sorted, 0.95),
                },
                "rateLimitedTotal": inner.rate_limited_total.to_json(),
                "streamActive": inner.stream_active,
            })
        })
    }

    /// `renderAssistantMetricsPrometheus`: mesmas linhas e rótulos do Node.
    pub fn render_prometheus(&self) -> String {
        let snapshot = self.snapshot();
        let mut lines = Vec::new();
        if let Some(entries) = snapshot.get("commandTotal").and_then(Value::as_object) {
            for (status, total) in entries {
                lines.push(format!(
                    "assistant_command_total{{status=\"{}\"}} {}",
                    prometheus_label(status),
                    metric_number(Some(total))
                ));
            }
        }
        let duration = snapshot
            .get("commandDurationMs")
            .cloned()
            .unwrap_or(Value::Null);
        lines.push(format!(
            "assistant_command_duration_ms{{quantile=\"0.5\"}} {}",
            metric_number(duration.get("p50"))
        ));
        lines.push(format!(
            "assistant_command_duration_ms{{quantile=\"0.95\"}} {}",
            metric_number(duration.get("p95"))
        ));
        if let Some(entries) = snapshot.get("rateLimitedTotal").and_then(Value::as_object) {
            for (route, total) in entries {
                lines.push(format!(
                    "assistant_rate_limited_total{{route=\"{}\"}} {}",
                    prometheus_label(route),
                    metric_number(Some(total))
                ));
            }
        }
        lines.push(format!(
            "assistant_stream_active {}",
            metric_number(snapshot.get("streamActive"))
        ));
        format!("{}\n", lines.join("\n"))
    }

    /// `resetAssistantMetrics` (apenas para testes).
    pub fn reset(&self) {
        self.with(|inner| *inner = MetricsInner::default());
    }

    /// Tokens (deltas) acumulados (contador interno, fora do snapshot).
    pub fn tokens_total(&self) -> u64 {
        self.with(|inner| inner.tokens_total)
    }

    /// Chamadas de ferramenta por nome (contador interno).
    pub fn tool_calls_total(&self) -> Vec<(String, u64)> {
        self.with(|inner| inner.tool_calls_total.entries.clone())
    }

    /// Erros por origem (contador interno).
    pub fn errors_total(&self) -> Vec<(String, u64)> {
        self.with(|inner| inner.errors_total.entries.clone())
    }
}

/// Rótulo de status do middleware (`createAssistantMetricsMiddleware`):
/// `429 → rate_limited`, `>= 400 → error`, resto `ok`.
pub fn status_label(status: u16) -> &'static str {
    if status == 429 {
        "rate_limited"
    } else if status >= 400 {
        "error"
    } else {
        "ok"
    }
}

/// `percentile(sorted, ratio)` do Node, arredondada como `Math.round`.
///
/// Devolve inteiro para que o JSON e o texto Prometheus saiam sem casa
/// decimal, como os números do JS (`50`, não `50.0`).
fn percentile(sorted: &[f64], ratio: f64) -> i64 {
    if sorted.is_empty() {
        return 0;
    }
    let last = sorted.len() as isize - 1;
    let index = ((sorted.len() as f64 * ratio).ceil() as isize - 1).clamp(0, last);
    sorted[index as usize].round() as i64
}

/// `value.replace(/[^a-zA-Z0-9_.-]/g, '_')` do Node.
fn prometheus_label(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | '-') {
                character
            } else {
                '_'
            }
        })
        .collect()
}

/// Número do snapshot no formato do `String(value)` do JS (inteiro sem `.0`).
fn metric_number(value: Option<&Value>) -> String {
    match value {
        Some(Value::Number(number)) => number.to_string(),
        _ => "0".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn telemetria_por_modelo_agrega_latencia_falhas_e_failover_sem_payload() {
        let metrics = AssistantMetrics::new();
        metrics.record_inference("model-a", 100.0, true, false);
        metrics.record_inference("model-a", 300.0, true, true);
        metrics.record_inference("model-b", 500.0, false, false);
        let snapshot = metrics.provider_snapshot();
        assert_eq!(snapshot["sample_count"], 3);
        assert_eq!(snapshot["fallback_total"], 1);
        assert_eq!(snapshot["models"]["model-a"]["requests"], 2);
        assert_eq!(snapshot["models"]["model-a"]["fallbacks"], 1);
        assert_eq!(snapshot["models"]["model-a"]["latency_ms"]["p50"], 100);
        assert_eq!(snapshot["models"]["model-a"]["latency_ms"]["p95"], 300);
        assert_eq!(snapshot["models"]["model-b"]["failures"], 1);
        assert!(snapshot.get("prompt").is_none());
        assert!(snapshot.get("response").is_none());
    }

    #[test]
    fn comandos_contam_por_status_e_calculam_p50_p95() {
        let metrics = AssistantMetrics::new();
        for i in 1..=100 {
            metrics.record_command("ok", f64::from(i));
        }
        metrics.record_command("error", 500.0);
        metrics.record_command("rate_limited", 3.0);

        let snapshot = metrics.snapshot();
        assert_eq!(snapshot["commandTotal"]["ok"], 100);
        assert_eq!(snapshot["commandTotal"]["error"], 1);
        assert_eq!(snapshot["commandTotal"]["rate_limited"], 1);
        assert_eq!(snapshot["commandDurationMs"]["count"], 102);
        assert_eq!(snapshot["commandDurationMs"]["p50"], 50);
        assert_eq!(snapshot["commandDurationMs"]["p95"], 96);
    }

    #[test]
    fn duracao_invalida_e_ignorada_e_o_buffer_e_limitado() {
        let metrics = AssistantMetrics::new();
        metrics.record_command("ok", f64::NAN);
        metrics.record_command("ok", -5.0);
        assert_eq!(metrics.snapshot()["commandDurationMs"]["count"], 0);
        // O status conta mesmo com duração inválida (o bump vem antes).
        assert_eq!(metrics.snapshot()["commandTotal"]["ok"], 2);

        for i in 0..600 {
            metrics.record_command("ok", f64::from(i));
        }
        let snapshot = metrics.snapshot();
        assert_eq!(snapshot["commandDurationMs"]["count"], 500);
        // Ficam as últimas 500 amostras (100..=599): p50 = 349, p95 = 574.
        assert_eq!(snapshot["commandDurationMs"]["p50"], 349);
        assert_eq!(snapshot["commandDurationMs"]["p95"], 574);
    }

    #[test]
    fn rate_limit_e_gauge_de_streams() {
        let metrics = AssistantMetrics::new();
        metrics.record_rate_limited("assistant/command");
        metrics.record_rate_limited("assistant/command");
        metrics.record_rate_limited("assistant/command/stream");
        assert_eq!(
            metrics.snapshot()["rateLimitedTotal"],
            json!({"assistant/command": 2, "assistant/command/stream": 1})
        );

        metrics.stream_started();
        metrics.stream_started();
        assert_eq!(metrics.snapshot()["streamActive"], 2);
        metrics.stream_ended();
        metrics.stream_ended();
        metrics.stream_ended();
        assert_eq!(
            metrics.snapshot()["streamActive"],
            0,
            "gauge nunca fica negativo"
        );
    }

    #[test]
    fn texto_prometheus_usa_os_nomes_do_plano() {
        let metrics = AssistantMetrics::new();
        metrics.record_command("ok", 12.0);
        metrics.record_rate_limited("assistant/command");
        metrics.stream_started();
        let text = metrics.render_prometheus();
        assert!(text.contains("assistant_command_total{status=\"ok\"} 1"));
        assert!(text.contains("assistant_command_duration_ms{quantile=\"0.5\"}"));
        assert!(text.contains("assistant_command_duration_ms{quantile=\"0.95\"}"));
        assert!(text.contains("assistant_rate_limited_total{route=\"assistant_command\"} 1"));
        assert!(text.contains("assistant_stream_active 1"));
        assert!(text.ends_with('\n'));
    }

    #[test]
    fn texto_prometheus_completo_bate_com_o_do_node() {
        let metrics = AssistantMetrics::new();
        metrics.record_command("ok", 12.0);
        metrics.record_rate_limited("assistant/command/stream");
        metrics.stream_started();
        assert_eq!(
            metrics.render_prometheus(),
            concat!(
                "assistant_command_total{status=\"ok\"} 1\n",
                "assistant_command_duration_ms{quantile=\"0.5\"} 12\n",
                "assistant_command_duration_ms{quantile=\"0.95\"} 12\n",
                "assistant_rate_limited_total{route=\"assistant_command_stream\"} 1\n",
                "assistant_stream_active 1\n",
            )
        );

        // Sem amostras as linhas de duração continuam saindo zeradas.
        let empty = AssistantMetrics::new().render_prometheus();
        assert_eq!(
            empty,
            concat!(
                "assistant_command_duration_ms{quantile=\"0.5\"} 0\n",
                "assistant_command_duration_ms{quantile=\"0.95\"} 0\n",
                "assistant_stream_active 0\n",
            )
        );
    }

    #[test]
    fn rotulo_do_middleware_segue_o_status_http() {
        assert_eq!(status_label(200), "ok");
        assert_eq!(status_label(201), "ok");
        assert_eq!(status_label(400), "error");
        assert_eq!(status_label(422), "error");
        assert_eq!(status_label(429), "rate_limited");
        assert_eq!(status_label(500), "error");
    }

    #[test]
    fn contadores_internos_de_tokens_tools_e_erros() {
        let metrics = AssistantMetrics::new();
        metrics.record_tokens(3);
        metrics.record_tokens(2);
        metrics.record_tool_call("files.read");
        metrics.record_tool_call("files.read");
        metrics.record_tool_call("shell.run");
        metrics.record_error("tool:shell.run");
        metrics.record_error("assistant_loop");

        assert_eq!(metrics.tokens_total(), 5);
        assert_eq!(
            metrics.tool_calls_total(),
            vec![("files.read".to_owned(), 2), ("shell.run".to_owned(), 1),]
        );
        assert_eq!(
            metrics.errors_total(),
            vec![
                ("tool:shell.run".to_owned(), 1),
                ("assistant_loop".to_owned(), 1),
            ]
        );

        metrics.reset();
        assert_eq!(metrics.snapshot()["commandDurationMs"]["count"], 0);
        assert_eq!(metrics.tokens_total(), 0);
        assert!(metrics.tool_calls_total().is_empty());
        assert_eq!(metrics.provider_snapshot()["sample_count"], 0);
        assert!(metrics.errors_total().is_empty());
    }
}
