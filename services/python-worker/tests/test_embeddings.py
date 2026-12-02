from __future__ import annotations

import math

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app

client = TestClient(app)
AUTH = {"X-Worker-Token": settings.internal_worker_token}


def _embed(texts: list[str]) -> dict:
    response = client.post("/embeddings", headers=AUTH, json={"texts": texts})
    assert response.status_code == 200
    return response.json()


def test_embeddings_tem_formato_do_contrato() -> None:
    payload = _embed(["ola mundo"])
    assert isinstance(payload["model"], str)
    assert payload["dimensions"] == len(payload["vectors"][0])
    assert len(payload["vectors"]) == 1


def test_embeddings_fallback_tem_384_dimensoes() -> None:
    payload = _embed(["teste de dimensao"])
    if payload["model"] == "deterministic-384-fallback":
        assert payload["dimensions"] == 384


def test_embeddings_sao_normalizados() -> None:
    vector = _embed(["vetor normalizado"])["vectors"][0]
    norm = math.sqrt(sum(value * value for value in vector))
    assert math.isclose(norm, 1.0, rel_tol=1e-3, abs_tol=1e-3)


def test_embeddings_sao_deterministicos() -> None:
    first = _embed(["mesmo texto"])["vectors"][0]
    second = _embed(["mesmo texto"])["vectors"][0]
    assert first == second


def test_embeddings_diferem_para_textos_diferentes() -> None:
    first = _embed(["gato"])["vectors"][0]
    second = _embed(["cachorro"])["vectors"][0]
    assert first != second
