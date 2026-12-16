import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { visualizer } from 'rollup-plugin-visualizer';

// Permite apontar o frontend para um backend isolado (ex.: E2E em :8020).
const apiProxyTarget = process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3000';
const isAnalyzeBuild = process.env.npm_lifecycle_event === 'build:analyze';

/**
 * CSP explícita: permissiva o suficiente para o HMR do Vite em desenvolvimento
 * e estritamente restrita a `'self'` no bundle de produção do Desktop.
 */
function cspPlugin(): Plugin {
  return {
    name: 'calmon-csp',
    transformIndexHtml(html, ctx) {
      const isDev = Boolean(ctx.server) || process.env.NODE_ENV !== 'production';
      const csp = isDev
        ? "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob: https://*.googleusercontent.com https://www.google.com https://i.ytimg.com https://*.ytimg.com; connect-src 'self' ws: wss: http://localhost:* http://127.0.0.1:* https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://api.open-meteo.com https://geocoding-api.open-meteo.com; media-src 'self' blob:; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://www.google.com; child-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'"
        : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob: https://*.googleusercontent.com https://www.google.com https://i.ytimg.com https://*.ytimg.com; connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:* https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://api.open-meteo.com https://geocoding-api.open-meteo.com; media-src 'self' blob:; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://www.google.com; child-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'; form-action 'self'";
      return html.replace(
        '<head>',
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`
      );
    },
  };
}

export default defineConfig({
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'qrcode', 'lucide-react'],
  },
  build: {
    // Evita embutir imagens grandes como base64 no bundle JS.
    assetsInlineLimit: 4096,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (norm.toLowerCase().includes('commonjshelpers')) {
            return 'vendor-react';
          }
          // Helper de preload do Vite: sem regra explícita o Rollup o agrupa no
          // chunk do pptxgenjs, forçando o entry a pré-carregar ~374 kB no 1º paint.
          if (norm.includes('vite/preload-helper')) {
            return 'vendor-react';
          }
          if (norm.includes('node_modules')) {
            if (norm.includes('/react/') || norm.includes('/react-dom/') || norm.includes('/scheduler/')) {
              return 'vendor-react';
            }
            if (norm.includes('/recharts/') || norm.includes('/d3-')) {
              return 'vendor-charts';
            }
            if (norm.includes('/html2canvas/')) {
              return 'vendor-html2canvas';
            }
            if (norm.includes('/jspdf/')) {
              return 'vendor-pdf';
            }
            if (norm.includes('/pptxgenjs/')) {
              return 'vendor-pptx';
            }
            if (norm.includes('/@firebase/firestore') || norm.includes('/firebase/firestore')) {
              return 'vendor-firestore';
            }
            if (norm.includes('/firebase/') || norm.includes('/@firebase/')) {
              return 'vendor-firebase';
            }
            if (norm.includes('/lucide-react/')) {
              return 'vendor-icons';
            }
          }
        },
      },
    },
  },
  plugins: [
    cspPlugin(),
    ...(isAnalyzeBuild
      ? [
          visualizer({
            filename: 'dist/stats.html',
            gzipSize: true,
            brotliSize: true,
            template: 'treemap',
          }),
        ]
      : []),
    {
      name: 'disable-vite-client-ws-when-hmr-off',
      apply: 'serve',
      transform(code, id) {
        if (id.includes('vite/dist/client/client.mjs')) {
          return {
            code: code.replace(
              /const transport = normalizeModuleRunnerTransport\([\s\S]*?(?=let willUnload = false;)/,
              'const transport = { async connect() {}, async disconnect() {}, async send() {}, async invoke() {} };\n'
            ),
            map: null,
          };
        }
        return null;
      },
    },
    react(),
    tailwindcss(),
  ],
  server: {
    // Loopback apenas: o dev server não deve ficar exposto na rede local.
    host: '127.0.0.1',
    port: 3000,
    allowedHosts: true,
    hmr: false,
    ws: false,
    watch: {
      // Artefatos de build (Tauri/Electron/bench) não devem ser observados pelo Vite:
      // no Windows o watcher recebe EBUSY em arquivos em uso durante a compilação.
      ignored: ['**/src-tauri/target/**', '**/src-rust/target/**', '**/release/**', '**/bench-results/**'],
    },
    proxy: {
      '/api': {
        target: apiProxyTarget,
        changeOrigin: true,
      },
    },
  },
});
