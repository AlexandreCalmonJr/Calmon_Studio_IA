"""Fila assíncrona em memória para tarefas longas do Worker Python (PY-11)."""

from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import threading
import time
from typing import Any, Callable
import uuid


@dataclass
class JobRecord:
    job_id: str
    type: str
    status: str = "queued"
    progress: int = 0
    result: dict[str, Any] | None = None
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)

    def to_dict(self) -> dict[str, Any]:
        return {
            "job_id": self.job_id,
            "type": self.type,
            "status": self.status,
            "progress": self.progress,
            "result": self.result,
            "error": self.error,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


class JobQueueManager:
    """Gerencia até `max_records` jobs em memória com ThreadPoolExecutor."""

    def __init__(self, max_workers: int = 2, max_records: int = 200) -> None:
        self._executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="py-job")
        self._max_workers = max_workers
        self._max_records = max_records
        self._lock = threading.Lock()
        self._jobs: OrderedDict[str, JobRecord] = OrderedDict()

    def submit(
        self,
        job_type: str,
        fn: Callable[[], dict[str, Any]],
    ) -> dict[str, Any]:
        job_id = f"job_{uuid.uuid4().hex[:16]}"
        record = JobRecord(job_id=job_id, type=job_type)
        with self._lock:
            self._jobs[job_id] = record
            while len(self._jobs) > self._max_records:
                self._jobs.popitem(last=False)

        def _runner() -> None:
            with self._lock:
                record.status = "running"
                record.progress = 10
                record.updated_at = time.time()
            try:
                output = fn()
                with self._lock:
                    record.status = "completed"
                    record.progress = 100
                    record.result = output
                    record.updated_at = time.time()
            except Exception as exc:  # pragma: no cover - erro tratado
                with self._lock:
                    record.status = "failed"
                    record.progress = 100
                    record.error = str(exc)
                    record.updated_at = time.time()

        self._executor.submit(_runner)
        return {"job_id": job_id, "type": job_type, "status": "queued"}

    def get(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            record = self._jobs.get(job_id)
            return record.to_dict() if record else None

    def stats(self) -> dict[str, Any]:
        """Retrato da fila em memória para diagnóstico (P-04).

        `queued` conta jobs aceitos que ainda não começaram; `running` conta os
        que estão ocupando uma thread do pool. Como o histórico é limitado a
        `max_records`, os totais refletem apenas os registros retidos.
        """
        with self._lock:
            counts: dict[str, int] = {}
            for record in self._jobs.values():
                counts[record.status] = counts.get(record.status, 0) + 1
            tracked = len(self._jobs)

        return {
            "max_workers": self._max_workers,
            "max_records": self._max_records,
            "tracked_jobs": tracked,
            "queued": counts.get("queued", 0),
            "running": counts.get("running", 0),
            "completed": counts.get("completed", 0),
            "failed": counts.get("failed", 0),
        }

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)

