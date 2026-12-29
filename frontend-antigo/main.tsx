import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/fonts.css';
import './index.css';
import './styles/tailwind.css';
import { installSessionTransport } from './services/chat/sessionTransport';
import { initDynamicTheme } from './services/system/themeEngine';
import { installClientErrorReporter } from './services/system/clientErrors';
import { getDesktopBridge } from './services/desktop/desktopBridge';
import { bootstrapBackendEndpoint } from './services/api/backendEndpoint';
import { setBackendOrigin } from './services/api/client';

installSessionTransport();
initDynamicTheme();
installClientErrorReporter();

/**
 * No Tauri o backend é um sidecar em 127.0.0.1:<porta>: descobre a base antes
 * do primeiro render, com retry limitado e fallback relativo (não trava a UI).
 * No Electron/web resolve imediatamente e nada muda.
 */
async function bootstrap(): Promise<void> {
  const origin = await bootstrapBackendEndpoint(getDesktopBridge());
  setBackendOrigin(origin);

  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

void bootstrap();
