import { API_BASE, getBackendWsUrl, handleApiResponse } from './client';
import { apiFetch } from '../chat/sessionTransport';
import type {
  AssistantPeer,
  AssistantRelayMessage,
  BrainLayer,
  BrainMemoryItem,
  BrainSearchHit,
  SharedAssetTransfer,
} from '../brain/secondBrain';

export interface BrainOverviewResponse {
  memories: BrainSearchHit[];
  counts: {
    total: number;
    private: number;
    agent: number;
    household: number;
    pinned: number;
  };
  auto_distill_enabled: boolean;
}

export async function fetchBrainMemories(params?: {
  q?: string;
  layer?: BrainLayer | 'all';
  agent_role?: string;
  pinned_only?: boolean;
}): Promise<BrainOverviewResponse> {
  const sp = new URLSearchParams();
  if (params?.q) sp.set('q', params.q);
  if (params?.layer && params.layer !== 'all') sp.set('layer', params.layer);
  if (params?.agent_role && params.agent_role !== 'all') sp.set('agent_role', params.agent_role);
  if (params?.pinned_only) sp.set('pinned_only', 'true');
  const qs = sp.toString();
  const res = await apiFetch(`${API_BASE}/brain/memories${qs ? `?${qs}` : ''}`);
  return handleApiResponse<BrainOverviewResponse>(res, 'Falha ao carregar o Mapa do Cérebro.');
}

export async function createBrainMemory(payload: {
  title: string;
  content: string;
  layer: BrainLayer;
  agent_role?: string | null;
  agent_name?: string | null;
  source_kind?: string;
  source_label?: string;
  source_url?: string | null;
  tags?: string[];
  pinned?: boolean;
}): Promise<BrainMemoryItem> {
  const res = await apiFetch(`${API_BASE}/brain/memories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleApiResponse<BrainMemoryItem>(res, 'Falha ao gravar memória no Segundo Cérebro.');
}

export async function distillToBrain(payload: {
  prompt: string;
  answer: string;
  agent_role?: string;
  agent_name?: string;
  layer?: BrainLayer;
  sources?: Array<{ title?: string; url: string }>;
}): Promise<BrainMemoryItem> {
  const res = await apiFetch(`${API_BASE}/brain/distill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleApiResponse<BrainMemoryItem>(res, 'Falha ao destilar conhecimento para o Cérebro.');
}

export async function updateBrainMemory(
  id: string,
  patch: Partial<{
    title: string;
    content: string;
    layer: BrainLayer;
    pinned: boolean;
    tags: string[];
  }>
): Promise<BrainMemoryItem> {
  const res = await apiFetch(`${API_BASE}/brain/memories/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return handleApiResponse<BrainMemoryItem>(res, 'Falha ao atualizar memória.');
}

export async function deleteBrainMemory(id: string): Promise<{ deleted: boolean }> {
  const res = await apiFetch(`${API_BASE}/brain/memories/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return handleApiResponse<{ deleted: boolean }>(res, 'Falha ao esquecer memória.');
}

export async function setBrainAutoDistill(enabled: boolean): Promise<{ auto_distill_enabled: boolean }> {
  const res = await apiFetch(`${API_BASE}/brain/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ auto_distill_enabled: enabled }),
  });
  return handleApiResponse<{ auto_distill_enabled: boolean }>(
    res,
    'Falha ao atualizar auto-destilação.'
  );
}

export interface AssistantFederationState {
  peers: AssistantPeer[];
  messages: AssistantRelayMessage[];
  shared_assets: SharedAssetTransfer[];
  household_memories_count: number;
}

export async function fetchAssistantFederation(): Promise<AssistantFederationState> {
  const res = await apiFetch(`${API_BASE}/assistants/federation`);
  return handleApiResponse<AssistantFederationState>(
    res,
    'Falha ao carregar os assistentes conectados da casa.'
  );
}

export async function sendAssistantRelayMessage(payload: {
  from_assistant?: string;
  to_peer_id: string;
  content: string;
  save_to_household_brain?: boolean;
}): Promise<{ message: AssistantRelayMessage; reply?: AssistantRelayMessage; memory?: BrainMemoryItem }> {
  const res = await apiFetch(`${API_BASE}/assistants/relay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleApiResponse(res, 'Falha ao enviar recado entre assistentes.');
}

export async function shareAssetWithPeer(payload: {
  kind: 'agent' | 'workflow' | 'context_set';
  asset_id: string;
  asset_name: string;
  summary: string;
  from_assistant?: string;
  to_peer_id: string;
}): Promise<SharedAssetTransfer> {
  const res = await apiFetch(`${API_BASE}/assistants/share-asset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleApiResponse<SharedAssetTransfer>(res, 'Falha ao compartilhar item com o outro assistente.');
}

export async function acceptSharedAsset(transferId: string): Promise<{ transfer: SharedAssetTransfer; installed_name: string }> {
  const res = await apiFetch(`${API_BASE}/assistants/shared-assets/${encodeURIComponent(transferId)}/accept`, {
    method: 'POST',
  });
  return handleApiResponse(res, 'Falha ao aceitar item compartilhado.');
}

export async function togglePeerSharedMemory(peerId: string, enabled: boolean): Promise<AssistantPeer> {
  const res = await apiFetch(`${API_BASE}/assistants/peers/${encodeURIComponent(peerId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shared_memory_enabled: enabled }),
  });
  return handleApiResponse<AssistantPeer>(res, 'Falha ao atualizar sincronização de memória.');
}

export interface calmonRealtimeEvent {
  type:
    | 'assistant_message'
    | 'brain_memory_updated'
    | 'shared_asset_received'
    | 'office_agent_event'
    | 'roundtable_started'
    | 'roundtable_turn'
    | 'roundtable_verdict'
    | 'workflow_run_progress'
    | 'sentinel_incident'
    | 'ide_checkpoint_created'
    | 'push_notification'
    | 'assistant_notification'
    | 'companion_update'
    | 'connected';
  payload?: any;
}

type calmonRealtimeSubscriber = (event: calmonRealtimeEvent) => void;

interface calmonRealtimeHub {
  url: string;
  /** Assinantes únicos e quantas assinaturas cada callback possui. */
  subscribers: Map<calmonRealtimeSubscriber, number>;
  ws: WebSocket | null;
  retryTimer: number | null;
  attempt: number;
  authBlocked: boolean;
  visibilityBound: boolean;
  handleVisibilityChange: () => void;
}

/** Uma conexão WebSocket por origem/URL, compartilhada por todos os call sites. */
const calmonRealtimeHubs = new Map<string, calmonRealtimeHub>();

function dispatchcalmonRealtimeEvent(hub: calmonRealtimeHub, event: calmonRealtimeEvent): void {
  // Snapshot das chaves: um callback pode cancelar a própria assinatura ao reagir.
  for (const callback of Array.from(hub.subscribers.keys())) {
    try {
      callback(event);
    } catch {
      // isola falhas de um assinante para não derrubar a distribuição aos demais
    }
  }
}

function schedulecalmonRealtimeReconnect(hub: calmonRealtimeHub): void {
  if (hub.subscribers.size === 0 || hub.authBlocked) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  const delayMs = Math.min(30_000, 2000 * Math.pow(2, Math.min(hub.attempt, 4)));
  hub.attempt += 1;
  if (hub.retryTimer !== null) window.clearTimeout(hub.retryTimer);
  hub.retryTimer = window.setTimeout(() => {
    hub.retryTimer = null;
    connectcalmonRealtimeHub(hub);
  }, delayMs);
}

function connectcalmonRealtimeHub(hub: calmonRealtimeHub): void {
  if (hub.subscribers.size === 0 || hub.authBlocked) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  if (hub.ws && hub.ws.readyState !== WebSocket.CLOSED) return;

  if (hub.retryTimer !== null) {
    window.clearTimeout(hub.retryTimer);
    hub.retryTimer = null;
  }

  try {
    const ws = new WebSocket(hub.url);
    hub.ws = ws;
    ws.onopen = () => {
      hub.attempt = 0;
    };
    ws.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data || '{}'));
        if (parsed && parsed.type) dispatchcalmonRealtimeEvent(hub, parsed);
      } catch {
        // ignore malformed event
      }
    };
    ws.onclose = (ev) => {
      if (hub.ws === ws) hub.ws = null;
      // 1008 = policy/auth rejection: interrompe loop barulhento até nova sessão/foco
      if (ev.code === 1008 || ev.code === 4401) {
        hub.authBlocked = true;
        return;
      }
      // Só agenda se este ainda for o socket atual (evita reconexão duplicada).
      if (!hub.ws && hub.subscribers.size > 0) {
        schedulecalmonRealtimeReconnect(hub);
      }
    };
    ws.onerror = () => {
      // tratado silenciosamente via onclose
    };
  } catch {
    hub.ws = null;
    schedulecalmonRealtimeReconnect(hub);
  }
}

function createcalmonRealtimeHub(url: string): calmonRealtimeHub {
  const hub: calmonRealtimeHub = {
    url,
    subscribers: new Map(),
    ws: null,
    retryTimer: null,
    attempt: 0,
    authBlocked: false,
    visibilityBound: false,
    handleVisibilityChange: () => {},
  };
  hub.handleVisibilityChange = () => {
    if (document.hidden || hub.ws) return;
    hub.authBlocked = false;
    hub.attempt = 0;
    connectcalmonRealtimeHub(hub);
  };
  return hub;
}

export function subscribecalmonRealtime(onEvent: calmonRealtimeSubscriber): () => void {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
    return () => {};
  }

  const url = getBackendWsUrl('/ws');
  let hub = calmonRealtimeHubs.get(url);
  if (!hub) {
    hub = createcalmonRealtimeHub(url);
    calmonRealtimeHubs.set(url, hub);
  }

  hub.subscribers.set(onEvent, (hub.subscribers.get(onEvent) ?? 0) + 1);
  if (!hub.visibilityBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', hub.handleVisibilityChange);
    hub.visibilityBound = true;
  }
  connectcalmonRealtimeHub(hub);

  let active = true;
  return () => {
    if (!active) return;
    active = false;

    const current = calmonRealtimeHubs.get(url);
    if (!current) return;

    const count = current.subscribers.get(onEvent) ?? 0;
    if (count > 1) {
      current.subscribers.set(onEvent, count - 1);
      return;
    }
    current.subscribers.delete(onEvent);

    if (current.subscribers.size > 0) return;

    // Último assinante saiu: encerra a conexão compartilhada.
    calmonRealtimeHubs.delete(url);
    if (current.retryTimer !== null) {
      window.clearTimeout(current.retryTimer);
      current.retryTimer = null;
    }
    if (current.visibilityBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', current.handleVisibilityChange);
      current.visibilityBound = false;
    }
    const ws = current.ws;
    current.ws = null;
    try {
      ws?.close();
    } catch {
      // ignore
    }
  };
}
