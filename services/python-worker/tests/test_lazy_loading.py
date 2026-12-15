"""Regressões de carregamento lazy: /health e capacidades não podem carregar modelos."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app import embedding_runtime, voice_sidecar
from app.main import app
from app.rag_graph import OpenClawRagGraph
from app.vector_store import OpenClawVectorStore

client = TestClient(app)


class _FakeVector(list):
    def tolist(self):
        return list(self)


class _FakeVectors(list):
    def tolist(self):  # mesma API do tensor do SentenceTransformer
        return [v.tolist() for v in self]


class _FakeEmbedder:
    def __init__(self) -> None:
        self.calls = 0

    def encode(self, texts, normalize_embeddings=True):  # noqa: ANN001
        self.calls += 1
        return _FakeVectors([_FakeVector([1.0, 0.0]) for _ in texts])


def test_health_nao_carrega_embedder_nem_kokoro(monkeypatch) -> None:
    def _boom(*args, **kwargs):  # noqa: ANN002, ANN003
        raise AssertionError("health não deve carregar modelos")

    monkeypatch.setattr(embedding_runtime, "get_embedder", _boom)
    monkeypatch.setattr(voice_sidecar, "try_load_kokoro", _boom)
    payload = client.get("/health").json()
    assert "embeddings" in payload["sidecar"]
    assert set(payload["sidecar"]["tts"]) == {"kokoro_onnx", "piper"}


def test_capabilities_nao_carrega_modelos(monkeypatch) -> None:
    def _boom(*args, **kwargs):  # noqa: ANN002, ANN003
        raise AssertionError("capabilities não deve carregar modelos")

    monkeypatch.setattr(embedding_runtime, "get_embedder", _boom)
    monkeypatch.setattr(voice_sidecar, "try_load_kokoro", _boom)
    caps = voice_sidecar.capabilities()
    assert "embeddings" in caps


def test_warmup_e_opt_in_por_env(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.delenv("PYTHON_WORKER_WARMUP", raising=False)
    monkeypatch.setattr(voice_sidecar, "try_load_embedder", lambda: calls.append("embedder"))
    monkeypatch.setattr(voice_sidecar, "try_load_kokoro", lambda: calls.append("kokoro"))

    voice_sidecar.warmup()
    assert calls == []

    monkeypatch.setenv("PYTHON_WORKER_WARMUP", "1")
    voice_sidecar.warmup()
    assert calls == ["embedder", "kokoro"]


def test_vector_store_nao_inicializa_storage_no_constructor() -> None:
    store = OpenClawVectorStore()
    assert store._engine is None
    assert store._session_factory is None
    assert store._chroma_client is None


def test_vector_store_diagnostics_nao_inicializa_storage() -> None:
    store = OpenClawVectorStore()
    diag = store.diagnostics()
    assert store._engine is None
    assert store._chroma_client is None
    assert "chromadb_available" in diag
    assert "sentence_transformers_available" in diag


def test_embedder_e_compartilhado_entre_voice_sidecar_e_vector_store(monkeypatch) -> None:
    fake = _FakeEmbedder()
    monkeypatch.setattr(embedding_runtime, "get_embedder", lambda: fake)

    side = voice_sidecar.embed_texts(["a"])
    store = OpenClawVectorStore()
    vectors = store.embed_texts(["b"])

    assert side["dimensions"] == 2
    assert vectors == [[1.0, 0.0]]
    assert fake.calls == 2


def test_rag_graph_compila_sob_demanda() -> None:
    graph = OpenClawRagGraph(OpenClawVectorStore())
    assert graph._compiled is None
    assert graph._compile_attempted is False
