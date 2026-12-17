//! Política determinística do control plane (fatia 3b do ADR-017).
//!
//! Porte fiel de `server/control-plane/policyEngine.ts`: as mesmas decisões, na
//! mesma ordem e com os mesmos motivos (em português) do Node.
//!
//! Contrato:
//!
//! - sem estado global: kill switch e override de autonomia entram por
//!   parâmetro ([`PolicyOptions`]), nunca de um singleton;
//! - ativar o kill switch é sempre permitido (contenção imediata), mesmo com
//!   ele já ativo; desativá-lo continua passando pela política;
//! - kill switch ativo nega qualquer outra capacidade;
//! - escopo ausente nega;
//! - leitura permite;
//! - escrita reversível permite (undo obrigatório);
//! - escrita sem undo, destrutiva ou externa exige aprovação humana;
//! - ator `read_only` nunca escreve.
//!
//! A opção `denyUnscoped` do Node nunca é lida por `evaluatePolicy`; por isso
//! não existe em [`PolicyOptions`].

use serde_json::Value;

use crate::control_plane::types::{
    ActorRole, AutonomyLevel, PolicyOutcome, RiskLevel, ToolContext,
};

/// Id da capacidade do kill switch do Studio (mesma string do Node).
const KILL_SWITCH_CAPABILITY_ID: &str = "studio.system.kill_switch";

/// Recorte mínimo de `CapabilityDefinition` que a política lê.
///
/// O descritor completo do registro (`CapabilityDescriptor`, fatia 3a) é
/// convertido para este tipo no gateway; aqui não há schema, handler nem tags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyCapability {
    /// Identificador canônico `namespace.action`.
    pub id: String,
    /// Risco declarado; define a ordem das decisões.
    pub risk: RiskLevel,
    /// `true` quando a execução registra undo.
    pub undoable: bool,
    /// Aprovação exigida pela própria declaração da capacidade (`false` no
    /// Node quando o campo opcional está ausente).
    pub requires_approval: bool,
    /// Escopos exigidos: todos, salvo o curinga `*` no contexto.
    pub scopes: Vec<String>,
}

/// Entrada de [`evaluate_policy`] (mesmo formato de `PolicyInput` do Node).
#[derive(Debug, Clone, Copy)]
pub struct PolicyInput<'a> {
    /// Capacidade a executar, já resolvida pelo registro.
    pub capability: &'a PolicyCapability,
    /// Contexto do turno (ator, autonomia, escopos).
    pub ctx: &'a ToolContext,
    /// Argumentos já validados pelo schema no gateway; `Value::Null` quando
    /// não houver input.
    pub input: &'a Value,
}

/// Opções externas da política.
///
/// O Node também aceita `denyUnscoped`, mas `evaluatePolicy` nunca a lê; ela é
/// omitida aqui de propósito para não sugerir um efeito que não existe.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PolicyOptions {
    /// Estado atual do kill switch (injetado, nunca global).
    pub kill_switch_active: bool,
    /// `true` só quando o Gateway validou uma aprovação humana real
    /// (existente, aprovada, vinculada à capacidade e à entrada, não consumida
    /// e não expirada). A mera presença de `ctx.approval_id` não autoriza nada.
    pub approval_validated: bool,
    /// Override do `autonomyGovernor` para a capacidade. No Node só existem
    /// `autonomous` e `ask_approval`; `read_only` aqui não tem efeito e cai no
    /// fluxo normal.
    pub autonomy_override: Option<AutonomyLevel>,
}

/// Decisão da política (mesmo `PolicyDecision` do Node).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyDecision {
    /// Resultado determinístico: permite, pede revisão humana ou nega.
    pub outcome: PolicyOutcome,
    /// Risco da capacidade avaliada.
    pub risk: RiskLevel,
    /// Motivo em português, idêntico ao do Node.
    pub reason: String,
    /// `true` quando a execução depende de aprovação humana.
    pub requires_approval: bool,
}

/// Escopos padrão de um papel (porte de `normalizeScopes`).
///
/// O contexto real recebe esses escopos no login; a política apenas os compara
/// com os exigidos pela capacidade.
pub fn normalize_scopes(role: ActorRole) -> Vec<String> {
    // `Companion` cobre o caso `companion` e o `default` do Node.
    let scopes: &[&str] = match role {
        ActorRole::Admin | ActorRole::System => &["*"],
        ActorRole::Developer => &[
            "studio:read",
            "studio:write",
            "studio:execute",
            "audit:read",
        ],
        ActorRole::Auditor => &["studio:read", "audit:read"],
        ActorRole::Companion => &["studio:read"],
    };
    scopes.iter().map(|scope| (*scope).to_owned()).collect()
}

/// `true` se o contexto satisfaz todos os escopos exigidos.
///
/// `*` no contexto é curinga e satisfaz qualquer exigência, como no Node. Uma
/// lista vazia de exigências é sempre satisfeita (`every([])` no Node).
pub fn has_scope<S: AsRef<str>>(ctx: &ToolContext, scopes: &[S]) -> bool {
    if ctx.scopes.iter().any(|scope| scope == "*") {
        return true;
    }
    scopes.iter().all(|required| {
        ctx.scopes
            .iter()
            .any(|granted| granted == required.as_ref())
    })
}

/// Avalia a política determinística para uma chamada de capacidade.
///
/// A ordem das decisões e os motivos são idênticos a `evaluatePolicy` do Node.
/// [`RiskLevel`] é ordenado como `read < write < destructive < external`, a
/// mesma ordem do `RISK_ORDER` do Node.
pub fn evaluate_policy(input: PolicyInput<'_>, options: PolicyOptions) -> PolicyDecision {
    let capability = input.capability;

    // Ativar o kill switch é sempre permitido (contenção imediata), mesmo com
    // ele já ativo. Desativar continua exigindo aprovação explícita.
    if capability.id == KILL_SWITCH_CAPABILITY_ID && wants_kill_switch_active(input.input) {
        return decision(
            PolicyOutcome::Allow,
            capability.risk,
            "Ativação do kill switch é permitida imediatamente.",
            false,
        );
    }

    if options.kill_switch_active {
        return decision(
            PolicyOutcome::Deny,
            capability.risk,
            "Kill switch ativo: nenhuma ferramenta pode ser executada.",
            false,
        );
    }

    if !has_scope(input.ctx, &capability.scopes) {
        return decision(
            PolicyOutcome::Deny,
            capability.risk,
            format!("Escopo insuficiente para {}.", capability.id),
            false,
        );
    }

    if input.ctx.autonomy == AutonomyLevel::ReadOnly && capability.risk > RiskLevel::Read {
        return decision(
            PolicyOutcome::Deny,
            capability.risk,
            "Ator em modo somente leitura não pode executar escrita.",
            false,
        );
    }

    if capability.risk == RiskLevel::Read {
        return decision(
            PolicyOutcome::Allow,
            capability.risk,
            "Leitura permitida.",
            false,
        );
    }

    let approval_required = capability.requires_approval
        || capability.risk == RiskLevel::Destructive
        || capability.risk == RiskLevel::External
        || (capability.risk == RiskLevel::Write && !capability.undoable);

    match options.autonomy_override {
        Some(AutonomyLevel::Autonomous) if capability.risk == RiskLevel::Write => {
            return decision(
                PolicyOutcome::Allow,
                capability.risk,
                "Autonomia promovida por evidência (escrita reversível).",
                false,
            );
        }
        Some(AutonomyLevel::AskApproval) if capability.risk == RiskLevel::Write => {
            return decision(
                PolicyOutcome::Review,
                capability.risk,
                "Autonomia rebaixada: escrita exige aprovação.",
                true,
            );
        }
        _ => {}
    }

    if !approval_required {
        let reason = if capability.undoable {
            "Escrita reversível permitida com registro de undo."
        } else {
            "Escrita permitida."
        };
        return decision(PolicyOutcome::Allow, capability.risk, reason, false);
    }

    if options.approval_validated {
        return decision(
            PolicyOutcome::Allow,
            capability.risk,
            "Execução autorizada por aprovação humana validada pelo Gateway.",
            false,
        );
    }

    let reason = match capability.risk {
        RiskLevel::Destructive => "Ação destrutiva exige aprovação humana explícita.",
        RiskLevel::External => "Ação externa exige aprovação humana explícita.",
        _ => "Ação sem undo exige aprovação humana explícita.",
    };
    decision(PolicyOutcome::Review, capability.risk, reason, true)
}

/// Monta a decisão com o motivo já resolvido.
fn decision(
    outcome: PolicyOutcome,
    risk: RiskLevel,
    reason: impl Into<String>,
    requires_approval: bool,
) -> PolicyDecision {
    PolicyDecision {
        outcome,
        risk,
        reason: reason.into(),
        requires_approval,
    }
}

/// `true` quando o input pede a ATIVAÇÃO do kill switch (`active` verdadeiro).
///
/// O Node usa `Boolean(input?.active)`; a semântica de truthiness do
/// JavaScript é reproduzida para qualquer JSON, sem panic.
fn wants_kill_switch_active(input: &Value) -> bool {
    input.get("active").is_some_and(js_truthy)
}

/// Converte um descritor do registro (fatia 3a) no recorte da política.
///
/// É o único ponto de acoplamento entre `registry` e `policy`: o gateway
/// (fatia 3d) resolve a capability no registro e entrega este recorte a
/// [`evaluate_policy`]. `requires_approval` já vem normalizado pelo manifesto
/// (`true` também para destrutiva/externa), mas a política reaplica a regra de
/// risco, como no Node.
impl From<&crate::control_plane::registry::CapabilityDescriptor> for PolicyCapability {
    fn from(capability: &crate::control_plane::registry::CapabilityDescriptor) -> Self {
        Self {
            id: capability.id.clone(),
            risk: capability.risk,
            undoable: capability.undoable,
            requires_approval: capability.requires_approval,
            scopes: capability.scopes.clone(),
        }
    }
}

/// Truthiness do JavaScript para um valor JSON.
fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        // `serde_json` não representa NaN; zero (inclusive -0) é falso.
        Value::Number(number) => number.as_f64().is_some_and(|number| number != 0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::{
        evaluate_policy, has_scope, normalize_scopes, PolicyCapability, PolicyInput, PolicyOptions,
    };
    use crate::control_plane::types::{
        ActorRole, AutonomyLevel, PolicyOutcome, RiskLevel, ToolContext,
    };

    fn capability(id: &str, risk: RiskLevel, undoable: bool) -> PolicyCapability {
        PolicyCapability {
            id: id.to_owned(),
            risk,
            undoable,
            requires_approval: false,
            scopes: vec!["studio:read".to_owned()],
        }
    }

    fn context(autonomy: AutonomyLevel, scopes: &[&str]) -> ToolContext {
        ToolContext::new(
            ActorRole::Companion,
            autonomy,
            scopes.iter().map(|scope| (*scope).to_owned()).collect(),
        )
    }

    struct Case {
        name: &'static str,
        capability: PolicyCapability,
        ctx: ToolContext,
        options: PolicyOptions,
        outcome: PolicyOutcome,
        requires_approval: bool,
        reason: &'static str,
    }

    #[test]
    fn normalize_scopes_espelha_o_node() {
        let cases = [
            (ActorRole::Admin, vec!["*"]),
            (ActorRole::System, vec!["*"]),
            (
                ActorRole::Developer,
                vec![
                    "studio:read",
                    "studio:write",
                    "studio:execute",
                    "audit:read",
                ],
            ),
            (ActorRole::Auditor, vec!["studio:read", "audit:read"]),
            (ActorRole::Companion, vec!["studio:read"]),
        ];
        for (role, expected) in cases {
            assert_eq!(normalize_scopes(role), expected, "{role:?}");
        }
        // O `default` do Node corresponde ao papel companion.
        assert_eq!(ActorRole::default(), ActorRole::Companion);
        assert_eq!(normalize_scopes(ActorRole::default()), vec!["studio:read"]);
    }

    #[test]
    fn has_scope_exige_todos_os_escopos_ou_curinga() {
        let wildcard = context(AutonomyLevel::AskApproval, &["*"]);
        assert!(has_scope(&wildcard, &["studio:write", "audit:read"]));

        let reader = context(AutonomyLevel::AskApproval, &["studio:read"]);
        assert!(has_scope(&reader, &["studio:read"]));
        assert!(!has_scope(&reader, &["studio:read", "studio:write"]));
        // Lista vazia de exigências é satisfeita (mesmo `every([])` do Node).
        assert!(has_scope(&reader, &[] as &[&str]));
    }

    #[test]
    fn ativacao_do_kill_switch_e_permitida_mesmo_ativo() {
        let capability = capability("studio.system.kill_switch", RiskLevel::Write, false);
        // Escopo insuficiente de propósito: a ativação vem antes de tudo.
        let ctx = context(AutonomyLevel::ReadOnly, &[]);
        let ativo = PolicyOptions {
            kill_switch_active: true,
            ..PolicyOptions::default()
        };
        let sem_input = json!({});

        for input in [
            json!({ "active": true }),
            json!({ "active": 1 }),
            json!({ "active": "sim" }),
            // Array é sempre truthy no JavaScript, mesmo `[0]`.
            json!({ "active": [0] }),
        ] {
            let decision = evaluate_policy(
                PolicyInput {
                    capability: &capability,
                    ctx: &ctx,
                    input: &input,
                },
                ativo,
            );
            assert_eq!(decision.outcome, PolicyOutcome::Allow, "{input}");
            assert_eq!(
                decision.reason,
                "Ativação do kill switch é permitida imediatamente."
            );
            assert!(!decision.requires_approval);
        }

        for input in [
            json!({}),
            json!({ "active": false }),
            json!({ "active": 0 }),
            json!({ "active": "" }),
            json!({ "active": null }),
        ] {
            let decision = evaluate_policy(
                PolicyInput {
                    capability: &capability,
                    ctx: &ctx,
                    input: &input,
                },
                ativo,
            );
            assert_eq!(decision.outcome, PolicyOutcome::Deny, "{input}");
            assert_eq!(
                decision.reason,
                "Kill switch ativo: nenhuma ferramenta pode ser executada."
            );
        }

        // Desativar com o kill switch inativo segue a política normal (exige
        // aprovação para escrita sem undo).
        let decision = evaluate_policy(
            PolicyInput {
                capability: &capability,
                ctx: &context(AutonomyLevel::AskApproval, &["studio:read"]),
                input: &json!({ "active": false }),
            },
            PolicyOptions::default(),
        );
        assert_eq!(decision.outcome, PolicyOutcome::Review);
        assert_eq!(
            decision.reason,
            "Ação sem undo exige aprovação humana explícita."
        );

        // Input que não é objeto: `input?.active` é undefined no Node.
        let decision = evaluate_policy(
            PolicyInput {
                capability: &capability,
                ctx: &ctx,
                input: &sem_input,
            },
            ativo,
        );
        assert_eq!(decision.outcome, PolicyOutcome::Deny);
    }

    #[test]
    fn tabela_de_decisoes_espelha_o_policy_engine() {
        let no_input = Value::Null;
        let cases = vec![
            Case {
                name: "kill switch ativo nega antes do escopo",
                capability: PolicyCapability {
                    scopes: vec!["studio:admin".to_owned()],
                    ..capability("studio.design.list", RiskLevel::Read, true)
                },
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions {
                    kill_switch_active: true,
                    ..PolicyOptions::default()
                },
                outcome: PolicyOutcome::Deny,
                requires_approval: false,
                reason: "Kill switch ativo: nenhuma ferramenta pode ser executada.",
            },
            Case {
                name: "escopo ausente nega com o id no motivo",
                capability: PolicyCapability {
                    scopes: vec!["studio:write".to_owned()],
                    ..capability("studio.design.apply", RiskLevel::Write, true)
                },
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Deny,
                requires_approval: false,
                reason: "Escopo insuficiente para studio.design.apply.",
            },
            Case {
                name: "curinga no contexto satisfaz qualquer escopo",
                capability: PolicyCapability {
                    scopes: vec!["studio:write".to_owned()],
                    ..capability("studio.design.apply", RiskLevel::Write, true)
                },
                ctx: context(AutonomyLevel::AskApproval, &["*"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Allow,
                requires_approval: false,
                reason: "Escrita reversível permitida com registro de undo.",
            },
            Case {
                name: "somente leitura não escreve",
                capability: capability("studio.design.apply", RiskLevel::Write, true),
                ctx: context(AutonomyLevel::ReadOnly, &["studio:read"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Deny,
                requires_approval: false,
                reason: "Ator em modo somente leitura não pode executar escrita.",
            },
            Case {
                name: "somente leitura ainda lê",
                capability: capability("studio.design.list", RiskLevel::Read, true),
                ctx: context(AutonomyLevel::ReadOnly, &["studio:read"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Allow,
                requires_approval: false,
                reason: "Leitura permitida.",
            },
            Case {
                name: "leitura permite com autonomia padrão",
                capability: capability("studio.design.list", RiskLevel::Read, true),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Allow,
                requires_approval: false,
                reason: "Leitura permitida.",
            },
            Case {
                name: "escrita reversível permite com undo",
                capability: capability("studio.design.apply", RiskLevel::Write, true),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Allow,
                requires_approval: false,
                reason: "Escrita reversível permitida com registro de undo.",
            },
            Case {
                name: "escrita sem undo vira revisão",
                capability: capability("studio.design.apply", RiskLevel::Write, false),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Review,
                requires_approval: true,
                reason: "Ação sem undo exige aprovação humana explícita.",
            },
            Case {
                name: "destrutiva vira revisão",
                capability: capability("studio.files.delete", RiskLevel::Destructive, false),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Review,
                requires_approval: true,
                reason: "Ação destrutiva exige aprovação humana explícita.",
            },
            Case {
                name: "externa vira revisão",
                capability: capability("studio.network.send", RiskLevel::External, false),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Review,
                requires_approval: true,
                reason: "Ação externa exige aprovação humana explícita.",
            },
            Case {
                name: "requires_approval da declaração força revisão",
                capability: PolicyCapability {
                    requires_approval: true,
                    ..capability("studio.design.apply", RiskLevel::Write, true)
                },
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions::default(),
                outcome: PolicyOutcome::Review,
                requires_approval: true,
                reason: "Ação sem undo exige aprovação humana explícita.",
            },
            Case {
                name: "override autônomo promove escrita",
                capability: capability("studio.design.apply", RiskLevel::Write, false),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions {
                    autonomy_override: Some(AutonomyLevel::Autonomous),
                    ..PolicyOptions::default()
                },
                outcome: PolicyOutcome::Allow,
                requires_approval: false,
                reason: "Autonomia promovida por evidência (escrita reversível).",
            },
            Case {
                name: "override ask_approval rebaixa escrita",
                capability: capability("studio.design.apply", RiskLevel::Write, true),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions {
                    autonomy_override: Some(AutonomyLevel::AskApproval),
                    ..PolicyOptions::default()
                },
                outcome: PolicyOutcome::Review,
                requires_approval: true,
                reason: "Autonomia rebaixada: escrita exige aprovação.",
            },
            Case {
                name: "override autônomo não afeta destrutiva",
                capability: capability("studio.files.delete", RiskLevel::Destructive, false),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions {
                    autonomy_override: Some(AutonomyLevel::Autonomous),
                    ..PolicyOptions::default()
                },
                outcome: PolicyOutcome::Review,
                requires_approval: true,
                reason: "Ação destrutiva exige aprovação humana explícita.",
            },
            Case {
                name: "override ask_approval não afeta leitura",
                capability: capability("studio.design.list", RiskLevel::Read, true),
                ctx: context(AutonomyLevel::Autonomous, &["studio:read"]),
                options: PolicyOptions {
                    autonomy_override: Some(AutonomyLevel::AskApproval),
                    ..PolicyOptions::default()
                },
                outcome: PolicyOutcome::Allow,
                requires_approval: false,
                reason: "Leitura permitida.",
            },
            Case {
                name: "override read_only não tem efeito",
                capability: capability("studio.design.apply", RiskLevel::Write, true),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions {
                    autonomy_override: Some(AutonomyLevel::ReadOnly),
                    ..PolicyOptions::default()
                },
                outcome: PolicyOutcome::Allow,
                requires_approval: false,
                reason: "Escrita reversível permitida com registro de undo.",
            },
            Case {
                name: "aprovação validada libera escrita sem undo",
                capability: capability("studio.design.apply", RiskLevel::Write, false),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions {
                    approval_validated: true,
                    ..PolicyOptions::default()
                },
                outcome: PolicyOutcome::Allow,
                requires_approval: false,
                reason: "Execução autorizada por aprovação humana validada pelo Gateway.",
            },
            Case {
                name: "aprovação validada libera destrutiva",
                capability: capability("studio.files.delete", RiskLevel::Destructive, false),
                ctx: context(AutonomyLevel::AskApproval, &["studio:read"]),
                options: PolicyOptions {
                    approval_validated: true,
                    ..PolicyOptions::default()
                },
                outcome: PolicyOutcome::Allow,
                requires_approval: false,
                reason: "Execução autorizada por aprovação humana validada pelo Gateway.",
            },
        ];

        for case in cases {
            let decision = evaluate_policy(
                PolicyInput {
                    capability: &case.capability,
                    ctx: &case.ctx,
                    input: &no_input,
                },
                case.options,
            );
            assert_eq!(decision.outcome, case.outcome, "{}", case.name);
            assert_eq!(
                decision.requires_approval, case.requires_approval,
                "{}",
                case.name
            );
            assert_eq!(decision.reason, case.reason, "{}", case.name);
            assert_eq!(decision.risk, case.capability.risk, "{}", case.name);
        }
    }

    #[test]
    fn descritor_do_registro_vira_recorte_da_politica() {
        use crate::control_plane::registry::CapabilityRegistry;

        let registry = CapabilityRegistry::embedded();
        let descriptor = registry
            .get("studio.navigation.open")
            .expect("capability no manifesto");
        let capability = super::PolicyCapability::from(descriptor);
        assert_eq!(capability.id, "studio.navigation.open");
        assert_eq!(capability.risk, RiskLevel::Write);
        assert_eq!(capability.undoable, descriptor.undoable);
        assert_eq!(capability.scopes, descriptor.scopes);

        // O registro real alimenta a política: escrita reversível é permitida.
        let ctx = context(AutonomyLevel::AskApproval, &["studio:write"]);
        let decision = evaluate_policy(
            PolicyInput {
                capability: &capability,
                ctx: &ctx,
                input: &json!({
                    "module_id": "ai-studio",
                    "params": { "tab": "agents" }
                }),
            },
            PolicyOptions::default(),
        );
        assert_eq!(decision.outcome, PolicyOutcome::Allow);

        // Capacidade destrutiva do manifesto continua pedindo revisão mesmo
        // com autonomia autônoma e escopo total.
        let destructive = registry
            .get("studio.backend.execute_sql")
            .expect("capability destrutiva no manifesto");
        let capability = super::PolicyCapability::from(destructive);
        let ctx = context(AutonomyLevel::Autonomous, &["*"]);
        let decision = evaluate_policy(
            PolicyInput {
                capability: &capability,
                ctx: &ctx,
                input: &Value::Null,
            },
            PolicyOptions::default(),
        );
        assert_eq!(decision.outcome, PolicyOutcome::Review);
        assert!(decision.requires_approval);
    }

    const POLICY_GOLDEN: &str = include_str!("../../tests/golden/policy_decisions.golden.json");

    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GoldenCase {
        capability_id: String,
        role: String,
        autonomy: String,
        scopes: Vec<String>,
        kill_switch_active: bool,
        approval_validated: bool,
        input: Value,
        decision: GoldenDecision,
    }

    #[derive(Debug, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    struct GoldenDecision {
        outcome: PolicyOutcome,
        risk: RiskLevel,
        reason: String,
        requires_approval: bool,
    }

    #[test]
    fn paridade_com_o_policy_engine_do_node() {
        use crate::control_plane::registry::CapabilityRegistry;

        let cases: Vec<GoldenCase> =
            serde_json::from_str(POLICY_GOLDEN).expect("golden de política válido");
        assert_eq!(cases.len(), 653);
        let registry = CapabilityRegistry::embedded();
        for case in cases {
            let role = match case.role.as_str() {
                "admin" => ActorRole::Admin,
                "developer" => ActorRole::Developer,
                "auditor" => ActorRole::Auditor,
                _ => ActorRole::Companion,
            };
            let autonomy = match case.autonomy.as_str() {
                "autonomous" => AutonomyLevel::Autonomous,
                "ask_approval" => AutonomyLevel::AskApproval,
                _ => AutonomyLevel::ReadOnly,
            };
            let ctx = ToolContext::new(role, autonomy, case.scopes);
            let descriptor = registry
                .get(&case.capability_id)
                .unwrap_or_else(|| panic!("capability do golden existe: {}", case.capability_id));
            let capability = PolicyCapability::from(descriptor);
            let decision = evaluate_policy(
                PolicyInput {
                    capability: &capability,
                    ctx: &ctx,
                    input: &case.input,
                },
                PolicyOptions {
                    kill_switch_active: case.kill_switch_active,
                    approval_validated: case.approval_validated,
                    autonomy_override: None,
                },
            );
            let actual = GoldenDecision {
                outcome: decision.outcome,
                risk: decision.risk,
                reason: decision.reason,
                requires_approval: decision.requires_approval,
            };
            assert_eq!(
                actual, case.decision,
                "{} ({}/{})",
                case.capability_id, case.role, case.autonomy
            );
        }
    }
}
