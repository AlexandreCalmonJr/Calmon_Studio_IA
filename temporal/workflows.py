"""Workflow Temporal do pipeline de consulta RAG do Python Worker."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy

with workflow.unsafe.imports_passed_through():
    import activities

RETRY_POLICY = RetryPolicy(maximum_attempts=5)


@workflow.defn
class RagQueryWorkflow:
    """Consulta RAG durável: retrieve_chunks -> assemble_context -> extract_facts."""

    @workflow.run
    async def run(self, request: dict[str, Any]) -> dict[str, Any]:
        retrieved = await workflow.execute_activity(
            activities.retrieve_chunks,
            request,
            start_to_close_timeout=timedelta(minutes=10),
            retry_policy=RETRY_POLICY,
        )
        assembled = await workflow.execute_activity(
            activities.assemble_context,
            {"retrieved_chunks": list(retrieved.get("hits") or [])},
            start_to_close_timeout=timedelta(minutes=1),
            retry_policy=RETRY_POLICY,
        )
        extracted = await workflow.execute_activity(
            activities.extract_facts,
            {"transcript": str(assembled.get("context_markdown") or "")},
            start_to_close_timeout=timedelta(minutes=1),
            retry_policy=RETRY_POLICY,
        )
        return {
            "workspace_slug": str(retrieved.get("workspace_slug") or ""),
            "query": str(request.get("query") or ""),
            "hits": list(retrieved.get("hits") or []),
            "context_markdown": str(assembled.get("context_markdown") or ""),
            "facts": list(extracted.get("facts") or []),
            "facts_count": int(extracted.get("count") or 0),
        }