"""Configuração isolada dos testes do worker.

Define o diretório de dados e o token ANTES de importar `app.main`, para que os
testes não toquem no banco real do usuário.
"""

from __future__ import annotations

import os
import shutil
import tempfile

_TEST_DATA_DIR = tempfile.mkdtemp(prefix="calmon-worker-test-")
os.environ["PYTHON_WORKER_DATA_DIR"] = _TEST_DATA_DIR
os.environ["INTERNAL_WORKER_TOKEN"] = "test-worker-token"


def pytest_sessionfinish(session, exitstatus) -> None:  # noqa: ANN001
    shutil.rmtree(_TEST_DATA_DIR, ignore_errors=True)
