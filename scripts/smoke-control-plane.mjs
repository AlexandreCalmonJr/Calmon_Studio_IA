#!/usr/bin/env node
/**
 * Smoke test ponta a ponta do Control Plane (HTTP + WebSocket do Live).
 *
 * Uso:
 *   node scripts/smoke-control-plane.mjs --token <BOOTSTRAP_TOKEN>
 *   node scripts/smoke-control-plane.mjs --cookie "jarvis_session=..."
 *   node scripts/smoke-control-plane.mjs --username admin --password ... 
 *
 * Opções:
 *   --base-url <url>   default: http://127.0.0.1:${PORT || 3000}
 *   --token <token>    bootstrap token exibido no boot ou JARVIS_ADMIN_TOKEN
 *   --cookie <valor>   cookie de sessão já autenticado
 *   --username/--password
 *   --skip-ws          não testa o transporte Live
 *   --skip-mutating    não cria aprovação nem escreve memória
 *   --timeout <ms>     timeout por espera (default 30000)
 *
 * Também aceita JARVIS_SESSION, JARVIS_BOOTSTRAP_TOKEN, JARVIS_ADMIN_TOKEN,
 * JARVIS_USERNAME, JARVIS_PASSWORD e ADMIN_PASSWORD.
 */
import process from 'node:process';
import WebSocket from 'ws';

const HELP = `Smoke do Control Plane — uso:
  node scripts/smoke-control-plane.mjs --token <BOOTSTRAP_TOKEN>
  node scripts/smoke-control-plane.mjs --cookie "jarvis_session=..."
  node scripts/smoke-control-plane.mjs --username admin --password <senha>`;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq > 2) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || args.h) {
  console.log(HELP);
  process.exit(0);
}

const baseUrl = String(
  args['base-url'] || process.env.JARVIS_SMOKE_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`
).replace(/\/+$/, '');
const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/ws`;
const origin = new URL(baseUrl).origin;
const apiPrefix = String(args['api-prefix'] || process.env.JARVIS_SMOKE_API_PREFIX || '/api/v1').replace(
  /\/+$/,
  ''
);
const timeoutMs = Math.max(1_000, Number(args.timeout || process.env.JARVIS_SMOKE_TIMEOUT_MS) || 30_000);
const skipWs = Boolean(args['skip-ws']);
const skipMutating = Boolean(args['skip-mutating']);

const cookieJar = new Map();

function absorbCookieHeader(header) {
  for (const part of String(header || '').split(/;\s*/)) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name && value) cookieJar.set(name, value);
  }
}

absorbCookieHeader(args.cookie || process.env.JARVIS_SESSION || '');

function cookieHeader() {
  return [...cookieJar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function csrfToken() {
  return cookieJar.get('jarvis_csrf') || '';
}
const results = [];
let failures = 0;

function ok(name, detail) {
  results.push({ name, ok: true });
  console.log(`✔ ${name}${detail ? ` — ${detail}` : ''}`);
}

function fail(name, err) {
  failures += 1;
  results.push({ name, ok: false });
  const message = err instanceof Error ? err.message : String(err);
  console.error(`✖ ${name} — ${message}`);
}

async function step(name, fn) {
  try {
    const detail = await fn();
    ok(name, detail);
  } catch (err) {
    fail(name, err);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function parseSetCookie(header) {
  const first = String(header || '').split(';')[0];
  return first.includes('=') ? first : '';
}

async function api(path, { method = 'GET', body } = {}) {
  const methodUpper = method.toUpperCase();
  const headers = { Accept: 'application/json', Origin: origin };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookieJar.size > 0) headers.Cookie = cookieHeader();
  if (methodUpper !== 'GET' && methodUpper !== 'HEAD') {
    const csrf = csrfToken();
    const sessionId = cookieJar.get('jarvis_session');
    if (csrf) headers['x-csrf-token'] = csrf;
    else if (sessionId) headers['x-jarvis-session'] = sessionId;
  }

  const res = await fetch(`${baseUrl}${apiPrefix}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter(Boolean);
  for (const header of setCookies) {
    const parsed = parseSetCookie(header);
    if (parsed) absorbCookieHeader(parsed);
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const err = new Error(`${method} ${path} → ${res.status} ${summarize(data)}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function summarize(data) {
  if (data === null || data === undefined) return '';
  if (typeof data === 'string') return data.slice(0, 240);
  try {
    return JSON.stringify(data).slice(0, 240);
  } catch {
    return String(data);
  }
}

async function authenticate() {
  if (cookieJar.has('jarvis_session')) return 'cookie informado';

  const token = String(args.token || process.env.JARVIS_BOOTSTRAP_TOKEN || process.env.JARVIS_ADMIN_TOKEN || '').trim();
  if (token) {
    try {
      await api('/auth/bootstrap/exchange', { method: 'POST', body: { token } });
      return 'bootstrap';
    } catch (err) {
      if (![401, 403, 503].includes(err.status)) throw err;
    }
    try {
      await api('/auth/login', { method: 'POST', body: { token } });
      return 'admin token';
    } catch (err) {
      if (![401, 503].includes(err.status)) throw err;
    }
  }

  const username = String(args.username || process.env.JARVIS_USERNAME || '').trim();
  const password = String(
    args.password || process.env.JARVIS_PASSWORD || process.env.ADMIN_PASSWORD || ''
  );
  if (username && password) {
    await api('/auth/password-login', { method: 'POST', body: { username, password } });
    return 'senha';
  }

  throw new Error(
    'sem credencial: use --token <bootstrap>, --cookie "jarvis_session=..." ou --username/--password'
  );
}

function createInbox(ws) {
  const pending = [];
  const waiters = [];

  ws.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }
    const index = waiters.findIndex((waiter) => waiter.match(message));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
      return;
    }
    pending.push(message);
  });

  return {
    waitFor(match, label, ms = timeoutMs) {
      const existing = pending.findIndex(match);
      if (existing >= 0) return Promise.resolve(pending.splice(existing, 1)[0]);
      return new Promise((resolve, reject) => {
        const waiter = { match, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error(`timeout aguardando ${label}`));
        }, ms);
        waiters.push(waiter);
      });
    },
  };
}

function openSocket() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, {
      headers: {
        ...(cookieJar.size > 0 ? { Cookie: cookieHeader() } : {}),
        Origin: origin,
      },
    });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`timeout conectando em ${wsUrl}`));
    }, timeoutMs);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function run() {
  console.log(`Smoke do Control Plane em ${baseUrl}`);

  const authMode = await authenticate();
  ok('autenticação', authMode);

  await step('sessão válida', async () => {
    const me = await api('/auth/me');
    const user = me?.user?.username || me?.username || me?.user_id || 'ok';
    return String(user);
  });

  await step('catálogo de capacidades', async () => {
    const body = await api('/control-plane/capabilities');
    assert(Number(body.total) > 30, `esperado > 30 capacidades, recebido ${body.total}`);
    return `${body.total} capacidades em ${body.namespaces?.length ?? 0} namespaces`;
  });

  await step('catálogo de comandos', async () => {
    const body = await api('/control-plane/commands');
    assert(Number(body.total) > 0, 'nenhum comando registrado');
    return `${body.total} comandos`;
  });

  await step('ajuda de comandos', async () => {
    const body = await api('/control-plane/commands/help');
    assert(Array.isArray(body.groups) && body.groups.length > 0, 'ajuda vazia');
    return `${body.groups.length} grupos`;
  });

  await step('executa comando read', async () => {
    const body = await api('/control-plane/commands/execute', {
      method: 'POST',
      body: { text: 'Quais módulos existem?', source: 'api' },
    });
    assert(body.result?.status === 'executed', `status inesperado: ${summarize(body)}`);
    return `${body.commandId} (confiança ${Math.round(Number(body.confidence || 0) * 100)}%)`;
  });

  if (!skipMutating) {
    await step('escrita reversível + undo', async () => {
      const key = `smoke_${Date.now().toString(36)}`;
      const write = await api('/control-plane/invoke', {
        method: 'POST',
        body: {
          capability_id: 'memory.write',
          input: { key, value: 'smoke', session_id: 'smoke' },
          source: 'api',
        },
      });
      assert(write.status === 'executed', `memory.write: ${summarize(write)}`);
      assert(write.undoId, 'memory.write não devolveu undoId');

      const undo = await api(`/control-plane/undo/${encodeURIComponent(write.undoId)}`, {
        method: 'POST',
        body: {},
      });
      assert(undo.ok === true, `undo falhou: ${summarize(undo)}`);

      const read = await api('/control-plane/invoke', {
        method: 'POST',
        body: { capability_id: 'memory.read', input: { session_id: 'smoke' }, source: 'api' },
      });
      const memories = read.output?.memories || [];
      assert(!memories.some((item) => item.key === key), 'undo não removeu a memória');
      return `undo ${write.undoId}`;
    });

    await step('aprovação: cria e recusa', async () => {
      const pending = await api('/control-plane/invoke', {
        method: 'POST',
        body: {
          capability_id: 'studio.system.kill_switch',
          input: { active: false, reason: 'smoke' },
          source: 'api',
        },
      });
      assert(pending.status === 'pending_approval', `esperado pending_approval: ${summarize(pending)}`);
      const approvalId = pending.approval?.id;
      assert(approvalId, 'aprovação sem id');

      const decision = await api(`/control-plane/approvals/${encodeURIComponent(approvalId)}/decide`, {
        method: 'POST',
        body: { action: 'reject', reason: 'smoke' },
      });
      assert(decision.ok === true, `decisão falhou: ${summarize(decision)}`);
      return `aprovação ${approvalId} recusada`;
    });
  }

  await step('proatividade: tick', async () => {
    const body = await api('/control-plane/proactivity/tick', {
      method: 'POST',
      body: { automatic: false },
    });
    assert(Array.isArray(body.sent), 'tick sem campo sent');
    assert(Array.isArray(body.skipped), 'tick sem campo skipped');
    return `${body.sent.length} enviado(s), ${body.skipped.length} pulado(s)`;
  });

  await step('memória longa: sumariza e lista', async () => {
    const sessionId = `smoke_${Date.now().toString(36)}`;
    const turns = [
      { role: 'user', content: 'Planeje o lançamento do produto Atlas.' },
      { role: 'assistant', content: 'Criei um plano com marcos semanais.' },
      { role: 'user', content: 'Inclua campanha de marketing e orçamento.' },
      { role: 'assistant', content: 'Adicionei campanha e métricas de conversão.' },
      { role: 'user', content: 'O público são pequenas empresas.' },
      { role: 'assistant', content: 'Ajustei a mensagem para pequenas empresas.' },
    ];
    const body = await api('/control-plane/memory/summarize', {
      method: 'POST',
      body: { session_id: sessionId, turns, force: true },
    });
    assert(typeof body.summary?.summary === 'string' && body.summary.summary.length > 0, 'resumo vazio');
    const list = await api('/control-plane/memory/summaries');
    assert(
      Array.isArray(list.summaries) && list.summaries.some((item) => item.sessionId === sessionId),
      'resumo não apareceu na listagem'
    );
    return `${body.summary.turnCount} turnos resumidos`;
  });

  if (!skipWs) {
    await step('Live WS: sessão, texto, barge-in, mute, modo, áudio e stop', async () => {
      const ws = await openSocket();
      const inbox = createInbox(ws);
      try {
        await inbox.waitFor((m) => m.type === 'connected', 'connected');
        ws.send(JSON.stringify({ type: 'live.start', payload: { mode: 'live' } }));
        const started = await inbox.waitFor((m) => m.type === 'live.started', 'live.started');
        const sessionId = started.payload?.session?.id;
        assert(sessionId, 'live.started sem session.id');

        ws.send(
          JSON.stringify({
            type: 'live.text',
            payload: { session_id: sessionId, prompt: 'Quais módulos existem?' },
          })
        );
        await inbox.waitFor((m) => m.type === 'live.thinking', 'live.thinking');
        const reply = await inbox.waitFor(
          (m) => m.type === 'live.reply' || m.type === 'live.error',
          'live.reply',
          60_000
        );
        assert(reply.type === 'live.reply', `live.error: ${summarize(reply.payload)}`);
        assert(!reply.payload?.action, 'pergunta neutra não deveria disparar navegação');

        ws.send(
          JSON.stringify({
            type: 'live.text',
            payload: { session_id: sessionId, prompt: 'abre o chat' },
          })
        );
        const navReply = await inbox.waitFor(
          (m) => m.type === 'live.reply' || m.type === 'live.error',
          'live.reply (navegação)',
          60_000
        );
        assert(navReply.type === 'live.reply', `live.error: ${summarize(navReply.payload)}`);
        assert(
          navReply.payload?.action?.type === 'navigate',
          'live.reply sem ação de navegação'
        );
        assert(navReply.payload?.action?.tab === 'chat', 'navegação apontou para a aba errada');

        ws.send(JSON.stringify({ type: 'live.barge_in', payload: { session_id: sessionId } }));
        await inbox.waitFor((m) => m.type === 'live.interrupted', 'live.interrupted');

        ws.send(
          JSON.stringify({ type: 'live.mute', payload: { session_id: sessionId, muted: true } })
        );
        const muted = await inbox.waitFor((m) => m.type === 'live.muted', 'live.muted');
        assert(muted.payload?.session?.status === 'muted', 'sessão não ficou muda');

        ws.send(
          JSON.stringify({ type: 'live.mode', payload: { session_id: sessionId, mode: 'discreet' } })
        );
        const mode = await inbox.waitFor((m) => m.type === 'live.mode_changed', 'live.mode_changed');
        assert(mode.payload?.session?.mode === 'discreet', 'modo não mudou');

        ws.send(JSON.stringify({ type: 'live.audio', payload: { session_id: sessionId } }));
        const fallback = await inbox.waitFor((m) => m.type === 'live.fallback', 'live.fallback');
        assert(fallback.payload?.reason === 'audio_uses_http_transport', 'fallback inesperado');

        ws.send(JSON.stringify({ type: 'live.stop', payload: { session_id: sessionId } }));
        const stopped = await inbox.waitFor((m) => m.type === 'live.stopped', 'live.stopped');
        assert(stopped.payload?.session?.status === 'closed', 'sessão não encerrou');

        return `sessão ${sessionId}`;
      } finally {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    });
  }
}

try {
  await run();
} catch (err) {
  fail('smoke interrompido', err);
}

const passed = results.filter((item) => item.ok).length;
console.log(`\n${passed}/${results.length} verificações passaram.`);
if (failures > 0) {
  console.error(`\n${failures} falha(s). Verifique se o servidor está no ar e se a credencial é válida.`);
  process.exit(1);
}
console.log('Control Plane OK.');
