from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app import voice_sidecar

client = TestClient(app)
AUTH = {"X-Worker-Token": settings.internal_worker_token}


def test_tts_sem_motor_local_responde_503(monkeypatch) -> None:
    monkeypatch.setattr(voice_sidecar, "synthesize", lambda *args, **kwargs: None)
    response = client.post("/tts", headers=AUTH, json={"text": "ola mundo"})
    # Sem Kokoro/Piper instalados o endpoint sinaliza indisponibilidade.
    assert response.status_code == 503
    assert "fallback" in response.json()["detail"].lower()


def test_tts_texto_em_branco_responde_503() -> None:
    response = client.post("/tts", headers=AUTH, json={"text": "   "})
    assert response.status_code == 503


def test_tts_com_motor_simulado_respeita_contrato(monkeypatch) -> None:
    monkeypatch.setattr(
        voice_sidecar,
        "synthesize",
        lambda *args, **kwargs: {
            "audioBase64": "AAAA",
            "mimeType": "audio/wav",
            "provider": "teste",
        },
    )
    response = client.post("/tts", headers=AUTH, json={"text": "ola"})
    assert response.status_code == 200
    payload = response.json()
    assert payload == {"audioBase64": "AAAA", "mimeType": "audio/wav", "provider": "teste"}


def test_tts_sem_token_responde_401() -> None:
    response = client.post("/tts", json={"text": "ola"})
    assert response.status_code == 401
