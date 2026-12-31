"""Armazenamento híbrido compatível com OpenClaw: SQLAlchemy (SQLite WAL / Postgres) + ChromaDB + SentenceTransformers.

As dependências pesadas (SQLAlchemy/ORM, ChromaDB e o SentenceTransformer) são
importadas apenas quando necessárias. O startup prepara/migra o SQLite RAG;
o `/health` não inicializa ChromaDB nem carrega modelos de embedding.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import embedding_runtime
from .config import settings

HAS_SQLALCHEMY = embedding_runtime.module_available("sqlalchemy")
HAS_CHROMADB = embedding_runtime.module_available("chromadb")
HAS_SENTENCE_TRANSFORMERS = embedding_runtime.is_available()

ALLOWED_OPENCLAW_FILES = ("SOUL.md", "MEMORY.md", "USER.md")
TOKEN_RE = re.compile(r"[a-zA-Z0-9À-ÿ_]{2,}", re.UNICODE)

_SQL_IMPORT_LOCK = threading.Lock()
_SQL_IMPORT_ATTEMPTED = False
Base: Any = None
OpenClawDocumentRow: Any = None
OpenClawRagOutboxRow: Any = None


def _define_orm() -> Any:
    from sqlalchemy import Column, DateTime, Integer, String, Text
    from sqlalchemy.orm import declarative_base

    base = declarative_base()

    class OpenClawDocumentRow(base):  # type: ignore[misc, valid-type]
        __tablename__ = "openclaw_rag_documents"

        id = Column(String(64), primary_key=True)
        workspace_slug = Column(String(64), index=True, nullable=False, default="default")
        source_ref = Column(String(255), index=True, nullable=False)
        heading = Column(String(255), nullable=False, default="Geral")
        content = Column(Text, nullable=False)
        content_hash = Column(String(64), nullable=False)
        token_estimate = Column(Integer, nullable=False, default=0)
        created_at = Column(DateTime(timezone=True), nullable=False)

    class OpenClawRagOutboxRow(base):  # type: ignore[misc, valid-type]
        __tablename__ = "openclaw_rag_outbox"

        id = Column(String(32), primary_key=True)
        workspace_slug = Column(String(64), nullable=False)
        source_ref = Column(String(255), nullable=False)
        operation = Column(String(16), nullable=False)
        created_at = Column(DateTime(timezone=True), nullable=False, index=True)
        attempts = Column(Integer, nullable=False, default=0)
        last_error = Column(Text, nullable=True)
        metadata_json = Column(Text, nullable=True)

    return base, OpenClawDocumentRow, OpenClawRagOutboxRow


RAG_SQLITE_SCHEMA_VERSION = 3
RAG_SQLITE_TABLE = "openclaw_rag_documents"
RAG_SQLITE_OUTBOX_TABLE = "openclaw_rag_outbox"
RAG_SQLITE_COLUMNS = {
    "id",
    "workspace_slug",
    "source_ref",
    "heading",
    "content",
    "content_hash",
    "token_estimate",
    "created_at",
}


def _sqlite_file_from_url(database_url: str) -> Path | None:
    if not database_url.startswith("sqlite:///"):
        return None
    raw = database_url.replace("sqlite:///", "", 1)
    if raw == ":memory:":
        return None
    return Path(raw).expanduser().resolve()


def _verify_rag_sqlite_documents_schema(connection: Any) -> bool:
    table = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        (RAG_SQLITE_TABLE,),
    ).fetchone()
    if table is None:
        return False
    columns = {
        row[1]
        for row in connection.execute(
            f'PRAGMA table_info("{RAG_SQLITE_TABLE}")'
        ).fetchall()
    }
    if not RAG_SQLITE_COLUMNS.issubset(columns):
        return False
    indexes = {
        row[0]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=?",
            (RAG_SQLITE_TABLE,),
        ).fetchall()
    }
    return {
        "ix_openclaw_rag_documents_workspace_slug",
        "ix_openclaw_rag_documents_source_ref",
    }.issubset(indexes)


def _rag_outbox_columns(connection: Any) -> set[str]:
    return {
        row[1]
        for row in connection.execute(
            f'PRAGMA table_info("{RAG_SQLITE_OUTBOX_TABLE}")'
        ).fetchall()
    }


def _verify_rag_sqlite_outbox_schema(connection: Any, require_metadata: bool) -> bool:
    table = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        (RAG_SQLITE_OUTBOX_TABLE,),
    ).fetchone()
    if table is None:
        return False
    columns = _rag_outbox_columns(connection)
    indexes = {
        row[0]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=?",
            (RAG_SQLITE_OUTBOX_TABLE,),
        ).fetchall()
    }
    required = {
        "id", "workspace_slug", "source_ref", "operation",
        "created_at", "attempts", "last_error",
    }
    if require_metadata:
        required.add("metadata_json")
    return required.issubset(columns) and "ix_openclaw_rag_outbox_created_at" in indexes


def _verify_rag_sqlite_schema(connection: Any) -> bool:
    return _verify_rag_sqlite_documents_schema(connection) and _verify_rag_sqlite_outbox_schema(
        connection, require_metadata=True
    )


def _backup_rag_sqlite_before_migration(db_path: Path) -> Path:
    """Cria cópia consistente do RAG SQLite antes de qualquer migração."""
    import sqlite3
    import time

    backup_dir = db_path.parent / "backups" / "python-rag"
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup_path = backup_dir / f"{db_path.stem}-pre-migration-{time.time_ns()}.db"

    source = sqlite3.connect(str(db_path), timeout=5.0)
    target = None
    try:
        source.execute("PRAGMA busy_timeout=5000")
        check = source.execute("PRAGMA quick_check(1)").fetchone()
        if not check or str(check[0]).lower() != "ok":
            raise RuntimeError(f"RAG SQLite quick_check falhou antes do backup: {check}")
        checkpoint = source.execute("PRAGMA wal_checkpoint(FULL)").fetchone()
        if checkpoint and int(checkpoint[0]) != 0:
            raise RuntimeError("RAG SQLite WAL ocupado; backup/migração cancelados")
        target = sqlite3.connect(str(backup_path), timeout=5.0)
        source.backup(target)
        backup_check = target.execute("PRAGMA quick_check(1)").fetchone()
        integrity = target.execute("PRAGMA integrity_check(1)").fetchone()
        if not backup_check or str(backup_check[0]).lower() != "ok":
            raise RuntimeError(f"Backup RAG inválido: quick_check={backup_check}")
        if not integrity or str(integrity[0]).lower() != "ok":
            raise RuntimeError(f"Backup RAG inválido: integrity_check={integrity}")
        source_tables = source.execute(
            "SELECT name, sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name"
        ).fetchall()
        backup_tables = target.execute(
            "SELECT name, sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name"
        ).fetchall()
        if source_tables != backup_tables:
            raise RuntimeError("Schema do backup RAG diverge da origem")
        return backup_path
    except Exception:
        if target is not None:
            target.close()
            target = None
        try:
            backup_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    finally:
        if target is not None:
            target.close()
        source.close()


def _prepare_rag_sqlite_schema(db_path: Path | None) -> None:
    """Reconhece schemas RAG e migra a outbox v3 somente após backup verificado."""
    if db_path is None or not db_path.exists():
        return

    import sqlite3

    connection = sqlite3.connect(str(db_path), timeout=5.0)
    try:
        connection.execute("PRAGMA busy_timeout=5000")
        quick_check = connection.execute("PRAGMA quick_check(1)").fetchone()
        integrity_check = connection.execute("PRAGMA integrity_check(1)").fetchone()
        if not quick_check or str(quick_check[0]).lower() != "ok":
            raise RuntimeError(f"RAG SQLite quick_check falhou: {quick_check}")
        if not integrity_check or str(integrity_check[0]).lower() != "ok":
            raise RuntimeError(f"RAG SQLite integrity_check falhou: {integrity_check}")
        user_version = int(connection.execute("PRAGMA user_version").fetchone()[0])
        if user_version > RAG_SQLITE_SCHEMA_VERSION:
            raise RuntimeError(
                f"RAG SQLite user_version={user_version} é mais novo que o suportado "
                f"(v{RAG_SQLITE_SCHEMA_VERSION})"
            )
        table_count = int(
            connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchone()[0]
        )
        documents_ok = _verify_rag_sqlite_documents_schema(connection)
        outbox_exists = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            (RAG_SQLITE_OUTBOX_TABLE,),
        ).fetchone() is not None
        outbox_v2_ok = _verify_rag_sqlite_outbox_schema(connection, require_metadata=False)
        schema_ok = _verify_rag_sqlite_schema(connection)
        if user_version == RAG_SQLITE_SCHEMA_VERSION:
            if not schema_ok:
                raise RuntimeError("RAG SQLite declara v3, mas tabela, colunas ou índices esperados estão ausentes")
            return
        if user_version == 1 and not documents_ok:
            raise RuntimeError("RAG SQLite declara v1, mas o catálogo documental está incompleto")
        if user_version == 2 and (not documents_ok or not outbox_v2_ok):
            raise RuntimeError("RAG SQLite declara v2, mas catálogo/outbox estão incompletos")
        if user_version == 0 and table_count > 0 and not documents_ok:
            has_rag_table = connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                (RAG_SQLITE_TABLE,),
            ).fetchone()
            if has_rag_table:
                raise RuntimeError(
                    "RAG SQLite legado tem estrutura parcial/desconhecida; backup manual e auditoria necessários"
                )
        if outbox_exists and not outbox_v2_ok:
            raise RuntimeError("RAG SQLite tem outbox parcial/desconhecida; migração automática bloqueada")
        needs_upgrade = documents_ok or schema_ok or outbox_v2_ok
    finally:
        connection.close()

    if table_count > 0:
        _backup_rag_sqlite_before_migration(db_path)

    if needs_upgrade:
        migration = sqlite3.connect(str(db_path), timeout=5.0)
        try:
            migration.execute("PRAGMA busy_timeout=5000")
            migration.execute("BEGIN IMMEDIATE")
            migration.execute(
                """
                CREATE TABLE IF NOT EXISTS openclaw_rag_outbox (
                    id VARCHAR(32) PRIMARY KEY,
                    workspace_slug VARCHAR(64) NOT NULL,
                    source_ref VARCHAR(255) NOT NULL,
                    operation VARCHAR(16) NOT NULL,
                    created_at DATETIME NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT,
                    metadata_json TEXT
                )
                """
            )
            migration.execute(
                "CREATE INDEX IF NOT EXISTS ix_openclaw_rag_outbox_created_at "
                "ON openclaw_rag_outbox(created_at)"
            )
            outbox_columns = _rag_outbox_columns(migration)
            if "metadata_json" not in outbox_columns:
                migration.execute("ALTER TABLE openclaw_rag_outbox ADD COLUMN metadata_json TEXT")
            # Na primeira adoção do catálogo, reconstrói o índice vetorial
            # existente. Em v2→v3 preserva a fila já pendente sem duplicá-la.
            if not outbox_exists:
                migration.execute(
                    """
                    INSERT INTO openclaw_rag_outbox
                        (id, workspace_slug, source_ref, operation, created_at, attempts, last_error, metadata_json)
                    SELECT
                        lower(hex(randomblob(16))), workspace_slug, source_ref,
                        'upsert', CURRENT_TIMESTAMP, 0, NULL, NULL
                    FROM openclaw_rag_documents
                    GROUP BY workspace_slug, source_ref
                    """
                )
            migration.execute(f"PRAGMA user_version={RAG_SQLITE_SCHEMA_VERSION}")
            migration.commit()
            if not _verify_rag_sqlite_schema(migration):
                raise RuntimeError("Migração RAG v3 não produziu o schema/outbox esperados")
        except Exception:
            migration.rollback()
            raise
        finally:
            migration.close()


def _load_sqlalchemy() -> bool:
    """Importa SQLAlchemy e define o ORM no máximo uma vez (thread-safe)."""
    global _SQL_IMPORT_ATTEMPTED, Base, OpenClawDocumentRow, OpenClawRagOutboxRow
    if _SQL_IMPORT_ATTEMPTED:
        return Base is not None
    with _SQL_IMPORT_LOCK:
        if _SQL_IMPORT_ATTEMPTED:
            return Base is not None
        _SQL_IMPORT_ATTEMPTED = True
        if not HAS_SQLALCHEMY:
            return False
        try:
            Base, OpenClawDocumentRow, OpenClawRagOutboxRow = _define_orm()
        except ImportError:  # pragma: no cover - instalação quebrada
            Base, OpenClawDocumentRow, OpenClawRagOutboxRow = None, None, None
        return Base is not None


def _fallback_embed(text_input: str, dims: int = 128) -> list[float]:
    """Vetorização determinística local quando o modelo SentenceTransformers ainda não foi carregado."""
    vec = [0.0] * dims
    tokens = TOKEN_RE.findall(text_input.lower())
    if not tokens:
        return vec
    for tok in tokens:
        digest = hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest()
        bucket = int.from_bytes(digest[:4], "little") % dims
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vec[bucket] += sign
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 6) for v in vec]


def _canonical_vector_hits(
    ids: list[str],
    documents: list[str],
    metadatas: list[dict[str, Any] | None],
    distances: list[float],
    canonical_ids: set[str],
) -> list[dict[str, Any]]:
    """Descarta vetores que já não existem no catálogo SQLite canônico."""
    hits: list[dict[str, Any]] = []
    for chunk_id, document, metadata, distance in zip(ids, documents, metadatas, distances):
        if chunk_id not in canonical_ids:
            continue
        meta = metadata or {}
        hits.append(
            {
                "chunk_id": chunk_id,
                "source_ref": str(meta.get("source_ref", "MEMORY.md")),
                "heading": str(meta.get("heading", "Geral")),
                "category": str(meta.get("category", "geral")),
                "snippet": document[:480],
                "score": max(0.0, round(1.0 - float(distance), 4)),
            }
        )
    return hits


def _chunk_markdown(content: str, max_chars: int = 1200, overlap: int = 180) -> list[dict[str, str]]:
    """Fatia documentos Markdown preservando cabeçalhos OpenClaw (## / ###)."""
    sections: list[tuple[str, str]] = []
    heading = "Geral"
    buf: list[str] = []
    for line in content.splitlines():
        if line.lstrip().startswith("#"):
            if buf:
                sections.append((heading, "\n".join(buf).strip()))
                buf = []
            heading = line.lstrip("#").strip() or "Seção"
            buf.append(line)
        else:
            buf.append(line)
    if buf:
        sections.append((heading, "\n".join(buf).strip()))

    chunks: list[dict[str, str]] = []
    for sec_heading, body in sections:
        if not body:
            continue
        if len(body) <= max_chars:
            chunks.append({"heading": sec_heading, "text": body})
            continue
        start = 0
        while start < len(body):
            end = min(len(body), start + max_chars)
            piece = body[start:end].strip()
            if piece:
                chunks.append({"heading": sec_heading, "text": piece})
            if end >= len(body):
                break
            start = max(0, end - overlap)
    return chunks


class OpenClawVectorStore:
    """Camada unificada SQLAlchemy + ChromaDB + SentenceTransformers compatível com OpenClaw."""

    def __init__(self) -> None:
        self._chroma_client: Any = None
        self._engine: Any = None
        self._session_factory: Any = None
        self._sql_lock = threading.Lock()
        self._chroma_lock = threading.Lock()
        self._outbox_lock = threading.Lock()
        self._sql_ready = False
        self._chroma_ready = False

    # -- inicialização lazy (thread-safe) ---------------------------------

    def initialize_sql_storage(self) -> None:
        """Inicializa e migra o SQLite RAG sem abrir o ChromaDB."""
        self._ensure_sql()

    def _ensure_sql(self) -> None:
        if self._sql_ready:
            return
        with self._sql_lock:
            if self._sql_ready:
                return
            self._init_sql()
            self._sql_ready = True

    def _ensure_chroma(self) -> None:
        if self._chroma_ready:
            return
        with self._chroma_lock:
            if self._chroma_ready:
                return
            self._init_chroma()
            self._chroma_ready = True

    def _ensure_storage(self) -> None:
        self._ensure_sql()
        try:
            self._ensure_chroma()
        except Exception:
            # O catálogo SQLite continua disponível; a outbox mantém a
            # sincronização pendente para recuperação quando o Chroma voltar.
            return
        if self._chroma_client is not None and self._session_factory is not None:
            self._reconcile_pending()

    def _init_sql(self) -> None:
        if not _load_sqlalchemy():
            return
        from sqlalchemy import create_engine, text
        from sqlalchemy.orm import sessionmaker

        db_url = settings.database_url
        sqlite_path = _sqlite_file_from_url(db_url)
        if sqlite_path is not None:
            sqlite_path.parent.mkdir(parents=True, exist_ok=True)
            _prepare_rag_sqlite_schema(sqlite_path)
        self._engine = create_engine(db_url, future=True, pool_pre_ping=True)
        Base.metadata.create_all(self._engine)
        if db_url.startswith("sqlite"):
            import sqlite3

            if sqlite_path is not None:
                verify = sqlite3.connect(str(sqlite_path), timeout=5.0)
                try:
                    verify.execute("PRAGMA busy_timeout=5000")
                    verify.execute("PRAGMA journal_mode=WAL")
                    if not _verify_rag_sqlite_schema(verify):
                        raise RuntimeError("RAG SQLite não corresponde ao schema v3 após inicialização")
                    verify.execute(f"PRAGMA user_version={RAG_SQLITE_SCHEMA_VERSION}")
                    verify.commit()
                finally:
                    verify.close()
            else:
                with self._engine.connect() as conn:
                    conn.execute(text(f"PRAGMA user_version={RAG_SQLITE_SCHEMA_VERSION};"))
                    conn.commit()
        self._session_factory = sessionmaker(bind=self._engine, expire_on_commit=False)

    def _init_chroma(self) -> None:
        if not HAS_CHROMADB:
            return
        try:
            import chromadb
            from chromadb.config import Settings as ChromaSettings
        except ImportError:  # pragma: no cover - instalação quebrada
            return
        settings.chroma_persist_dir.mkdir(parents=True, exist_ok=True)
        # O worker promete não acessar rede externa: desliga a telemetria do
        # ChromaDB (que por padrão envia eventos ao PostHog).
        self._chroma_client = chromadb.PersistentClient(
            path=str(settings.chroma_persist_dir),
            settings=ChromaSettings(anonymized_telemetry=False),
        )

    # -- embeddings -------------------------------------------------------

    def embed_texts(self, texts: list[str]) -> list[list[float]]:
        embedder = embedding_runtime.get_embedder()
        if embedder is not None:
            vectors = embedder.encode(texts, normalize_embeddings=True)
            return [v.tolist() for v in vectors]
        return [_fallback_embed(t) for t in texts]

    def _collection_for(self, workspace_slug: str) -> Any:
        self._ensure_chroma()
        if self._chroma_client is None:
            return None
        safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", workspace_slug).strip("_") or "default"
        return self._chroma_client.get_or_create_collection(
            name=f"calmon_openclaw_{safe_slug}",
            metadata={"hnsw:space": "cosine"},
        )

    def ingest_document(
        self,
        *,
        workspace_slug: str,
        source_ref: str,
        content: str,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        chunks = _chunk_markdown(
            content,
            max_chars=settings.chunk_size_chars,
            overlap=settings.chunk_overlap_chars,
        )
        if not chunks:
            return {"workspace_slug": workspace_slug, "source_ref": source_ref, "chunks_indexed": 0}

        self._ensure_storage()
        texts = [c["text"] for c in chunks]
        # Com SQLite ativo, a outbox fará o embedding durante a reconciliação;
        # evita calcular vetores antes do commit e repetir o trabalho.
        embeddings = self.embed_texts(texts) if self._session_factory is None else []
        now = datetime.now(timezone.utc)
        ids: list[str] = []
        metadatas: list[dict[str, Any]] = []

        for idx, chunk in enumerate(chunks):
            chunk_hash = hashlib.sha256(f"{workspace_slug}:{source_ref}:{idx}:{chunk['text']}".encode("utf-8")).hexdigest()
            chunk_id = f"chk_{chunk_hash[:24]}"
            ids.append(chunk_id)
            meta = {
                "workspace_slug": workspace_slug,
                "source_ref": source_ref,
                "heading": chunk["heading"],
                "chunk_index": idx,
                **(metadata or {}),
            }
            metadatas.append(meta)

        outbox_event_id = uuid.uuid4().hex if self._session_factory is not None else None
        if self._session_factory is not None:
            with self._session_factory() as session:
                session.query(OpenClawDocumentRow).filter(
                    OpenClawDocumentRow.workspace_slug == workspace_slug,
                    OpenClawDocumentRow.source_ref == source_ref,
                ).delete()
                for cid, chunk in zip(ids, chunks):
                    session.add(
                        OpenClawDocumentRow(
                            id=cid,
                            workspace_slug=workspace_slug,
                            source_ref=source_ref,
                            heading=chunk["heading"],
                            content=chunk["text"],
                            content_hash=hashlib.sha256(chunk["text"].encode("utf-8")).hexdigest(),
                            token_estimate=max(1, len(chunk["text"]) // 4),
                            created_at=now,
                        )
                    )
                session.add(
                    OpenClawRagOutboxRow(
                        id=outbox_event_id,
                        workspace_slug=workspace_slug,
                        source_ref=source_ref,
                        operation="upsert",
                        created_at=now,
                        metadata_json=json.dumps(metadata or {}, ensure_ascii=False, separators=(",", ":")),
                    )
                )
                session.commit()
            self._reconcile_pending()

        try:
            collection = self._collection_for(workspace_slug)
        except Exception:
            collection = None
        if collection is not None and self._session_factory is None:
            collection.delete(where={"source_ref": source_ref})
            collection.upsert(ids=ids, documents=texts, embeddings=embeddings, metadatas=metadatas)

        sync_pending = False
        if outbox_event_id is not None:
            with self._session_factory() as session:
                sync_pending = session.get(OpenClawRagOutboxRow, outbox_event_id) is not None

        return {
            "workspace_slug": workspace_slug,
            "source_ref": source_ref,
            "chunks_indexed": len(chunks),
            "vector_backend": (
                "chromadb" if collection is not None and not sync_pending else
                "sqlite_outbox_pending" if self._session_factory is not None else
                "local_hash"
            ),
            "vector_sync_pending": sync_pending,
            "embedding_model": settings.embedding_model if HAS_SENTENCE_TRANSFORMERS else "deterministic-128d",
        }

    def delete_document(self, *, workspace_slug: str, source_ref: str) -> dict[str, Any]:
        """Remove todas as partes de uma fonte do SQLite e do índice Chroma."""
        self._ensure_storage()
        deleted_chunks = 0
        if self._session_factory is not None:
            now = datetime.now(timezone.utc)
            with self._session_factory() as session:
                deleted_chunks = (
                    session.query(OpenClawDocumentRow)
                    .filter(
                        OpenClawDocumentRow.workspace_slug == workspace_slug,
                        OpenClawDocumentRow.source_ref == source_ref,
                    )
                    .delete(synchronize_session=False)
                )
                session.add(
                    OpenClawRagOutboxRow(
                        id=uuid.uuid4().hex,
                        workspace_slug=workspace_slug,
                        source_ref=source_ref,
                        operation="delete",
                        created_at=now,
                    )
                )
                session.commit()
            self._reconcile_pending()

        try:
            collection = self._collection_for(workspace_slug)
        except Exception:
            collection = None
        if collection is not None and self._session_factory is None:
            collection.delete(where={"source_ref": source_ref})

        return {
            "workspace_slug": workspace_slug,
            "source_ref": source_ref,
            "chunks_deleted": deleted_chunks,
        }

    def _reconcile_pending(self, limit: int = 10) -> int:
        """Aplica a outbox SQLite no Chroma; operações repetidas são idempotentes."""
        if self._session_factory is None or self._chroma_client is None:
            return 0
        processed = 0
        with self._outbox_lock:
            with self._session_factory() as session:
                pending = (
                    session.query(OpenClawRagOutboxRow)
                    .order_by(OpenClawRagOutboxRow.created_at, OpenClawRagOutboxRow.id)
                    .limit(max(1, min(500, limit)))
                    .all()
                )
                events = [
                    (item.id, item.workspace_slug, item.source_ref, item.metadata_json)
                    for item in pending
                ]

            for event_id, workspace_slug, source_ref, metadata_json in events:
                try:
                    with self._session_factory() as session:
                        rows = (
                            session.query(OpenClawDocumentRow)
                            .filter(
                                OpenClawDocumentRow.workspace_slug == workspace_slug,
                                OpenClawDocumentRow.source_ref == source_ref,
                            )
                            .order_by(OpenClawDocumentRow.id)
                            .all()
                        )
                        canonical = [
                            (row.id, row.content, row.heading)
                            for row in rows
                        ]

                    collection = self._collection_for(workspace_slug)
                    if collection is None:
                        break
                    # Remove chunks antigos antes do upsert. Isso também limpa
                    # chunks que deixaram de existir após uma resegmentação.
                    collection.delete(where={"source_ref": source_ref})
                    if canonical:
                        texts = [content for _, content, _ in canonical]
                        embeddings = self.embed_texts(texts)
                        try:
                            source_metadata = json.loads(metadata_json or "{}")
                        except (TypeError, ValueError):
                            source_metadata = {}
                        if not isinstance(source_metadata, dict):
                            source_metadata = {}
                        metadatas = [
                            {
                                "workspace_slug": workspace_slug,
                                "source_ref": source_ref,
                                "heading": heading,
                                **source_metadata,
                            }
                            for _, _, heading in canonical
                        ]
                        collection.upsert(
                            ids=[chunk_id for chunk_id, _, _ in canonical],
                            documents=texts,
                            embeddings=embeddings,
                            metadatas=metadatas,
                        )

                    with self._session_factory() as session:
                        event = session.get(OpenClawRagOutboxRow, event_id)
                        if event is not None:
                            session.delete(event)
                            session.commit()
                    processed += 1
                except Exception as exc:
                    # Mantém o evento pendente; uma falha depois do upsert e
                    # antes do ack será repetida com delete+upsert idempotentes.
                    with self._session_factory() as session:
                        event = session.get(OpenClawRagOutboxRow, event_id)
                        if event is not None:
                            event.attempts = int(event.attempts or 0) + 1
                            event.last_error = str(exc)[:1000]
                            session.commit()
                    break
        return processed

    def query(
        self,
        *,
        workspace_slug: str,
        query_text: str,
        top_k: int = 6,
    ) -> list[dict[str, Any]]:
        limit = max(1, min(20, top_k))
        self._ensure_storage()
        try:
            collection = self._collection_for(workspace_slug)
        except Exception:
            collection = None

        # SQLite é o catálogo documental canônico. Chroma pode ficar
        # temporariamente atrás após uma falha entre o commit SQL e o upsert
        # vetorial; nunca devolvemos chunks que já não existem no SQLite.
        canonical_rows = []
        canonical_ids: set[str] | None = None
        if self._session_factory is not None:
            with self._session_factory() as session:
                canonical_rows = (
                    session.query(OpenClawDocumentRow)
                    .filter(OpenClawDocumentRow.workspace_slug == workspace_slug)
                    .all()
                )
            canonical_ids = {row.id for row in canonical_rows}

        if collection is not None and canonical_ids is not None and collection.count() > 0:
            q_vec = self.embed_texts([query_text])[0]
            res = collection.query(query_embeddings=[q_vec], n_results=min(limit, collection.count()))
            docs = (res.get("documents") or [[]])[0]
            metas = (res.get("metadatas") or [[]])[0]
            dists = (res.get("distances") or [[]])[0]
            ids = (res.get("ids") or [[]])[0]
            hits = _canonical_vector_hits(ids, docs, metas, dists, canonical_ids)
            if hits:
                return hits

        if self._session_factory is not None:
            q_tokens = set(TOKEN_RE.findall(query_text.lower()))
            rows = canonical_rows
            scored: list[dict[str, Any]] = []
            for row in rows:
                r_tokens = set(TOKEN_RE.findall(row.content.lower()))
                overlap = len(q_tokens & r_tokens) / max(1, len(q_tokens))
                if overlap > 0:
                    scored.append(
                        {
                            "chunk_id": row.id,
                            "source_ref": row.source_ref,
                            "heading": row.heading,
                            "snippet": row.content[:480],
                            "score": round(overlap, 4),
                        }
                    )
            scored.sort(key=lambda item: item["score"], reverse=True)
            return scored[:limit]

        return []

    def sync_openclaw_markdown_dir(self, workspace_slug: str, base_dir: Path) -> dict[str, Any]:
        """Sincroniza SOUL.md, MEMORY.md e USER.md confinados ao diretório OpenClaw."""
        resolved_base = base_dir.resolve()
        synced: list[dict[str, Any]] = []
        for filename in ALLOWED_OPENCLAW_FILES:
            original = resolved_base / filename
            # Não seguir symlinks: a sincronização deve permanecer confinada
            # ao diretório OpenClaw em Windows, Linux e macOS.
            if original.is_symlink():
                continue
            candidate = original.resolve()
            try:
                candidate.relative_to(resolved_base)
            except ValueError:
                continue
            if not candidate.is_file():
                continue
            content = candidate.read_text(encoding="utf-8")
            synced.append(
                self.ingest_document(
                    workspace_slug=workspace_slug,
                    source_ref=filename,
                    content=content,
                    metadata={"openclaw_file": filename},
                )
            )
        return {
            "workspace_slug": workspace_slug,
            "files_synced": len(synced),
            "details": synced,
        }

    def diagnostics(self) -> dict[str, Any]:
        # Não inicializa banco/ChromaDB/modelo: apenas flags de disponibilidade.
        return {
            "sqlalchemy_available": HAS_SQLALCHEMY,
            "chromadb_available": HAS_CHROMADB,
            "sentence_transformers_available": HAS_SENTENCE_TRANSFORMERS,
            "embedding_model": settings.embedding_model,
            "chroma_persist_dir": str(settings.chroma_persist_dir),
        }
