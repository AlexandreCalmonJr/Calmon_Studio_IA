from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app

client = TestClient(app)
AUTH = {"X-Worker-Token": settings.internal_worker_token}


def test_embeddings_recusa_mais_de_64_textos() -> None:
    response = client.post("/embeddings", headers=AUTH, json={"texts": ["x"] * 65})
    assert response.status_code == 422


def test_embeddings_recusa_texto_muito_longo() -> None:
    response = client.post("/embeddings", headers=AUTH, json={"texts": ["x" * 8001]})
    assert response.status_code == 422


def test_tts_recusa_texto_vazio() -> None:
    response = client.post("/tts", headers=AUTH, json={"text": ""})
    assert response.status_code == 422


def test_tts_recusa_texto_acima_de_1200() -> None:
    response = client.post("/tts", headers=AUTH, json={"text": "a" * 1201})
    assert response.status_code == 422


def test_tts_recusa_speed_fora_da_faixa() -> None:
    response = client.post("/tts", headers=AUTH, json={"text": "ola", "speed": 9})
    assert response.status_code == 422


def test_transcribe_recusa_audio_acima_do_limite() -> None:
    response = client.post(
        "/voice/transcribe",
        headers=AUTH,
        json={"audio_base64": "x" * 14_000_001},
    )
    assert response.status_code == 422


def test_body_acima_do_limite_responde_413() -> None:
    original = settings.max_request_bytes
    object.__setattr__(settings, "max_request_bytes", 512)
    try:
        response = client.post("/embeddings", headers=AUTH, json={"texts": ["x" * 600]})
        assert response.status_code == 413
    finally:
        object.__setattr__(settings, "max_request_bytes", original)
