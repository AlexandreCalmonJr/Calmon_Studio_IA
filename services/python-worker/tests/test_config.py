from __future__ import annotations

import os
from dataclasses import replace
from pathlib import Path

from app import config


def test_project_root_aponta_para_o_repositorio() -> None:
    root = config._project_root()
    assert (root / "services" / "python-worker").is_dir()
    assert (root / "package.json").is_file()


def test_data_dir_padrao_fica_dentro_do_projeto(monkeypatch) -> None:
    monkeypatch.delenv("PYTHON_WORKER_DATA_DIR", raising=False)
    default = config._default_data_dir()
    assert default == config._project_root() / ".calmon-brain" / "python-worker"


def test_data_dir_padrao_respeita_variavel_de_ambiente(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("PYTHON_WORKER_DATA_DIR", str(tmp_path))
    assert config._default_data_dir() == tmp_path.resolve()


def test_resolve_path_relativo_usa_raiz_do_projeto() -> None:
    resolved = config._resolve_path("data/x", Path("ignorado"))
    assert resolved == (config._project_root() / "data" / "x").resolve()


def test_resolve_path_absoluto_e_preservado(tmp_path: Path) -> None:
    target = tmp_path / "absoluto"
    assert config._resolve_path(str(target), Path("ignorado")) == target.resolve()


def test_resolve_path_vazio_usa_default() -> None:
    default = Path("C:/default")
    assert config._resolve_path("", default) == default
    assert config._resolve_path(None, default) == default


def test_sqlite_url_usa_barra_dupla_e_caminho_posix() -> None:
    assert config._sqlite_url(Path("C:/dados/brain.db")) == "sqlite:///C:/dados/brain.db"


def test_token_do_ambiente_tem_precedencia(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("INTERNAL_WORKER_TOKEN", "token-do-ambiente")
    assert config.load_or_create_worker_token(tmp_path) == "token-do-ambiente"


def test_token_e_criado_e_reutilizado(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("INTERNAL_WORKER_TOKEN", raising=False)
    first = config.load_or_create_worker_token(tmp_path)
    assert len(first) == 64
    assert all(char in "0123456789abcdef" for char in first)
    assert (tmp_path / ".worker-token").read_text(encoding="utf-8").strip() == first
    assert config.load_or_create_worker_token(tmp_path) == first


def test_ensure_dirs_cria_estrutura(tmp_path: Path) -> None:
    custom = replace(
        config.settings,
        data_dir=tmp_path / "dados",
        chroma_persist_dir=tmp_path / "chroma",
        openclaw_memory_dir=tmp_path / "memoria",
        database_url=f"sqlite:///{(tmp_path / 'db' / 'brain.db').as_posix()}",
    )
    custom.ensure_dirs()
    assert (tmp_path / "dados").is_dir()
    assert (tmp_path / "chroma").is_dir()
    assert (tmp_path / "memoria").is_dir()
    assert (tmp_path / "db").is_dir()


def test_token_falha_fechado_quando_nao_pode_ler(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("INTERNAL_WORKER_TOKEN", raising=False)

    def deny_read(_self, *args, **kwargs):
        raise PermissionError("leitura negada")

    monkeypatch.setattr(Path, "read_text", deny_read)
    try:
        config.load_or_create_worker_token(tmp_path)
    except RuntimeError as exc:
        assert "Não foi possível ler o token persistente" in str(exc)
    else:
        raise AssertionError("o Worker não deve criar token efêmero após falha de leitura")


def test_token_falha_fechado_quando_nao_pode_persistir(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("INTERNAL_WORKER_TOKEN", raising=False)

    def deny_create(*_args, **_kwargs):
        raise PermissionError("gravação negada")

    # O token é criado com `os.open(..., O_CREAT | O_EXCL)`; simula falha nessa
    # primitiva real de persistência.
    monkeypatch.setattr(os, "open", deny_create)
    try:
        config.load_or_create_worker_token(tmp_path)
    except RuntimeError as exc:
        assert "Não foi possível provisionar o token persistente" in str(exc)
    else:
        raise AssertionError("o Worker não deve iniciar com token não persistido")


def test_token_vazio_existente_falha_fechado(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("INTERNAL_WORKER_TOKEN", raising=False)
    (tmp_path / ".worker-token").write_text("", encoding="utf-8")
    try:
        config.load_or_create_worker_token(tmp_path)
    except RuntimeError as exc:
        assert "está vazio" in str(exc)
    else:
        raise AssertionError("o Worker não deve substituir token existente vazio")


def test_token_rejeita_symlink(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("INTERNAL_WORKER_TOKEN", raising=False)
    target = tmp_path / "target-token"
    target.write_text("token-alheio", encoding="utf-8")
    token_file = tmp_path / ".worker-token"
    try:
        token_file.symlink_to(target)
    except (OSError, NotImplementedError):
        return
    try:
        config.load_or_create_worker_token(tmp_path)
    except RuntimeError as exc:
        assert "symlink" in str(exc)
    else:
        raise AssertionError("o Worker não deve aceitar token via symlink")
