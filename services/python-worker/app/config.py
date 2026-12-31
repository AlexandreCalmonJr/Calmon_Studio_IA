"""Configurações centralizadas do Worker Python (variáveis de ambiente apenas no servidor).

Os caminhos padrão são derivados da raiz do repositório, não de `/app/...`.
Isso evita que o worker rode no Windows gravando em `\\app\\storage` (caminho
relativo à unidade atual) quando não há container.
"""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path


def _project_root() -> Path:
    # <repo>/services/python-worker/app/config.py -> <repo>
    return Path(__file__).resolve().parents[3]


def _default_data_dir() -> Path:
    explicit = os.getenv("PYTHON_WORKER_DATA_DIR", "").strip()
    if explicit:
        return Path(explicit).expanduser().resolve()
    return _project_root() / ".calmon-brain" / "python-worker"


def _resolve_path(value: str | None, default: Path) -> Path:
    """Resolve caminho relativo à raiz do projeto; absoluto é respeitado."""
    raw = (value or "").strip()
    if not raw:
        return default
    candidate = Path(raw).expanduser()
    if not candidate.is_absolute():
        candidate = _project_root() / candidate
    return candidate.resolve()


def _sqlite_url(db_path: Path) -> str:
    # SQLAlchemy aceita `sqlite:///C:/...` no Windows e `sqlite:////...` no POSIX.
    return f"sqlite:///{db_path.as_posix()}"


DATA_DIR = _default_data_dir()
DEFAULT_DB_PATH = DATA_DIR / "brain_rag.db"
DEFAULT_CHROMA_DIR = DATA_DIR / "chroma"
DEFAULT_MEMORY_DIR = DATA_DIR / "workspaces" / "default"
TOKEN_FILE = DATA_DIR / ".worker-token"


def load_or_create_worker_token(data_dir: Path = DATA_DIR) -> str:
    """Resolve um token interno persistente compartilhado com o supervisor Rust.

    Um token efêmero é inseguro neste contrato: o cliente Rust não consegue
    adivinhar o valor gerado pelo Worker. Falhas de leitura/gravação, symlink
    ou verificação de persistência interrompem o startup em vez de degradar
    silenciosamente para uma credencial divergente.
    """
    from_env = os.getenv("INTERNAL_WORKER_TOKEN", "").strip()
    if from_env:
        return from_env

    token_file = data_dir / ".worker-token"
    if token_file.is_symlink():
        raise RuntimeError("O arquivo de token do Python Worker não pode ser um symlink.")

    try:
        existing = token_file.read_text(encoding="utf-8").strip()
        if existing:
            return existing
    except FileNotFoundError:
        pass
    except OSError as exc:
        raise RuntimeError(
            f"Não foi possível ler o token persistente do Python Worker: {exc}"
        ) from exc

    token_file.parent.mkdir(parents=True, exist_ok=True)
    token = secrets.token_hex(32)
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    try:
        # O_EXCL impede que dois processos substituam tokens um do outro.
        # Em POSIX, o arquivo nasce com permissão 0600; no Windows, herda a ACL
        # do diretório de dados (a ACL explícita ainda depende do empacotador).
        descriptor = os.open(token_file, flags, 0o600)
    except FileExistsError:
        if token_file.is_symlink():
            raise RuntimeError("O arquivo de token do Python Worker não pode ser um symlink.")
        try:
            existing = token_file.read_text(encoding="utf-8").strip()
        except OSError as exc:
            raise RuntimeError(
                f"Não foi possível ler o token concorrente do Python Worker: {exc}"
            ) from exc
        if not existing:
            raise RuntimeError("O arquivo concorrente de token do Python Worker está vazio.")
        return existing
    except OSError as exc:
        raise RuntimeError(
            f"Não foi possível provisionar o token persistente do Python Worker: {exc}"
        ) from exc

    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as token_stream:
            token_stream.write(f"{token}\n")
            token_stream.flush()
            os.fsync(token_stream.fileno())
    except OSError as exc:
        try:
            token_file.unlink(missing_ok=True)
        except OSError:
            pass
        raise RuntimeError(
            f"Não foi possível provisionar o token persistente do Python Worker: {exc}"
        ) from exc
    return token

@dataclass(frozen=True)
class WorkerSettings:
    service_name: str = "calmon-python-worker"
    port: int = int(os.getenv("PYTHON_WORKER_PORT", "8001"))
    data_dir: Path = DATA_DIR
    database_url: str = (
        os.getenv("DATABASE_URL", "").strip() or _sqlite_url(DEFAULT_DB_PATH)
    )
    chroma_persist_dir: Path = _resolve_path(
        os.getenv("CHROMA_PERSIST_DIR"), DEFAULT_CHROMA_DIR
    )
    openclaw_memory_dir: Path = _resolve_path(
        os.getenv("OPENCLAW_MEMORY_DIR"), DEFAULT_MEMORY_DIR
    )
    embedding_model: str = os.getenv(
        "EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2"
    )
    internal_worker_token: str = load_or_create_worker_token()
    chunk_size_chars: int = int(os.getenv("RAG_CHUNK_SIZE", "1200"))
    chunk_overlap_chars: int = int(os.getenv("RAG_CHUNK_OVERLAP", "180"))
    max_request_bytes: int = int(os.getenv("PYTHON_WORKER_MAX_BODY_BYTES", str(16 * 1024 * 1024)))

    def ensure_dirs(self) -> None:
        """Cria diretórios de dados antes de abrir SQLite/ChromaDB."""
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.chroma_persist_dir.mkdir(parents=True, exist_ok=True)
        self.openclaw_memory_dir.mkdir(parents=True, exist_ok=True)
        if self.database_url.startswith("sqlite:///"):
            raw_path = self.database_url.replace("sqlite:///", "", 1)
            Path(raw_path).parent.mkdir(parents=True, exist_ok=True)

    def configured_providers(self) -> dict[str, bool]:
        """Informa apenas presença booleana de chaves externas configuradas no ambiente."""
        return {
            "openai": bool(os.getenv("OPENAI_API_KEY", "").strip()),
            "anthropic": bool(os.getenv("ANTHROPIC_API_KEY", "").strip()),
            "deepseek": bool(os.getenv("DEEPSEEK_API_KEY", "").strip()),
            "groq": bool(os.getenv("GROQ_API_KEY", "").strip()),
            "openrouter": bool(os.getenv("OPENROUTER_API_KEY", "").strip()),
            "gemini": bool(os.getenv("GEMINI_API_KEY", "").strip()),
            "ollama": bool(os.getenv("OLLAMA_HOST", "").strip()),
        }


settings = WorkerSettings()
