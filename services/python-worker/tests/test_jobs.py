from __future__ import annotations

import time
from fastapi.testclient import TestClient

import app.main as worker_main
from app.config import settings
from app.jobs import JobQueueManager
from app.main import app

client = TestClient(app)
AUTH = {"X-Worker-Token": settings.internal_worker_token}


def test_jobs_requer_token() -> None:
    res = client.post("/jobs", json={"type": "voice_transcribe", "payload": {"audio_base64": ""}})
    assert res.status_code == 401


def test_jobs_enfileira_e_conclui_transcricao() -> None:
    create = client.post(
        "/jobs",
        headers=AUTH,
        json={"type": "voice_transcribe", "payload": {"audio_base64": "", "language": "pt"}},
    )
    assert create.status_code == 202
    data = create.json()
    assert data["status"] == "queued"
    job_id = data["job_id"]

    deadline = time.time() + 3.0
    final_payload = None
    while time.time() < deadline:
        poll = client.get(f"/jobs/{job_id}", headers=AUTH)
        assert poll.status_code == 200
        body = poll.json()
        if body["status"] in ("completed", "failed"):
            final_payload = body
            break
        time.sleep(0.05)

    assert final_payload is not None
    assert final_payload["status"] == "completed"
    assert final_payload["progress"] == 100
    assert isinstance(final_payload["result"], dict)


def test_jobs_inexistente_retorna_404() -> None:
    res = client.get("/jobs/job_nao_existe", headers=AUTH)
    assert res.status_code == 404


def test_jobs_stats_resume_a_fila() -> None:
    queue = JobQueueManager(max_workers=3, max_records=10)
    try:
        queue.submit("voice_transcribe", lambda: {"ok": True})
        queue.submit("rag_ingest", lambda: {"ok": True})

        res = client.get("/jobs/stats", headers=AUTH)
        assert res.status_code == 200
        stats = res.json()
        assert stats["max_workers"] == 2
        assert stats["max_records"] == 200
        assert stats["tracked_jobs"] >= 0
        assert stats["queued"] >= 0
        assert stats["running"] >= 0
        assert stats["completed"] >= 0
        assert stats["failed"] >= 0
    finally:
        queue.shutdown()


def test_jobs_stats_requer_token() -> None:
    res = client.get("/jobs/stats")
    assert res.status_code == 401


def test_jobs_ingest_rag_chama_store_com_argumentos_nomeados(monkeypatch) -> None:
    captured: dict[str, object] = {}

    def fake_ingest_document(
        *,
        workspace_slug: str,
        source_ref: str,
        content: str,
        metadata: dict | None = None,
    ) -> dict:
        captured.update(
            workspace_slug=workspace_slug,
            source_ref=source_ref,
            content=content,
            metadata=metadata,
        )
        return {"workspace_slug": workspace_slug, "source_ref": source_ref, "chunks_indexed": 1}

    monkeypatch.setattr(worker_main.store, "ingest_document", fake_ingest_document)

    create = client.post(
        "/jobs",
        headers=AUTH,
        json={
            "type": "rag_ingest",
            "payload": {
                "workspace_slug": "default",
                "source_ref": "nota.md",
                "content": "# Nota\nConteúdo de teste.",
            },
        },
    )
    assert create.status_code == 202
    job_id = create.json()["job_id"]

    deadline = time.time() + 3.0
    final_payload = None
    while time.time() < deadline:
        body = client.get(f"/jobs/{job_id}", headers=AUTH).json()
        if body["status"] in ("completed", "failed"):
            final_payload = body
            break
        time.sleep(0.05)

    assert final_payload is not None
    assert final_payload["status"] == "completed", final_payload
    assert final_payload["result"] == {"workspace_slug": "default", "source_ref": "nota.md", "chunks_indexed": 1}
    assert captured["source_ref"] == "nota.md"
    assert captured["metadata"] == {}


