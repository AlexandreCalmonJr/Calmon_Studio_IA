import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // O Electron, o Tauri e o sidecar Express compartilham este artefato.
    outDir: '../dist',
    emptyOutDir: true,
  },
  server: {
    port: 5174,
    host: '127.0.0.1',
    proxy: {
      // Mesma origem em dev: cookie de sessão e CSRF funcionam como no app.
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
      // WebSocket do Modo Live (`/ws`): o upgrade carrega o cookie de sessão.
      // `changeOrigin: false` mantém Host/Origin do Vite, aceitos pelo backend.
      '/ws': {
        target: 'ws://127.0.0.1:3000',
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
