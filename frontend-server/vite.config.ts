import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const apiProxyTarget = process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3000';
const websocketProxyTarget = apiProxyTarget.replace(/^http/, 'ws');

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // O Tauri e o runtime Rust compartilham este artefato.
    outDir: '../dist',
    emptyOutDir: true,
  },
  server: {
    port: 5174,
    host: '127.0.0.1',
    proxy: {
      // Proxy para o backend Rust/Axum (porta configurável por VITE_API_PROXY_TARGET).
      '/api': {
        target: apiProxyTarget,
        // Mantém o Host/Origin do navegador (ex.: 127.0.0.1:5174) para o
        // guard CSRF/Origin do backend aceitar a origem local de dev.
        changeOrigin: false,
      },
      // O mesmo backend recebe o upgrade e atende o WebSocket /ws.
      '/ws': {
        target: websocketProxyTarget,
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
