from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app

client = TestClient(app)


def test_health_responde_200() -> None:
    assert client.get("/health").status_code == 200


def test_health_identifica_o_servico() -> None:
    payload = client.get("/health").json()
    assert payload["service"] == "calmon-python-worker"
    assert payload["status"] == "online"
    assert payload["kind"] == "full"


def test_health_informa_versao_do_python() -> None:
    payload = client.get("/health").json()
    assert payload["python_version"].startswith("3.")


def test_health_usa_data_dir_configurado() -> None:
    payload = client.get("/health").json()
    assert payload["data_dir"] == str(settings.data_dir)
    assert settings.data_dir.is_absolute()


def test_health_expoe_storage_e_limite() -> None:
    payload = client.get("/health").json()
    assert isinstance(payload["storage"]["sqlalchemy_available"], bool)
    assert payload["max_body_bytes"] > 0
    assert payload["storage"]["chroma_persist_dir"] == str(settings.chroma_persist_dir)


def test_health_expoe_capacidades_de_voz() -> None:
    payload = client.get("/health").json()
    assert "embeddings" in payload["sidecar"]
    assert set(payload["sidecar"]["tts"]) == {"kokoro_onnx", "piper"}
    assert payload["stt"]["engine"] == "faster-whisper"
    assert isinstance(payload["stt"]["installed"], bool)
    assert isinstance(payload["stt"]["model_loaded"], bool)
    assert payload["stt"]["device"] in {"cpu", "cuda", "auto"}
