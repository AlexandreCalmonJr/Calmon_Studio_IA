"""Starter do pipeline de consulta RAG (executa as atividades reais do worker)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

_PROJECT_ROOT = Path(__file__).resolve().parent.parent
_VENV_DIR = _PROJECT_ROOT / ".venv"
_VENV_PYTHON = _VENV_DIR / ("Scripts/python.exe" if os.name == "nt" else "bin/python")

try:
    import temporalio  # noqa: F401
except ImportError:
    if (
        os.path.normcase(os.path.abspath(sys.prefix)) != os.path.normcase(str(_VENV_DIR))
        and _VENV_PYTHON.exists()
    ):
        raise SystemExit(subprocess.call([str(_VENV_PYTHON), *sys.argv], cwd=str(_PROJECT_ROOT)))
    raise

import asyncio
import json
from datetime import datetime, timezone

from temporalio.client import Client
from temporalio.envconfig import ClientConfig

import workflows

TASK_QUEUE = "calmon-rag-query"


async def main() -> None:
    config = ClientConfig.load_client_connect_config()
    config.setdefault("target_host", "localhost:7233")
    client = await Client.connect(**config)
    request = {
        "workspace_slug": "default",
        "query": "Quais são as preferências do usuário?",
        "top_k": 6,
    }
    workflow_id = f"rag-query-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}"
    handle = await client.start_workflow(
        workflows.RagQueryWorkflow.run,
        request,
        id=workflow_id,
        task_queue=TASK_QUEUE,
    )
    print(f"Workflow iniciado: {workflow_id}", flush=True)
    result = await handle.result()
    print(json.dumps(result, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    asyncio.run(main())