//! Aprovações humanas com TTL e uso único (fatia 3c do ADR-017).
//!
//! Porte de `validateApproval`/`consumeApproval`/`createApproval`/
//! `decideApproval`/`pendingApprovalPayload` de `server/control-plane/toolGateway.ts`
//! e de `recordApprovalEntry` de `server/state/serverState.ts`.
//!
//! Contrato:
//!
//! - [`ApprovalStore`] é o cache em memória `serverState.approvals`: lista do
//!   mais novo para o mais antigo, teto de [`MAX_MEMORY_APPROVALS`] (unshift +
//!   truncamento, igual ao Node). O [`ApprovalStore::record`] corresponde a
//!   `recordApprovalEntry` + `persistStateNamespace('approvals')`; a escrita no
//!   SQLite exige lease/flag e fica para o gateway (fatia 3d), que vai ligar as
//!   duas operações. Nada é persistido por este módulo.
//! - Uma aprovação `pending` nunca autoriza execução: [`ApprovalStore::validate`]
//!   exige decisão humana (`approved`), não consumida, não expirada, mesma
//!   capacidade, mesmo hash da entrada e mesmo dono, nesta ordem exata.
//! - [`ApprovalStore::consume`] marca o uso único de forma síncrona, antes do
//!   `await` do handler, como o Node faz.
//! - [`ApprovalStore::decide`] só grava a decisão; a execução real com o
//!   contexto do solicitante fica no gateway (fatia 3d).
//!
//! Relógio e ids são injetados ([`Clock`], [`IdSource`]); nenhum estado global
//! nem leitura do relógio do sistema, o que mantém TTL e formato de id
//! determinísticos nos testes.

use serde_json::Value;

use crate::control_plane::clock::{format_iso_ms, parse_iso_ms, Clock, IdSource};
use crate::control_plane::hash::{hash_tool_input, stringify_like_js};
use crate::control_plane::types::{
    ApprovalErrorCode, ApprovalRejection, ApprovalRequest, ApprovalStatus, RequestContext,
    RiskLevel, ToolContext,
};

/// Teto do cache em memória (`MAX_MEMORY_APPROVALS` do `serverState.ts`).
pub const MAX_MEMORY_APPROVALS: usize = 500;

/// Tempo de vida de uma aprovação (`APPROVAL_TTL_MS` do `toolGateway.ts`).
pub const APPROVAL_TTL_MS: i64 = 30 * 60 * 1000;

/// Limite do resumo da entrada, em caracteres (`summarizeInput` do Node).
pub const SUMMARY_MAX_CHARS: usize = 500;

/// Prefixo do id de aprovação (`apr_<base36(ms)>_<8 hex>`).
pub const APPROVAL_ID_PREFIX: &str = "apr";

/// Bytes aleatórios do id de aprovação (8 caracteres hex).
pub const APPROVAL_ID_RANDOM_BYTES: usize = 4;

/// Parâmetros de criação de aprovação (argumento de `createApproval` no Node).
#[derive(Debug, Clone, Copy)]
pub struct CreateApproval<'a> {
    /// Capacidade que pediu aprovação.
    pub capability_id: &'a str,
    /// Título exibido ao humano.
    pub title: &'a str,
    /// Nível de risco da capacidade.
    pub risk: RiskLevel,
    /// Entrada crua que será reexecutada após a aprovação.
    pub input: &'a Value,
    /// Contexto do solicitante; é copiado para `request_context`.
    pub ctx: &'a ToolContext,
    /// Motivo da política (prefixo do resumo).
    pub reason: &'a str,
}

/// Ação de decisão humana (`decideApproval.action`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecisionAction {
    /// Autoriza a execução.
    Approve,
    /// Recusa a execução.
    Reject,
}

/// Recusa de [`ApprovalStore::decide`].
///
/// O Node devolve apenas `error: 'approval_<status>'` quando a aprovação já foi
/// decidida, código que não existe em [`ApprovalErrorCode`]; por isso o caso
/// "já decidida" fica separado. Os demais casos reaproveitam o contrato de
/// [`ApprovalRejection`] (com os motivos de `validateApproval`, já que o Node
/// não envia mensagem em `decideApproval`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecisionError {
    /// Recusa com código tipado do contrato.
    Rejection(ApprovalRejection),
    /// Aprovação fora de `pending`: o Node devolve `approval_{status}`.
    AlreadyDecided(ApprovalStatus),
}

impl DecisionError {
    /// Código exato que o Node devolveria em `ToolResult.code`/`error`.
    pub fn code(&self) -> String {
        match self {
            Self::Rejection(rejection) => rejection.code.as_str().to_owned(),
            Self::AlreadyDecided(status) => format!("approval_{}", status.as_str()),
        }
    }

    /// Motivo em português para log/UI.
    pub fn reason(&self) -> &str {
        match self {
            Self::Rejection(rejection) => &rejection.reason,
            Self::AlreadyDecided(ApprovalStatus::Approved) => "Aprovação já aprovada.",
            Self::AlreadyDecided(ApprovalStatus::Rejected) => "Aprovação já recusada.",
            Self::AlreadyDecided(ApprovalStatus::Pending) => "Aprovação ainda pendente.",
        }
    }

    /// Recusa tipada, quando existe (o caso "já decidida" não tem código no contrato).
    pub fn as_rejection(&self) -> Option<&ApprovalRejection> {
        match self {
            Self::Rejection(rejection) => Some(rejection),
            Self::AlreadyDecided(_) => None,
        }
    }
}

impl From<ApprovalRejection> for DecisionError {
    fn from(rejection: ApprovalRejection) -> Self {
        Self::Rejection(rejection)
    }
}

fn rejection(code: ApprovalErrorCode, reason: &str) -> ApprovalRejection {
    ApprovalRejection {
        code,
        reason: reason.to_owned(),
    }
}

/// `approvalExpiryMs` do Node: `expires_at` válido, senão `created_at + TTL`.
///
/// `None` significa data inválida (o `NaN` do `Date.parse`), que conta como
/// expirada em [`ApprovalStore::validate`] e [`ApprovalStore::decide`].
pub fn approval_expiry_ms(approval: &ApprovalRequest) -> Option<i64> {
    if let Some(explicit) = approval.expires_at.as_deref().and_then(parse_iso_ms) {
        return Some(explicit);
    }
    parse_iso_ms(&approval.created_at).map(|created| created.saturating_add(APPROVAL_TTL_MS))
}

/// `summarizeInput` do Node: `JSON.stringify` compacto truncado em 500 com `…`.
///
/// O Node usa `String.prototype.length`/`slice`, que contam unidades UTF-16;
/// aqui o corte é em caracteres (`char`). A diferença só aparece quando o 500º
/// caractere cai no meio de um par substituto (emoji): o Node deixa um
/// surrogate solto e o Rust para antes do par completo. O `try/catch` do Node
/// (`'[input não serializável]'`) não tem contraparte: serializar um
/// `serde_json::Value` não falha.
pub fn summarize_input(value: &Value) -> String {
    let text = stringify_like_js(value);
    if text.chars().count() > SUMMARY_MAX_CHARS {
        let mut truncated: String = text.chars().take(SUMMARY_MAX_CHARS).collect();
        truncated.push('…');
        truncated
    } else {
        text
    }
}

/// Cache em memória de aprovações, do mais novo para o mais antigo.
///
/// Espelha `serverState.approvals` + `recordApprovalEntry` do Node.
#[derive(Debug, Clone)]
pub struct ApprovalStore {
    items: Vec<ApprovalRequest>,
    limit: usize,
}

impl Default for ApprovalStore {
    fn default() -> Self {
        Self::new()
    }
}

impl ApprovalStore {
    /// Store com o teto de produção ([`MAX_MEMORY_APPROVALS`]).
    pub fn new() -> Self {
        Self::with_limit(MAX_MEMORY_APPROVALS)
    }

    /// Store com teto próprio (para testes de truncamento).
    pub fn with_limit(limit: usize) -> Self {
        Self {
            items: Vec::new(),
            limit,
        }
    }

    /// Insere no início e trunca no teto (`unshift` + `length = MAX`).
    ///
    /// Corresponde a `recordApprovalEntry` + `persistStateNamespace('approvals')`;
    /// a persistência SQLite será ligada no gateway (fatia 3d), sob lease/flag.
    pub fn record(&mut self, approval: ApprovalRequest) {
        self.items.insert(0, approval);
        if self.items.len() > self.limit {
            self.items.truncate(self.limit);
        }
    }

    /// Busca por id (`findApproval` do Node).
    pub fn find(&self, id: &str) -> Option<&ApprovalRequest> {
        self.items.iter().find(|item| item.id == id)
    }

    /// Acesso mutável por id; o gateway usa para registrar `execution` depois
    /// de executar a capacidade aprovada.
    pub fn get_mut(&mut self, id: &str) -> Option<&mut ApprovalRequest> {
        self.items.iter_mut().find(|item| item.id == id)
    }

    /// Lista do mais novo para o mais antigo.
    pub fn list(&self) -> &[ApprovalRequest] {
        &self.items
    }

    /// Apenas as pendentes, na ordem da lista (`pendingApprovalPayload`).
    pub fn pending(&self) -> Vec<&ApprovalRequest> {
        self.items
            .iter()
            .filter(|item| item.status == ApprovalStatus::Pending)
            .collect()
    }

    /// Quantidade atual de aprovações em memória.
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// Verdadeiro quando não há aprovações em memória.
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// Cria e registra uma aprovação (`createApproval` do Node).
    ///
    /// Id `apr_<base36(now_ms)>_<8 hex>`, resumo
    /// `"{reason} Entrada: {summarize_input}"`, `expires_at = now_ms + 30 min` e
    /// `request_context` com cópia de papel/autonomia/escopos/ator/usuário/
    /// origem/sessão do solicitante. O `dryRunPreviewPt` que o Node também grava
    /// no registro do painel é só o resumo duplicado e fica para a rota (3d).
    pub fn create(
        &mut self,
        params: CreateApproval<'_>,
        clock: &dyn Clock,
        ids: &dyn IdSource,
    ) -> ApprovalRequest {
        let now_ms = clock.now_ms();
        let ctx = params.ctx;
        let approval = ApprovalRequest {
            id: ids.make_id(APPROVAL_ID_PREFIX, now_ms, APPROVAL_ID_RANDOM_BYTES),
            capability_id: params.capability_id.to_owned(),
            title: params.title.to_owned(),
            summary: format!(
                "{} Entrada: {}",
                params.reason,
                summarize_input(params.input)
            ),
            risk: params.risk,
            input: params.input.clone(),
            actor: ctx.actor.clone(),
            user_id: ctx.user_id.clone(),
            session_id: ctx.session_id.clone(),
            source: ctx.source,
            status: ApprovalStatus::Pending,
            created_at: clock.now_iso(),
            expires_at: Some(format_iso_ms(now_ms.saturating_add(APPROVAL_TTL_MS))),
            consumed_at: None,
            consumed_by: None,
            decided_at: None,
            decided_by: None,
            reason: None,
            request_context: Some(RequestContext {
                role: ctx.role,
                autonomy: ctx.autonomy,
                scopes: ctx.scopes.clone(),
                actor: ctx.actor.clone(),
                user_id: ctx.user_id.clone(),
                source: ctx.source,
                session_id: ctx.session_id.clone(),
            }),
            execution: None,
        };
        self.record(approval.clone());
        approval
    }

    /// Valida antes de executar (`validateApproval` do Node), na ordem exata:
    ///
    /// 1. existe; 2. não consumida; 3. não expirada (data inválida expira);
    /// 4. não recusada; 5. `approved` (pending nunca autoriza); 6. mesma
    /// capacidade; 7. mesmo hash da entrada; 8. mesmo dono.
    pub fn validate(
        &self,
        approval_id: &str,
        capability_id: &str,
        input: &Value,
        ctx: &ToolContext,
        now_ms: i64,
    ) -> Result<(), ApprovalRejection> {
        let Some(approval) = self.find(approval_id) else {
            return Err(rejection(
                ApprovalErrorCode::NotFound,
                "Aprovação inexistente.",
            ));
        };
        if approval.consumed_at.is_some() {
            return Err(rejection(
                ApprovalErrorCode::AlreadyConsumed,
                "Aprovação já utilizada (uso único).",
            ));
        }
        let expired = match approval_expiry_ms(approval) {
            Some(expiry) => expiry <= now_ms,
            None => true,
        };
        if expired {
            return Err(rejection(ApprovalErrorCode::Expired, "Aprovação expirada."));
        }
        match approval.status {
            ApprovalStatus::Rejected => {
                return Err(rejection(
                    ApprovalErrorCode::Rejected,
                    "Aprovação recusada por humano.",
                ));
            }
            ApprovalStatus::Pending => {
                return Err(rejection(
                    ApprovalErrorCode::PendingHumanDecision,
                    "Aprovação ainda pendente de decisão humana.",
                ));
            }
            ApprovalStatus::Approved => {}
        }
        if approval.capability_id != capability_id {
            let other = if approval.capability_id.is_empty() {
                "desconhecida"
            } else {
                approval.capability_id.as_str()
            };
            return Err(rejection(
                ApprovalErrorCode::CapabilityMismatch,
                &format!("Aprovação é para outra capacidade ({other})."),
            ));
        }
        if hash_tool_input(&approval.input) != hash_tool_input(input) {
            return Err(rejection(
                ApprovalErrorCode::InputMismatch,
                "Aprovação não corresponde aos argumentos desta execução.",
            ));
        }
        if approval.user_id != ctx.user_id {
            return Err(rejection(
                ApprovalErrorCode::OwnerMismatch,
                "Aprovação pertence a outro usuário.",
            ));
        }
        Ok(())
    }

    /// Marca o uso único (`consumeApproval` do Node): só consome se ainda não
    /// consumida, e devolve se conseguiu. Deve rodar de forma síncrona, antes
    /// do `await` do handler, para o uso único ser atômico.
    ///
    /// Desvio declarado: o Node usa `nowIso()`; aqui o relógio é injetado para
    /// manter o determinismo do módulo (nenhuma leitura de relógio global).
    pub fn consume(&mut self, id: &str, ctx: &ToolContext, clock: &dyn Clock) -> bool {
        let Some(approval) = self.get_mut(id) else {
            return false;
        };
        if approval.consumed_at.is_some() {
            return false;
        }
        approval.consumed_at = Some(clock.now_iso());
        approval.consumed_by = Some(ctx.actor.clone());
        true
    }

    /// Decide uma aprovação pendente (`decideApproval` do Node), sem executar
    /// o handler: só grava status, `decided_at`, `decided_by` e `reason`
    /// (vazio quando ausente) e devolve o clone atualizado.
    ///
    /// Checagens na ordem do Node: existe; não consumida; não expirada;
    /// `pending`. `Approve` também exige `request_context` (senão
    /// `ContextMissing`) — no Node a checagem é `!snapshot || !snapshot.role`,
    /// mas `RequestContext.role` aqui é enum obrigatório, então só a ausência
    /// do contexto dispara o código. A verificação de capacidade existente e a
    /// execução real ficam no gateway (3d), que tem o registro de capacidades.
    pub fn decide(
        &mut self,
        id: &str,
        action: DecisionAction,
        actor: &str,
        reason: Option<&str>,
        clock: &dyn Clock,
    ) -> Result<ApprovalRequest, DecisionError> {
        let now_ms = clock.now_ms();
        let now_iso = clock.now_iso();
        let Some(approval) = self.get_mut(id) else {
            return Err(DecisionError::Rejection(rejection(
                ApprovalErrorCode::NotFound,
                "Aprovação inexistente.",
            )));
        };
        if approval.consumed_at.is_some() {
            return Err(DecisionError::Rejection(rejection(
                ApprovalErrorCode::AlreadyConsumed,
                "Aprovação já utilizada (uso único).",
            )));
        }
        let expired = match approval_expiry_ms(approval) {
            Some(expiry) => expiry <= now_ms,
            None => true,
        };
        if expired {
            return Err(DecisionError::Rejection(rejection(
                ApprovalErrorCode::Expired,
                "Aprovação expirada.",
            )));
        }
        if approval.status != ApprovalStatus::Pending {
            return Err(DecisionError::AlreadyDecided(approval.status));
        }

        match action {
            DecisionAction::Reject => {
                approval.status = ApprovalStatus::Rejected;
                approval.decided_at = Some(now_iso);
                approval.decided_by = Some(actor.to_owned());
                approval.reason = Some(reason.unwrap_or("").to_owned());
            }
            DecisionAction::Approve => {
                if approval.request_context.is_none() {
                    return Err(DecisionError::Rejection(rejection(
                        ApprovalErrorCode::ContextMissing,
                        "Aprovação sem contexto original do solicitante.",
                    )));
                }
                approval.status = ApprovalStatus::Approved;
                approval.decided_at = Some(now_iso);
                approval.decided_by = Some(actor.to_owned());
                approval.reason = Some(reason.unwrap_or("").to_owned());
            }
        }
        Ok(approval.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use crate::control_plane::types::{ActorRole, AutonomyLevel, ToolSource};
    use serde_json::json;

    const T0: i64 = 1_700_000_000_000;
    const CAP: &str = "studio.backend.run_sql";
    const T0_ISO: &str = "2023-11-14T22:13:20.000Z";
    const T0_PLUS_TTL_ISO: &str = "2023-11-14T22:43:20.000Z";

    fn sample_ctx(actor: &str, user_id: &str) -> ToolContext {
        let mut ctx = ToolContext::new(
            ActorRole::Developer,
            AutonomyLevel::AskApproval,
            vec!["studio:write".to_owned(), "studio:read".to_owned()],
        );
        ctx.actor = actor.to_owned();
        ctx.user_id = user_id.to_owned();
        ctx.source = ToolSource::Chat;
        ctx.session_id = Some("sess_1".to_owned());
        ctx
    }

    fn sample_payload() -> Value {
        serde_json::from_str(r#"{"query":"DROP TABLE x","limit":10}"#).expect("json válido")
    }

    fn create_sample(
        store: &mut ApprovalStore,
        clock: &dyn Clock,
        ids: &dyn IdSource,
        payload: &Value,
    ) -> ApprovalRequest {
        let ctx = sample_ctx("dev_ana", "user_ana");
        store.create(
            CreateApproval {
                capability_id: CAP,
                title: "Executar SQL",
                risk: RiskLevel::Write,
                input: payload,
                ctx: &ctx,
                reason: "Escrita no banco de produção.",
            },
            clock,
            ids,
        )
    }

    fn approved_sample(
        store: &mut ApprovalStore,
        clock: &dyn Clock,
        ids: &dyn IdSource,
        payload: &Value,
    ) -> ApprovalRequest {
        let approval = create_sample(store, clock, ids, payload);
        store
            .decide(
                &approval.id,
                DecisionAction::Approve,
                "ana_admin",
                Some("revisado"),
                clock,
            )
            .expect("aprovação pendente válida")
    }

    fn manual_approval(id: &str, status: ApprovalStatus) -> ApprovalRequest {
        ApprovalRequest {
            id: id.to_owned(),
            capability_id: CAP.to_owned(),
            title: "Executar SQL".to_owned(),
            summary: "motivo Entrada: {}".to_owned(),
            risk: RiskLevel::Write,
            input: json!({}),
            actor: "dev_ana".to_owned(),
            user_id: "user_ana".to_owned(),
            session_id: None,
            source: ToolSource::Api,
            status,
            created_at: T0_ISO.to_owned(),
            expires_at: Some(T0_PLUS_TTL_ISO.to_owned()),
            consumed_at: None,
            consumed_by: None,
            decided_at: None,
            decided_by: None,
            reason: None,
            request_context: None,
            execution: None,
        }
    }

    #[test]
    fn cria_aprovacao_com_id_resumo_e_json_do_node() {
        let clock = FixedClock::new(T0);
        let ids = SequentialIdSource::new(0);
        let mut store = ApprovalStore::new();
        let payload = sample_payload();

        let approval = create_sample(&mut store, &clock, &ids, &payload);

        assert_eq!(approval.id, "apr_loyw3v28_00000000");
        assert_eq!(
            approval.summary,
            "Escrita no banco de produção. Entrada: {\"query\":\"DROP TABLE x\",\"limit\":10}"
        );
        assert_eq!(approval.created_at, T0_ISO);
        assert_eq!(approval.expires_at.as_deref(), Some(T0_PLUS_TTL_ISO));
        assert_eq!(approval.status, ApprovalStatus::Pending);
        assert_eq!(store.len(), 1);
        assert!(store.find(&approval.id).is_some());

        let expected = json!({
            "id": "apr_loyw3v28_00000000",
            "capabilityId": "studio.backend.run_sql",
            "title": "Executar SQL",
            "summary": "Escrita no banco de produção. Entrada: {\"query\":\"DROP TABLE x\",\"limit\":10}",
            "risk": "write",
            "input": { "query": "DROP TABLE x", "limit": 10 },
            "actor": "dev_ana",
            "userId": "user_ana",
            "sessionId": "sess_1",
            "source": "chat",
            "status": "pending",
            "createdAt": "2023-11-14T22:13:20.000Z",
            "expiresAt": "2023-11-14T22:43:20.000Z",
            "requestContext": {
                "role": "developer",
                "autonomy": "ask_approval",
                "scopes": ["studio:write", "studio:read"],
                "actor": "dev_ana",
                "userId": "user_ana",
                "source": "chat",
                "sessionId": "sess_1"
            }
        });
        assert_eq!(
            serde_json::to_value(&approval).expect("serializa"),
            expected
        );
    }

    #[test]
    fn ttl_de_30_minutos_expira_pelo_expires_at() {
        let clock = FixedClock::new(T0);
        let ids = SequentialIdSource::new(0);
        let mut store = ApprovalStore::new();
        let payload = sample_payload();
        let approval = approved_sample(&mut store, &clock, &ids, &payload);
        let ctx = sample_ctx("dev_ana", "user_ana");

        clock.advance(APPROVAL_TTL_MS - 1);
        assert_eq!(
            store.validate(&approval.id, CAP, &payload, &ctx, clock.now_ms()),
            Ok(())
        );

        clock.advance(1);
        let rejection = store
            .validate(&approval.id, CAP, &payload, &ctx, clock.now_ms())
            .expect_err("expira exatamente no TTL");
        assert_eq!(rejection.code, ApprovalErrorCode::Expired);
        assert_eq!(rejection.code.as_str(), "approval_expired");
        assert_eq!(rejection.reason, "Aprovação expirada.");
    }

    #[test]
    fn ttl_usa_created_at_quando_expires_at_ausente_ou_invalido() {
        let ctx = sample_ctx("dev_ana", "user_ana");
        let mut store = ApprovalStore::new();

        // Sem expires_at: created_at + TTL.
        let mut sem_expires = manual_approval("apr_sem", ApprovalStatus::Approved);
        sem_expires.expires_at = None;
        store.record(sem_expires);
        assert!(store
            .validate("apr_sem", CAP, &json!({}), &ctx, T0 + APPROVAL_TTL_MS - 1)
            .is_ok());
        assert_eq!(
            store
                .validate("apr_sem", CAP, &json!({}), &ctx, T0 + APPROVAL_TTL_MS)
                .expect_err("expira no TTL")
                .code,
            ApprovalErrorCode::Expired
        );

        // expires_at inválido cai para created_at + TTL.
        let mut expires_invalido = manual_approval("apr_invalido", ApprovalStatus::Approved);
        expires_invalido.expires_at = Some("ontem".to_owned());
        store.record(expires_invalido);
        assert!(store
            .validate(
                "apr_invalido",
                CAP,
                &json!({}),
                &ctx,
                T0 + APPROVAL_TTL_MS - 1
            )
            .is_ok());
        assert_eq!(
            store
                .validate("apr_invalido", CAP, &json!({}), &ctx, T0 + APPROVAL_TTL_MS)
                .expect_err("expira no TTL")
                .code,
            ApprovalErrorCode::Expired
        );

        // Datas inválidas em ambos contam como expiradas.
        let mut sem_data = manual_approval("apr_sem_data", ApprovalStatus::Approved);
        sem_data.expires_at = None;
        sem_data.created_at = "data inválida".to_owned();
        store.record(sem_data);
        assert_eq!(
            store
                .validate("apr_sem_data", CAP, &json!({}), &ctx, T0)
                .expect_err("data inválida expira")
                .code,
            ApprovalErrorCode::Expired
        );
    }

    #[test]
    fn ordem_de_validacao_um_caso_por_codigo() {
        let clock = FixedClock::new(T0);
        let ids = SequentialIdSource::new(0);
        let payload = sample_payload();
        let ctx = sample_ctx("dev_ana", "user_ana");
        let now = clock.now_ms();

        // 1. inexistente.
        let vazio = ApprovalStore::new();
        let rejection = vazio
            .validate("apr_nada", CAP, &payload, &ctx, now)
            .expect_err("inexistente");
        assert_eq!(rejection.code, ApprovalErrorCode::NotFound);
        assert_eq!(rejection.code.as_str(), "approval_not_found");
        assert_eq!(rejection.reason, "Aprovação inexistente.");

        // 2. consumida (checada antes de status/expiração).
        let mut consumida_store = ApprovalStore::new();
        let consumida = approved_sample(&mut consumida_store, &clock, &ids, &payload);
        assert!(consumida_store.consume(&consumida.id, &ctx, &clock));
        let rejection = consumida_store
            .validate(&consumida.id, CAP, &payload, &ctx, now)
            .expect_err("consumida");
        assert_eq!(rejection.code, ApprovalErrorCode::AlreadyConsumed);
        assert_eq!(rejection.code.as_str(), "approval_already_consumed");
        assert_eq!(rejection.reason, "Aprovação já utilizada (uso único).");

        // 3. expirada (antes de recusada/pendente).
        let mut expirada_store = ApprovalStore::new();
        let expirada = approved_sample(&mut expirada_store, &clock, &ids, &payload);
        let rejection = expirada_store
            .validate(&expirada.id, CAP, &payload, &ctx, now + APPROVAL_TTL_MS)
            .expect_err("expirada");
        assert_eq!(rejection.code, ApprovalErrorCode::Expired);
        assert_eq!(rejection.code.as_str(), "approval_expired");

        // 4. recusada.
        let mut recusada_store = ApprovalStore::new();
        let recusada = create_sample(&mut recusada_store, &clock, &ids, &payload);
        recusada_store
            .decide(
                &recusada.id,
                DecisionAction::Reject,
                "ana_admin",
                Some("fora do escopo"),
                &clock,
            )
            .expect("recusa válida");
        let rejection = recusada_store
            .validate(&recusada.id, CAP, &payload, &ctx, now)
            .expect_err("recusada");
        assert_eq!(rejection.code, ApprovalErrorCode::Rejected);
        assert_eq!(rejection.code.as_str(), "approval_rejected");
        assert_eq!(rejection.reason, "Aprovação recusada por humano.");

        // 5. pendente (nunca autoriza, mesmo com capacidade/entrada erradas).
        let mut pendente_store = ApprovalStore::new();
        let pendente = create_sample(&mut pendente_store, &clock, &ids, &payload);
        let rejection = pendente_store
            .validate(
                &pendente.id,
                "outra.capacidade",
                &json!({"x": 1}),
                &ctx,
                now,
            )
            .expect_err("pendente");
        assert_eq!(rejection.code, ApprovalErrorCode::PendingHumanDecision);
        assert_eq!(rejection.code.as_str(), "approval_pending_human_decision");
        assert_eq!(
            rejection.reason,
            "Aprovação ainda pendente de decisão humana."
        );

        // 6. outra capacidade (com o id da capacidade esperada no motivo).
        let mut capacidade_store = ApprovalStore::new();
        let aprovada = approved_sample(&mut capacidade_store, &clock, &ids, &payload);
        let rejection = capacidade_store
            .validate(&aprovada.id, "studio.outra", &payload, &ctx, now)
            .expect_err("capacidade diferente");
        assert_eq!(rejection.code, ApprovalErrorCode::CapabilityMismatch);
        assert_eq!(rejection.code.as_str(), "approval_capability_mismatch");
        assert_eq!(
            rejection.reason,
            "Aprovação é para outra capacidade (studio.backend.run_sql)."
        );

        // 7. hash da entrada diferente.
        let mut entrada_store = ApprovalStore::new();
        let aprovada = approved_sample(&mut entrada_store, &clock, &ids, &payload);
        let rejection = entrada_store
            .validate(&aprovada.id, CAP, &json!({"query": "SELECT 1"}), &ctx, now)
            .expect_err("entrada diferente");
        assert_eq!(rejection.code, ApprovalErrorCode::InputMismatch);
        assert_eq!(rejection.code.as_str(), "approval_input_mismatch");
        assert_eq!(
            rejection.reason,
            "Aprovação não corresponde aos argumentos desta execução."
        );

        // 8. outro dono.
        let mut dono_store = ApprovalStore::new();
        let aprovada = approved_sample(&mut dono_store, &clock, &ids, &payload);
        let outro = sample_ctx("dev_bob", "user_bob");
        let rejection = dono_store
            .validate(&aprovada.id, CAP, &payload, &outro, now)
            .expect_err("dono diferente");
        assert_eq!(rejection.code, ApprovalErrorCode::OwnerMismatch);
        assert_eq!(rejection.code.as_str(), "approval_owner_mismatch");
        assert_eq!(rejection.reason, "Aprovação pertence a outro usuário.");
    }

    #[test]
    fn capacidade_vazia_aparece_como_desconhecida_no_motivo() {
        let ctx = sample_ctx("dev_ana", "user_ana");
        let mut store = ApprovalStore::new();
        let mut approval = manual_approval("apr_vazia", ApprovalStatus::Approved);
        approval.capability_id = String::new();
        store.record(approval);
        let rejection = store
            .validate("apr_vazia", CAP, &json!({}), &ctx, T0)
            .expect_err("capacidade diferente");
        assert_eq!(
            rejection.reason,
            "Aprovação é para outra capacidade (desconhecida)."
        );
    }

    #[test]
    fn uso_unico_marca_consumo_uma_vez_so() {
        let clock = FixedClock::new(T0);
        let ids = SequentialIdSource::new(0);
        let payload = sample_payload();
        let mut store = ApprovalStore::new();
        let approval = approved_sample(&mut store, &clock, &ids, &payload);
        let ctx = sample_ctx("dev_ana", "user_ana");

        assert!(!store.consume("apr_inexistente", &ctx, &clock));
        assert!(store.consume(&approval.id, &ctx, &clock));

        let consumed = store.find(&approval.id).expect("presente");
        assert_eq!(consumed.consumed_at.as_deref(), Some(T0_ISO));
        assert_eq!(consumed.consumed_by.as_deref(), Some("dev_ana"));

        // Segundo consumo (mesmo ou outro ator) falha e não sobrescreve.
        clock.advance(1_000);
        let outro = sample_ctx("dev_bob", "user_ana");
        assert!(!store.consume(&approval.id, &outro, &clock));
        let consumed = store.find(&approval.id).expect("presente");
        assert_eq!(consumed.consumed_at.as_deref(), Some(T0_ISO));
        assert_eq!(consumed.consumed_by.as_deref(), Some("dev_ana"));

        // E a validação passa a recusar.
        assert_eq!(
            store
                .validate(&approval.id, CAP, &payload, &ctx, clock.now_ms())
                .expect_err("já consumida")
                .code,
            ApprovalErrorCode::AlreadyConsumed
        );
    }

    #[test]
    fn hash_ignora_ordem_de_chaves_mas_nao_valor() {
        let clock = FixedClock::new(T0);
        let ids = SequentialIdSource::new(0);
        let ctx = sample_ctx("dev_ana", "user_ana");

        let original: Value =
            serde_json::from_str(r#"{"b":1,"a":{"y":2,"x":[1,2]},"texto":"ação \"x\"\n"}"#)
                .expect("json válido");
        let reordenado: Value =
            serde_json::from_str(r#"{"texto":"ação \"x\"\n","a":{"x":[1,2],"y":2},"b":1}"#)
                .expect("json válido");

        let mut store = ApprovalStore::new();
        let approval = approved_sample(&mut store, &clock, &ids, &original);

        assert!(store
            .validate(&approval.id, CAP, &reordenado, &ctx, T0)
            .is_ok());

        let valor_diferente: Value =
            serde_json::from_str(r#"{"b":1,"a":{"y":2,"x":[1,3]},"texto":"ação \"x\"\n"}"#)
                .expect("json válido");
        assert_eq!(
            store
                .validate(&approval.id, CAP, &valor_diferente, &ctx, T0)
                .expect_err("valor diferente")
                .code,
            ApprovalErrorCode::InputMismatch
        );

        // Ordem de array importa (não é conjunto).
        let array_trocado: Value =
            serde_json::from_str(r#"{"b":1,"a":{"y":2,"x":[2,1]},"texto":"ação \"x\"\n"}"#)
                .expect("json válido");
        assert_eq!(
            store
                .validate(&approval.id, CAP, &array_trocado, &ctx, T0)
                .expect_err("array diferente")
                .code,
            ApprovalErrorCode::InputMismatch
        );
    }

    #[test]
    fn decide_aprova_e_recusa() {
        let clock = FixedClock::new(T0);
        let ids = SequentialIdSource::new(0);
        let payload = sample_payload();
        let mut store = ApprovalStore::new();

        // Aprovar grava decisão, sem executar nem consumir.
        let approval = create_sample(&mut store, &clock, &ids, &payload);
        let decided = store
            .decide(
                &approval.id,
                DecisionAction::Approve,
                "ana_admin",
                Some("revisado"),
                &clock,
            )
            .expect("aprova");
        assert_eq!(decided.status, ApprovalStatus::Approved);
        assert_eq!(decided.decided_at.as_deref(), Some(T0_ISO));
        assert_eq!(decided.decided_by.as_deref(), Some("ana_admin"));
        assert_eq!(decided.reason.as_deref(), Some("revisado"));
        assert!(decided.consumed_at.is_none());
        assert_eq!(
            store.find(&approval.id).expect("presente").status,
            ApprovalStatus::Approved
        );

        // Recusar sem motivo grava string vazia (como `reason || ''`).
        let recusavel = create_sample(&mut store, &clock, &ids, &payload);
        let decided = store
            .decide(
                &recusavel.id,
                DecisionAction::Reject,
                "ana_admin",
                None,
                &clock,
            )
            .expect("recusa");
        assert_eq!(decided.status, ApprovalStatus::Rejected);
        assert_eq!(decided.reason.as_deref(), Some(""));
        assert_eq!(decided.decided_by.as_deref(), Some("ana_admin"));

        // Recusada nunca autoriza execução.
        let ctx = sample_ctx("dev_ana", "user_ana");
        assert_eq!(
            store
                .validate(&recusavel.id, CAP, &payload, &ctx, T0)
                .expect_err("recusada")
                .code,
            ApprovalErrorCode::Rejected
        );
    }

    #[test]
    fn decide_recusa_erros_na_ordem_do_node() {
        let clock = FixedClock::new(T0);
        let ids = SequentialIdSource::new(0);
        let payload = sample_payload();
        let ctx = sample_ctx("dev_ana", "user_ana");
        let mut store = ApprovalStore::new();

        // Inexistente.
        let error = store
            .decide("apr_nada", DecisionAction::Approve, "ana", None, &clock)
            .expect_err("inexistente");
        assert_eq!(error.code(), "approval_not_found");
        assert_eq!(error.reason(), "Aprovação inexistente.");

        // Consumida.
        let consumida = approved_sample(&mut store, &clock, &ids, &payload);
        assert!(store.consume(&consumida.id, &ctx, &clock));
        let error = store
            .decide(&consumida.id, DecisionAction::Approve, "ana", None, &clock)
            .expect_err("consumida");
        assert_eq!(error.code(), "approval_already_consumed");
        assert!(error.as_rejection().is_some());

        // Expirada.
        let expirada = create_sample(&mut store, &clock, &ids, &payload);
        clock.advance(APPROVAL_TTL_MS);
        let error = store
            .decide(&expirada.id, DecisionAction::Approve, "ana", None, &clock)
            .expect_err("expirada");
        assert_eq!(error.code(), "approval_expired");
        clock.set(T0);

        // Já decidida: aprovada e recusada.
        let aprovada = create_sample(&mut store, &clock, &ids, &payload);
        store
            .decide(&aprovada.id, DecisionAction::Approve, "ana", None, &clock)
            .expect("aprova");
        let error = store
            .decide(&aprovada.id, DecisionAction::Reject, "ana", None, &clock)
            .expect_err("já aprovada");
        assert_eq!(error.code(), "approval_approved");
        assert_eq!(
            error,
            DecisionError::AlreadyDecided(ApprovalStatus::Approved)
        );
        assert!(error.as_rejection().is_none());

        let recusada = create_sample(&mut store, &clock, &ids, &payload);
        store
            .decide(&recusada.id, DecisionAction::Reject, "ana", None, &clock)
            .expect("recusa");
        let error = store
            .decide(&recusada.id, DecisionAction::Approve, "ana", None, &clock)
            .expect_err("já recusada");
        assert_eq!(error.code(), "approval_rejected");
        assert_eq!(
            error,
            DecisionError::AlreadyDecided(ApprovalStatus::Rejected)
        );

        // Sem contexto do solicitante: approve falha e nada muda.
        let mut sem_contexto = manual_approval("apr_sem_contexto", ApprovalStatus::Pending);
        sem_contexto.created_at = clock.now_iso();
        sem_contexto.expires_at = Some(format_iso_ms(clock.now_ms() + APPROVAL_TTL_MS));
        store.record(sem_contexto);
        let error = store
            .decide(
                "apr_sem_contexto",
                DecisionAction::Approve,
                "ana",
                None,
                &clock,
            )
            .expect_err("sem contexto");
        assert_eq!(error.code(), "approval_context_missing");
        assert_eq!(
            error.as_rejection().map(|item| item.code),
            Some(ApprovalErrorCode::ContextMissing)
        );
        let intacta = store.find("apr_sem_contexto").expect("presente");
        assert_eq!(intacta.status, ApprovalStatus::Pending);
        assert!(intacta.decided_at.is_none());
        assert!(intacta.decided_by.is_none());

        // Mas ainda pode ser recusada (reject não precisa de contexto).
        let recusada = store
            .decide(
                "apr_sem_contexto",
                DecisionAction::Reject,
                "ana",
                Some("sem contexto"),
                &clock,
            )
            .expect("recusa sem contexto");
        assert_eq!(recusada.status, ApprovalStatus::Rejected);
    }

    #[test]
    fn teto_de_500_mantem_os_mais_novos() {
        let mut store = ApprovalStore::new();
        assert!(store.is_empty());
        for index in 0..(MAX_MEMORY_APPROVALS + 5) {
            store.record(manual_approval(
                &format!("apr_{index}"),
                ApprovalStatus::Pending,
            ));
        }
        assert_eq!(store.len(), MAX_MEMORY_APPROVALS);
        assert_eq!(store.list().len(), MAX_MEMORY_APPROVALS);
        assert_eq!(
            store.list().first().map(|item| item.id.as_str()),
            Some("apr_504")
        );
        assert!(store.find("apr_0").is_none());
        assert!(store.find("apr_4").is_none());
        assert!(store.find("apr_5").is_some());
        assert!(store.find("apr_504").is_some());
    }

    #[test]
    fn with_limit_permite_teto_proprio() {
        let mut store = ApprovalStore::with_limit(3);
        for index in 0..5 {
            store.record(manual_approval(
                &format!("apr_{index}"),
                ApprovalStatus::Pending,
            ));
        }
        assert_eq!(store.len(), 3);
        let ids: Vec<&str> = store.list().iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, vec!["apr_4", "apr_3", "apr_2"]);

        let mut vazio = ApprovalStore::with_limit(0);
        vazio.record(manual_approval("apr_0", ApprovalStatus::Pending));
        assert!(vazio.is_empty());
    }

    #[test]
    fn pending_so_devolve_pendentes_na_ordem_da_lista() {
        let mut store = ApprovalStore::new();
        store.record(manual_approval(
            "apr_pendente_antiga",
            ApprovalStatus::Pending,
        ));
        store.record(manual_approval("apr_aprovada", ApprovalStatus::Approved));
        store.record(manual_approval("apr_recusada", ApprovalStatus::Rejected));
        store.record(manual_approval(
            "apr_pendente_nova",
            ApprovalStatus::Pending,
        ));

        let pending: Vec<&str> = store
            .pending()
            .iter()
            .map(|item| item.id.as_str())
            .collect();
        assert_eq!(pending, vec!["apr_pendente_nova", "apr_pendente_antiga"]);
        assert_eq!(store.len(), 4);
    }

    #[test]
    fn summarize_input_curto_passa_intacto() {
        let payload = sample_payload();
        assert_eq!(
            summarize_input(&payload),
            "{\"query\":\"DROP TABLE x\",\"limit\":10}"
        );
        // Números seguem o formato do JS, não o Display do serde_json.
        assert_eq!(summarize_input(&json!(1e21)), "1e+21");
        assert_eq!(
            summarize_input(&json!([1e20, 1e-7, -0.0])),
            "[100000000000000000000,1e-7,0]"
        );
        assert_eq!(summarize_input(&json!("a\u{0001}b")), "\"a\\u0001b\"");
    }

    #[test]
    fn summarize_input_trunca_em_500_caracteres_com_reticencias() {
        let longo = json!({ "campo": "a".repeat(600) });
        let texto = stringify_like_js(&longo);
        let resumo = summarize_input(&longo);
        assert_eq!(resumo.chars().count(), SUMMARY_MAX_CHARS + 1);
        assert!(resumo.ends_with('…'));
        let esperado: String = texto.chars().take(SUMMARY_MAX_CHARS).collect();
        assert_eq!(&resumo[..resumo.len() - '…'.len_utf8()], esperado);

        // Exatamente 500 caracteres (`{"campo":"` + 488 + `"}`) não é truncado.
        let no_limite = json!({ "campo": "a".repeat(488) });
        let texto_no_limite = stringify_like_js(&no_limite);
        assert_eq!(texto_no_limite.chars().count(), SUMMARY_MAX_CHARS);
        assert_eq!(summarize_input(&no_limite), texto_no_limite);

        // Corte com emoji não quebra caractere (diferença declarada: chars × UTF-16).
        let emojis = json!("😀".repeat(600));
        let resumo = summarize_input(&emojis);
        assert_eq!(resumo.chars().count(), SUMMARY_MAX_CHARS + 1);
        assert!(resumo.ends_with('…'));
        assert!(resumo
            .chars()
            .all(|character| character == '😀' || character == '…' || character == '"'));
    }
}
