//! Ponte stdio com o worker Python (`server/brain/pythonWorkerBridge.ts`).
//!
//! Mantém um processo filho (`python3 <script>` no Node) vivo, escreve pedidos
//! `{id, method, params}` por linha no stdin e casa as respostas
//! `{id, ok, result, error, elapsed_ms}` lidas do stdout por um thread leitor.
//! Um `Mutex` de pendências liga a resposta ao `oneshot` de quem chamou, com
//! timeout por chamada. O processo é reiniciado sob demanda; ao sair, todas as
//! pendências falham com a mensagem do Node.
//!
//! # Diferenças declaradas
//!
//! - O comando (programa + argumentos) é injetado, em vez de `python3` +
//!   script fixos; os testes usam um script Node falso.
//! - `close` é explícito (o Node também tem `close`); o `Drop` não mata o
//!   processo.
//! - Métricas do bridge Node não são portadas.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::oneshot;

/// Timeout default de cada chamada.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(60);

/// Configuração da ponte.
#[derive(Debug, Clone)]
pub struct PythonBridgeConfig {
    /// Programa + argumentos (ex.: `["python3", "worker.py"]`).
    pub command: Vec<String>,
    /// Timeout por chamada.
    pub timeout: Duration,
}

impl PythonBridgeConfig {
    /// Configuração com o comando informado e o timeout default.
    pub fn new(command: Vec<String>) -> Self {
        Self {
            command,
            timeout: DEFAULT_TIMEOUT,
        }
    }

    /// Define o timeout por chamada.
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }
}

struct ChildState {
    child: Child,
    stdin: ChildStdin,
    generation: u64,
}

struct Shared {
    config: PythonBridgeConfig,
    state: Mutex<Option<ChildState>>,
    pending: Mutex<HashMap<String, oneshot::Sender<Result<(Value, i64), String>>>>,
    generation: std::sync::atomic::AtomicU64,
}

impl Shared {
    /// Falha todas as pendências com `message` (processo saiu/encerrado).
    fn fail_pending(&self, message: &str) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        for (_, sender) in pending.drain() {
            let _ = sender.send(Err(message.to_owned()));
        }
    }
}

/// Ponte compartilhável (clones usam o mesmo processo e pendências).
#[derive(Clone)]
pub struct PythonWorkerBridge {
    shared: Arc<Shared>,
}

impl std::fmt::Debug for PythonWorkerBridge {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("PythonWorkerBridge")
            .field("command", &self.shared.config.command)
            .finish()
    }
}

impl PythonWorkerBridge {
    /// Cria a ponte (o processo sobe na primeira chamada).
    pub fn new(config: PythonBridgeConfig) -> Self {
        Self {
            shared: Arc::new(Shared {
                config,
                state: Mutex::new(None),
                pending: Mutex::new(HashMap::new()),
                generation: std::sync::atomic::AtomicU64::new(0),
            }),
        }
    }

    /// Executa `method` com `params`, devolvendo `(result, elapsed_ms)`.
    pub async fn call(&self, method: &str, params: Value) -> Result<(Value, i64), String> {
        self.ensure_process()?;
        let id = format!(
            "py_{}_{}",
            crate::control_plane::artifact_storage::base36_now(),
            hex6()
        );
        let (sender, receiver) = oneshot::channel();
        self.shared
            .pending
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .insert(id.clone(), sender);

        let payload = serde_json::json!({ "id": &id, "method": method, "params": params });
        {
            let mut guard = self
                .shared
                .state
                .lock()
                .unwrap_or_else(|poison| poison.into_inner());
            let Some(state) = guard.as_mut() else {
                self.shared
                    .pending
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner())
                    .remove(&id);
                return Err("Worker Python encerrado.".to_owned());
            };
            let line = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_owned());
            if let Err(error) = writeln!(state.stdin, "{line}").and_then(|_| state.stdin.flush()) {
                *guard = None;
                self.shared
                    .pending
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner())
                    .remove(&id);
                return Err(format!("Falha ao enviar comando ao Worker Python: {error}"));
            }
        }

        match tokio::time::timeout(self.shared.config.timeout, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("Worker Python encerrado.".to_owned()),
            Err(_) => {
                self.shared
                    .pending
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner())
                    .remove(&id);
                Err(format!(
                    "Timeout no Worker Python ao executar \"{method}\"."
                ))
            }
        }
    }

    /// Encerra o processo e falha as pendências (idempotente).
    pub fn close(&self) {
        if let Some(mut state) = self
            .shared
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .take()
        {
            let _ = state.child.kill();
            let _ = state.child.wait();
        }
        self.shared.fail_pending("Worker Python encerrado.");
    }

    /// Garante um processo vivo (sobe de novo se o anterior saiu).
    fn ensure_process(&self) -> Result<(), String> {
        let mut guard = self
            .shared
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let Some(state) = guard.as_mut() {
            match state.child.try_wait() {
                Ok(None) => return Ok(()),
                _ => *guard = None,
            }
        }
        let Some(program) = self.shared.config.command.first() else {
            return Err("Comando do Worker Python vazio.".to_owned());
        };
        let mut command = Command::new(program);
        command
            .args(&self.shared.config.command[1..])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = command
            .spawn()
            .map_err(|error| format!("Falha ao iniciar python3: {error}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Worker Python sem stdin.".to_owned())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Worker Python sem stdout.".to_owned())?;
        let generation = self
            .shared
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1;
        *guard = Some(ChildState {
            child,
            stdin,
            generation,
        });
        drop(guard);

        let shared = self.shared.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(message) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                let Some(id) = message.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let Some(sender) = shared
                    .pending
                    .lock()
                    .unwrap_or_else(|poison| poison.into_inner())
                    .remove(id)
                else {
                    continue;
                };
                let elapsed = message
                    .get("elapsed_ms")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                if message.get("ok").and_then(Value::as_bool).unwrap_or(false) {
                    let _ = sender.send(Ok((
                        message.get("result").cloned().unwrap_or(Value::Null),
                        elapsed,
                    )));
                } else {
                    let error = message
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("Erro no Worker Python.")
                        .to_owned();
                    let _ = sender.send(Err(error));
                }
            }
            // Um leitor antigo não pode derrubar o processo novo nem as
            // pendências dele (geração).
            let mut state = shared
                .state
                .lock()
                .unwrap_or_else(|poison| poison.into_inner());
            if state.as_ref().map(|state| state.generation) == Some(generation) {
                *state = None;
                drop(state);
                shared.fail_pending("Worker Python reiniciou antes de responder.");
            }
        });
        Ok(())
    }
}

/// `crypto.randomBytes(3).toString('hex')`.
fn hex6() -> String {
    let mut buffer = [0_u8; 3];
    let _ = getrandom::getrandom(&mut buffer);
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Script Node que fala o protocolo do worker: ecoa, falha ou fica mudo.
    const ECHO_SCRIPT: &str = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'slow') return;
  if (msg.method === 'fail') {
    console.log(JSON.stringify({ id: msg.id, ok: false, error: 'quebrou' }));
    return;
  }
  console.log(JSON.stringify({
    id: msg.id,
    ok: true,
    result: { method: msg.method, params: msg.params },
    elapsed_ms: 3,
  }));
});
"#;

    fn bridge(timeout_ms: u64) -> PythonWorkerBridge {
        PythonWorkerBridge::new(
            PythonBridgeConfig::new(vec![
                "node".to_owned(),
                "-e".to_owned(),
                ECHO_SCRIPT.to_owned(),
            ])
            .with_timeout(Duration::from_millis(timeout_ms)),
        )
    }

    #[tokio::test]
    async fn chama_metodos_no_mesmo_processo() {
        let bridge = bridge(5_000);
        let (result, elapsed) = bridge.call("ping", json!({ "x": 1 })).await.expect("ping");
        assert_eq!(result["method"], "ping");
        assert_eq!(result["params"]["x"], 1);
        assert_eq!(elapsed, 3);
        let (result, _) = bridge
            .call("analyze_workspace", json!({ "db_path": "a.db" }))
            .await
            .expect("analyze");
        assert_eq!(result["params"]["db_path"], "a.db");
        bridge.close();
    }

    #[tokio::test]
    async fn erro_do_worker_vira_err() {
        let bridge = bridge(5_000);
        assert_eq!(
            bridge.call("fail", json!({})).await,
            Err("quebrou".to_owned())
        );
        bridge.close();
    }

    #[tokio::test]
    async fn timeout_e_encerramento() {
        // Fase 1: o worker fake ignora `slow` e nunca responde, então o
        // timeout curto e explícito dispara sem depender do timing do host.
        let timeout_bridge = bridge(300);
        let error = timeout_bridge
            .call("slow", json!({}))
            .await
            .expect_err("timeout");
        assert!(error.contains("Timeout no Worker Python"));
        timeout_bridge.close();

        // Fase 2: após o close, uma nova chamada reinicia o processo (como no
        // Node). Timeout folgado para que o boot do processo sob carga
        // paralela não transforme a asserção em flake.
        let warm = bridge(30_000);
        let (result, _) = warm.call("ping", json!({})).await.expect("primeiro");
        assert_eq!(result["method"], "ping");
        warm.close();
        let (result, _) = warm.call("ping", json!({})).await.expect("reiniciou");
        assert_eq!(result["method"], "ping");
        warm.close();
    }
}
