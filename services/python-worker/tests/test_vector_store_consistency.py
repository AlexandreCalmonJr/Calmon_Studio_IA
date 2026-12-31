from __future__ import annotations

from app.vector_store import _canonical_vector_hits


def test_chroma_hits_must_exist_in_canonical_sqlite_catalog() -> None:
    hits = _canonical_vector_hits(
        ids=["current-1", "stale-1"],
        documents=["conteúdo atual", "conteúdo removido"],
        metadatas=[
            {"source_ref": "docs/atual.md", "heading": "Atual", "category": "knowledge"},
            {"source_ref": "docs/antigo.md", "heading": "Antigo", "category": "knowledge"},
        ],
        distances=[0.1, 0.0],
        canonical_ids={"current-1"},
    )

    assert len(hits) == 1
    assert hits[0]["chunk_id"] == "current-1"
    assert hits[0]["source_ref"] == "docs/atual.md"
    assert hits[0]["score"] == 0.9


def test_chroma_results_are_empty_when_all_vectors_are_stale() -> None:
    hits = _canonical_vector_hits(
        ids=["stale-1"],
        documents=["conteúdo removido"],
        metadatas=[{"source_ref": "docs/antigo.md"}],
        distances=[0.0],
        canonical_ids=set(),
    )

    assert hits == []
