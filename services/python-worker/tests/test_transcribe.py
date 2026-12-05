from __future__ import annotations

import base64

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app, stt_adapter
from app.voice_transcribe import _env_flag

client = TestClient(app)
AUTH = {"X-Worker-Token": settings.internal_worker_token}


def test_transcribe_audio_vazio_responde_ok() -> None:
    response = client.post("/voice/transcribe", headers=AUTH, json={"audio_base64": ""})
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["text"] == ""
    assert payload["available"] is True


def test_transcribe_base64_invalido_responde_erro_tratado() -> None:
    response = client.post(
        "/voice/transcribe", headers=AUTH, json={"audio_base64": "%%%invalido%%%"}
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is False
    assert payload["available"] is True
    assert "inválido" in payload["error"]


def test_transcribe_sem_faster_whisper_marca_indisponivel() -> None:
    audio = base64.b64encode(b"RIFF0000WAVE").decode("ascii")
    response = client.post("/voice/transcribe", headers=AUTH, json={"audio_base64": audio})
    assert response.status_code == 200
    payload = response.json()
    if payload["available"] is False:
        assert payload["ok"] is False
        assert "indisponível" in payload["error"]


def test_transcribe_respeita_contrato_com_motor_simulado(monkeypatch) -> None:
    monkeypatch.setattr(
        stt_adapter,
        "transcribe_base64",
        lambda *args, **kwargs: {
            "ok": True,
            "available": True,
            "text": "ola mundo",
            "language": "pt",
            "confidence": 0.9,
            "duration_seconds": 0.1,
        },
    )
    response = client.post(
        "/voice/transcribe",
        headers=AUTH,
        json={"audio_base64": base64.b64encode(b"fake").decode("ascii")},
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["text"] == "ola mundo"
    assert payload["language"] == "pt"
    assert payload["confidence"] == 0.9


def test_stt_offline_fica_ligado_por_padrao(monkeypatch) -> None:
    # Worker não deve baixar modelos em runtime: offline é o padrão.
    monkeypatch.delenv("calmon_STT_OFFLINE", raising=False)
    assert _env_flag("calmon_STT_OFFLINE", True) is True
    monkeypatch.setenv("calmon_STT_OFFLINE", "0")
    assert _env_flag("calmon_STT_OFFLINE", True) is False
