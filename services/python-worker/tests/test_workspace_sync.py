from __future__ import annotations

from pathlib import Path

import pytest

from app.vector_store import OpenClawVectorStore


def test_openclaw_sync_is_platform_independent_and_confined(tmp_path: Path) -> None:
    base = tmp_path / "memory"
    base.mkdir()
    (base / "SOUL.md").write_text("persona", encoding="utf-8")
    (base / "MEMORY.md").write_text("memory", encoding="utf-8")
    outside = tmp_path / "outside.md"
    outside.write_text("must not be read", encoding="utf-8")
    try:
        (base / "USER.md").symlink_to(outside)
    except OSError:
        pytest.skip("symlink creation is not permitted on this Windows environment")

    store = OpenClawVectorStore()
    calls: list[dict[str, object]] = []

    def capture(**kwargs: object) -> dict[str, object]:
        calls.append(kwargs)
        return {"source_ref": kwargs["source_ref"]}

    store.ingest_document = capture  # type: ignore[method-assign]
    result = store.sync_openclaw_markdown_dir("test_workspace", base)

    assert result["files_synced"] == 2
    assert {call["source_ref"] for call in calls} == {"SOUL.md", "MEMORY.md"}
