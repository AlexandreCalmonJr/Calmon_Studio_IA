//! Erros do cliente de provedores.

/// Erro tipado do cliente OpenAI-compatible.
///
/// Nenhuma variante carrega a API key: detalhes vindos do provedor passam por
/// redaction antes de virar texto, e o cliente nunca loga headers.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ProviderError {
    /// Configuração inválida (base URL, header, modelo ausente...).
    #[error("configuração inválida do provedor: {0}")]
    InvalidConfig(String),
    /// Falha de transporte (DNS, conexão, TLS, corpo cortado...).
    #[error("falha de rede: {0}")]
    Network(String),
    /// Timeout até as headers da resposta ou de inatividade no stream.
    #[error("timeout: {0}")]
    Timeout(String),
    /// Resposta HTTP não-2xx do provedor.
    #[error("provedor respondeu HTTP {status}: {message}")]
    Http { status: u16, message: String },
    /// O stream terminou sem `[DONE]`/`finish_reason` e sem conteúdo utilizável.
    #[error("stream interrompido: {0}")]
    StreamInterrupted(String),
    /// O provedor sinalizou erro dentro do stream (`event: error` ou `data: {"error":...}`).
    #[error("erro no stream do provedor: {0}")]
    Stream(String),
}
