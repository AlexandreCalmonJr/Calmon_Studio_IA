"""Atividades Temporal do pipeline de consulta RAG do Python Worker.

Cada wrapper importa as funções reais do worker apenas dentro do corpo da
atividade, para que o teste isolado (temporal/check.py) use stand-ins sem as
dependências do app.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from temporalio import activity

_WORKER_DIR = Path(__file__).resolve().parent.parent / "services" / "python-worker"


def _load_worker_path() -> None:
    worker_dir = str(_WORKER_DIR)
    if worker_dir not in sys.path:
        sys.path.insert(0, worker_dir)


@activity.defn
def retrieve_chunks(request: dict[str, Any]) -> dict[str, Any]:
    """Passo 1: embedding local da consulta + busca no SQLite/ChromaDB."""
    _load_worker_path()
    from app.vector_store import OpenClawVectorStore

    workspace_slug = str(request.get("workspace_slug") or "default")
    store = OpenClawVectorStore()
    hits = store.query(
        workspace_slug=workspace_slug,
        query_text=str(request.get("query") or ""),
        top_k=int(request.get("top_k") or 6),
    )
    return {"workspace_slug": workspace_slug, "hits": hits}


@activity.defn
def assemble_context(request: dict[str, Any]) -> dict[str, Any]:
    """Passo 2: monta o context_markdown a partir dos trechos recuperados."""
    _load_worker_path()
    from app.rag_graph import OpenClawRagGraph
    from app.vector_store import OpenClawVectorStore

    graph = OpenClawRagGraph(OpenClawVectorStore())
    state = graph._node_assemble_context(
        {"retrieved_chunks": list(request.get("retrieved_chunks") or [])}
    )
    return {"context_markdown": str(state.get("context_markdown") or "")}


@activity.defn
def extract_facts(request: dict[str, Any]) -> dict[str, Any]:
    """Passo 3: classifica sentenças duráveis do contexto em user/memory."""
    _load_worker_path()
    from app.rag_graph import extract_hermes_facts

    facts = extract_hermes_facts(str(request.get("transcript") or ""))
    return {"facts": facts, "count": len(facts)}