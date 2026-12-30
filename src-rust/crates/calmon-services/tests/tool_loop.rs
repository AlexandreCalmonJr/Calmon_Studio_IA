//! Loop de ferramentas contra um provedor SSE falso (nada sai da máquina).
//!
//! O servidor roteiriza uma resposta por requisição (fila de scripts), então dá
//! para verificar o ciclo completo: tool_calls → execução → nova rodada com as
//! mensagens `assistant`/`tool` → resposta final.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::post;
use axum::Router;
use futures_util::Stream;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};

use calmon_services::provider::{
    run_tool_loop, CancelToken, ChatMessage, ChatRequest, OpenAiClient, ToolCall, ToolExecutor,
    ToolLoopError, ToolLoopOptions, ToolOutcome, ToolSpec,
};

// ---------------------------------------------------------------------------
// Servidor falso com fila de scripts
// ---------------------------------------------------------------------------

struct TestServer {
    base_url: String,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn spawn_server(app: Router) -> TestServer {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    TestServer {
        base_url: format!("http://{address}/v1"),
        task,
    }
}

#[derive(Clone)]
struct FakeProvider {
    inner: Arc<FakeInner>,
}

struct FakeInner {
    /// Um script SSE por requisição, consumidos em ordem.
    scripts: Mutex<VecDeque<Vec<Bytes>>>,
    captured: Mutex<Vec<Value>>,
    on_drop: tokio::sync::Mutex<Option<oneshot::Sender<()>>>,
    hang_after_script: bool,
}

/// Corpo do stream: entrega os chunks e avisa quando for derrubado.
struct ScriptedBody {
    receiver: mpsc::Receiver<Bytes>,
    on_drop: Option<oneshot::Sender<()>>,
}

impl Stream for ScriptedBody {
    type Item = Result<Bytes, Infallible>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        this.receiver.poll_recv(cx).map(|item| item.map(Ok))
    }
}

impl Drop for ScriptedBody {
    fn drop(&mut self) {
        if let Some(sender) = self.on_drop.take() {
            let _ = sender.send(());
        }
    }
}

async fn provider_handler(State(fake): State<FakeProvider>, body: Bytes) -> Response {
    fake.inner
        .captured
        .lock()
        .unwrap()
        .push(serde_json::from_slice(&body).unwrap_or(Value::Null));

    let script = fake
        .inner
        .scripts
        .lock()
        .unwrap()
        .pop_front()
        .unwrap_or_default();
    let hang = fake.inner.hang_after_script;
    let on_drop = fake.inner.on_drop.lock().await.take();

    let (sender, receiver) = mpsc::channel(8);
    tokio::spawn(async move {
        for chunk in script {
            if sender.send(chunk).await.is_err() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        if hang {
            // Mantém o corpo aberto sem enviar mais nada (cancelamento/timeout).
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });

    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "text/event-stream")
        .body(Body::from_stream(ScriptedBody { receiver, on_drop }))
        .unwrap()
}

async fn spawn_fake(
    scripts: Vec<Vec<Bytes>>,
    hang_after_script: bool,
) -> (FakeProvider, TestServer, oneshot::Receiver<()>) {
    let (drop_sender, drop_receiver) = oneshot::channel();
    let fake = FakeProvider {
        inner: Arc::new(FakeInner {
            scripts: Mutex::new(scripts.into()),
            captured: Mutex::new(Vec::new()),
            on_drop: tokio::sync::Mutex::new(Some(drop_sender)),
            hang_after_script,
        }),
    };
    let app = Router::new()
        .route("/v1/chat/completions", post(provider_handler))
        .with_state(fake.clone());
    let server = spawn_server(app).await;
    (fake, server, drop_receiver)
}

impl FakeProvider {
    fn captured(&self) -> Vec<Value> {
        self.captured_guard().clone()
    }

    fn captured_guard(&self) -> std::sync::MutexGuard<'_, Vec<Value>> {
        self.inner.captured.lock().unwrap()
    }

    async fn wait_for_requests(&self, count: usize) {
        let wait = async {
            loop {
                if self.captured_guard().len() >= count {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(5), wait)
            .await
            .expect("o servidor falso deveria receber a requisição");
    }
}

// ---------------------------------------------------------------------------
// Helpers de SSE
// ---------------------------------------------------------------------------

fn sse_json(payload: Value) -> Bytes {
    Bytes::from(format!(
        "data: {}\n\n",
        serde_json::to_string(&payload).unwrap()
    ))
}

fn delta(delta: Value) -> Bytes {
    sse_json(json!({ "choices": [{ "index": 0, "delta": delta }] }))
}

fn text_delta(text: &str) -> Bytes {
    delta(json!({ "content": text }))
}

fn finish(reason: &str) -> Bytes {
    sse_json(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": reason }] }))
}

fn done() -> Bytes {
    Bytes::from_static(b"data: [DONE]\n\n")
}

fn usage_frame(prompt: u64, completion: u64) -> Bytes {
    sse_json(json!({
        "choices": [],
        "usage": {
            "prompt_tokens": prompt,
            "completion_tokens": completion,
            "total_tokens": prompt + completion,
        }
    }))
}

fn tool_delta(index: u32, id: Option<&str>, name: Option<&str>, arguments: &str) -> Bytes {
    let mut call = json!({ "index": index, "function": { "arguments": arguments } });
    if let Some(id) = id {
        call["id"] = json!(id);
    }
    if let Some(name) = name {
        call["function"]["name"] = json!(name);
    }
    delta(json!({ "tool_calls": [call] }))
}

/// Rodada que pede ferramentas.
fn tool_round(calls: Vec<Bytes>) -> Vec<Bytes> {
    let mut script = calls;
    script.push(finish("tool_calls"));
    script.push(done());
    script
}

/// Rodada de resposta final em texto.
fn text_round(text: &str) -> Vec<Bytes> {
    vec![text_delta(text), finish("stop"), done()]
}

// ---------------------------------------------------------------------------
// Executor falso
// ---------------------------------------------------------------------------

#[derive(Default)]
struct FakeExecutor {
    calls: Mutex<Vec<ToolCall>>,
}

impl FakeExecutor {
    fn calls(&self) -> Vec<ToolCall> {
        self.calls.lock().unwrap().clone()
    }
}

impl ToolExecutor for FakeExecutor {
    fn execute(&self, call: ToolCall) -> impl Future<Output = ToolOutcome> + Send {
        self.calls.lock().unwrap().push(call.clone());
        let outcome = if call.name == "boom" {
            ToolOutcome::failure("falha do executor")
        } else {
            ToolOutcome::success(format!("{} -> {}", call.name, call.arguments))
        };
        std::future::ready(outcome)
    }
}

// ---------------------------------------------------------------------------
// Helpers de cliente/requisição
// ---------------------------------------------------------------------------

fn client(server: &TestServer) -> OpenAiClient {
    OpenAiClient::builder(&server.base_url, "sk-test-loop")
        .model("gpt-4o-mini")
        .build()
        .unwrap()
}

fn echo_tool() -> ToolSpec {
    ToolSpec {
        name: "echo".to_owned(),
        description: "Ecoa os argumentos.".to_owned(),
        parameters: json!({ "type": "object", "properties": {} }),
    }
}

fn request() -> ChatRequest {
    ChatRequest::new(vec![ChatMessage::user("oi")]).tools(vec![echo_tool()])
}

fn roles(messages: &[ChatMessage]) -> Vec<&str> {
    messages
        .iter()
        .map(|message| message.role.as_str())
        .collect()
}

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

#[tokio::test]
async fn uma_tool_call_executa_e_a_segunda_rodada_responde() {
    let scripts = vec![
        {
            let mut round = vec![tool_delta(0, Some("call_1"), Some("echo"), r#"{"v":1}"#)];
            round.push(usage_frame(3, 1));
            round.extend(tool_round(Vec::new()));
            round
        },
        {
            let mut round = text_round("pronto");
            round.insert(0, usage_frame(5, 2));
            round
        },
    ];
    let (fake, server, _drop) = spawn_fake(scripts, false).await;
    let executor = FakeExecutor::default();

    let result = run_tool_loop(
        &client(&server),
        request(),
        &executor,
        ToolLoopOptions::default(),
    )
    .await
    .unwrap();

    assert_eq!(result.text, "pronto");
    assert_eq!(result.steps, 2);
    assert_eq!(executor.calls().len(), 1);
    assert_eq!(result.usage.unwrap().total_tokens, 11);
    assert_eq!(result.tool_results.len(), 1);
    assert!(!result.tool_results[0].outcome.is_error);
    assert_eq!(
        roles(&result.messages),
        vec!["user", "assistant", "tool", "assistant"]
    );
    assert_eq!(
        result.messages[1].tool_calls.as_ref().unwrap()[0].id,
        "call_1"
    );
    assert_eq!(result.messages[2].tool_call_id.as_deref(), Some("call_1"));
    assert_eq!(result.messages[2].content, "echo -> {\"v\":1}");

    let captured = fake.captured();
    assert_eq!(captured.len(), 2);
    // A rodada seguinte leva a transcrição com a tool call e o resultado.
    assert_eq!(captured[1]["messages"][1]["role"], "assistant");
    assert_eq!(captured[1]["messages"][1]["tool_calls"][0]["id"], "call_1");
    assert_eq!(captured[1]["messages"][2]["role"], "tool");
    assert_eq!(captured[1]["messages"][2]["tool_call_id"], "call_1");
    assert!(captured[1]["tools"].is_array());
}

#[tokio::test]
async fn failover_usa_alternativa_antes_de_tokens_e_preserva_modelo() {
    let (fake, backup_server, _drop) = spawn_fake(
        vec![
            tool_round(vec![tool_delta(
                0,
                Some("backup_call"),
                Some("echo"),
                r#"{"via":"backup"}"#,
            )]),
            text_round("resposta do backup"),
        ],
        false,
    )
    .await;
    let primary = OpenAiClient::builder("http://127.0.0.1:1/v1", "primary-key")
        .model("primary-model")
        .build()
        .unwrap();
    let backup = client(&backup_server);
    let executor = FakeExecutor::default();

    let result = run_tool_loop(
        &primary,
        request(),
        &executor,
        ToolLoopOptions::default()
            .fallbacks(vec![(backup, "backup-model".to_owned())]),
    )
    .await
    .unwrap();

    assert_eq!(result.text, "resposta do backup");
    assert_eq!(result.model_used, "backup-model");
    assert!(result.fallback_occurred);
    assert_eq!(result.fallback_index, Some(0));
    assert_eq!(executor.calls().len(), 1);
    let captured = fake.captured();
    assert_eq!(captured.len(), 2);
    assert_eq!(captured[0]["model"], "backup-model");
    assert_eq!(captured[1]["model"], "backup-model");
}

#[tokio::test]
async fn duas_tool_calls_na_mesma_rodada() {
    let scripts = vec![
        tool_round(vec![
            tool_delta(0, Some("call_a"), Some("echo"), r#"{"n":1}"#),
            tool_delta(1, Some("call_b"), Some("echo"), r#"{"n":2}"#),
        ]),
        text_round("fim"),
    ];
    let (_fake, server, _drop) = spawn_fake(scripts, false).await;
    let executor = FakeExecutor::default();

    let result = run_tool_loop(
        &client(&server),
        request(),
        &executor,
        ToolLoopOptions::default(),
    )
    .await
    .unwrap();

    let calls = executor.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].name, "echo");
    assert_eq!(calls[1].arguments, r#"{"n":2}"#);
    assert_eq!(
        roles(&result.messages),
        vec!["user", "assistant", "tool", "tool", "assistant"]
    );
    let ids: Vec<_> = result.messages[2..4]
        .iter()
        .map(|message| message.tool_call_id.clone().unwrap())
        .collect();
    assert_eq!(ids, vec!["call_a", "call_b"]);
}

#[tokio::test]
async fn ferramenta_desconhecida_vira_erro_sem_chamar_o_executor() {
    let scripts = vec![
        tool_round(vec![tool_delta(0, Some("call_x"), Some("missing"), "{}")]),
        text_round("seguiu"),
    ];
    let (_fake, server, _drop) = spawn_fake(scripts, false).await;
    let executor = FakeExecutor::default();

    let result = run_tool_loop(
        &client(&server),
        request(),
        &executor,
        ToolLoopOptions::default().known_tools(["echo"]),
    )
    .await
    .unwrap();

    assert!(executor.calls().is_empty());
    assert_eq!(result.text, "seguiu");
    assert_eq!(result.tool_results.len(), 1);
    assert!(result.tool_results[0].outcome.is_error);
    assert!(result.tool_results[0]
        .outcome
        .content
        .contains("ferramenta desconhecida: missing"));
    assert_eq!(result.messages[2].role, "tool");
}

#[tokio::test]
async fn executor_falhando_vira_resultado_de_erro_e_o_loop_continua() {
    let scripts = vec![
        tool_round(vec![tool_delta(0, Some("call_boom"), Some("boom"), "{}")]),
        text_round("continuou"),
    ];
    let (_fake, server, _drop) = spawn_fake(scripts, false).await;
    let executor = FakeExecutor::default();

    let result = run_tool_loop(
        &client(&server),
        request(),
        &executor,
        ToolLoopOptions::default(),
    )
    .await
    .unwrap();

    assert_eq!(executor.calls().len(), 1);
    assert_eq!(result.text, "continuou");
    assert_eq!(result.steps, 2);
    assert!(result.tool_results[0].outcome.is_error);
    assert_eq!(result.messages[2].content, "falha do executor");
}

#[tokio::test]
async fn limite_de_passos_para_sem_executar_a_ultima_rodada() {
    // O servidor ignora a ausência de tools e pede ferramenta de novo na 2ª rodada.
    let scripts = vec![
        tool_round(vec![tool_delta(0, Some("call_1"), Some("echo"), "{}")]),
        tool_round(vec![
            text_delta("ainda chamando"),
            tool_delta(0, Some("call_2"), Some("echo"), "{}"),
        ]),
    ];
    let (fake, server, _drop) = spawn_fake(scripts, false).await;
    let executor = FakeExecutor::default();

    let result = run_tool_loop(
        &client(&server),
        request(),
        &executor,
        ToolLoopOptions::default().max_steps(2),
    )
    .await
    .unwrap();

    assert_eq!(result.steps, 2);
    assert_eq!(executor.calls().len(), 1);
    assert_eq!(result.tool_results.len(), 1);
    assert_eq!(result.text, "ainda chamando");
    let captured = fake.captured();
    assert_eq!(captured.len(), 2);
    // Última rodada vai sem tools e não anexa tool_calls não executadas.
    assert!(captured[1].get("tools").is_none());
    assert!(captured[1].get("tool_choice").is_none());
    let last = result.messages.last().unwrap();
    assert_eq!(last.role, "assistant");
    assert!(last.tool_calls.is_none());
}

#[tokio::test]
async fn argumentos_invalidos_nao_derrubam_o_loop() {
    let scripts = vec![
        tool_round(vec![tool_delta(
            0,
            Some("call_bad"),
            Some("echo"),
            "isto nao e json {",
        )]),
        text_round("ok"),
    ];
    let (_fake, server, _drop) = spawn_fake(scripts, false).await;
    let executor = FakeExecutor::default();

    let result = run_tool_loop(
        &client(&server),
        request(),
        &executor,
        ToolLoopOptions::default(),
    )
    .await
    .unwrap();

    assert_eq!(executor.calls()[0].arguments, "isto nao e json {");
    assert_eq!(result.text, "ok");
}

#[tokio::test]
async fn sem_tool_calls_e_resposta_direta() {
    let scripts = vec![text_round("resposta direta")];
    let (fake, server, _drop) = spawn_fake(scripts, false).await;
    let executor = FakeExecutor::default();

    let result = run_tool_loop(
        &client(&server),
        ChatRequest::new(vec![ChatMessage::user("oi")]),
        &executor,
        ToolLoopOptions::default(),
    )
    .await
    .unwrap();

    assert_eq!(result.steps, 1);
    assert_eq!(result.text, "resposta direta");
    assert!(result.tool_results.is_empty());
    assert!(executor.calls().is_empty());
    assert_eq!(roles(&result.messages), vec!["user", "assistant"]);
    assert_eq!(fake.captured().len(), 1);
}

#[tokio::test]
async fn cancelamento_interrompe_e_fecha_o_stream() {
    // Uma rodada que envia um delta e fica pendurada: só o cancelamento a encerra.
    let scripts = vec![vec![text_delta("parcial")]];
    let (fake, server, drop_receiver) = spawn_fake(scripts, true).await;
    let token = CancelToken::new();
    let cancel = token.clone();
    let client = client(&server);
    let executor = FakeExecutor::default();

    let handle = tokio::spawn(async move {
        run_tool_loop(
            &client,
            request(),
            &executor,
            ToolLoopOptions::default().cancel(cancel),
        )
        .await
    });

    // Espera a requisição chegar no servidor antes de cancelar.
    fake.wait_for_requests(1).await;
    token.cancel();

    let result = tokio::time::timeout(Duration::from_secs(2), handle)
        .await
        .expect("o loop deveria terminar após o cancelamento")
        .unwrap();
    assert!(matches!(result, Err(ToolLoopError::Cancelled)));

    let dropped = tokio::time::timeout(Duration::from_secs(2), drop_receiver).await;
    assert!(dropped.is_ok(), "o servidor deveria ver a conexão fechada");
}

#[tokio::test]
async fn timeout_por_rodada_interrompe_o_stream() {
    let scripts = vec![vec![text_delta("parcial")]];
    let (_fake, server, drop_receiver) = spawn_fake(scripts, true).await;

    let error = run_tool_loop(
        &client(&server),
        request(),
        &FakeExecutor::default(),
        ToolLoopOptions::default().round_timeout(Duration::from_millis(100)),
    )
    .await
    .unwrap_err();

    assert!(matches!(error, ToolLoopError::RoundTimeout { step: 1, .. }));
    let dropped = tokio::time::timeout(Duration::from_secs(2), drop_receiver).await;
    assert!(dropped.is_ok(), "o servidor deveria ver a conexão fechada");
}
