import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/fonts.css';
import './index.css';
import { installSessionTransport } from './services/chat/sessionTransport';
import { initDynamicTheme } from './services/system/themeEngine';

installSessionTransport();
initDynamicTheme();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
