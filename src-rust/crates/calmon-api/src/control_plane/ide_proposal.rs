//! Proposta de Diff da IDE e permissão por agente.
//!
//! Peças puras de `server/routes/workspaceRouter.ts` (rota `POST /ide/propose`)
//! e de `src/services/security/sentinelSecurity.ts`:
//!
//! - [`evaluate_agent_folder_permission`] (`evaluateAgentFolderPermission`);
//! - [`build_deterministic_ide_proposal`] (`buildDeterministicIdeProposal`);
//! - [`build_simple_unified_diff`] (`buildSimpleUnifiedDiff`).
//!
//! A rota em si (leitura de `ide_files`/`permissions_matrix`, chamada opcional
//! ao runtime com timeout de 5 s, incidente da Sentinela e resposta JSON) será
//! ligada quando o `routes/workspace.rs` portar esse trecho; estas funções são
//! o núcleo determinístico e testável.
//!
//! # Diferenças declaradas
//!
//! - A regra da matriz de permissões entra como [`serde_json::Value`] (o
//!   snapshot do Node), sem struct própria; campos ausentes seguem o `undefined`
//!   do JS (mode vazio não casa nenhum ramo e cai no allow final, como lá).
//! - `new Date().toLocaleDateString('pt-BR')` é injetado por
//!   [`build_deterministic_ide_proposal`] (sem relógio global).

use serde_json::Value;

/// Decisão de permissão (`PermissionDecision` do Node).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdePermissionDecision {
    /// Pode prosseguir.
    pub allowed: bool,
    /// Exige aprovação visual (Diff + Checkpoint).
    pub requires_approval: bool,
    /// Motivo em pt-BR entregue ao cliente.
    pub reason: String,
}

/// Proposta determinística (`{proposed, summary}`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdeProposal {
    /// Conteúdo completo proposto.
    pub proposed: String,
    /// Resumo em pt-BR.
    pub summary: String,
}

/// `evaluateAgentFolderPermission` de `sentinelSecurity.ts`.
///
/// `rule` é a linha da matriz (`mode`, `proper_name`, `folder_scope`,
/// `capabilities`); `action` é a ação pedida (`modify_diff`, `read`, ...).
pub fn evaluate_agent_folder_permission(
    rule: &Value,
    action: &str,
    file_path: &str,
    vault_locked: bool,
    kill_switch_active: bool,
) -> IdePermissionDecision {
    if kill_switch_active {
        return IdePermissionDecision {
            allowed: false,
            requires_approval: false,
            reason: "Kill Switch Global ativo: todas as operações de escrita e execução estão em quarentena."
                .to_owned(),
        };
    }

    let mode = rule.get("mode").and_then(Value::as_str).unwrap_or("");
    let proper_name = rule
        .get("proper_name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let folder_scope = rule
        .get("folder_scope")
        .and_then(Value::as_str)
        .unwrap_or("");

    if calmon_storage::is_protected_secret_path(file_path) && (vault_locked || mode != "autonomous")
    {
        return IdePermissionDecision {
            allowed: false,
            requires_approval: true,
            reason: format!(
                "Acesso bloqueado pelo Vault Lock: \"{file_path}\" é um recurso protegido de credenciais/segredos."
            ),
        };
    }

    if mode == "blocked" {
        return IdePermissionDecision {
            allowed: false,
            requires_approval: false,
            reason: format!(
                "O agente {proper_name} está explicitamente bloqueado na Matriz de Permissões."
            ),
        };
    }

    let capability_allowed = rule
        .get("capabilities")
        .and_then(|capabilities| capabilities.get(action))
        .map(calmon_storage::js_truthy)
        .unwrap_or(false);
    if !capability_allowed {
        return IdePermissionDecision {
            allowed: false,
            requires_approval: false,
            reason: format!(
                "Permissão \"{action}\" desabilitada para {proper_name} no escopo {folder_scope}."
            ),
        };
    }

    if mode == "read_only" && action != "read" {
        return IdePermissionDecision {
            allowed: false,
            requires_approval: true,
            reason: format!(
                "{proper_name} opera em modo Somente Leitura (Plano); alteração exige elevação ou aprovação."
            ),
        };
    }

    if mode == "ask_approval" && action != "read" {
        return IdePermissionDecision {
            allowed: true,
            requires_approval: true,
            reason: "Permitido mediante aprovação visual (Diff + Checkpoint) antes da aplicação."
                .to_owned(),
        };
    }

    IdePermissionDecision {
        allowed: true,
        requires_approval: false,
        reason: format!(
            "Operação \"{action}\" autorizada para {proper_name} no escopo {folder_scope}."
        ),
    }
}

/// `buildDeterministicIdeProposal` de `workspaceRouter.ts`.
///
/// `today_pt_br` substitui `new Date().toLocaleDateString('pt-BR')`.
pub fn build_deterministic_ide_proposal(
    file_path: &str,
    current_content: &str,
    instruction: &str,
    today_pt_br: &str,
) -> IdeProposal {
    let clean_instr = instruction.trim();
    let lower = clean_instr.to_lowercase();

    if file_path.ends_with("sessionGuard.ts") {
        let addition = "\nexport function assertValidSession(session: SessionContext | null): asserts session is SessionContext {\n  if (!session || !validateSessionAge(session)) {\n    throw new Error('Sessão expirada ou inválida. Faça login novamente.');\n  }\n}\n";
        if !current_content.contains("assertValidSession") {
            return IdeProposal {
                proposed: format!("{}\n{addition}", trim_end_js(current_content)),
                summary: format!(
                    "Adicionada guarda estrita assertValidSession() e comentário de auditoria conforme solicitado: \"{}\".",
                    js_slice_chars(clean_instr, 80)
                ),
            };
        }
    }

    if file_path.ends_with("rateLimiter.ts") {
        let updated = if current_content.contains("cleanupExpiredBuckets") {
            current_content.replace("limit = 60", "limit = 45")
        } else {
            format!(
                "{}\n\nexport function cleanupExpiredBuckets(now = Date.now()): number {{\n  let removed = 0;\n  for (const [key, entry] of hits.entries()) {{\n    if (now > entry.resetAt) {{\n      hits.delete(key);\n      removed += 1;\n    }}\n  }}\n  return removed;\n}}\n",
                trim_end_js(current_content)
            )
        };
        return IdeProposal {
            proposed: updated,
            summary: format!(
                "Reforçado controle de rate limit com limpeza automática de janelas expiradas ({}).",
                js_slice_chars(clean_instr, 72)
            ),
        };
    }

    if file_path.ends_with(".md") {
        let bullet = format!("\n- **Regra atualizada ({today_pt_br}):** {clean_instr}");
        return IdeProposal {
            proposed: format!("{}{bullet}\n", trim_end_js(current_content)),
            summary: format!(
                "Documentação atualizada com nova diretriz: \"{}\".",
                js_slice_chars(clean_instr, 80)
            ),
        };
    }

    let comment_prefix = if file_path.ends_with(".tsx") || file_path.ends_with(".ts") {
        "//"
    } else {
        "#"
    };
    let marker = format!("{comment_prefix} [Dante IDE] Alteração aplicada: {clean_instr}");
    let proposed = if lower.contains("log") || lower.contains("audit") {
        format!(
            "{marker}\n{}\n{comment_prefix} Verificado pelo fluxo Diff + Checkpoint\n",
            trim_end_js(current_content)
        )
    } else {
        format!("{}\n\n{marker}\n", trim_end_js(current_content))
    };
    IdeProposal {
        proposed,
        summary: format!(
            "Proposta estruturada gerada para {file_path} com base na instrução: \"{}\".",
            js_slice_chars(clean_instr, 80)
        ),
    }
}

/// `buildSimpleUnifiedDiff` de `sentinelSecurity.ts`.
pub fn build_simple_unified_diff(file_path: &str, before_text: &str, after_text: &str) -> String {
    let before_lines: Vec<&str> = before_text.split('\n').collect();
    let after_lines: Vec<&str> = after_text.split('\n').collect();
    let max_len = before_lines.len().max(after_lines.len());
    let mut out: Vec<String> = vec![
        format!("diff --git a/{file_path} b/{file_path}"),
        format!("--- a/{file_path}"),
        format!("+++ b/{file_path}"),
        format!("@@ -1,{} +1,{} @@", before_lines.len(), after_lines.len()),
    ];
    for index in 0..max_len {
        let before = before_lines.get(index);
        let after = after_lines.get(index);
        if before == after && before.is_some() {
            out.push(format!(" {}", before.copied().unwrap_or("")));
        } else {
            if let Some(before) = before {
                out.push(format!("-{before}"));
            }
            if let Some(after) = after {
                out.push(format!("+{after}"));
            }
        }
    }
    out.join("\n")
}

/// `String.prototype.trimEnd()` (whitespace do ECMAScript no fim).
fn trim_end_js(text: &str) -> &str {
    text.trim_end_matches(|character: char| {
        matches!(
            character,
            '\u{0009}'..='\u{000D}'
                | '\u{0020}'
                | '\u{00A0}'
                | '\u{1680}'
                | '\u{2000}'..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
        )
    })
}

/// `slice` aproximado por caracteres (o limite é ASCII na prática).
fn js_slice_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rule(mode: &str) -> Value {
        json!({
            "agent_role": "coding_agent",
            "proper_name": "Dante",
            "folder_scope": "projeto",
            "mode": mode,
            "capabilities": { "read": true, "modify_diff": true },
        })
    }

    #[test]
    fn permissao_reproduz_os_ramos_do_node() {
        let kill = evaluate_agent_folder_permission(
            &rule("autonomous"),
            "modify_diff",
            "src/a.ts",
            false,
            true,
        );
        assert!(!kill.allowed);
        assert!(kill.reason.contains("Kill Switch Global ativo"));

        let protected = evaluate_agent_folder_permission(
            &rule("ask_approval"),
            "modify_diff",
            ".env",
            true,
            false,
        );
        assert!(!protected.allowed);
        assert!(protected.requires_approval);
        assert!(protected.reason.contains("Vault Lock"));

        let blocked = evaluate_agent_folder_permission(
            &rule("blocked"),
            "modify_diff",
            "src/a.ts",
            false,
            false,
        );
        assert!(!blocked.allowed);
        assert!(blocked.reason.contains("explicitamente bloqueado"));

        let mut no_capability = rule("autonomous");
        no_capability["capabilities"]["modify_diff"] = json!(false);
        let denied = evaluate_agent_folder_permission(
            &no_capability,
            "modify_diff",
            "src/a.ts",
            false,
            false,
        );
        assert!(!denied.allowed);
        assert!(denied.reason.contains("desabilitada para Dante"));

        let read_only = evaluate_agent_folder_permission(
            &rule("read_only"),
            "modify_diff",
            "src/a.ts",
            false,
            false,
        );
        assert!(!read_only.allowed);
        assert!(read_only.requires_approval);

        let ask = evaluate_agent_folder_permission(
            &rule("ask_approval"),
            "modify_diff",
            "src/a.ts",
            false,
            false,
        );
        assert!(ask.allowed);
        assert!(ask.requires_approval);

        let allowed = evaluate_agent_folder_permission(
            &rule("autonomous"),
            "modify_diff",
            "src/a.ts",
            false,
            false,
        );
        assert!(allowed.allowed);
        assert!(!allowed.requires_approval);
        assert!(allowed.reason.contains("autorizada para Dante"));
    }

    #[test]
    fn proposta_deterministica_cobre_markdown_generico_e_log() {
        let markdown = build_deterministic_ide_proposal(
            "docs/nota.md",
            "conteúdo\n",
            "  nova regra  ",
            "19/12/2026",
        );
        assert_eq!(
            markdown.proposed,
            "conteúdo\n- **Regra atualizada (19/12/2026):** nova regra\n"
        );
        assert!(markdown.summary.contains("Documentação atualizada"));

        let generic =
            build_deterministic_ide_proposal("src/main.ts", "let a = 1;\n", "ajuste", "19/12/2026");
        assert!(generic
            .proposed
            .ends_with("// [Dante IDE] Alteração aplicada: ajuste\n"));
        assert!(generic.proposed.starts_with("let a = 1;"));

        let audit = build_deterministic_ide_proposal(
            "src/audit.ts",
            "let a = 1;",
            "revisar o audit",
            "19/12/2026",
        );
        assert!(audit
            .proposed
            .starts_with("// [Dante IDE] Alteração aplicada: revisar o audit"));
        assert!(audit
            .proposed
            .ends_with("// Verificado pelo fluxo Diff + Checkpoint\n"));

        let session_guard = build_deterministic_ide_proposal(
            "src/sessionGuard.ts",
            "const x = 1;",
            "guarde a sessão",
            "19/12/2026",
        );
        assert!(session_guard.proposed.contains("assertValidSession"));

        let limiter = build_deterministic_ide_proposal(
            "src/rateLimiter.ts",
            "const limit = 60;",
            "reforce",
            "19/12/2026",
        );
        assert!(limiter.proposed.contains("cleanupExpiredBuckets"));
    }

    #[test]
    fn diff_unificado_simples_espelha_o_node() {
        let diff = build_simple_unified_diff("src/a.ts", "um\ndois", "um\ntres");
        assert_eq!(
            diff,
            "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n um\n-dois\n+tres"
        );
    }
}
