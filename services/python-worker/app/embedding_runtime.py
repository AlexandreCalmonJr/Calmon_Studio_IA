"""Provedor único e lazy do SentenceTransformer compartilhado pelo worker.

Antes deste módulo, `voice_sidecar.py` e `vector_store.py` mantinham cada um a
sua própria instância do modelo (~90 MB de pesos + overhead do runtime em cada
cópia). Agora existe uma única instância por processo, carregada na primeira
operação de embedding e protegida por lock (requisições concorrentes esperam o
mesmo carregamento em vez de duplicá-lo).
"""

from __future__ import annotations

import importlib.util
import os
import threading
from typing import Any

_lock = threading.Lock()
_embedder: Any = None
_load_attempted = False


def module_available(name: str) -> bool:
    """Checa se um módulo pode ser importado sem importá-lo de fato."""
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):  # pragma: no cover - ambiente exótico
        return False


def embedding_model_name() -> str:
    return os.getenv("EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")


def is_available() -> bool:
    """Disponibilidade declarada (dependência instalada), sem carregar pesos."""
    return module_available("sentence_transformers")


def is_loaded() -> bool:
    return _embedder is not None


def get_embedder() -> Any:
    """Retorna a instância única do modelo, carregando na primeira chamada.

    Falhas também ficam cacheadas: evita repetir resolução/Download do modelo a
    cada request quando ele não está disponível offline. `reset()` limpa o cache.
    """
    global _embedder, _load_attempted
    if _embedder is not None:
        return _embedder
    with _lock:
        if _embedder is None and not _load_attempted:
            _load_attempted = True
            try:
                from sentence_transformers import SentenceTransformer

                _embedder = SentenceTransformer(embedding_model_name())
            except Exception:
                _embedder = None
    return _embedder


def reset() -> None:
    """Descarta o cache do modelo (usado por testes)."""
    global _embedder, _load_attempted
    with _lock:
        _embedder = None
        _load_attempted = False
