"""Sidecar opcional FastAPI para Calmon Studio.

Fornece:
- GET /health: status dos motores opcionais (ONNX all-MiniLM-L6-v2, Kokoro-82M / Piper)
- POST /embeddings: vetores 384d via sentence-transformers/ONNX (ou fallback determinístico em memória)
- POST /tts: síntese local em memória via kokoro_onnx ou piper CLI quando instalados
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import importlib.util
import io
import math
import os
import subprocess
import wave
from pathlib import Path
from typing import List, Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

app = FastAPI(title="Calmon Studio Python Sidecar", version="1.0.0")

_MAX_BODY_BYTES = int(
    os.environ.get("PYTHON_WORKER_MAX_BODY_BYTES", str(16 * 1024 * 1024))
)


@app.middleware("http")
async def limit_request_body(request, call_next):
    """Mesmo limite do worker completo, para o fallback não virar porta aberta."""
    raw_length = request.headers.get("content-length")
    if raw_length:
        try:
            length = int(raw_length)
        except ValueError:
            return JSONResponse(
                status_code=400, content={"detail": "Content-Length inválido."}
            )
        if length > _MAX_BODY_BYTES:
            return JSONResponse(
                status_code=413,
                content={"detail": f"Payload acima do limite de {_MAX_BODY_BYTES} bytes."},
            )
    return await call_next(request)


def _expected_token() -> str:
    """Token compartilhado com o Node (env ou arquivo criado pelo supervisor)."""
    from_env = os.getenv("INTERNAL_WORKER_TOKEN", "").strip()
    if from_env:
        return from_env
    token_file = (
        Path(__file__).resolve().parents[2]
        / ".calmon-brain"
        / "python-worker"
        / ".worker-token"
    )
    try:
        return token_file.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def verify_internal_token(x_worker_token: str | None = Header(default=None)) -> None:
    expected = _expected_token()
    if not expected:
        raise HTTPException(status_code=503, detail="Token interno do sidecar não configurado.")
    if not x_worker_token or not hmac.compare_digest(x_worker_token, expected):
        raise HTTPException(status_code=401, detail="Token interno do sidecar inválido.")

_EMBEDDER = None
_KOKORO = None


def _module_available(name: str) -> bool:
    """Checa a dependência sem importá-la (nem carregar pesos)."""
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def _embedder_available() -> bool:
    return _module_available("sentence_transformers")


def _kokoro_available() -> bool:
    model_path = os.environ.get("KOKORO_ONNX_MODEL", "")
    voices_path = os.environ.get("KOKORO_VOICES_BIN", "")
    return bool(
        model_path
        and voices_path
        and os.path.exists(model_path)
        and os.path.exists(voices_path)
        and _module_available("kokoro_onnx")
    )


def _try_load_embedder():
    global _EMBEDDER
    if _EMBEDDER is not None:
        return _EMBEDDER
    try:
        from sentence_transformers import SentenceTransformer  # type: ignore

        _EMBEDDER = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2")
        return _EMBEDDER
    except Exception:
        return None


def _wrap_pcm16_in_wav(pcm: bytes, sample_rate: Optional[int] = None, channels: int = 1) -> bytes:
    """Empacota PCM 16-bit mono em WAV para o navegador conseguir reproduzir."""
    rate = sample_rate or int(os.environ.get("PIPER_SAMPLE_RATE", "22050"))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(channels)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(pcm)
    return buf.getvalue()


def _deterministic_384_embedding(text: str) -> List[float]:
    """Fallback local determinístico de 384 dimensões caso sentence-transformers não esteja instalado."""
    dim = 384
    vec = [0.0] * dim
    tokens = [t for t in text.lower().split() if t] or ["vazio"]
    for token in tokens:
        digest = hashlib.sha256(token.encode("utf-8")).digest()
        for i in range(0, len(digest), 2):
            idx = ((digest[i] << 8) | digest[i + 1]) % dim
            sign = 1.0 if (digest[i] & 1) == 0 else -1.0
            vec[idx] += sign
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 6) for v in vec]


def _try_load_kokoro():
    global _KOKORO
    if _KOKORO is not None:
        return _KOKORO
    model_path = os.environ.get("KOKORO_ONNX_MODEL", "")
    voices_path = os.environ.get("KOKORO_VOICES_BIN", "")
    if not (model_path and voices_path and os.path.exists(model_path) and os.path.exists(voices_path)):
        return None
    try:
        from kokoro_onnx import Kokoro  # type: ignore

        _KOKORO = Kokoro(model_path, voices_path)
        return _KOKORO
    except Exception:
        return None


class EmbeddingRequest(BaseModel):
    texts: List[str] = Field(..., min_length=1, max_length=64)


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1200)
    voice: str = "pf_dora"
    speed: float = 1.0
    engine: Optional[str] = "kokoro_local"


@app.get("/health")
def health():
    # Sonda barata: reporta disponibilidade por deps/arquivos, sem carregar modelos.
    embedder_ready = _embedder_available()
    kokoro_ready = _kokoro_available()
    piper_bin = os.environ.get("PIPER_BIN_PATH", "")
    piper_ready = bool(piper_bin and os.path.exists(piper_bin))
    return {
        "ok": True,
        "kind": "light",
        "service": "calmon-python-sidecar",
        "max_body_bytes": _MAX_BODY_BYTES,
        "embeddings": "all-MiniLM-L6-v2" if embedder_ready else "deterministic-384-fallback",
        "tts": {
            "kokoro_onnx": kokoro_ready,
            "piper": piper_ready,
        },
    }


@app.post("/embeddings", dependencies=[Depends(verify_internal_token)])
def create_embeddings(payload: EmbeddingRequest):
    embedder = _try_load_embedder()
    if embedder is not None:
        vectors = embedder.encode(payload.texts, normalize_embeddings=True).tolist()
        return {"model": "all-MiniLM-L6-v2", "dimensions": len(vectors[0]), "vectors": vectors}

    vectors = [_deterministic_384_embedding(item) for item in payload.texts]
    return {"model": "deterministic-384-fallback", "dimensions": 384, "vectors": vectors}


@app.post("/tts", dependencies=[Depends(verify_internal_token)])
def synthesize_tts(payload: TtsRequest):
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Texto vazio para síntese.")

    kokoro = _try_load_kokoro()
    if kokoro is not None and payload.engine != "piper_local":
        import io
        import soundfile as sf  # type: ignore

        samples, sample_rate = kokoro.create(text, voice=payload.voice or "pf_dora", speed=payload.speed, lang="pt-br")
        buf = io.BytesIO()
        sf.write(buf, samples, sample_rate, format="WAV")
        return {
            "audioBase64": base64.b64encode(buf.getvalue()).decode("ascii"),
            "mimeType": "audio/wav",
            "provider": "python-sidecar-kokoro-onnx",
        }

    piper_bin = os.environ.get("PIPER_BIN_PATH", "")
    piper_model = os.environ.get("PIPER_MODEL_PATH", "")
    if piper_bin and piper_model and os.path.exists(piper_bin) and os.path.exists(piper_model):
        proc = subprocess.run(
            [piper_bin, "--model", piper_model, "--output-raw"],
            input=text.encode("utf-8"),
            capture_output=True,
            timeout=15,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout:
            return {
                "audioBase64": base64.b64encode(
                    _wrap_pcm16_in_wav(proc.stdout)
                ).decode("ascii"),
                "mimeType": "audio/wav",
                "provider": "python-sidecar-piper",
            }

    raise HTTPException(
        status_code=503,
        detail="Nenhum modelo ONNX/Piper carregado no sidecar Python; utilize o fallback Web Speech/Edge Neural.",
    )
