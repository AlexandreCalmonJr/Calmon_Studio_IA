/**
 * AUTO-GENERATED por scripts/contract-gen.mjs — não edite à mão.
 * Fonte: services/python-worker/openapi.json (FastAPI).
 */

export const PYTHON_WORKER_CONTRACT_VERSION = "2.1.0";

export interface PythonWorkerSchemas {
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
  OpenClawSyncRequest: {
    workspace_slug?: string;
  };
  QueryRequest: {
    query: string;
    top_k?: number;
    workspace_slug?: string;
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
