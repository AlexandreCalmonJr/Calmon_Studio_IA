"""Serviço FastAPI do Worker Python 3.11 (RAG LangGraph + ChromaDB + OpenClaw)."""

from __future__ import annotations

from contextlib import asynccontextmanager
import asyncio
import hmac
import sys
import threading
import time
from typing import Any, Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from . import __version__
from . import artifact_generator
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
    # Migra o SQLite RAG no startup; Chroma permanece lazy e usa o migrador
    # interno da própria biblioteca quando a coleção for aberta.
    await asyncio.to_thread(store.initialize_sql_storage)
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


class DeleteRequest(BaseModel):
    workspace_slug: str = Field(default="default", min_length=1, max_length=64)
    source_ref: str = Field(min_length=1, max_length=255)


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
        "stt": stt_adapter.capabilities(),
        "artifacts": artifact_generator.capabilities(),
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


@app.post("/rag/delete", dependencies=[Depends(verify_internal_token)])
def rag_delete(payload: DeleteRequest) -> dict[str, Any]:
    return store.delete_document(
        workspace_slug=payload.workspace_slug,
        source_ref=payload.source_ref,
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


# --- Artefatos determinísticos (sem modelo de IA) ---


class ArtifactFileResponse(BaseModel):
    filename: str
    mime_type: str
    size_bytes: int
    data_base64: str


class SpreadsheetArtifactRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    columns: list[str] = Field(min_length=1, max_length=40)
    rows: list[list[Any]] = Field(default_factory=list, max_length=5000)
    format: Literal["xlsx", "csv"] = "xlsx"
    sheet_name: str = Field(default="Planilha", max_length=60)


class SlideInput(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    bullets: list[str] = Field(default_factory=list, max_length=12)
    notes: str = Field(default="", max_length=2000)


class SlidesArtifactRequest(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    subtitle: str = Field(default="", max_length=240)
    slides: list[SlideInput] = Field(default_factory=list, max_length=60)


class PdfSection(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    bullets: list[str] = Field(default_factory=list, max_length=40)


class PdfArtifactRequest(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    sections: list[PdfSection] = Field(default_factory=list, max_length=60)


class ImageRenderRequest(BaseModel):
    title: str = Field(default="Calmon Studio", max_length=120)
    subtitle: str = Field(default="", max_length=240)
    items: list[str] = Field(default_factory=list, max_length=20)
    width: int = Field(default=1024, ge=64, le=2048)
    height: int = Field(default=576, ge=64, le=2048)
    background: str = Field(default="#F7F5F0", max_length=20)
    accent: str = Field(default="#D98A6C", max_length=20)
    text_color: str = Field(default="#1E1D1B", max_length=20)


class AnimationFrame(BaseModel):
    title: str = Field(default="", max_length=120)
    subtitle: str = Field(default="", max_length=240)
    items: list[str] = Field(default_factory=list, max_length=20)


class AnimationRenderRequest(BaseModel):
    frames: list[AnimationFrame] = Field(min_length=1, max_length=20)
    fps: int = Field(default=2, ge=1, le=30)
    width: int = Field(default=640, ge=64, le=2048)
    height: int = Field(default=360, ge=64, le=2048)
    background: str = Field(default="#F7F5F0", max_length=20)
    accent: str = Field(default="#D98A6C", max_length=20)
    text_color: str = Field(default="#1E1D1B", max_length=20)


class NotebookCell(BaseModel):
    type: Literal["markdown", "code"] = "markdown"
    source: str = Field(default="", max_length=50_000)


class NotebookArtifactRequest(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    cells: list[NotebookCell] = Field(default_factory=list, max_length=200)


class ChartRenderRequest(BaseModel):
    title: str = Field(default="Gráfico", max_length=120)
    labels: list[str] = Field(default_factory=list, max_length=60)
    values: list[float] = Field(default_factory=list, max_length=60)
    kind: Literal["bar", "line"] = "bar"
    width: int = Field(default=960, ge=200, le=2048)
    height: int = Field(default=540, ge=160, le=2048)
    accent: str = Field(default="#D98A6C", max_length=20)
    background: str = Field(default="#F7F5F0", max_length=20)
    text_color: str = Field(default="#1E1D1B", max_length=20)


class DashboardRequest(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    kpis: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    columns: list[str] | None = Field(default=None, max_length=40)
    rows: list[list[Any]] | None = Field(default=None, max_length=5000)


class DocumentSection(BaseModel):
    title: str = Field(default="", max_length=160)
    body: str = Field(default="", max_length=20_000)
    bullets: list[str] = Field(default_factory=list, max_length=40)


class DocumentArtifactRequest(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    sections: list[DocumentSection] = Field(default_factory=list, max_length=60)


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


def _require_artifact_library(kind: str) -> None:
    if not artifact_generator.capabilities().get(kind, False):
        raise HTTPException(
            status_code=503,
            detail=f"Biblioteca local de geração de {kind} não instalada no worker Python.",
        )


@app.get("/artifacts/capabilities", dependencies=[Depends(verify_internal_token)])
def artifact_capabilities() -> dict[str, bool]:
    """Quais geradores determinísticos estão disponíveis no worker."""
    return artifact_generator.capabilities()


@app.post("/artifacts/spreadsheet", dependencies=[Depends(verify_internal_token)])
def artifacts_spreadsheet(payload: SpreadsheetArtifactRequest) -> ArtifactFileResponse:
    """Gera planilha XLSX (openpyxl) ou CSV real, sem modelo de IA."""
    _require_artifact_library("spreadsheet")
    result = artifact_generator.generate_spreadsheet(
        title=payload.title,
        columns=payload.columns,
        rows=payload.rows,
        fmt=payload.format,
        sheet_name=payload.sheet_name,
    )
    return ArtifactFileResponse(**result)


@app.post("/artifacts/slides", dependencies=[Depends(verify_internal_token)])
def artifacts_slides(payload: SlidesArtifactRequest) -> ArtifactFileResponse:
    """Gera apresentação PPTX real (python-pptx), sem modelo de IA."""
    _require_artifact_library("slides")
    result = artifact_generator.generate_slides(
        title=payload.title,
        subtitle=payload.subtitle,
        slides=[slide.model_dump() for slide in payload.slides],
    )
    return ArtifactFileResponse(**result)


@app.post("/artifacts/pdf", dependencies=[Depends(verify_internal_token)])
def artifacts_pdf(payload: PdfArtifactRequest) -> ArtifactFileResponse:
    """Gera relatório PDF real (reportlab), sem modelo de IA."""
    _require_artifact_library("pdf")
    result = artifact_generator.generate_pdf(
        title=payload.title,
        sections=[section.model_dump() for section in payload.sections],
    )
    return ArtifactFileResponse(**result)


@app.post("/render/image", dependencies=[Depends(verify_internal_token)])
def render_image(payload: ImageRenderRequest) -> ArtifactFileResponse:
    """Renderiza uma imagem PNG determinística (Pillow), sem modelo de IA."""
    _require_artifact_library("image")
    result = artifact_generator.render_image(
        title=payload.title,
        subtitle=payload.subtitle,
        items=payload.items,
        width=payload.width,
        height=payload.height,
        background=payload.background,
        accent=payload.accent,
        text_color=payload.text_color,
    )
    return ArtifactFileResponse(**result)


@app.post("/render/animation", dependencies=[Depends(verify_internal_token)])
def render_animation(payload: AnimationRenderRequest) -> ArtifactFileResponse:
    """Renderiza uma animação GIF determinística (Pillow), sem modelo de IA."""
    _require_artifact_library("animation")
    result = artifact_generator.render_animation(
        frames=[frame.model_dump() for frame in payload.frames],
        fps=payload.fps,
        width=payload.width,
        height=payload.height,
        background=payload.background,
        accent=payload.accent,
        text_color=payload.text_color,
    )
    return ArtifactFileResponse(**result)


@app.post("/artifacts/notebook", dependencies=[Depends(verify_internal_token)])
def artifacts_notebook(payload: NotebookArtifactRequest) -> ArtifactFileResponse:
    """Gera um notebook Jupyter (.ipynb) real, sem modelo de IA."""
    result = artifact_generator.generate_notebook(
        title=payload.title,
        cells=[cell.model_dump() for cell in payload.cells],
    )
    return ArtifactFileResponse(**result)


@app.post("/render/video", dependencies=[Depends(verify_internal_token)])
def render_video(payload: AnimationRenderRequest) -> ArtifactFileResponse:
    """Renderiza um vídeo MP4 determinístico (Pillow + ffmpeg), sem modelo de IA."""
    _require_artifact_library("animation")
    try:
        result = artifact_generator.render_video(
            frames=[frame.model_dump() for frame in payload.frames],
            fps=payload.fps,
            width=payload.width,
            height=payload.height,
            background=payload.background,
            accent=payload.accent,
            text_color=payload.text_color,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return ArtifactFileResponse(**result)


@app.post("/render/chart", dependencies=[Depends(verify_internal_token)])
def render_chart(payload: ChartRenderRequest) -> ArtifactFileResponse:
    """Renderiza um gráfico PNG (barras/linha) com Pillow, sem modelo de IA."""
    _require_artifact_library("image")
    result = artifact_generator.render_chart(
        title=payload.title,
        labels=payload.labels,
        values=payload.values,
        kind=payload.kind,
        width=payload.width,
        height=payload.height,
        accent=payload.accent,
        background=payload.background,
        text_color=payload.text_color,
    )
    return ArtifactFileResponse(**result)


@app.post("/artifacts/dashboard", dependencies=[Depends(verify_internal_token)])
def artifacts_dashboard(payload: DashboardRequest) -> ArtifactFileResponse:
    """Gera um dashboard HTML autocontido, sem modelo de IA."""
    result = artifact_generator.generate_dashboard(
        title=payload.title,
        kpis=payload.kpis,
        rows=payload.rows,
        columns=payload.columns,
    )
    return ArtifactFileResponse(**result)


@app.post("/artifacts/document", dependencies=[Depends(verify_internal_token)])
def artifacts_document(payload: DocumentArtifactRequest) -> ArtifactFileResponse:
    """Gera um documento DOCX (ou Markdown), sem modelo de IA."""
    result = artifact_generator.generate_document(
        title=payload.title,
        sections=[section.model_dump() for section in payload.sections],
    )
    return ArtifactFileResponse(**result)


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
