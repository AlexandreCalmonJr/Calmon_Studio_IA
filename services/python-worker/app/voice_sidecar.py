"""TTS local (Kokoro/Piper) e embeddings ONNX opcionais do Worker Python.

Todos os motores são opcionais: sem as dependências instaladas o módulo expõe
`capabilities()` com `False` e o Node continua usando o fallback (Edge Neural /
Web Speech / busca por trigramas). Nada aqui acessa rede externa.
"""

from __future__ import annotations

import base64
from functools import lru_cache
import hashlib
import io
import math
import os
import subprocess
import wave
from typing import Any, List

_EMBEDDER = None
_KOKORO = None


def try_load_embedder():
    """Carrega sentence-transformers/all-MiniLM-L6-v2 quando disponível."""
    global _EMBEDDER
    if _EMBEDDER is not None:
        return _EMBEDDER
    try:
        from sentence_transformers import SentenceTransformer  # type: ignore

        _EMBEDDER = SentenceTransformer(
            os.getenv("EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
        )
        return _EMBEDDER
    except Exception:
        return None


def deterministic_384_embedding(text: str) -> List[float]:
    """Fallback determinístico de 384 dimensões (sem dependências externas)."""
    dim = 384
    vec = [0.0] * dim
    tokens = [token for token in str(text).lower().split() if token] or ["vazio"]
    for token in tokens:
        digest = hashlib.sha256(token.encode("utf-8")).digest()
        for i in range(0, len(digest), 2):
            idx = ((digest[i] << 8) | digest[i + 1]) % dim
            sign = 1.0 if (digest[i] & 1) == 0 else -1.0
            vec[idx] += sign
    norm = math.sqrt(sum(value * value for value in vec)) or 1.0
    return [round(value / norm, 6) for value in vec]


@lru_cache(maxsize=512)
def _cached_deterministic_384(text: str) -> tuple[float, ...]:
    return tuple(deterministic_384_embedding(text))


def embed_texts(texts: List[str]) -> dict[str, Any]:
    texts = [str(item) for item in texts]
    embedder = try_load_embedder()
    if embedder is not None and texts:
        vectors = embedder.encode(texts, normalize_embeddings=True).tolist()
        return {
            "model": "all-MiniLM-L6-v2",
            "dimensions": len(vectors[0]) if vectors else 0,
            "vectors": vectors,
        }
    vectors = [list(_cached_deterministic_384(item)) for item in texts]
    return {"model": "deterministic-384-fallback", "dimensions": 384, "vectors": vectors}


def warmup() -> dict[str, Any]:
    """Pré-carrega motores opcionais no startup (non-fatal se ausentes)."""
    return capabilities()


def _wrap_pcm16_in_wav(pcm: bytes, sample_rate: int | None = None, channels: int = 1) -> bytes:
    """Empacota PCM 16-bit mono (Piper --output-raw) em WAV reproduzível."""
    rate = sample_rate or int(os.getenv("PIPER_SAMPLE_RATE", "22050"))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(channels)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(pcm)
    return buf.getvalue()


def try_load_kokoro():
    """Carrega kokoro-onnx apenas se os arquivos de modelo existirem."""
    global _KOKORO
    if _KOKORO is not None:
        return _KOKORO
    model_path = os.getenv("KOKORO_ONNX_MODEL", "") or os.path.join("models", "kokoro-v1.0.onnx")
    voices_path = os.getenv("KOKORO_VOICES_BIN", "") or os.path.join("models", "voices-v1.0.bin")
    if not (
        model_path
        and voices_path
        and os.path.exists(model_path)
        and os.path.exists(voices_path)
    ):
        return None
    try:
        from kokoro_onnx import Kokoro  # type: ignore

        _KOKORO = Kokoro(model_path, voices_path)
        return _KOKORO
    except Exception:
        return None


def _piper_ready() -> bool:
    piper_bin = os.getenv("PIPER_BIN_PATH", "")
    piper_model = os.getenv("PIPER_MODEL_PATH", "")
    return bool(
        piper_bin
        and piper_model
        and os.path.exists(piper_bin)
        and os.path.exists(piper_model)
    )


def capabilities() -> dict[str, Any]:
    return {
        "embeddings": "all-MiniLM-L6-v2" if try_load_embedder() is not None else "deterministic-384-fallback",
        "tts": {
            "kokoro_onnx": try_load_kokoro() is not None,
            "piper": _piper_ready(),
        },
    }


def synthesize(text: str, voice: str = "pf_dora", speed: float = 1.0, engine: str = "kokoro_local") -> dict[str, Any] | None:
    """Sintetiza fala local; retorna None quando nenhum motor está instalado."""
    clean = str(text or "").strip()
    if not clean:
        return None

    kokoro = try_load_kokoro()
    if kokoro is not None and engine != "piper_local":
        try:
            import soundfile as sf  # type: ignore

            samples, sample_rate = kokoro.create(
                clean[:1200],
                voice=voice or "pf_dora",
                speed=max(0.75, min(1.8, float(speed or 1.0))),
                lang="pt-br",
            )
            buf = io.BytesIO()
            sf.write(buf, samples, sample_rate, format="WAV")
            return {
                "audioBase64": base64.b64encode(buf.getvalue()).decode("ascii"),
                "mimeType": "audio/wav",
                "provider": "python-sidecar-kokoro-onnx",
            }
        except Exception:
            pass

    if _piper_ready():
        piper_bin = os.environ["PIPER_BIN_PATH"]
        piper_model = os.environ["PIPER_MODEL_PATH"]
        try:
            proc = subprocess.run(
                [piper_bin, "--model", piper_model, "--output-raw"],
                input=clean[:1200].encode("utf-8"),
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
        except Exception:
            pass

    return None
