/**
 * Contrato tipado da ponte desktop do Calmon Studio.
 *
 * Nenhum adaptador expõe execução arbitrária de comandos: só as operações
 * declaradas aqui, sempre parametrizadas e validadas pelo processo nativo.
 */

export type DesktopRuntime = 'electron' | 'tauri' | 'web';

export type DesktopPlatform = 'win32' | 'darwin' | 'linux' | 'other';

/** Direções aceitas por electron/main.mjs (`calmon:set-system-volume`). */
export type VolumeDirection = 'up' | 'down' | 'mute';

/** Teclas aceitas por electron/main.mjs (`calmon:media-key`). */
export type MediaKey = 'next' | 'prev' | 'play_pause';

/** Ações administrativas permitidas por electron/main.mjs (`calmon:run-uac-update`). */
export type UacUpdateAction = 'windows_update' | 'winget_upgrade' | 'sfc_scan';

export type DesktopBridgeErrorCode =
  | 'unsupported_in_web'
  | 'not_implemented'
  | 'bridge_unavailable'
  | 'invoke_failed'
  | 'invalid_response';

/** Erro tipado da ponte: o `code` é o contrato, a mensagem é para o usuário. */
export class DesktopBridgeError extends Error {
  readonly code: DesktopBridgeErrorCode;
  readonly operation: string;

  constructor(code: DesktopBridgeErrorCode, operation: string, message: string) {
    super(message);
    this.name = 'DesktopBridgeError';
    this.code = code;
    this.operation = operation;
  }
}

export interface DesktopInfo {
  readonly runtime: DesktopRuntime;
  readonly isDesktop: boolean;
  readonly platform: DesktopPlatform;
  readonly appVersion: string | null;
}

/** Status do backend local exposto pelo shell Tauri (`get_backend_endpoint`). */
export type BackendEndpointStatus = 'starting' | 'ready' | 'failed' | 'stopped' | 'unknown';

export interface BackendEndpointInfo {
  url: string | null;
  status: BackendEndpointStatus;
}

export interface DesktopActionResult {
  ok: boolean;
  reason?: string;
}

export interface OpenAllowedAppResult extends DesktopActionResult {
  target?: string;
}

export interface RevealInExplorerResult extends DesktopActionResult {
  path?: string;
}

export interface OpenValidatedFileResult extends DesktopActionResult {
  path?: string;
  error?: string;
}

export interface UacUpdateResult extends DesktopActionResult {
  action?: string;
}

export interface SystemVolumeResult extends DesktopActionResult {
  direction?: string;
}

export interface AudioDuckingResult extends DesktopActionResult {
  active?: boolean;
}

export interface MediaKeyResult extends DesktopActionResult {
  key?: string;
}

export interface ClipboardTextResult {
  text: string;
}

export interface WingetInstallResult extends DesktopActionResult {
  packageId?: string;
}

/**
 * Superfície única usada pelos componentes. Os nomes espelham
 * electron/preload.cjs (`window.calmonDesktop`).
 */
export interface DesktopBridge extends DesktopInfo {
  lockWorkstation(): Promise<DesktopActionResult>;
  openAllowedApp(appName: string): Promise<OpenAllowedAppResult>;
  revealInExplorer(targetPath: string): Promise<RevealInExplorerResult>;
  openValidatedFile(targetPath: string): Promise<OpenValidatedFileResult>;
  runUacUpdate(action: UacUpdateAction): Promise<UacUpdateResult>;
  setSystemVolume(direction: VolumeDirection): Promise<SystemVolumeResult>;
  setAudioDucking(active: boolean): Promise<AudioDuckingResult>;
  sendMediaKey(key: MediaKey): Promise<MediaKeyResult>;
  readClipboardText(): Promise<ClipboardTextResult>;
  runWingetInstall(packageId: string): Promise<WingetInstallResult>;
  /**
   * Endpoint do backend local. Hoje só o shell Tauri tem comando para isso;
   * Electron e web devolvem `null` (o endpoint é gerenciado internamente).
   */
  getBackendEndpoint(): Promise<BackendEndpointInfo | null>;
  /**
   * Assina a visibilidade da janela principal no shell nativo.
   *
   * Só o Tauri emite esse evento (o WebView2 não atualiza
   * `document.visibilityState` ao esconder a janela). Electron e web não
   * assinam nada: `visibilitychange` do documento continua sendo a fonte.
   * Devolve a função de cancelamento.
   */
  onMainWindowVisibilityChange(listener: (hidden: boolean) => void): () => void;
}

export function normalizeDesktopPlatform(value: unknown): DesktopPlatform {
  return value === 'win32' || value === 'darwin' || value === 'linux' ? value : 'other';
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  // Erros tipados do Rust chegam como { code, message }.
  const record = toRecord(error);
  if (record) {
    const message = record['message'];
    if (typeof message === 'string' && message) return message;
  }
  return 'Falha desconhecida na ponte desktop.';
}

export function toRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

export function readStringField(value: unknown, key: string): string | undefined {
  const record = toRecord(value);
  if (!record) return undefined;
  const field = record[key];
  return typeof field === 'string' ? field : undefined;
}

export function readBooleanField(value: unknown, key: string): boolean | undefined {
  const record = toRecord(value);
  if (!record) return undefined;
  const field = record[key];
  return typeof field === 'boolean' ? field : undefined;
}

export function invalidResponse(operation: string, detail: string): DesktopBridgeError {
  return new DesktopBridgeError(
    'invalid_response',
    operation,
    `Resposta inválida de ${operation}: ${detail}.`
  );
}

export function invokeFailed(operation: string, error: unknown): DesktopBridgeError {
  return new DesktopBridgeError(
    'invoke_failed',
    operation,
    `Falha em ${operation}: ${errorMessage(error)}`
  );
}

/**
 * Normaliza o retorno dos canais nativos (`{ ok, reason }`). `null`/`undefined`
 * contam como sucesso porque comandos Tauri podem retornar `()`.
 */
export function readDesktopResult(value: unknown, operation: string): DesktopActionResult {
  if (value === undefined || value === null) return { ok: true };
  const record = toRecord(value);
  if (!record) throw invalidResponse(operation, 'esperado objeto de resultado');
  const ok = typeof record.ok === 'boolean' ? record.ok : true;
  const reason = typeof record.reason === 'string' ? record.reason : undefined;
  return reason === undefined ? { ok } : { ok, reason };
}

export function readClipboardResult(value: unknown, operation: string): ClipboardTextResult {
  const text = readStringField(value, 'text');
  if (text === undefined) throw invalidResponse(operation, 'campo "text" ausente');
  return { text };
}
