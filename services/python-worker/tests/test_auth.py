from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app

client = TestClient(app)
AUTH = {"X-Worker-Token": settings.internal_worker_token}


def test_health_nao_exige_token() -> None:
    assert client.get("/health").status_code == 200


def test_embeddings_sem_token_responde_401() -> None:
    response = client.post("/embeddings", json={"texts": ["ola"]})
    assert response.status_code == 401


def test_token_errado_responde_401() -> None:
    response = client.post(
        "/embeddings",
        headers={"X-Worker-Token": "token-errado"},
        json={"texts": ["ola"]},
    )
    assert response.status_code == 401


def test_token_correto_autoriza() -> None:
    response = client.post("/embeddings", headers=AUTH, json={"texts": ["ola"]})
    assert response.status_code == 200


def test_rag_extract_facts_sem_token_responde_401() -> None:
    response = client.post("/rag/extract-facts", json={"transcript": "texto qualquer"})
    assert response.status_code == 401


def test_rag_extract_facts_com_token_autoriza() -> None:
    response = client.post(
        "/rag/extract-facts",
        headers=AUTH,
        json={"transcript": "Eu prefiro respostas curtas e objetivas sempre."},
    )
    assert response.status_code == 200
    assert "facts" in response.json()
