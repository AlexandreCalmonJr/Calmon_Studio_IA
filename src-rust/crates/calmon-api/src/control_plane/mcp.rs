//! MCP mínimo (JSON-RPC 2.0) sobre o catálogo de capacidades (fatia 3f).
//!
//! Porte de `server/control-plane/mcpServer.ts`: expõe o mesmo contrato do
//! assistente a clientes MCP externos. Toda chamada de ferramenta passa pelo
//! [`ToolGateway`] (política, aprovação, auditoria e undo).
//!
//! Métodos: `initialize`, `notifications/initialized`, `ping`, `tools/list` e
//! `tools/call`. Erros seguem os códigos JSON-RPC do Node (-32600 request
//! inválida, -32601 método não suportado, -32602 ferramenta desconhecida).

use serde_json::{json, Map, Value};

use crate::control_plane::gateway::ToolGateway;
use crate::control_plane::types::{ToolContext, ToolSource};

fn ok(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn fail(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// `true` quando o valor é truthy no sentido do JavaScript.
fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().map(|number| number != 0.0).unwrap_or(false),
        Value::String(text) => !text.is_empty(),
        Value::Array(items) => !items.is_empty(),
        Value::Object(map) => !map.is_empty(),
    }
}

/// `String(value || '')` do JavaScript.
fn js_or_empty(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(true)) => "true".to_owned(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| js_or_empty(Some(item)))
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_owned(),
        _ => String::new(),
    }
}

/// Processa uma requisição MCP (`handleMcpRequest`).
pub async fn handle_mcp_request(
    payload: &Value,
    ctx: &ToolContext,
    gateway: &ToolGateway,
) -> Value {
    let id = match payload.get("id") {
        Some(value) if !value.is_null() => value.clone(),
        _ => Value::Null,
    };

    if let Some(jsonrpc) = payload.get("jsonrpc") {
        if js_truthy(jsonrpc) && jsonrpc.as_str() != Some("2.0") {
            return fail(&id, -32600, "Invalid Request: jsonrpc deve ser \"2.0\".");
        }
    }

    match payload.get("method").and_then(Value::as_str) {
        Some("initialize") => ok(
            &id,
            json!({
                "protocolVersion": "2025-06-18",
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "calmon-studio-control-plane", "version": "1.0.0" },
            }),
        ),
        Some("notifications/initialized") | Some("ping") => ok(&id, json!({})),
        Some("tools/list") => {
            let tools = gateway
                .registry()
                .list()
                .iter()
                .map(|capability| {
                    json!({
                        "name": capability.id,
                        "description": format!(
                            "{} [risco: {}{}]",
                            capability.description,
                            capability.risk.as_str(),
                            if capability.undoable { ", undo" } else { "" }
                        ),
                        "inputSchema": capability.input_schema,
                        "annotations": {
                            "readOnlyHint": capability.risk == crate::control_plane::types::RiskLevel::Read,
                            "destructiveHint": capability.risk == crate::control_plane::types::RiskLevel::Destructive,
                            "idempotentHint": capability.risk == crate::control_plane::types::RiskLevel::Read,
                        },
                    })
                })
                .collect::<Vec<_>>();
            ok(&id, json!({ "tools": tools }))
        }
        Some("tools/call") => {
            let params = payload.get("params");
            let name = js_or_empty(params.and_then(|params| params.get("name")));
            if gateway.registry().get(&name).is_none() {
                return fail(&id, -32602, &format!("Ferramenta desconhecida: {name}"));
            }
            let arguments = match params.and_then(|params| params.get("arguments")) {
                Some(value) if !value.is_null() => value.clone(),
                _ => json!({}),
            };
            let mut call_ctx = ctx.clone();
            call_ctx.source = ToolSource::Api;
            let result = gateway
                .invoke_capability(&name, Some(arguments), &call_ctx, None)
                .await;
            let text = serde_json::to_string_pretty(&result)
                .unwrap_or_else(|_| "{\"ok\":false}".to_owned());
            let mut meta = Map::new();
            meta.insert("status".to_owned(), json!(result.status.as_str()));
            meta.insert("capabilityId".to_owned(), json!(result.capability_id));
            if let Some(undo_id) = &result.undo_id {
                meta.insert("undoId".to_owned(), json!(undo_id));
            }
            if let Some(approval) = &result.approval {
                meta.insert(
                    "approval".to_owned(),
                    serde_json::to_value(approval).unwrap_or(Value::Null),
                );
            }
            ok(
                &id,
                json!({
                    "content": [{ "type": "text", "text": text }],
                    "isError": !result.ok,
                    "_meta": Value::Object(meta),
                }),
            )
        }
        other => {
            let method = other.unwrap_or("desconhecido");
            fail(&id, -32601, &format!("Método não suportado: {method}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::registry::CapabilityRegistry;
    use crate::control_plane::types::{ActorRole, AutonomyLevel};
    use std::sync::Arc;

    const T0: i64 = 1_700_000_000_000;

    fn gateway() -> ToolGateway {
        let mut gateway = ToolGateway::new(
            Arc::new(CapabilityRegistry::embedded().clone()),
            Arc::new(FixedClock::new(T0)),
            Arc::new(SequentialIdSource::new(0)),
        );
        crate::control_plane::domains::register(
            &mut gateway,
            crate::control_plane::domains::agents::AgentsDomainState {
                db_path: std::path::PathBuf::from("./.calmon-brain/brain.db"),
                writer: None,
            },
            crate::control_plane::domains::DomainWriters::default(),
        );
        gateway
    }

    fn ctx() -> ToolContext {
        ToolContext::new(
            ActorRole::Admin,
            AutonomyLevel::Autonomous,
            vec!["*".to_owned()],
        )
    }

    #[tokio::test]
    async fn envelope_de_erro_e_id() {
        let gateway = gateway();
        let ctx = ctx();
        let invalid = handle_mcp_request(
            &json!({ "jsonrpc": "1.0", "id": 7, "method": "initialize" }),
            &ctx,
            &gateway,
        )
        .await;
        assert_eq!(invalid["id"], 7);
        assert_eq!(invalid["error"]["code"], -32600);

        let unsupported =
            handle_mcp_request(&json!({ "jsonrpc": "2.0", "method": "x" }), &ctx, &gateway).await;
        assert_eq!(unsupported["id"], Value::Null);
        assert_eq!(unsupported["error"]["code"], -32601);
        assert_eq!(unsupported["error"]["message"], "Método não suportado: x");
    }

    #[tokio::test]
    async fn tools_list_espelha_o_catalogo() {
        let gateway = gateway();
        let response = handle_mcp_request(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
            &ctx(),
            &gateway,
        )
        .await;
        let tools = response["result"]["tools"].as_array().expect("tools");
        assert_eq!(tools.len(), 81);
        let navigation = tools
            .iter()
            .find(|tool| tool["name"] == "studio.navigation.list")
            .expect("tool");
        assert_eq!(
            navigation["description"],
            "Lista todos os módulos navegáveis e o módulo ativo. [risco: read]"
        );
        assert_eq!(navigation["annotations"]["readOnlyHint"], true);
    }

    #[tokio::test]
    async fn tools_call_executa_e_desconhecida_falha() {
        let gateway = gateway();
        let response = handle_mcp_request(
            &json!({
                "jsonrpc": "2.0", "id": "a",
                "method": "tools/call",
                "params": { "name": "studio.navigation.list", "arguments": {} },
            }),
            &ctx(),
            &gateway,
        )
        .await;
        assert_eq!(response["result"]["_meta"]["status"], "executed");
        assert_eq!(response["result"]["isError"], false);
        let text = response["result"]["content"][0]["text"]
            .as_str()
            .expect("texto");
        assert!(text.contains("\"capabilityId\": \"studio.navigation.list\""));

        let unknown = handle_mcp_request(
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "nao.existe" } }),
            &ctx(),
            &gateway,
        )
        .await;
        assert_eq!(unknown["error"]["code"], -32602);
        assert_eq!(
            unknown["error"]["message"],
            "Ferramenta desconhecida: nao.existe"
        );
    }
}
