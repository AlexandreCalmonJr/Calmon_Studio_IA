/**
 * Cliente do transporte Live por WebSocket.
 *
 * O canal `/ws` carrega a sessão, os turnos de texto e os controles de barge-in,
 * mute, modo e stop. Áudio bruto continua no caminho HTTP (transcrição/TTS) e o
 * servidor responde `live.fallback` para deixar isso explícito.
 *
 * O cliente não depende de React e recebe uma fábrica de socket opcional, o que
 * mantém o contrato testável sem abrir rede.
 */

export type LiveMode = 'live' | 'discreet' | 'focus';

export type LiveClientStatus = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';

export type LiveErrorCode = 'unavailable' | 'server' | 'barge_in' | 'timeout';

export interface LiveSession {
  id: string;
  userId: string;
  status: 'opening' | 'active' | 'muted' | 'closing' | 'closed';
  transport: 'webrtc' | 'websocket' | 'fallback';
  mode: LiveMode;
  createdAt: string;
  updatedAt: string;
  lastBargeInAt?: string;
  fallbackToText: boolean;
  toolCalls: number;
}

export interface LiveStartResult {
  session: LiveSession;
  ephemeralToken?: string;
  expiresAt?: string;
  fallbackToText?: boolean;
}

export interface LiveCard {
  id?: string;
  kind?: string;
  title?: string;
  badge?: string;
  summary?: string;
  sourceLabel?: string;
  timestampLabel?: string;
  /** Link externo opcional (notícias, telefone, mapa…). */
  linkUrl?: string;
  /** Dados estruturados da intenção (ex.: clima) para renderizar widget. */
  data?: Record<string, unknown>;
}

export interface LiveReply {
  session_id?: string;
  reply: string;
  control?: unknown;
  disambiguation?: unknown;
  pendingApproval?: unknown;
  card?: LiveCard | null;
  action?: { type?: string; tab?: string } | null;
  /** Ação nativa pedida pelo backend (app desktop). */
  desktopAction?: {
    type?: string;
    target?: string;
    direction?: string;
    key?: string;
  } | null;
  /** Plano e especialistas efetivamente consultados pelo Maestro. */
  orchestration?: {
    mode?: string;
    agents?: Array<{ role?: string; name?: string; handle?: string }>;
    agent_outputs?: Array<{
      agent_role?: string;
      agent_name?: string;
      summary?: string;
      fallback_occurred?: boolean;
    }>;
  } | null;
}

export interface LiveFallbackInfo {
  session_id?: string;
  reason: string;
  transcribe_endpoint?: string;
  tts_endpoint?: string;
}

export interface LiveAudioTranscript {
  session_id?: string;
  turn_id?: string;
  transcript: string;
  provider?: string;
  model?: string | null;
  bytes?: number;
  duration_ms?: number;
}

export interface LiveAudioPartial {
  session_id?: string;
  turn_id?: string;
  transcript: string;
  provider?: string;
  bytes?: number;
}

export interface LiveServerMessage {
  type: string;
  payload?: Record<string, unknown>;
  at?: string;
}

export interface LiveSocketLike {
  readyState: number;
  send: (data: string) => void;
  close: () => void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
}

export interface LiveSessionClientOptions {
  /** URL completa do WebSocket. Default: mesma origem do app em `/ws`. */
  url?: string;
  /** Fábrica de socket; útil para testes. */
  createSocket?: (url: string) => LiveSocketLike;
  /** Timeout de conexão e de cada requisição. */
  requestTimeoutMs?: number;
  /** Intervalo do `live.ping`. Use 0 para desligar. */
  heartbeatMs?: number;
  onStatus?: (status: LiveClientStatus) => void;
  onServerEvent?: (message: LiveServerMessage) => void;
}

export class LiveSessionError extends Error {
  readonly code: LiveErrorCode;
  /**
   * `true` quando a falha aconteceu antes de o turno chegar ao pipeline do
   * assistente, então repetir por HTTP é seguro.
   */
  readonly canFallbackToHttp: boolean;

  constructor(code: LiveErrorCode, message: string, canFallbackToHttp = false) {
    super(message);
    this.name = 'LiveSessionError';
    this.code = code;
    this.canFallbackToHttp = canFallbackToHttp;
  }
}

interface Waiter {
  types: string[];
  label: string;
  promise: Promise<LiveServerMessage>;
  resolve: (message: LiveServerMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * URL do WebSocket do backend na mesma origem do app.
 *
 * Em dev o Vite faz proxy de `/ws` para `127.0.0.1:3000`; em produção o
 * próprio backend serve o frontend. O cookie de sessão viaja no upgrade, então
 * nada de token na query string.
 */
function defaultSocketUrl(): string {
  if (typeof window === 'undefined') return 'ws://127.0.0.1:3000/ws';
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

function errorMessageFrom(payload: Record<string, unknown> | undefined): string {
  const detail = payload?.detail;
  const error = payload?.error;
  return String(detail || error || 'falha no transporte Live');
}

export class LiveSessionClient {
  private readonly url: string;
  private readonly createSocket: (url: string) => LiveSocketLike;
  private readonly requestTimeoutMs: number;
  private readonly heartbeatMs: number;
  private readonly onStatus?: (status: LiveClientStatus) => void;
  private readonly onServerEvent?: (message: LiveServerMessage) => void;

  private socket: LiveSocketLike | null = null;
  private socketConnected = false;

  /** Público para os controladores de captura (`LocalVoiceCapture`). */
  get connected(): boolean {
    return this.socketConnected;
  }
  private connecting: Promise<void> | null = null;
  private connectingReject: ((error: Error) => void) | null = null;
  private starting: Promise<LiveStartResult> | null = null;
  private started = false;
  private disposed = false;

  private _status: LiveClientStatus = 'idle';
  private _sessionId: string | null = null;
  private _mode: LiveMode = 'live';
  private _muted = false;
  private _session: LiveSession | null = null;
  private _audioTurnId: string | null = null;

  private waiters: Waiter[] = [];
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(options: LiveSessionClientOptions = {}) {
    this.url = options.url || defaultSocketUrl();
    this.createSocket =
      options.createSocket ||
      ((url) => new WebSocket(url) as unknown as LiveSocketLike);
    // Turnos de texto podem levar dezenas de segundos no provedor de IA;
    // 30 s derrubava o turno antes da resposta (o servidor não tem timeout).
    this.requestTimeoutMs = Math.max(1_000, options.requestTimeoutMs || 120_000);
    this.heartbeatMs = Math.max(0, options.heartbeatMs ?? 25_000);
    this.onStatus = options.onStatus;
    this.onServerEvent = options.onServerEvent;
  }

  get status(): LiveClientStatus {
    return this._status;
  }

  get sessionId(): string | null {
    return this._sessionId;
  }

  get mode(): LiveMode {
    return this._mode;
  }

  get muted(): boolean {
    return this._muted;
  }

  get session(): LiveSession | null {
    return this._session;
  }

  /** Abre o socket e garante uma sessão Live ativa. */
  async start(mode: LiveMode = 'live'): Promise<LiveStartResult> {
    this.disposed = false;
    this._mode = mode;
    const result = await this.ensureStarted();
    if (result.session.mode !== mode) {
      await this.setMode(mode);
      const updated = this._session;
      if (updated) return { ...result, session: updated };
    }
    return result;
  }

  /**
   * Retoma uma sessão já aberta (reload do HUD sem encerrar no backend).
   * Se a sessão não existir mais, o servidor abre uma nova com o mesmo pedido.
   */
  async resume(sessionId: string, mode: LiveMode = 'live'): Promise<LiveStartResult> {
    this._sessionId = sessionId;
    return this.start(mode);
  }

  /** Envia um turno de texto e aguarda `live.reply`. */
  async sendText(prompt: string): Promise<LiveReply> {
    const text = String(prompt || '').trim();
    if (!text) throw new LiveSessionError('server', 'prompt vazio');

    let attempt = 0;
    while (attempt < 2) {
      attempt += 1;
      await this.ensureStarted();
      try {
        const message = await this.request(
          ['live.reply'],
          'live.text',
          { session_id: this._sessionId, prompt: text },
          'live.reply'
        );
        return (message.payload || {}) as unknown as LiveReply;
      } catch (err) {
        if (err instanceof LiveSessionError && err.code === 'timeout') {
          // O turno já foi enviado; repetir por HTTP poderia duplicar a execução.
          throw new LiveSessionError('timeout', err.message, false);
        }
        if (
          err instanceof LiveSessionError &&
          err.code === 'server' &&
          /session_not_found/.test(err.message) &&
          attempt < 2
        ) {
          // Sessão expirou/foi reiniciada no servidor: reabre e tenta de novo.
          this.started = false;
          this._sessionId = null;
          continue;
        }
        throw err;
      }
    }
    throw new LiveSessionError('server', 'não foi possível enviar o turno Live');
  }

  /** Interrompe o turno em andamento e silencia a sessão. */
  async bargeIn(): Promise<void> {
    if (!this.socketConnected || !this.started) return;
    this.cancelAudioTurn();
    try {
      await this.request(['live.interrupted'], 'live.barge_in', {}, 'live.interrupted', 2_000);
    } catch {
      // barge-in é best-effort: o próximo turno já cancela o anterior.
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    await this.ensureStarted();
    const message = await this.request(
      ['live.muted'],
      'live.mute',
      { session_id: this._sessionId, muted },
      'live.muted'
    );
    this.applySessionPayload(message.payload);
    this._muted = Boolean(message.payload?.session && (message.payload.session as LiveSession).status === 'muted');
  }

  async setMode(mode: LiveMode): Promise<void> {
    await this.ensureStarted();
    this._mode = mode;
    const message = await this.request(
      ['live.mode_changed'],
      'live.mode',
      { session_id: this._sessionId, mode },
      'live.mode_changed'
    );
    this.applySessionPayload(message.payload);
    this._mode = ((message.payload?.session as LiveSession | undefined)?.mode || mode) as LiveMode;
  }

  /** Confirma no servidor que o áudio segue pelo transporte HTTP. */
  async requestAudioFallback(): Promise<LiveFallbackInfo> {
    await this.ensureStarted();
    const message = await this.request(
      ['live.fallback'],
      'live.audio',
      { session_id: this._sessionId },
      'live.fallback'
    );
    return (message.payload || {}) as unknown as LiveFallbackInfo;
  }

  get audioTurnId(): string | null {
    return this._audioTurnId;
  }

  /** Abre um turno de áudio streaming; os chunks seguem em ordem pelo WS. */
  async beginAudioTurn(
    mimeType = 'audio/webm',
    language?: string
  ): Promise<{ turnId: string }> {
    await this.ensureStarted();
    const proposedId = `turn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const message = await this.request(
      ['live.audio.started'],
      'live.audio.begin',
      {
        session_id: this._sessionId,
        turn_id: proposedId,
        mime_type: mimeType,
        ...(language ? { language } : {}),
      },
      'live.audio.started'
    );
    this._audioTurnId = String(message.payload?.turn_id || proposedId);
    return { turnId: this._audioTurnId };
  }

  /** Envia um chunk base64. Não aguarda resposta; a ordem do WS é preservada. */
  pushAudioChunk(chunkBase64: string): void {
    if (!this._audioTurnId) {
      throw new LiveSessionError('server', 'nenhum turno de áudio ativo');
    }
    this.rawSend('live.audio.chunk', {
      session_id: this._sessionId,
      turn_id: this._audioTurnId,
      audio_base64: chunkBase64,
    });
  }

  /** Fecha o turno e aguarda a transcrição do servidor. */
  async endAudioTurn(): Promise<LiveAudioTranscript> {
    const turnId = this._audioTurnId;
    if (!turnId) {
      throw new LiveSessionError('server', 'nenhum turno de áudio ativo');
    }
    try {
      const message = await this.request(
        ['live.audio.transcript'],
        'live.audio.end',
        { session_id: this._sessionId, turn_id: turnId },
        'live.audio.transcript',
        30_000
      );
      return (message.payload || {}) as unknown as LiveAudioTranscript;
    } finally {
      this._audioTurnId = null;
    }
  }

  /** Descarta o turno de áudio em andamento (best-effort). */
  cancelAudioTurn(): void {
    const turnId = this._audioTurnId;
    if (!turnId) return;
    this._audioTurnId = null;
    if (!this.socketConnected) return;
    try {
      this.rawSend('live.audio.cancel', { session_id: this._sessionId, turn_id: turnId });
    } catch {
      // o turno será descartado no servidor por TTL
    }
  }

  /** Encerra a sessão e fecha o socket. */
  async stop(): Promise<void> {
    this.disposed = true;
    if (this.socketConnected && this.started) {
      try {
        await this.request(['live.stopped'], 'live.stop', { session_id: this._sessionId }, 'live.stopped', 2_000);
      } catch {
        // encerramento best-effort
      }
    }
    this.cleanup();
    this._sessionId = null;
    this._session = null;
    this._muted = false;
    this._mode = 'live';
    this._audioTurnId = null;
    this.setStatus('closed');
  }

  /** Libera recursos sem tentar falar com o servidor. */
  dispose(): void {
    this.disposed = true;
    this.cleanup();
    this.setStatus('closed');
  }

  private setStatus(status: LiveClientStatus): void {
    if (this._status === status) return;
    this._status = status;
    try {
      this.onStatus?.(status);
    } catch {
      // callback de UI nunca deve quebrar o transporte
    }
  }

  private async ensureStarted(): Promise<LiveStartResult> {
    if (this.started && this._session) {
      return { session: this._session };
    }
    if (this.starting) return this.starting;

    this.starting = (async () => {
      await this.connect();
      const payload: Record<string, unknown> = { mode: this._mode };
      if (this._sessionId) payload.session_id = this._sessionId;
      const message = await this.request(['live.started'], 'live.start', payload, 'live.started');
      const result = (message.payload || {}) as unknown as LiveStartResult;
      this.applySessionPayload(message.payload);
      if (!result.session?.id) {
        throw new LiveSessionError('server', 'live.started sem sessão');
      }
      this._sessionId = result.session.id;
      this._session = result.session;
      this._mode = result.session.mode || this._mode;
      this._muted = result.session.status === 'muted';
      this.started = true;
      return result;
    })();

    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private async connect(): Promise<void> {
    if (this.socketConnected && this.socket) return;
    if (this.connecting) return this.connecting;

    this.setStatus('connecting');

    let socket: LiveSocketLike;
    try {
      socket = this.createSocket(this.url);
    } catch (err) {
      this.setStatus('error');
      throw new LiveSessionError(
        'unavailable',
        err instanceof Error ? err.message : 'não foi possível abrir o WebSocket',
        true
      );
    }

    this.socket = socket;
    this.connecting = new Promise<void>((resolve, reject) => {
      this.connectingReject = reject;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.connecting = null;
        this.connectingReject = null;
        try {
          socket.close();
        } catch {
          // ignore
        }
        this.socket = null;
        this.setStatus('error');
        reject(new LiveSessionError('timeout', 'timeout ao conectar no WebSocket Live', true));
      }, this.requestTimeoutMs);

      socket.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.socketConnected = true;
        this.connecting = null;
        this.connectingReject = null;
        this.setStatus('connected');
        this.startHeartbeat();
        resolve();
      };

      socket.onmessage = (event) => this.handleRawMessage(event);
      socket.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connecting = null;
        this.connectingReject = null;
        this.setStatus('error');
        reject(new LiveSessionError('unavailable', 'erro ao conectar no WebSocket Live', true));
      };
      socket.onclose = () => this.handleSocketClose();
    });

    return this.connecting;
  }

  private handleRawMessage(event: { data: unknown }): void {
    let message: LiveServerMessage;
    try {
      const raw = typeof event.data === 'string' ? event.data : String(event.data);
      message = JSON.parse(raw) as LiveServerMessage;
    } catch {
      return;
    }
    if (!message || typeof message.type !== 'string') return;

    try {
      this.onServerEvent?.(message);
    } catch {
      // ignore listener error
    }

    if (message.type === 'live.interrupted') {
      // Barge-in: confirma o pedido de interrupção e rejeita o turno em voo,
      // para o chamador não confundir a interrupção com uma resposta vazia.
      const ackIndex = this.waiters.findIndex(
        (waiter) => waiter.types.includes('live.interrupted') && !waiter.types.includes('live.reply')
      );
      if (ackIndex >= 0) {
        const [ack] = this.waiters.splice(ackIndex, 1);
        clearTimeout(ack.timer);
        ack.resolve(message);
      }
      const bargeError = new LiveSessionError('barge_in', 'turno interrompido pelo usuário');
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(bargeError);
      }
      return;
    }

    if (message.type === 'live.error') {
      const error = new LiveSessionError('server', errorMessageFrom(message.payload), false);
      const index = this.waiters.findIndex(
        (waiter) => waiter.types.includes('live.error') || waiter.types.includes('live.reply')
      );
      const waiter = index >= 0 ? this.waiters.splice(index, 1)[0] : this.waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      return;
    }

    const index = this.waiters.findIndex((waiter) => waiter.types.includes(message.type));
    if (index >= 0) {
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    }
  }

  private handleSocketClose(): void {
    this.socketConnected = false;
    this.started = false;
    this.socket = null;
    this.connecting = null;
    this._audioTurnId = null;
    this.clearHeartbeat();

    // Fecha também uma conexão em andamento: sem isso, um `start()` pendente
    // ficaria esperando o timeout mesmo após o socket já ter morrido.
    const rejectConnecting = this.connectingReject;
    this.connectingReject = null;
    rejectConnecting?.(new LiveSessionError('unavailable', 'WebSocket Live desconectado', true));

    // Se havia um turno em voo, não sabemos se o servidor chegou a executá-lo:
    // repetir por HTTP poderia duplicar a ação. Só liberamos o fallback quando
    // a queda acontece sem turno pendente.
    const pendingTurn = this.waiters.some((waiter) => waiter.types.includes('live.reply'));
    const error = new LiveSessionError(
      'unavailable',
      'WebSocket Live desconectado',
      !pendingTurn
    );
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }

    if (!this.disposed) this.setStatus('error');
  }

  private applySessionPayload(payload: Record<string, unknown> | undefined): void {
    const session = payload?.session as LiveSession | undefined;
    if (session) {
      this._session = session;
      this._sessionId = session.id;
    }
  }

  private rawSend(type: string, payload: Record<string, unknown>): void {
    if (!this.socket || !this.socketConnected) {
      throw new LiveSessionError('unavailable', 'WebSocket Live não está conectado', true);
    }
    try {
      this.socket.send(JSON.stringify({ type, payload }));
    } catch (err) {
      throw new LiveSessionError(
        'unavailable',
        err instanceof Error ? err.message : 'falha ao enviar no WebSocket Live',
        true
      );
    }
  }

  private request(
    types: string[],
    type: string,
    payload: Record<string, unknown>,
    label: string,
    timeoutMs = this.requestTimeoutMs
  ): Promise<LiveServerMessage> {
    const waiter = this.addWaiter(types, label, timeoutMs);
    try {
      this.rawSend(type, payload);
    } catch (err) {
      this.removeWaiter(waiter);
      throw err;
    }
    return waiter.promise;
  }

  private addWaiter(types: string[], label: string, timeoutMs: number): Waiter {
    let resolve!: (message: LiveServerMessage) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<LiveServerMessage>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const timer = setTimeout(() => {
      this.removeWaiter(waiter);
      reject(new LiveSessionError('timeout', `timeout aguardando ${label}`, true));
    }, timeoutMs);
    const waiter: Waiter = { types, label, promise, resolve, reject, timer };
    this.waiters.push(waiter);
    return waiter;
  }

  private removeWaiter(waiter: Waiter): void {
    const index = this.waiters.indexOf(waiter);
    if (index >= 0) this.waiters.splice(index, 1);
    clearTimeout(waiter.timer);
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    if (this.heartbeatMs <= 0) return;
    this.heartbeat = setInterval(() => {
      if (!this.socketConnected) return;
      try {
        this.socket?.send(JSON.stringify({ type: 'live.ping', payload: {} }));
      } catch {
        // o onclose cuida da reconexão
      }
    }, this.heartbeatMs);
  }

  private clearHeartbeat(): void {
    if (this.heartbeat !== null) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  private cleanup(): void {
    this.clearHeartbeat();
    this.socketConnected = false;
    this.started = false;
    this._audioTurnId = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // ignore
      }
    }
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new LiveSessionError('unavailable', 'cliente Live encerrado', true));
    }
    const rejectConnecting = this.connectingReject;
    this.connectingReject = null;
    this.connecting = null;
    rejectConnecting?.(new LiveSessionError('unavailable', 'cliente Live encerrado', true));
    this.starting = null;
  }
}
