"""Worker Temporal do pipeline de consulta RAG (requer o app instalado)."""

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
from concurrent.futures import ThreadPoolExecutor

from temporalio.client import Client
from temporalio.envconfig import ClientConfig
from temporalio.worker import Worker

import activities
import workflows

TASK_QUEUE = "calmon-rag-query"


async def main() -> None:
    config = ClientConfig.load_client_connect_config()
    config.setdefault("target_host", "localhost:7233")
    client = await Client.connect(**config)
    with ThreadPoolExecutor(max_workers=4) as activity_executor:
        worker = Worker(
            client,
            task_queue=TASK_QUEUE,
            workflows=[workflows.RagQueryWorkflow],
            activities=[
                activities.retrieve_chunks,
                activities.assemble_context,
                activities.extract_facts,
            ],
            activity_executor=activity_executor,
        )
        print(f"Worker Temporal ativo em '{TASK_QUEUE}' (Ctrl+C para parar).", flush=True)
        await worker.run()


if __name__ == "__main__":
    asyncio.run(main())