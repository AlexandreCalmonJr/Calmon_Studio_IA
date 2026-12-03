from __future__ import annotations

import time
from fastapi.testclient import TestClient

from app.config import settings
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

