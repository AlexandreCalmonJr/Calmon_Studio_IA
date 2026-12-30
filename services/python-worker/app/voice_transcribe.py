"""Adaptador opcional de STT local (Whisper / faster-whisper) para o Python Worker."""

from __future__ import annotations

import base64
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any


def _env_flag(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


class LocalSTTAdapter:
    """Transcreve áudio localmente via faster-whisper quando disponível."""

    def __init__(self, model_name: str = "base"):
        self.model_name = model_name
        self._model = None
        self._lock = threading.Lock()

    def _load_model(self):
        from faster_whisper import WhisperModel

        with self._lock:
            if self._model is None:
                # Worker sem rede externa: por padrão só usa arquivos já baixados.
                self._model = WhisperModel(
                    os.getenv("calmon_STT_MODEL", self.model_name),
                    device=os.getenv("calmon_STT_DEVICE", "cpu"),
                    compute_type=os.getenv("calmon_STT_COMPUTE_TYPE", "int8"),
                    download_root=os.getenv("calmon_MODEL_DIR") or None,
                    local_files_only=_env_flag("calmon_STT_OFFLINE", True),
                )
            return self._model

    def capabilities(self) -> dict[str, Any]:
        """Diagnóstico sem carregar o modelo nem iniciar download."""
        try:
            import importlib.util

            installed = importlib.util.find_spec("faster_whisper") is not None
        except (ImportError, ValueError):
            installed = False
        return {
            "engine": "faster-whisper",
            "installed": installed,
            "model": os.getenv("calmon_STT_MODEL", self.model_name),
            "device": os.getenv("calmon_STT_DEVICE", "cpu"),
            "compute_type": os.getenv("calmon_STT_COMPUTE_TYPE", "int8"),
            "offline_only": _env_flag("calmon_STT_OFFLINE", True),
            "model_loaded": self._model is not None,
        }

    def transcribe_base64(self, audio_base64: str, language: str = "pt") -> dict[str, Any]:
        if not audio_base64.strip():
            return {"ok": True, "text": "", "duration_seconds": 0.0, "confidence": 0.0, "available": True}

        try:
            audio_bytes = base64.b64decode(audio_base64, validate=True)
        except Exception:
            return {"ok": False, "error": "Áudio base64 inválido.", "available": True}

        try:
            import faster_whisper  # noqa: F401  (checagem rápida de disponibilidade)
        except ImportError:
            return {
                "ok": False,
                "available": False,
                "error": "STT local indisponível; instale 'faster-whisper' no Python Worker.",
            }

        start = time.perf_counter()
        try:
            model = self._load_model()
        except Exception as exc:  # modelo ausente/offline ou lib incompatível
            return {
                "ok": False,
                "available": False,
                "error": f"STT local indisponível: {exc}",
            }

        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as audio_file:
            audio_file.write(audio_bytes)
            audio_path = Path(audio_file.name)

        try:
            segments, info = model.transcribe(str(audio_path), language=language, vad_filter=True)
            segments = list(segments)
            text = " ".join(segment.text.strip() for segment in segments).strip()
            confidence = (
                max(0.0, min(1.0, 1.0 - (sum(s.no_speech_prob for s in segments) / len(segments))))
                if segments
                else 0.0
            )
            detected_lang = info.language or language
        except Exception as exc:  # áudio inválido ou decodificação indisponível
            return {
                "ok": False,
                "available": True,
                "error": f"Falha ao transcrever o áudio: {exc}",
            }
        finally:
            audio_path.unlink(missing_ok=True)

        return {
            "ok": True,
            "available": True,
            "text": text,
            "language": detected_lang,
            "confidence": round(confidence, 4),
            "duration_seconds": round(time.perf_counter() - start, 4),
        }

