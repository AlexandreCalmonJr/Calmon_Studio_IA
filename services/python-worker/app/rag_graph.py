"""Grafo RAG com LangChain & LangGraph compatível com memória OpenClaw/Hermes."""

from __future__ import annotations

import re
import threading
from typing import Any, TypedDict

from . import embedding_runtime
from .vector_store import OpenClawVectorStore

HAS_LANGGRAPH = embedding_runtime.module_available("langgraph")


class RagWorkflowState(TypedDict, total=False):
    workspace_slug: str
    query: str
    top_k: int
    retrieved_chunks: list[dict[str, Any]]
    context_markdown: str
    extracted_facts: list[dict[str, Any]]


USER_PREF_RE = re.compile(
    r"\b(prefir|gosto|sempre me|meu nome|meu email|meu hor[aá]rio|portugu[eê]s|idioma)\b",
    re.IGNORECASE,
)


def extract_hermes_facts(transcript: str) -> list[dict[str, Any]]:
    """Classifica sentenças duráveis em camadas 'user' (preferências) e 'memory' (técnico)."""
    sentences = [s.strip() for s in re.split(r"[.!?\n]+", transcript) if len(s.strip()) >= 16]
    facts: list[dict[str, Any]] = []
    for sentence in sentences[:12]:
        scope = "user" if USER_PREF_RE.search(sentence) else "memory"
        words = [w.lower() for w in re.findall(r"[a-zA-Z0-9À-ÿ_-]{4,}", sentence)]
        tags = list(dict.fromkeys(words))[:4]
        facts.append(
            {
                "scope": scope,
                "title": sentence[:72].rstrip(" ,;:"),
                "content": sentence,
                "tags": tags,
                "confidence": 0.9 if scope == "user" else 0.85,
            }
        )
    return facts


class OpenClawRagGraph:
    """Pipeline LangGraph: retrieve -> assemble_context -> extract_facts.

    O grafo é compilado na primeira execução (lazy, thread-safe); até lá o
    import do LangGraph e a compilação não custam memória no startup.
    """

    def __init__(self, store: OpenClawVectorStore) -> None:
        self.store = store
        self._compiled: Any = None
        self._compile_attempted = False
        self._lock = threading.Lock()

    def _ensure_compiled(self) -> None:
        if self._compile_attempted:
            return
        with self._lock:
            if self._compile_attempted:
                return
            self._compile_attempted = True
            if not HAS_LANGGRAPH:
                return
            try:
                self._compiled = self._build_graph()
            except Exception:  # instalação incompatível: cai no fluxo sequencial
                self._compiled = None

    def _node_retrieve(self, state: RagWorkflowState) -> RagWorkflowState:
        hits = self.store.query(
            workspace_slug=state.get("workspace_slug", "default"),
            query_text=state.get("query", ""),
            top_k=int(state.get("top_k", 6)),
        )
        return {**state, "retrieved_chunks": hits}

    def _node_assemble_context(self, state: RagWorkflowState) -> RagWorkflowState:
        chunks = state.get("retrieved_chunks") or []
        blocks = [
            f"### [{c['source_ref']} · {c['heading']}] (score {c['score']})\n{c['snippet']}"
            for c in chunks
        ]
        return {**state, "context_markdown": "\n\n".join(blocks)}

    def _build_graph(self) -> Any:
        import warnings

        # langchain_core instala filtros de warning no import; precisamos carregá-lo
        # antes do nosso filtro para que ele não seja sobrescrito.
        import langchain_core  # noqa: F401

        # langgraph 0.2.x cria `Reviver()` sem `allowed_objects`, o que emite um
        # PendingDeprecationWarning com langchain-core >= 0.3.85. Não usamos
        # checkpoint/serializer; silenciamos só esse aviso de importação.
        warnings.filterwarnings(
            "ignore",
            message=r"The default value of `allowed_objects`.*",
            category=PendingDeprecationWarning,
        )
        from langgraph.graph import END, StateGraph

        graph = StateGraph(RagWorkflowState)
        graph.add_node("retrieve", self._node_retrieve)
        graph.add_node("assemble_context", self._node_assemble_context)
        graph.set_entry_point("retrieve")
        graph.add_edge("retrieve", "assemble_context")
        graph.add_edge("assemble_context", END)
        return graph.compile()

    def run(self, *, workspace_slug: str, query: str, top_k: int = 6) -> RagWorkflowState:
        self._ensure_compiled()
        initial: RagWorkflowState = {
            "workspace_slug": workspace_slug,
            "query": query,
            "top_k": top_k,
        }
        if self._compiled is not None:
            return self._compiled.invoke(initial)
        state = self._node_retrieve(initial)
        return self._node_assemble_context(state)

    @property
    def engine_name(self) -> str:
        return "langgraph" if self._compiled is not None else "sequential_fallback"
