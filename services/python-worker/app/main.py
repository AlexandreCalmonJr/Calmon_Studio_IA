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
STARTED_AT = time.time()

# PY-09: Semáforos de concorrência para proteger CPU/RAM em TTS e STT
_TTS_SEMAPHORE = threading.BoundedSemaphore(2)
_STT_SEMAPHORE = threading.BoundedSemaphore(2)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """PY-10: Warmup leve na inicialização e encerramento gracioso no shutdown."""
    settings.ensure_dirs()
    voice_sidecar.warmup()
    try:
        yield
    finally:
        pass


app = FastAPI(
    title="JARVIS Python 3.11 RAG & Compute Worker",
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
    return {
        "status": "online",
        "kind": "full",
        "service": settings.service_name,
        "version": __version__,
        "python_version": sys.version.split()[0],
        "graph_engine": rag_graph.engine_name,
        "uptime_seconds": int(time.time() - STARTED_AT),
        "data_dir": str(settings.data_dir),
        "max_body_bytes": settings.max_request_bytes,
        "storage": store.diagnostics(),
        "providers_configured": settings.configured_providers(),
        "sidecar": voice_sidecar.capabilities(),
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
