//! Adapter [`ToolExecutor`] do loop de ferramentas (fatia 3d do ADR-017).
//!
//! Ponte entre `calmon_services::provider::run_tool_loop` e o
//! [`ToolGateway`]: o loop entrega a chamada crua do modelo (nome da ferramenta
//! + argumentos em texto) e este adapter
//!
//! 1. resolve o nome no mapa invertido do registro (nome → capability);
//! 2. faz o parse dos argumentos como objeto JSON;
//! 3. chama o gateway, o único que executa handlers.
//!
//! O conteúdo devolvido ao modelo é o mesmo objeto que o Node entrega em
//! `functionResponse.response` (`resultData` de `assistantTools.ts`):
//! `status`, `capabilityId` e, quando existirem, `undoId`, `approvalId`,
//! `error` e `output`. O resumo em português para a UI (`describeOutput`) é
//! específico de cada domínio e entra com as capacidades migradas (3e).
//!
//! Diferença declarada: o `parseToolArguments` do Node trata JSON inválido como
//! `{}`; aqui JSON inválido vira `ToolOutcome::failure` para o modelo, como
//! manda o ADR-017 (nunca panic). Argumentos vazios são `{}`, e um JSON válido
//! que não é objeto também vira `{}` (igual ao Node).

use std::collections::BTreeMap;
use std::future::Future;
use std::sync::Arc;

use calmon_services::provider::{ToolCall, ToolExecutor, ToolOutcome};
use serde_json::{json, Map, Value};

use crate::control_plane::gateway::ToolGateway;
use crate::control_plane::types::{ToolContext, ToolResult};

/// Executor do loop de ferramentas sobre o gateway real.
#[derive(Clone)]
pub struct GatewayExecutor {
    gateway: Arc<ToolGateway>,
    ctx: ToolContext,
    capability_by_tool: BTreeMap<String, String>,
}

impl GatewayExecutor {
    /// Executor vinculado ao contexto do turno, com o mapa de nomes do registro.
    pub fn new(gateway: Arc<ToolGateway>, ctx: ToolContext) -> Self {
        let capability_by_tool =
            crate::control_plane::registry::invert_tool_map(&gateway.registry().tool_name_map());
        Self {
            gateway,
            ctx,
            capability_by_tool,
        }
    }

    /// Mapa nome-de-ferramenta → capability usado por este executor.
    pub fn capability_by_tool(&self) -> &BTreeMap<String, String> {
        &self.capability_by_tool
    }
}

/// Objeto de resposta ao modelo, igual a `resultData` no Node.
fn result_data(result: &ToolResult) -> Value {
    let mut data = Map::new();
    data.insert("status".to_owned(), json!(result.status.as_str()));
    data.insert("capabilityId".to_owned(), json!(result.capability_id));
    if let Some(undo_id) = &result.undo_id {
        data.insert("undoId".to_owned(), json!(undo_id));
    }
    if let Some(approval) = &result.approval {
        data.insert("approvalId".to_owned(), json!(approval.id));
    }
    if let Some(error) = &result.error {
        data.insert("error".to_owned(), json!(error));
    }
    if let Some(output) = &result.output {
        data.insert("output".to_owned(), output.clone());
    }
    Value::Object(data)
}

/// Serializa o objeto de resposta para o modelo (nunca falha com JSON válido).
fn content(data: &Value) -> String {
    serde_json::to_string(data).unwrap_or_else(|_| "{\"status\":\"failed\"}".to_owned())
}

impl ToolExecutor for GatewayExecutor {
    fn execute(&self, call: ToolCall) -> impl Future<Output = ToolOutcome> + Send {
        let gateway = self.gateway.clone();
        let ctx = self.ctx.clone();
        let capability_by_tool = self.capability_by_tool.clone();
        async move {
            let tool = call.name;
            let Some(capability_id) = capability_by_tool.get(&tool).cloned() else {
                return ToolOutcome::failure(content(&json!({
                    "status": "failed",
                    "error": "unknown_tool",
                    "tool": tool,
                })));
            };
            let arguments = if call.arguments.trim().is_empty() {
                json!({})
            } else {
                match serde_json::from_str::<Value>(&call.arguments) {
                    Ok(value) => value,
                    Err(error) => {
                        return ToolOutcome::failure(format!(
                            "Argumentos inválidos para {tool}: {error}"
                        ));
                    }
                }
            };
            let arguments = if arguments.is_object() {
                arguments
            } else {
                json!({})
            };
            let result = gateway
                .invoke_capability(&capability_id, Some(arguments), &ctx, None)
                .await;
            let data = result_data(&result);
            ToolOutcome {
                content: content(&data),
                is_error: !result.ok,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::gateway::{CapabilityHandler, ToolGateway};
    use crate::control_plane::registry::CapabilityRegistry;
    use crate::control_plane::types::{ActorRole, AutonomyLevel};
    use serde_json::json;

    fn gateway() -> Arc<ToolGateway> {
        let manifest = json!({
            "capabilities": [
                {
                    "id": "test.echo", "namespace": "test", "title": "Eco",
                    "description": "Eco.", "risk": "read", "undoable": false,
                    "requiresApproval": false, "scopes": ["test:read"],
                    "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
                },
                {
                    "id": "test.danger", "namespace": "test", "title": "Perigo",
                    "description": "Destrutiva.", "risk": "destructive", "undoable": false,
                    "requiresApproval": true, "scopes": ["test:write"],
                    "inputSchema": {
                        "type": "object",
                        "properties": { "alvo": { "type": "string" } },
                        "required": ["alvo"],
                        "additionalProperties": false
                    }
                }
            ]
        });
        let registry = Arc::new(
            CapabilityRegistry::from_manifest_json(&manifest.to_string()).expect("manifesto"),
        );
        let mut gateway = ToolGateway::new(
            registry,
            Arc::new(FixedClock::new(1_700_000_000_000)),
            Arc::new(SequentialIdSource::new(0)),
        );
        let handler: CapabilityHandler = Arc::new(|input, _ctx| Box::pin(async move { Ok(input) }));
        gateway.register_handler("test.echo", handler.clone());
        gateway.register_handler("test.danger", handler);
        Arc::new(gateway)
    }

    fn ctx() -> ToolContext {
        ToolContext::new(
            ActorRole::Admin,
            AutonomyLevel::Autonomous,
            vec!["*".to_owned()],
        )
    }

    fn executor() -> GatewayExecutor {
        GatewayExecutor::new(gateway(), ctx())
    }

    fn call(name: &str, arguments: &str) -> ToolCall {
        ToolCall {
            id: Some("call_1".to_owned()),
            name: name.to_owned(),
            arguments: arguments.to_owned(),
        }
    }

    #[tokio::test]
    async fn ferramenta_desconhecida_vira_erro_para_o_modelo() {
        let outcome = executor().execute(call("nao_existe", "{}")).await;
        assert!(outcome.is_error);
        let data: Value = serde_json::from_str(&outcome.content).expect("JSON");
        assert_eq!(data["status"], "failed");
        assert_eq!(data["error"], "unknown_tool");
        assert_eq!(data["tool"], "nao_existe");
    }

    #[tokio::test]
    async fn argumentos_invalidos_viram_erro_para_o_modelo() {
        let outcome = executor().execute(call("test_echo", "{nao é json")).await;
        assert!(outcome.is_error);
        assert!(
            outcome
                .content
                .starts_with("Argumentos inválidos para test_echo"),
            "{}",
            outcome.content
        );
    }

    #[tokio::test]
    async fn argumentos_nao_objeto_viram_objeto_vazio() {
        let outcome = executor().execute(call("test_echo", "[1,2,3]")).await;
        assert!(!outcome.is_error);
        let data: Value = serde_json::from_str(&outcome.content).expect("JSON");
        assert_eq!(data["status"], "executed");
        assert_eq!(data["capabilityId"], "test.echo");
        assert_eq!(data["output"], json!({}));
    }

    #[tokio::test]
    async fn executa_pelo_gateway() {
        let outcome = executor().execute(call("test_echo", "")).await;
        assert!(!outcome.is_error);
        let data: Value = serde_json::from_str(&outcome.content).expect("JSON");
        assert_eq!(data["status"], "executed");
        assert_eq!(data["capabilityId"], "test.echo");
        assert!(data.get("approvalId").is_none());
    }

    #[tokio::test]
    async fn aprovacao_pendente_devolve_approval_id_e_nao_executa() {
        let outcome = executor()
            .execute(call("test_danger", "{\"alvo\":\"a\"}"))
            .await;
        assert!(!outcome.is_error);
        let data: Value = serde_json::from_str(&outcome.content).expect("JSON");
        assert_eq!(data["status"], "pending_approval");
        assert_eq!(data["capabilityId"], "test.danger");
        assert!(data["approvalId"]
            .as_str()
            .is_some_and(|id| id.starts_with("apr_")));
        assert!(data.get("output").is_none());
    }

    #[test]
    fn mapa_de_nomes_cobre_o_registro() {
        let executor = executor();
        assert_eq!(executor.capability_by_tool().len(), 2);
        assert_eq!(
            executor.capability_by_tool().get("test_echo"),
            Some(&"test.echo".to_owned())
        );
    }
}
