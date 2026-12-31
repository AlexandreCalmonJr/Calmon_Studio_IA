from __future__ import annotations

import sqlite3

import pytest

from app.vector_store import (
    RAG_SQLITE_SCHEMA_VERSION,
    _backup_rag_sqlite_before_migration,
    _prepare_rag_sqlite_schema,
)


def _create_complete_rag_schema(path) -> None:
    with sqlite3.connect(path) as connection:
        connection.execute(
            """
            CREATE TABLE openclaw_rag_documents (
                id VARCHAR(64) PRIMARY KEY,
                workspace_slug VARCHAR(64) NOT NULL,
                source_ref VARCHAR(255) NOT NULL,
                heading VARCHAR(255) NOT NULL,
                content TEXT NOT NULL,
                content_hash VARCHAR(64) NOT NULL,
                token_estimate INTEGER NOT NULL,
                created_at DATETIME NOT NULL
            )
            """
        )
        connection.execute(
            "CREATE INDEX ix_openclaw_rag_documents_workspace_slug "
            "ON openclaw_rag_documents(workspace_slug)"
        )
        connection.execute(
            "CREATE INDEX ix_openclaw_rag_documents_source_ref "
            "ON openclaw_rag_documents(source_ref)"
        )
        connection.execute(
            "INSERT INTO openclaw_rag_documents VALUES "
            "('doc-1','default','MEMORY.md','Memória','conteúdo','hash',2,'2026-12-30')"
        )


def test_backup_rag_sqlite_preserves_rows_and_integrity(tmp_path) -> None:
    db_path = tmp_path / "brain_rag.db"
    _create_complete_rag_schema(db_path)

    backup = _backup_rag_sqlite_before_migration(db_path)

    with sqlite3.connect(backup) as connection:
        assert connection.execute("PRAGMA quick_check(1)").fetchone()[0] == "ok"
        assert connection.execute(
            "SELECT content FROM openclaw_rag_documents WHERE id='doc-1'"
        ).fetchone()[0] == "conteúdo"


def test_existing_complete_rag_schema_is_backed_up_before_adoption(tmp_path) -> None:
    db_path = tmp_path / "brain_rag.db"
    _create_complete_rag_schema(db_path)

    _prepare_rag_sqlite_schema(db_path)

    backups = list((tmp_path / "backups" / "python-rag").glob("*.db"))
    assert len(backups) == 1
    with sqlite3.connect(db_path) as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 3
        assert connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='openclaw_rag_outbox'"
        ).fetchone()[0] == "openclaw_rag_outbox"
        assert connection.execute(
            "SELECT content FROM openclaw_rag_documents WHERE id='doc-1'"
        ).fetchone()[0] == "conteúdo"
        assert connection.execute(
            "SELECT COUNT(*) FROM openclaw_rag_outbox "
            "WHERE workspace_slug='default' AND source_ref='MEMORY.md' AND operation='upsert'"
        ).fetchone()[0] == 1


def test_unknown_future_rag_schema_is_rejected_without_changes(tmp_path) -> None:
    db_path = tmp_path / "brain_rag.db"
    _create_complete_rag_schema(db_path)
    with sqlite3.connect(db_path) as connection:
        connection.execute(f"PRAGMA user_version={RAG_SQLITE_SCHEMA_VERSION + 1}")

    with pytest.raises(RuntimeError, match="mais novo"):
        _prepare_rag_sqlite_schema(db_path)

    assert not (tmp_path / "backups" / "python-rag").exists()


def test_partial_existing_rag_table_is_rejected(tmp_path) -> None:
    db_path = tmp_path / "brain_rag.db"
    with sqlite3.connect(db_path) as connection:
        connection.execute("CREATE TABLE openclaw_rag_documents (id TEXT PRIMARY KEY)")

    with pytest.raises(RuntimeError, match="estrutura parcial"):
        _prepare_rag_sqlite_schema(db_path)

    assert not (tmp_path / "backups" / "python-rag").exists()


def test_v1_rag_schema_migrates_to_v3_after_verified_backup(tmp_path) -> None:
    db_path = tmp_path / "brain_rag.db"
    _create_complete_rag_schema(db_path)
    with sqlite3.connect(db_path) as connection:
        connection.execute("PRAGMA user_version=1")

    _prepare_rag_sqlite_schema(db_path)

    backups = list((tmp_path / "backups" / "python-rag").glob("*.db"))
    assert len(backups) == 1
    with sqlite3.connect(db_path) as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 3
        columns = {
            row[1]
            for row in connection.execute("PRAGMA table_info(openclaw_rag_outbox)")
        }
        assert {
            "id", "workspace_slug", "source_ref", "operation",
            "created_at", "attempts", "last_error", "metadata_json",
        }.issubset(columns)
        assert connection.execute(
            "SELECT content FROM openclaw_rag_documents WHERE id='doc-1'"
        ).fetchone()[0] == "conteúdo"
        assert connection.execute(
            "SELECT COUNT(*) FROM openclaw_rag_outbox "
            "WHERE workspace_slug='default' AND source_ref='MEMORY.md' AND operation='upsert'"
        ).fetchone()[0] == 1


def test_declared_v2_without_outbox_is_rejected_without_repairing(tmp_path) -> None:
    db_path = tmp_path / "brain_rag.db"
    _create_complete_rag_schema(db_path)
    with sqlite3.connect(db_path) as connection:
        connection.execute("PRAGMA user_version=2")

    with pytest.raises(RuntimeError, match="declara v2"):
        _prepare_rag_sqlite_schema(db_path)

    with sqlite3.connect(db_path) as connection:
        assert connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='openclaw_rag_outbox'"
        ).fetchone() is None


def test_v2_rag_outbox_adds_metadata_column_without_losing_pending_events(tmp_path) -> None:
    db_path = tmp_path / "brain_rag.db"
    _create_complete_rag_schema(db_path)
    with sqlite3.connect(db_path) as connection:
        connection.execute(
            """
            CREATE TABLE openclaw_rag_outbox (
                id VARCHAR(32) PRIMARY KEY,
                workspace_slug VARCHAR(64) NOT NULL,
                source_ref VARCHAR(255) NOT NULL,
                operation VARCHAR(16) NOT NULL,
                created_at DATETIME NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT
            )
            """
        )
        connection.execute(
            "CREATE INDEX ix_openclaw_rag_outbox_created_at "
            "ON openclaw_rag_outbox(created_at)"
        )
        connection.execute(
            "INSERT INTO openclaw_rag_outbox "
            "(id,workspace_slug,source_ref,operation,created_at,attempts) "
            "VALUES ('event-1','default','MEMORY.md','upsert','2026-12-31',2)"
        )
        connection.execute("PRAGMA user_version=2")

    _prepare_rag_sqlite_schema(db_path)

    with sqlite3.connect(db_path) as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 3
        columns = {
            row[1]
            for row in connection.execute("PRAGMA table_info(openclaw_rag_outbox)")
        }
        assert "metadata_json" in columns
        assert connection.execute(
            "SELECT attempts, metadata_json FROM openclaw_rag_outbox WHERE id='event-1'"
        ).fetchone() == (2, None)
