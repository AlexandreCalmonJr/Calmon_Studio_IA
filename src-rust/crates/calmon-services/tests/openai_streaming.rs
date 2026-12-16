//! Streaming SSE contra um provedor OpenAI-compatible falso.
//!
//! Nenhum byte sai da máquina: um servidor axum em porta efêmera roteia
//! `POST /v1/chat/completions` e devolve um corpo roteirizado (inclusive
//! chunks partidos no meio de uma linha, stream que nunca fecha e erros HTTP).

use std::convert::Infallible;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use axum::routing::post;
use axum::Router;
use futures_util::Stream;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};

use calmon_services::provider::{
    ChatMessage, ChatRequest, ChatStream, OpenAiClient, ProviderError, StreamEvent, ToolSpec,
};

// ---------------------------------------------------------------------------
// Servidor falso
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
    captured: Mutex<Vec<CapturedRequest>>,
    receiver: tokio::sync::Mutex<Option<mpsc::Receiver<Bytes>>>,
    on_drop: tokio::sync::Mutex<Option<oneshot::Sender<()>>>,
    reply: Reply,
}

#[derive(Clone, Debug)]
struct CapturedRequest {
    authorization: Option<String>,
    extra_header: Option<String>,
    content_type: Option<String>,
    body: Value,
}

#[derive(Clone)]
enum Reply {
    /// Corpo SSE roteirizado pelo canal.
    Sse,
    /// Resposta JSON única (erro HTTP ou gateway que ignora `stream: true`).
    Json { status: StatusCode, body: String },
}

/// Corpo do stream: entrega os chunks do canal e avisa quando for derrubado
/// (o cliente abortou a conexão).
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

async fn provider_handler(
    State(fake): State<FakeProvider>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    fake.inner.captured.lock().unwrap().push(CapturedRequest {
        authorization: header(&headers, "authorization"),
        extra_header: header(&headers, "x-calmon-test"),
        content_type: header(&headers, "content-type"),
        body: serde_json::from_slice(&body).unwrap_or(Value::Null),
    });

    match fake.inner.reply.clone() {
        Reply::Json { status, body } => Response::builder()
            .status(status)
            .header("content-type", "application/json")
            .body(Body::from(body))
            .unwrap(),
        Reply::Sse => {
            let receiver = fake
                .inner
                .receiver
                .lock()
                .await
                .take()
                .expect("uma única requisição SSE por servidor de teste");
            let on_drop = fake.inner.on_drop.lock().await.take();
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "text/event-stream")
                .body(Body::from_stream(ScriptedBody { receiver, on_drop }))
                .unwrap()
        }
    }
}

fn header(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
}

/// Sobe o provedor falso. `script` é enviado chunk a chunk; `hang` mantém o
/// corpo aberto (sem EOF); `with_drop_signal` devolve um oneshot que dispara
/// quando o servidor derrubar o corpo do stream.
async fn spawn_fake(
    reply: Reply,
    script: Vec<Bytes>,
    hang: bool,
    with_drop_signal: bool,
) -> (FakeProvider, TestServer, Option<oneshot::Receiver<()>>) {
    let (chunk_sender, chunk_receiver) = mpsc::channel(8);
    tokio::spawn(async move {
        for chunk in script {
            if chunk_sender.send(chunk).await.is_err() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        if hang {
            // Mantém o corpo aberto sem enviar mais nada (timeout/abort).
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });

    let (drop_sender, drop_receiver) = if with_drop_signal {
        let (sender, receiver) = oneshot::channel();
        (Some(sender), Some(receiver))
    } else {
        (None, None)
    };

    let fake = FakeProvider {
        inner: Arc::new(FakeInner {
            captured: Mutex::new(Vec::new()),
            receiver: tokio::sync::Mutex::new(Some(chunk_receiver)),
            on_drop: tokio::sync::Mutex::new(drop_sender),
            reply,
        }),
    };
    let app = Router::new()
        .route("/v1/chat/completions", post(provider_handler))
        .with_state(fake.clone());
    let server = spawn_server(app).await;
    (fake, server, drop_receiver)
}

// ---------------------------------------------------------------------------
// Helpers de SSE e de consumo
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

fn finish(reason: &str) -> Bytes {
    sse_json(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": reason }] }))
}

fn done() -> Bytes {
    Bytes::from_static(b"data: [DONE]\n\n")
}

fn client(server: &TestServer) -> OpenAiClient {
    OpenAiClient::builder(&server.base_url, "sk-test-stream")
        .model("gpt-4o-mini")
        .build()
        .unwrap()
}

async fn chat(client: &OpenAiClient) -> ChatStream {
    chat_result(client).await.unwrap()
}

async fn chat_result(client: &OpenAiClient) -> Result<ChatStream, ProviderError> {
    client
        .stream_chat(ChatRequest::new(vec![ChatMessage::user("oi")]))
        .await
}

async fn collect(mut stream: ChatStream) -> Vec<StreamEvent> {
    let mut events = Vec::new();
    while let Some(event) = stream.recv().await {
        events.push(event);
    }
    events
}

fn text_of(events: &[StreamEvent]) -> String {
    events
        .iter()
        .filter_map(|event| match event {
            StreamEvent::TextDelta(text) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

#[tokio::test]
async fn tokens_incrementais_com_chunk_partido_e_done() {
    let script = vec![
        Bytes::from_static(b"data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Ol"),
        Bytes::from_static("á\"}}]}\n\n".as_bytes()),
        delta(json!({ "content": ", mundo" })),
        finish("stop"),
        done(),
    ];
    let (_fake, server, _) = spawn_fake(Reply::Sse, script, false, false).await;
    let events = collect(chat(&client(&server)).await).await;

    assert_eq!(text_of(&events), "Olá, mundo");
    assert!(matches!(events.first(), Some(StreamEvent::Started { .. })));
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event, StreamEvent::Completed(_)))
            .count(),
        1
    );
    match events.last() {
        Some(StreamEvent::Completed(completion)) => {
            assert_eq!(completion.finish_reason.as_deref(), Some("stop"));
        }
        other => panic!("esperava Completed no fim, veio {other:?}"),
    }
}

#[tokio::test]
async fn reasoning_e_usage_chegam_tipados() {
    let script = vec![
        delta(json!({ "reasoning_content": "Vou pensar" })),
        delta(json!({ "reasoning": " mais" })),
        delta(json!({ "content": "Olá" })),
        sse_json(json!({
            "choices": [],
            "usage": { "prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7 }
        })),
        done(),
    ];
    let (_fake, server, _) = spawn_fake(Reply::Sse, script, false, false).await;
    let events = collect(chat(&client(&server)).await).await;

    let reasoning: Vec<&str> = events
        .iter()
        .filter_map(|event| match event {
            StreamEvent::ReasoningDelta(text) => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(reasoning, vec!["Vou pensar", " mais"]);
    assert_eq!(text_of(&events), "Olá");
    match events.last() {
        Some(StreamEvent::Completed(completion)) => {
            assert_eq!(completion.usage.unwrap().total_tokens, 7);
        }
        other => panic!("esperava Completed, veio {other:?}"),
    }
}

#[tokio::test]
async fn tool_calls_fragmentados_agregam_por_index() {
    let script = vec![
        delta(json!({
            "tool_calls": [{
                "index": 0, "id": "call_1", "type": "function",
                "function": { "name": "studio_agents_list", "arguments": "{\"lim" }
            }]
        })),
        delta(json!({
            "tool_calls": [{ "index": 0, "function": { "arguments": "it\":3}" } }]
        })),
        finish("tool_calls"),
        done(),
    ];
    let (_fake, server, _) = spawn_fake(Reply::Sse, script, false, false).await;
    let events = collect(chat(&client(&server)).await).await;

    let deltas: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            StreamEvent::ToolCallDelta(delta) => Some(delta.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(deltas.len(), 2);
    assert_eq!(deltas[0].index, 0);
    assert_eq!(deltas[0].id.as_deref(), Some("call_1"));
    assert_eq!(deltas[0].name.as_deref(), Some("studio_agents_list"));
    assert_eq!(deltas[0].arguments, "{\"lim");
    // Snapshot acumulado: o segundo evento já traz os argumentos completos.
    assert_eq!(deltas[1].arguments, "{\"limit\":3}");

    match events.last() {
        Some(StreamEvent::Completed(completion)) => {
            assert_eq!(completion.tool_calls.len(), 1);
            assert_eq!(completion.tool_calls[0].name, "studio_agents_list");
            assert_eq!(completion.tool_calls[0].arguments, "{\"limit\":3}");
        }
        other => panic!("esperava Completed, veio {other:?}"),
    }
}

#[tokio::test]
async fn erro_no_meio_do_stream_vira_failed_sem_repetir_conteudo() {
    let script = vec![
        delta(json!({ "content": "parcial" })),
        sse_json(json!({ "error": { "message": "upstream caiu" } })),
    ];
    let (_fake, server, _) = spawn_fake(Reply::Sse, script, false, false).await;
    let events = collect(chat(&client(&server)).await).await;

    assert_eq!(text_of(&events), "parcial");
    match events.last() {
        Some(StreamEvent::Failed(ProviderError::Stream(message))) => {
            assert!(message.contains("upstream caiu"), "mensagem: {message}");
        }
        other => panic!("esperava Failed(Stream), veio {other:?}"),
    }
    assert!(!events
        .iter()
        .any(|event| matches!(event, StreamEvent::Completed(_))));
}

#[tokio::test]
async fn frame_event_error_interrompe_o_stream() {
    let script = vec![Bytes::from_static(
        b"event: error\ndata: {\"message\":\"gateway explodiu\"}\n\n",
    )];
    let (_fake, server, _) = spawn_fake(Reply::Sse, script, false, false).await;
    let events = collect(chat(&client(&server)).await).await;

    match events.last() {
        Some(StreamEvent::Failed(ProviderError::Stream(message))) => {
            assert!(message.contains("gateway explodiu"), "mensagem: {message}");
        }
        other => panic!("esperava Failed(Stream), veio {other:?}"),
    }
}

#[tokio::test]
async fn stream_vazio_falha_em_vez_de_pendurar() {
    let (_fake, server, _) = spawn_fake(Reply::Sse, vec![], false, false).await;
    let events = collect(chat(&client(&server)).await).await;

    assert!(matches!(
        events.last(),
        Some(StreamEvent::Failed(ProviderError::StreamInterrupted(_)))
    ));
}

#[tokio::test]
async fn done_sem_conteudo_completa() {
    let (_fake, server, _) = spawn_fake(Reply::Sse, vec![done()], false, false).await;
    let events = collect(chat(&client(&server)).await).await;

    match events.last() {
        Some(StreamEvent::Completed(completion)) => {
            assert_eq!(completion.finish_reason, None);
            assert!(completion.tool_calls.is_empty());
        }
        other => panic!("esperava Completed, veio {other:?}"),
    }
}

#[tokio::test]
async fn abort_do_chamador_derruba_a_conexao() {
    let script = vec![delta(json!({ "content": "primeiro" }))];
    let (_fake, server, drop_receiver) = spawn_fake(Reply::Sse, script, true, true).await;
    let mut stream = chat(&client(&server)).await;

    loop {
        match stream.recv().await.expect("stream aberto") {
            StreamEvent::TextDelta(text) => {
                assert_eq!(text, "primeiro");
                break;
            }
            _ => {}
        }
    }
    drop(stream);

    let dropped = tokio::time::timeout(
        Duration::from_secs(2),
        drop_receiver.expect("sinal de drop habilitado"),
    )
    .await;
    assert!(dropped.is_ok(), "o servidor deveria ver a conexão fechada");
}

#[tokio::test]
async fn inatividade_apos_as_headers_estoura_timeout() {
    let script = vec![delta(json!({ "content": "primeiro" }))];
    let (_fake, server, _) = spawn_fake(Reply::Sse, script, true, false).await;
    let client = OpenAiClient::builder(&server.base_url, "sk-test-stream")
        .model("gpt-4o-mini")
        .idle_timeout(Duration::from_millis(100))
        .build()
        .unwrap();
    let events = collect(chat(&client).await).await;

    assert_eq!(text_of(&events), "primeiro");
    assert!(matches!(
        events.last(),
        Some(StreamEvent::Failed(ProviderError::Timeout(_)))
    ));
}

#[tokio::test]
async fn http_401_propaga_sem_vazar_a_chave() {
    let reply = Reply::Json {
        status: StatusCode::UNAUTHORIZED,
        body: r#"{"error":{"message":"chave inválida sk-fake-super-secreta"}}"#.to_owned(),
    };
    let (_fake, server, _) = spawn_fake(reply, vec![], false, false).await;
    let client = OpenAiClient::builder(&server.base_url, "sk-fake-super-secreta")
        .model("gpt-4o-mini")
        .build()
        .unwrap();

    match chat_result(&client).await {
        Err(ProviderError::Http { status, message }) => {
            assert_eq!(status, 401);
            assert!(message.contains("chave inválida"), "mensagem: {message}");
            assert!(
                !message.contains("sk-fake-super-secreta"),
                "vazou a key: {message}"
            );
        }
        other => panic!("esperava Err(Http 401), veio {other:?}"),
    }
}

#[tokio::test]
async fn http_500_propaga_status_e_corpo() {
    let reply = Reply::Json {
        status: StatusCode::INTERNAL_SERVER_ERROR,
        body: "backend indisponível".to_owned(),
    };
    let (_fake, server, _) = spawn_fake(reply, vec![], false, false).await;

    match chat_result(&client(&server)).await {
        Err(ProviderError::Http { status, message }) => {
            assert_eq!(status, 500);
            assert_eq!(message, "backend indisponível");
        }
        other => panic!("esperava Err(Http 500), veio {other:?}"),
    }
}

#[tokio::test]
async fn envia_post_com_stream_headers_extras_e_tools() {
    let body = concat!(
        r#"{"choices":[{"index":0,"message":{"content":"Resposta inteira","reasoning_content":"pensei"},"finish_reason":"stop"}],"#,
        r#""usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}}"#,
    );
    let reply = Reply::Json {
        status: StatusCode::OK,
        body: body.to_owned(),
    };
    let (fake, server, _) = spawn_fake(reply, vec![], false, false).await;
    let client = OpenAiClient::builder(format!("{}/", server.base_url), "sk-test-stream")
        .model("gpt-4o-mini")
        .header("x-calmon-test", "1")
        .build()
        .unwrap();
    let request = ChatRequest::new(vec![ChatMessage::system("sys"), ChatMessage::user("oi")])
        .max_tokens(64)
        .tools(vec![ToolSpec {
            name: "studio_agents_list".to_owned(),
            description: "Lista agentes.".to_owned(),
            parameters: json!({ "type": "object", "properties": {} }),
        }]);
    let events = collect(client.stream_chat(request).await.unwrap()).await;

    let captured = fake.inner.captured.lock().unwrap()[0].clone();
    assert_eq!(
        captured.authorization.as_deref(),
        Some("Bearer sk-test-stream")
    );
    assert_eq!(captured.extra_header.as_deref(), Some("1"));
    assert_eq!(captured.content_type.as_deref(), Some("application/json"));
    assert_eq!(captured.body["stream"], json!(true));
    assert_eq!(captured.body["model"], json!("gpt-4o-mini"));
    assert_eq!(captured.body["max_tokens"], json!(64));
    assert_eq!(
        captured.body["messages"][0],
        json!({ "role": "system", "content": "sys" })
    );
    assert_eq!(
        captured.body["messages"][1],
        json!({ "role": "user", "content": "oi" })
    );
    assert_eq!(
        captured.body["tools"][0]["function"]["name"],
        json!("studio_agents_list")
    );
    assert_eq!(captured.body["tool_choice"], json!("auto"));

    // Gateway ignorou o stream: a completion JSON vira a mesma sequência tipada.
    assert_eq!(text_of(&events), "Resposta inteira");
    assert!(matches!(events[1], StreamEvent::ReasoningDelta(_)));
    match events.last() {
        Some(StreamEvent::Completed(completion)) => {
            assert_eq!(completion.finish_reason.as_deref(), Some("stop"));
            assert_eq!(completion.usage.unwrap().total_tokens, 7);
        }
        other => panic!("esperava Completed, veio {other:?}"),
    }
}
