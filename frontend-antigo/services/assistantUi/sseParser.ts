/**
 * Parser SSE incremental para o stream do Calmon Studio.
 *
 * O transporte entrega texto em fatias arbitrárias: um frame pode chegar
 * partido no meio do JSON, com CRLF separado entre dois chunks. Este parser
 * mantém um buffer interno e só emite eventos quando a linha em branco de
 * término do frame é encontrada (ou no flush final).
 */

export interface SseEvent {
  /** Campo `event:` do frame, quando presente. */
  event?: string;
  /** Conteúdo concatenado das linhas `data:` (multi-linha vira `\n`). */
  data: string;
  /** Campo `id:` do frame, quando presente. */
  id?: string;
}

export class SseParser {
  private buffer = '';
  private dataLines: string[] = [];
  private eventName: string | undefined;
  private eventId: string | undefined;
  private sawFirstChunk = false;

  /** Alimenta um pedaço de texto decodificado e devolve os frames completos. */
  push(chunk: string): SseEvent[] {
    let text = chunk;
    if (!this.sawFirstChunk) {
      this.sawFirstChunk = true;
      if (text.startsWith('\uFEFF')) text = text.slice(1);
    }
    this.buffer += text;
    const events: SseEvent[] = [];
    for (;;) {
      const line = this.takeLine();
      if (line === null) break;
      this.consumeLine(line, events);
    }
    return events;
  }

  /** Emite o último frame caso o stream termine sem a linha em branco final. */
  flush(): SseEvent[] {
    const events: SseEvent[] = [];
    if (this.buffer.length > 0) {
      this.consumeLine(this.buffer, events);
      this.buffer = '';
    }
    this.dispatch(events);
    return events;
  }

  private takeLine(): string | null {
    const lf = this.buffer.indexOf('\n');
    const cr = this.buffer.indexOf('\r');
    if (lf === -1 && cr === -1) return null;
    if (cr === -1 || (lf !== -1 && lf < cr)) {
      const line = this.buffer.slice(0, lf);
      this.buffer = this.buffer.slice(lf + 1);
      return line;
    }
    // CR solitário no fim do buffer pode ser a primeira metade de um CRLF:
    // aguarda o próximo chunk para não perder a linha.
    if (cr === this.buffer.length - 1) return null;
    const line = this.buffer.slice(0, cr);
    const breakLength = this.buffer[cr + 1] === '\n' ? 2 : 1;
    this.buffer = this.buffer.slice(cr + breakLength);
    return line;
  }

  private consumeLine(line: string, events: SseEvent[]): void {
    if (line === '') {
      this.dispatch(events);
      return;
    }
    if (line.startsWith(':')) return; // comentário/keep-alive
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') {
      this.dataLines.push(value);
    } else if (field === 'event') {
      this.eventName = value;
    } else if (field === 'id') {
      this.eventId = value;
    }
    // `retry:` não é relevante para o chat.
  }

  private dispatch(events: SseEvent[]): void {
    if (this.dataLines.length > 0) {
      const event: SseEvent = { data: this.dataLines.join('\n') };
      if (this.eventName !== undefined) event.event = this.eventName;
      if (this.eventId !== undefined) event.id = this.eventId;
      events.push(event);
    }
    this.dataLines = [];
    this.eventName = undefined;
  }
}
