import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
  try {
    const config = defineConfig({
      logLevel: 'info',
      server: {
        host: '0.0.0.0',
        port: 5174,
        strictPort: true,
      },
    });

    const server = await vite(config);
    console.log(`Vite dev server running at http://localhost:${server.config.port}`);
    
    // Keep the process running
    process.stdin.resume();
  } catch (error) {
    console.error('Error starting Vite dev server:', error);
    process.exit(1);
  }
}

main();