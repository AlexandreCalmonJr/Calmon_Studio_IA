//! Decodificador incremental de Server-Sent Events.
//!
//! Recebe bytes crus (chunks de rede arbitrários, inclusive cortando uma linha
//! ou um caractere UTF-8 no meio) e devolve frames completos. Regras:
//!
//! - linhas separadas por `\n`, com `\r` final removido (CRLF);
//! - `data:` multi-linha é unido com `\n`;
//! - comentários (`:keep-alive`) e campos desconhecidos são ignorados;
//! - `event:` acompanha o próximo frame;
//! - um `data:` que já é JSON completo (ou `[DONE]`) é despachado na hora,
//!   como no `consumeOpenAiSseStream` do Node, sem esperar a linha em branco.
//!
//! Não interpreta `id:`/`retry:` (o cliente não reconecta o stream).

/// Frame SSE despachado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseFrame {
    /// Campo `event:` do frame, quando presente.
    pub event: Option<String>,
    /// Linhas `data:` já unidas por `\n`.
    pub data: String,
}

/// Decodificador incremental, dono do buffer de bytes entre chunks.
#[derive(Debug, Default)]
pub struct SseDecoder {
    buffer: Vec<u8>,
    pending_event: Option<String>,
    pending_data: Vec<String>,
}

impl SseDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    /// Alimenta bytes e devolve os frames que ficaram completos.
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<SseFrame> {
        self.buffer.extend_from_slice(bytes);
        let mut frames = Vec::new();
        let mut consumed = 0usize;
        while let Some(relative) = self.buffer[consumed..]
            .iter()
            .position(|byte| *byte == b'\n')
        {
            let end = consumed + relative;
            let line = self.buffer[consumed..end].to_vec();
            self.process_line(&line, &mut frames);
            consumed = end + 1;
        }
        self.buffer.drain(..consumed);
        frames
    }

    /// Fecha o stream: processa a última linha sem `\n` e o frame pendente.
    pub fn finish(&mut self) -> Vec<SseFrame> {
        let mut frames = Vec::new();
        if !self.buffer.is_empty() {
            let line = std::mem::take(&mut self.buffer);
            self.process_line(&line, &mut frames);
        }
        self.dispatch(&mut frames);
        frames
    }

    fn process_line(&mut self, raw: &[u8], frames: &mut Vec<SseFrame>) {
        let raw = raw.strip_suffix(b"\r").unwrap_or(raw);
        if raw.is_empty() {
            self.dispatch(frames);
            return;
        }
        if raw.starts_with(b":") {
            return; // comentário/keep-alive
        }
        let text = String::from_utf8_lossy(raw);
        let (field, value) = match text.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (text.as_ref(), ""),
        };
        match field {
            "event" => self.pending_event = Some(value.to_owned()),
            "data" => {
                self.pending_data.push(value.to_owned());
                // OpenAI manda um JSON completo por linha `data:`: despacha já
                // para não depender de o provedor enviar a linha em branco.
                if value.trim() == "[DONE]"
                    || serde_json::from_str::<serde_json::Value>(value).is_ok()
                {
                    self.dispatch(frames);
                }
            }
            _ => {}
        }
    }

    fn dispatch(&mut self, frames: &mut Vec<SseFrame>) {
        let event = self.pending_event.take();
        if self.pending_data.is_empty() {
            return;
        }
        let data = self.pending_data.join("\n");
        self.pending_data.clear();
        frames.push(SseFrame { event, data });
    }
}

#[cfg(test)]
mod tests {
    use super::{SseDecoder, SseFrame};

    fn frame(event: Option<&str>, data: &str) -> SseFrame {
        SseFrame {
            event: event.map(str::to_owned),
            data: data.to_owned(),
        }
    }

    #[test]
    fn linha_partida_entre_chunks_e_crlf() {
        let mut decoder = SseDecoder::new();
        assert!(decoder.feed(br#"data: {"a""#).is_empty());
        let frames = decoder.feed(b":1}\r\n\r\n");
        assert_eq!(frames, vec![frame(None, r#"{"a":1}"#)]);
    }

    #[test]
    fn data_multilinha_espera_linha_em_branco() {
        let mut decoder = SseDecoder::new();
        let frames = decoder.feed(b"data: {\"a\":\ndata: 1}\n\n");
        assert_eq!(frames, vec![frame(None, "{\"a\":\n1}")]);
    }

    #[test]
    fn comentarios_keep_alive_sao_ignorados() {
        let mut decoder = SseDecoder::new();
        assert!(decoder.feed(b":\n\n: ping\n\n").is_empty());
    }

    #[test]
    fn event_acompanha_o_frame_e_done_despacha() {
        let mut decoder = SseDecoder::new();
        let frames = decoder.feed(b"event: error\ndata: boom\n\ndata: [DONE]\n\n");
        assert_eq!(
            frames,
            vec![frame(Some("error"), "boom"), frame(None, "[DONE]")]
        );
    }

    #[test]
    fn data_sem_espaco_e_campo_desconhecido() {
        let mut decoder = SseDecoder::new();
        let frames = decoder.feed(b"id: 7\nretry: 10\ndata:{\"x\":2}\n\n");
        assert_eq!(frames, vec![frame(None, r#"{"x":2}"#)]);
    }

    #[test]
    fn utf8_partido_entre_chunks() {
        let mut decoder = SseDecoder::new();
        let emoji = "😀".as_bytes();
        let mut first = b"data: ".to_vec();
        first.extend_from_slice(&emoji[..2]);
        assert!(decoder.feed(&first).is_empty());
        let mut second = emoji[2..].to_vec();
        second.extend_from_slice(b"\n\n");
        let frames = decoder.feed(&second);
        assert_eq!(frames, vec![frame(None, "😀")]);
    }

    #[test]
    fn finish_processa_linha_sem_newline() {
        let mut decoder = SseDecoder::new();
        assert!(decoder.feed(b"data: [DONE]").is_empty());
        assert_eq!(decoder.finish(), vec![frame(None, "[DONE]")]);
        assert!(decoder.finish().is_empty());
    }
}
