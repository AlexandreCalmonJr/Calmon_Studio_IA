/**
 * AUTO-GENERATED por scripts/contract-gen.mjs — não edite à mão.
 * Fonte: services/python-worker/openapi.json (FastAPI).
 */

export const PYTHON_WORKER_CONTRACT_VERSION = "2.1.0";

export interface PythonWorkerSchemas {
  AnimationFrame: {
    items?: string[];
    subtitle?: string;
    title?: string;
  };
  AnimationRenderRequest: {
    accent?: string;
    background?: string;
    fps?: number;
    frames: PythonWorkerSchemas['AnimationFrame'][];
    height?: number;
    text_color?: string;
    width?: number;
  };
  ArtifactFileResponse: {
    data_base64: string;
    filename: string;
    mime_type: string;
    size_bytes: number;
  };
  ChartRenderRequest: {
    accent?: string;
    background?: string;
    height?: number;
    kind?: "bar" | "line";
    labels?: string[];
    text_color?: string;
    title?: string;
    values?: number[];
    width?: number;
  };
  DashboardRequest: {
    columns?: string[] | null;
    kpis?: Record<string, unknown>[];
    rows?: unknown[][] | null;
    title: string;
  };
  DocumentArtifactRequest: {
    sections?: PythonWorkerSchemas['DocumentSection'][];
    title: string;
  };
  DocumentSection: {
    body?: string;
    bullets?: string[];
    title?: string;
  };
  EmbeddingRequest: {
    texts: string[];
  };
  EmbeddingsResponse: {
    dimensions: number;
    model: string;
    vectors: number[][];
  };
  ExtractFactsRequest: {
    transcript: string;
  };
  HTTPValidationError: {
    detail?: PythonWorkerSchemas['ValidationError'][];
  };
  ImageRenderRequest: {
    accent?: string;
    background?: string;
    height?: number;
    items?: string[];
    subtitle?: string;
    text_color?: string;
    title?: string;
    width?: number;
  };
  IngestRequest: {
    content: string;
    metadata?: Record<string, unknown>;
    source_ref: string;
    workspace_slug?: string;
  };
  JobCreateRequest: {
    payload?: Record<string, unknown>;
    type: string;
  };
  JobCreateResponse: {
    job_id: string;
    status: string;
    type: string;
  };
  JobQueueStats: {
    completed: number;
    failed: number;
    max_records: number;
    max_workers: number;
    queued: number;
    running: number;
    tracked_jobs: number;
  };
  JobStatusResponse: {
    created_at: number;
    error?: string | null;
    job_id: string;
    progress: number;
    result?: Record<string, unknown> | null;
    status: string;
    type: string;
    updated_at: number;
  };
  NotebookArtifactRequest: {
    cells?: PythonWorkerSchemas['NotebookCell'][];
    title: string;
  };
  NotebookCell: {
    source?: string;
    type?: "markdown" | "code";
  };
  OpenClawSyncRequest: {
    workspace_slug?: string;
  };
  PdfArtifactRequest: {
    sections?: PythonWorkerSchemas['PdfSection'][];
    title: string;
  };
  PdfSection: {
    bullets?: string[];
    title: string;
  };
  QueryRequest: {
    query: string;
    top_k?: number;
    workspace_slug?: string;
  };
  SlideInput: {
    bullets?: string[];
    notes?: string;
    title: string;
  };
  SlidesArtifactRequest: {
    slides?: PythonWorkerSchemas['SlideInput'][];
    subtitle?: string;
    title: string;
  };
  SpreadsheetArtifactRequest: {
    columns: string[];
    format?: "xlsx" | "csv";
    rows?: unknown[][];
    sheet_name?: string;
    title: string;
  };
  SymbolIndexRequest: {
    max_files?: number;
    project_path: string;
  };
  TtsRequest: {
    engine?: string;
    speed?: number;
    text: string;
    voice?: string;
  };
  TtsResponse: {
    audioBase64: string;
    mimeType: string;
    provider: string;
  };
  ValidationError: {
    loc: (string | number)[];
    msg: string;
    type: string;
  };
  VoiceTranscribeRequest: {
    audio_base64?: string;
    language?: string;
  };
  VoiceTranscribeResponse: {
    available: boolean;
    confidence?: number | null;
    duration_seconds?: number | null;
    error?: string | null;
    language?: string | null;
    ok: boolean;
    text?: string | null;
  };
}

export interface PythonWorkerRoutes {
  "/artifacts/capabilities": {
    method: "GET";
    request: undefined;
    response: Record<string, boolean>;
  };
  "/artifacts/dashboard": {
    method: "POST";
    request: PythonWorkerSchemas['DashboardRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/artifacts/document": {
    method: "POST";
    request: PythonWorkerSchemas['DocumentArtifactRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/artifacts/notebook": {
    method: "POST";
    request: PythonWorkerSchemas['NotebookArtifactRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/artifacts/pdf": {
    method: "POST";
    request: PythonWorkerSchemas['PdfArtifactRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/artifacts/slides": {
    method: "POST";
    request: PythonWorkerSchemas['SlidesArtifactRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/artifacts/spreadsheet": {
    method: "POST";
    request: PythonWorkerSchemas['SpreadsheetArtifactRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/code/symbols": {
    method: "POST";
    request: PythonWorkerSchemas['SymbolIndexRequest'];
    response: Record<string, unknown>;
  };
  "/embeddings": {
    method: "POST";
    request: PythonWorkerSchemas['EmbeddingRequest'];
    response: PythonWorkerSchemas['EmbeddingsResponse'];
  };
  "/hardware/scan": {
    method: "GET";
    request: undefined;
    response: Record<string, unknown>;
  };
  "/health": {
    method: "GET";
    request: undefined;
    response: Record<string, unknown>;
  };
  "/jobs": {
    method: "POST";
    request: PythonWorkerSchemas['JobCreateRequest'];
    response: unknown;
  };
  "/jobs/stats": {
    method: "GET";
    request: undefined;
    response: PythonWorkerSchemas['JobQueueStats'];
  };
  "/jobs/{job_id}": {
    method: "GET";
    request: undefined;
    response: PythonWorkerSchemas['JobStatusResponse'];
  };
  "/openclaw/sync": {
    method: "POST";
    request: PythonWorkerSchemas['OpenClawSyncRequest'];
    response: Record<string, unknown>;
  };
  "/rag/extract-facts": {
    method: "POST";
    request: PythonWorkerSchemas['ExtractFactsRequest'];
    response: Record<string, unknown>;
  };
  "/rag/ingest": {
    method: "POST";
    request: PythonWorkerSchemas['IngestRequest'];
    response: Record<string, unknown>;
  };
  "/rag/query": {
    method: "POST";
    request: PythonWorkerSchemas['QueryRequest'];
    response: Record<string, unknown>;
  };
  "/render/animation": {
    method: "POST";
    request: PythonWorkerSchemas['AnimationRenderRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/render/chart": {
    method: "POST";
    request: PythonWorkerSchemas['ChartRenderRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/render/image": {
    method: "POST";
    request: PythonWorkerSchemas['ImageRenderRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/render/video": {
    method: "POST";
    request: PythonWorkerSchemas['AnimationRenderRequest'];
    response: PythonWorkerSchemas['ArtifactFileResponse'];
  };
  "/tts": {
    method: "POST";
    request: PythonWorkerSchemas['TtsRequest'];
    response: PythonWorkerSchemas['TtsResponse'];
  };
  "/voice/transcribe": {
    method: "POST";
    request: PythonWorkerSchemas['VoiceTranscribeRequest'];
    response: PythonWorkerSchemas['VoiceTranscribeResponse'];
  };
}

export type PythonWorkerRoute = keyof PythonWorkerRoutes;
export type PythonWorkerRequest<R extends PythonWorkerRoute> = PythonWorkerRoutes[R]['request'];
export type PythonWorkerResponse<R extends PythonWorkerRoute> = PythonWorkerRoutes[R]['response'];
export type PythonWorkerMethod<R extends PythonWorkerRoute> = PythonWorkerRoutes[R]['method'];
