"""Serviço FastAPI do Worker Python 3.11 (RAG LangGraph + ChromaDB + OpenClaw)."""

from __future__ import annotations

from contextlib import asynccontextmanager
import hmac
import sys
import threading
import time
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from . import __version__
from .config import settings
from .hardware_scanner import scan_hardware
from .jobs import JobQueueManager
from .rag_graph import OpenClawRagGraph, extract_hermes_facts
from .symbol_indexer import index_workspace_symbols
from .vector_store import OpenClawVectorStore
from .voice_transcribe import LocalSTTAdapter
from . import voice_sidecar

# Garante que os diretórios existem antes de abrir SQLite/ChromaDB.
settings.ensure_dirs()

store = OpenClawVectorStore()
rag_graph = OpenClawRagGraph(store)
stt_adapter = LocalSTTAdapter()
job_queue = JobQueueManager(max_workers=2, max_records=200)
STARTED_AT = time.time()

# PY-09: Semáforos de concorrência para proteger CPU/RAM em TTS e STT
_TTS_SEMAPHORE = threading.BoundedSemaphore(2)
_STT_SEMAPHORE = threading.BoundedSemaphore(2)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """PY-10: sem warmup por padrão; modelos só carregam com PYTHON_WORKER_WARMUP=1."""
    settings.ensure_dirs()
    voice_sidecar.warmup()
    try:
        yield
    finally:
        job_queue.shutdown()


app = FastAPI(
    title="calmon Python 3.11 RAG & Compute Worker",
    version=__version__,
    description="Serviço FastAPI + LangChain/LangGraph + ChromaDB + Hardware/Voice/AST Worker.",
    lifespan=lifespan,
)


@app.middleware("http")
async def limit_request_body(request, call_next):
    """Rejeita payloads acima do limite antes de carregar tudo em memória."""
    raw_length = request.headers.get("content-length")
    if raw_length:
        try:
            length = int(raw_length)
        except ValueError:
            return JSONResponse(
                status_code=400, content={"detail": "Content-Length inválido."}
            )
        if length > settings.max_request_bytes:
            return JSONResponse(
                status_code=413,
                content={
                    "detail": (
                        f"Payload acima do limite de {settings.max_request_bytes} bytes."
                    )
                },
            )
    return await call_next(request)


def verify_internal_token(x_worker_token: str | None = Header(default=None)) -> None:
    expected = settings.internal_worker_token
    if not expected:
        # Nunca aceitar requisições sem token configurado (falha fechada).
        raise HTTPException(
            status_code=503, detail="Token interno do worker não configurado."
        )
    if not x_worker_token or not hmac.compare_digest(x_worker_token, expected):
        raise HTTPException(status_code=401, detail="Token interno do worker inválido.")


class IngestRequest(BaseModel):
    workspace_slug: str = Field(default="default", min_length=1, max_length=64)
    source_ref: str = Field(min_length=1, max_length=255)
    content: str = Field(min_length=1, max_length=200_000)
    metadata: dict[str, Any] = Field(default_factory=dict)


class QueryRequest(BaseModel):
    workspace_slug: str = Field(default="default", min_length=1, max_length=64)
    query: str = Field(min_length=1, max_length=2_000)
    top_k: int = Field(default=6, ge=1, le=20)


class ExtractFactsRequest(BaseModel):
    transcript: str = Field(min_length=10, max_length=50_000)


class OpenClawSyncRequest(BaseModel):
    workspace_slug: str = Field(default="default", min_length=1, max_length=64)


@app.get("/health")
def health() -> dict[str, Any]:
    # Diagnóstico sem segredos: caminhos, capacidades e limites configurados.
    # Os campos abaixo são consumidos por testes, painel e runbook; não remover
    # sem atualizar os consumidores.
    return {
        "status": "online",
        "kind": "full",
        "service": settings.service_name,
        "version": __version__,
        "python_version": sys.version.split()[0],
        "data_dir": str(settings.data_dir),
        "max_body_bytes": settings.max_request_bytes,
        "storage": store.diagnostics(),
        "sidecar": voice_sidecar.capabilities(),
        "uptime_seconds": int(time.time() - STARTED_AT),
    }


@app.post("/rag/ingest", dependencies=[Depends(verify_internal_token)])
def rag_ingest(payload: IngestRequest) -> dict[str, Any]:
    return store.ingest_document(
        workspace_slug=payload.workspace_slug,
        source_ref=payload.source_ref,
        content=payload.content,
        metadata=payload.metadata,
    )


@app.post("/rag/query", dependencies=[Depends(verify_internal_token)])
def rag_query(payload: QueryRequest) -> dict[str, Any]:
    t0 = time.perf_counter()
    result = rag_graph.run(
        workspace_slug=payload.workspace_slug,
        query=payload.query,
        top_k=payload.top_k,
    )
    return {
        "workspace_slug": payload.workspace_slug,
        "query": payload.query,
        "engine": rag_graph.engine_name,
        "hits": result.get("retrieved_chunks", []),
        "context_markdown": result.get("context_markdown", ""),
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 2),
    }


@app.post("/rag/extract-facts", dependencies=[Depends(verify_internal_token)])
def rag_extract_facts(payload: ExtractFactsRequest) -> dict[str, Any]:
    facts = extract_hermes_facts(payload.transcript)
    return {"facts": facts, "count": len(facts)}


@app.post("/openclaw/sync", dependencies=[Depends(verify_internal_token)])
def openclaw_sync(payload: OpenClawSyncRequest) -> dict[str, Any]:
    return store.sync_openclaw_markdown_dir(payload.workspace_slug, settings.openclaw_memory_dir)


class VoiceTranscribeRequest(BaseModel):
    # ~10 MB de áudio decodificado: evita que um upload gigante trave o worker.
    audio_base64: str = Field(default="", max_length=14_000_000)
    language: str = Field(default="pt", min_length=2, max_length=12)


class SymbolIndexRequest(BaseModel):
    project_path: str = Field(min_length=1, max_length=512)
    max_files: int = Field(default=300, ge=10, le=2000)


class EmbeddingRequest(BaseModel):
    texts: list[str] = Field(..., min_length=1, max_length=64)

    @field_validator("texts")
    @classmethod
    def _limit_each_text(cls, value: list[str]) -> list[str]:
        if any(len(item) > 8_000 for item in value):
            raise ValueError("Cada texto deve ter no máximo 8000 caracteres.")
        return value


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1200)
    voice: str = Field(default="pf_dora", max_length=64)
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    engine: str = Field(default="kokoro_local", max_length=32)


class EmbeddingsResponse(BaseModel):
    model: str
    dimensions: int
    vectors: list[list[float]]


class TtsResponse(BaseModel):
    audioBase64: str
    mimeType: str
    provider: str


class VoiceTranscribeResponse(BaseModel):
    ok: bool
    available: bool
    text: str | None = None
    language: str | None = None
    confidence: float | None = None
    duration_seconds: float | None = None
    error: str | None = None


@app.post(
    "/embeddings",
    dependencies=[Depends(verify_internal_token)],
    response_model=EmbeddingsResponse,
)
def create_embeddings(payload: EmbeddingRequest) -> EmbeddingsResponse:
    """Vetores locais (ONNX all-MiniLM-L6-v2) com fallback determinístico."""
    return EmbeddingsResponse(**voice_sidecar.embed_texts(payload.texts))


@app.post(
    "/tts",
    dependencies=[Depends(verify_internal_token)],
    response_model=TtsResponse,
)
def synthesize_tts(payload: TtsRequest) -> TtsResponse:
    """Síntese local opcional via Kokoro-82M ONNX ou Piper CLI."""
    if not _TTS_SEMAPHORE.acquire(blocking=False):
        raise HTTPException(
            status_code=503,
            detail="Worker de TTS ocupado no momento; tente novamente ou use fallback.",
        )
    try:
        result = voice_sidecar.synthesize(
            payload.text,
            voice=payload.voice,
            speed=payload.speed,
            engine=payload.engine,
        )
        if result is None:
            raise HTTPException(
                status_code=503,
                detail="Nenhum motor TTS local instalado; use Edge Neural/Web Speech como fallback.",
            )
        return TtsResponse(**result)
    finally:
        _TTS_SEMAPHORE.release()


@app.get("/hardware/scan", dependencies=[Depends(verify_internal_token)])
def hardware_scan() -> dict[str, Any]:
    return scan_hardware()


@app.post(
    "/voice/transcribe",
    dependencies=[Depends(verify_internal_token)],
    response_model=VoiceTranscribeResponse,
)
def voice_transcribe(payload: VoiceTranscribeRequest) -> VoiceTranscribeResponse:
    if not _STT_SEMAPHORE.acquire(blocking=False):
        raise HTTPException(
            status_code=503,
            detail="Worker de STT ocupado no momento; tente novamente em instantes.",
        )
    try:
        return VoiceTranscribeResponse(
            **stt_adapter.transcribe_base64(payload.audio_base64, language=payload.language)
        )
    finally:
        _STT_SEMAPHORE.release()


@app.post("/code/symbols", dependencies=[Depends(verify_internal_token)])
def code_symbols(payload: SymbolIndexRequest) -> dict[str, Any]:
    return index_workspace_symbols(payload.project_path, max_files=payload.max_files)


class JobCreateRequest(BaseModel):
    type: str = Field(..., pattern="^(voice_transcribe|rag_ingest|code_symbols)$")
    payload: dict[str, Any] = Field(default_factory=dict)


class JobCreateResponse(BaseModel):
    job_id: str
    type: str
    status: str


class JobStatusResponse(BaseModel):
    job_id: str
    type: str
    status: str
    progress: int
    result: dict[str, Any] | None = None
    error: str | None = None
    created_at: float
    updated_at: float


class JobQueueStats(BaseModel):
    max_workers: int
    max_records: int
    tracked_jobs: int
    queued: int
    running: int
    completed: int
    failed: int


@app.get(
    "/jobs/stats",
    dependencies=[Depends(verify_internal_token)],
    response_model=JobQueueStats,
    operation_id="getWorkerJobQueueStats",
)
def get_worker_job_queue_stats() -> JobQueueStats:
    """Profundidade e estado da fila em memória para o painel de diagnóstico."""
    return JobQueueStats(**job_queue.stats())


@app.post(
    "/jobs",
    dependencies=[Depends(verify_internal_token)],
    response_model=JobCreateResponse,
    status_code=202,
    operation_id="createWorkerJob",
)
def create_worker_job(payload: JobCreateRequest) -> JobCreateResponse:
    """Enfileira tarefas longas (transcrição, ingestão RAG, AST) sem bloquear a request."""
    if payload.type == "voice_transcribe":
        req = VoiceTranscribeRequest(**payload.payload)
        submitted = job_queue.submit(
            payload.type,
            lambda: stt_adapter.transcribe_base64(req.audio_base64, language=req.language),
        )
        return JobCreateResponse(**submitted)

    if payload.type == "rag_ingest":
        source_ref = str(payload.payload.get("source_ref") or "").strip()
        content = str(payload.payload.get("content") or "")
        workspace_slug = str(payload.payload.get("workspace_slug") or "default").strip() or "default"
        metadata = payload.payload.get("metadata") if isinstance(payload.payload.get("metadata"), dict) else {}
        if not source_ref or not content:
            raise HTTPException(status_code=422, detail="rag_ingest exige source_ref e content.")
        submitted = job_queue.submit(
            payload.type,
            lambda: store.ingest_document(
                workspace_slug=workspace_slug,
                source_ref=source_ref,
                content=content,
                metadata=metadata,
            ),
        )
        return JobCreateResponse(**submitted)

    req_sym = SymbolIndexRequest(**payload.payload)
    submitted = job_queue.submit(
        payload.type,
        lambda: index_workspace_symbols(req_sym.project_path, max_files=req_sym.max_files),
    )
    return JobCreateResponse(**submitted)


@app.get(
    "/jobs/{job_id}",
    dependencies=[Depends(verify_internal_token)],
    response_model=JobStatusResponse,
    operation_id="getWorkerJobStatus",
)
def get_worker_job_status(job_id: str) -> JobStatusResponse:
    record = job_queue.get(job_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Job não encontrado.")
    return JobStatusResponse(**record)
