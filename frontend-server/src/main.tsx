import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { AuthGate } from './components/AuthGate';
import { setApiBase } from './lib/api';

interface TauriInternals {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

async function initializeApiOrigin(): Promise<void> {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) return;

  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const snapshot = (await invoke('get_backend_endpoint')) as {
        url?: unknown;
        status?: unknown;
      } | null;
      if (snapshot?.status === 'ready' && typeof snapshot.url === 'string') {
        const endpoint = new URL(snapshot.url);
        if (
          (endpoint.protocol === 'http:' || endpoint.protocol === 'https:') &&
          (endpoint.hostname === '127.0.0.1' || endpoint.hostname === 'localhost')
        ) {
          setApiBase(endpoint.origin);
          return;
        }
      }
    } catch {
      // O setup do Tauri ainda pode estar subindo o backend.
    }
    await new Promise((resolve) => window.setTimeout(resolve, 500));
  }
  console.error('O backend local do Tauri não ficou pronto; a API não foi inicializada.');
}

void initializeApiOrigin().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AuthGate>
        <App />
      </AuthGate>
    </StrictMode>
  );
});
