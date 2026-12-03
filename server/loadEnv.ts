/**
 * Carrega o arquivo `.env` antes de qualquer outro módulo ser avaliado.
 *
 * Deve ser o PRIMEIRO import do processo (ver `server.ts`). Vários módulos leem
 * `process.env` no topo do arquivo (ex.: tokens de auth e o PIN do Vault); se o
 * `.env` fosse carregado depois dos imports estáticos, esses valores seriam
 * ignorados e o servidor falharia fechado com credenciais não configuradas.
 */
import fs from 'node:fs';
import path from 'node:path';

try {
  if (process.env.NODE_ENV !== 'test' && fs.existsSync(path.resolve(process.cwd(), '.env'))) {
    process.loadEnvFile?.();
  }
} catch {
  // .env opcional
}
