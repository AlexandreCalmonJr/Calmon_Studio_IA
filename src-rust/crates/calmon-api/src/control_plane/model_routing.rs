//! Roteamento de modelos do provedor (`server/providers/modelRouting.ts`).
//!
//! Regras puras de seleção/fallback de modelo compartilhadas pelo chat,
//! mantidas sem estado global, sem relógio e sem dependência de provedores.
//! Este módulo porta o arquivo Node inteiro:
//!
//! - [`is_gemini_model_name`] reproduz `isGeminiModelName(model?)`;
//! - [`should_fallback_from_implicit_gemini`] reproduz
//!   `shouldFallbackFromImplicitGemini({ targetModel?, explicitModel?,
//!   geminiReady })`.
//!
//! A precedência de modelo do turno (`resolveAgentTargetModel` de
//! `agentRuntime.ts`, que consome `isGeminiModelName`) já está portada em
//! `turn_context.rs`; aqui ficam as duas funções exportadas do módulo, também
//! usadas por `chatCompletionService.ts`.
//!
//! # Diferenças declaradas
//!
//! - `model?: string` vira `Option<&str>` (`None` = `undefined`) e o
//!   `String(x || '')` do Node é `x.unwrap_or("")`: o tipo do Node só admite
//!   string/`undefined`, então nenhum outro valor falsy precisa ser tratado.
//! - O objeto de entrada vira [`ImplicitGeminiFallbackInput`], com os mesmos
//!   campos opcionais e `geminiReady` obrigatório.
//! - `trim()` usa o conjunto exato de whitespace do ECMAScript
//!   (`is_js_whitespace`) e `toLowerCase()` usa o mapeamento Unicode padrão do
//!   Rust, equivalente ao do JS para nomes de modelo.
//! - A resolução da credencial externa (`resolvedExternalCred` /
//!   `resolveExternalCredentialForRequest`) e a troca efetiva do modelo ficam
//!   no chamador (`chatCompletionService.ts`); estas funções só decidem *se*
//!   a rota deve cair para o provedor padrão.

use crate::control_plane::domains::text::is_js_whitespace;

/// `String.prototype.trim`.
fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// Entrada de [`should_fallback_from_implicit_gemini`]
/// (`{ targetModel?, explicitModel?, geminiReady }` do Node).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ImplicitGeminiFallbackInput<'a> {
    /// Modelo resolvido para a rota (`targetModel`).
    pub target_model: Option<&'a str>,
    /// Modelo escolhido explicitamente pelo usuário (`explicitModel`).
    pub explicit_model: Option<&'a str>,
    /// `true` quando o provedor Gemini tem chave configurada (`geminiReady`).
    pub gemini_ready: bool,
}

/// `true` para ids Gemini (`gemini-*`) ou aliases explícitos (`online`,
/// `gemini`), como `isGeminiModelName`.
///
/// O valor é aparado e passado a minúsculas antes da comparação.
pub fn is_gemini_model_name(model: Option<&str>) -> bool {
    let value = js_trim(model.unwrap_or("")).to_lowercase();
    value.starts_with("gemini-") || value == "online" || value == "gemini"
}

/// Indica se a rota resolvida aponta para Gemini sem chave configurada e sem
/// escolha explícita do usuário (`shouldFallbackFromImplicitGemini`).
///
/// Nesse caso o chat deve usar o provedor padrão do cofre/ambiente em vez de
/// falhar com "GEMINI_API_KEY não configurada". Um Gemini escolhido
/// explicitamente continua respeitado.
pub fn should_fallback_from_implicit_gemini(input: ImplicitGeminiFallbackInput<'_>) -> bool {
    if input.gemini_ready {
        return false;
    }
    if !is_gemini_model_name(input.target_model) {
        return false;
    }
    js_trim(input.explicit_model.unwrap_or("")).is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Atalho para montar a entrada como no objeto literal do Node.
    fn input<'a>(
        target_model: Option<&'a str>,
        explicit_model: Option<&'a str>,
        gemini_ready: bool,
    ) -> ImplicitGeminiFallbackInput<'a> {
        ImplicitGeminiFallbackInput {
            target_model,
            explicit_model,
            gemini_ready,
        }
    }

    #[test]
    fn reconhece_ids_gemini_e_aliases_explicitos() {
        // Mesmos casos do teste Node.
        assert!(is_gemini_model_name(Some("gemini-4-hydrogen")));
        assert!(is_gemini_model_name(Some("gemini-3.1-flash-lite")));
        assert!(is_gemini_model_name(Some("online")));
        assert!(!is_gemini_model_name(Some(
            "nvidia/nemotron-3.5-lightning-30b-a3b"
        )));
        assert!(!is_gemini_model_name(Some("gpt-4o-mini")));
        assert!(!is_gemini_model_name(Some("")));
    }

    #[test]
    fn normaliza_caixa_e_espacos_antes_de_comparar() {
        assert!(is_gemini_model_name(Some("  GEMINI-3.1-FLASH  ")));
        assert!(is_gemini_model_name(Some("ONLINE")));
        assert!(is_gemini_model_name(Some(" Gemini ")));
        assert!(!is_gemini_model_name(Some("   ")));
    }

    #[test]
    fn alias_gemini_e_prefixo_puro() {
        assert!(is_gemini_model_name(Some("gemini")));
        // `startsWith('gemini-')`: o prefixo sozinho já casa.
        assert!(is_gemini_model_name(Some("gemini-")));
        // Prefixo só vale no início e com o hífen.
        assert!(!is_gemini_model_name(Some("imagemini-x")));
        assert!(!is_gemini_model_name(Some("gemini pro")));
        assert!(!is_gemini_model_name(Some("online-model")));
    }

    #[test]
    fn modelo_ausente_nao_e_gemini() {
        // `String(undefined || '')` = ''.
        assert!(!is_gemini_model_name(None));
    }

    #[test]
    fn cai_para_o_padrao_com_gemini_implicito_sem_chave() {
        assert!(should_fallback_from_implicit_gemini(input(
            Some("gemini-4-hydrogen"),
            Some(""),
            false
        )));
        // Aliases contam como Gemini.
        assert!(should_fallback_from_implicit_gemini(input(
            Some("online"),
            None,
            false
        )));
        assert!(should_fallback_from_implicit_gemini(input(
            Some(" GEMINI-3.1-FLASH "),
            Some("   "),
            false
        )));
    }

    #[test]
    fn mantem_quando_o_gemini_esta_pronto() {
        assert!(!should_fallback_from_implicit_gemini(input(
            Some("gemini-4-hydrogen"),
            Some(""),
            true
        )));
        assert!(!should_fallback_from_implicit_gemini(input(
            Some("gemini"),
            None,
            true
        )));
    }

    #[test]
    fn escolha_explicita_do_usuario_nunca_e_trocada() {
        // Usuário escolheu Gemini de propósito.
        assert!(!should_fallback_from_implicit_gemini(input(
            Some("gemini-4-hydrogen"),
            Some("gemini-4-hydrogen"),
            false
        )));
        // Qualquer modelo explícito bloqueia a troca, mesmo não sendo Gemini.
        assert!(!should_fallback_from_implicit_gemini(input(
            Some("gemini-4-hydrogen"),
            Some("gpt-4o-mini"),
            false
        )));
        // Espaços em volta não tornam a escolha implícita.
        assert!(!should_fallback_from_implicit_gemini(input(
            Some("gemini-4-hydrogen"),
            Some("  gemini-4-hydrogen  "),
            false
        )));
    }

    #[test]
    fn modelo_externo_nao_e_afetado_pela_regra() {
        assert!(!should_fallback_from_implicit_gemini(input(
            Some("nvidia/nemotron-3.5-lightning-30b-a3b"),
            Some(""),
            false
        )));
        assert!(!should_fallback_from_implicit_gemini(input(
            Some("gpt-4o-mini"),
            None,
            false
        )));
        assert!(!should_fallback_from_implicit_gemini(input(
            None,
            None,
            false
        )));
        // Entrada padrão: sem modelo-alvo e sem Gemini pronto.
        assert!(!should_fallback_from_implicit_gemini(
            ImplicitGeminiFallbackInput::default()
        ));
    }
}
