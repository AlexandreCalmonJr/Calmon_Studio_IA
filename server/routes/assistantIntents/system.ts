import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import { insertRow, newId, nowIso } from './dbHelpers.ts';
import {
  cleanTaskText,
  extractAfter,
  extractQuoted,
  normalizeIntentText,
} from './parsing.ts';
import {
  callHomeAssistantService,
  fetchSpotifyPlaybackState,
  searchYouTubeVideos,
} from '../../integrations/domainConnectors.ts';

const WORKSPACE_ROOT = process.cwd();
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-server', '.jarvis-brain', 'coverage', '.vite']);

function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

export const systemMonitoring: IntentHandler = (): IntentResult => {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  const load = os.loadavg();
  let disk = '';
  try {
    const stat = fs.statfsSync(WORKSPACE_ROOT);
    const diskTotal = Number(stat.blocks) * Number(stat.bsize);
    const diskFree = Number(stat.bavail) * Number(stat.bsize);
    disk = `Disco: ${formatBytes(diskTotal - diskFree)} de ${formatBytes(diskTotal)} usados.`;
  } catch {
    disk = 'Disco: indisponível nesta plataforma.';
  }
  const lines = [
    `Memória RAM: ${formatBytes(used)} de ${formatBytes(total)} em uso (${((used / total) * 100).toFixed(0)}%).`,
    `CPUs: ${os.cpus().length} núcleos · carga média ${load.map((value) => value.toFixed(2)).join(' / ')}.`,
    disk,
    `Sistema: ${os.platform()} ${os.release()} · uptime ${(os.uptime() / 3600).toFixed(1)} h.`,
  ];
  return ok(lines.join(' '), {
    card: card('sistema', 'Saúde do PC', 'Sistema', lines.join('\n'), 'Monitor local', {
      healthMetrics: [
        { label: 'RAM', value: `${((used / total) * 100).toFixed(0)}%` },
        { label: 'CPUs', value: String(os.cpus().length) },
      ],
    }),
  });
};

export const networkDiagnostics: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const target =
    extractAfter(ctx.prompt, ['\\bping\\b', '\\bpara\\b', '\\bem\\b', '\\bhost\\b']) ||
    'google.com';
  const host = target.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0] || 'google.com';
  const started = performance.now();
  let dnsResult = 'falhou';
  let address = '';
  try {
    const lookup = await dns.lookup(host);
    dnsResult = 'ok';
    address = lookup.address;
  } catch {
    dnsResult = 'falhou';
  }
  const latencyStart = performance.now();
  let httpStatus: number | null = null;
  try {
    const response = await fetch(`https://${host}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(6000),
      redirect: 'follow',
    });
    httpStatus = response.status;
  } catch {
    httpStatus = null;
  }
  const latency = performance.now() - latencyStart;
  const interfaces = Object.entries(os.networkInterfaces())
    .flatMap(([name, addresses]) => (addresses || []).map((item) => ({ name, ...item })))
    .filter((item) => !item.internal && item.family === 'IPv4')
    .map((item) => `${item.name}: ${item.address}`);
  const lines = [
    `DNS para ${host}: ${dnsResult}${address ? ` (${address})` : ''}.`,
    `Latência HTTP: ${latency.toFixed(0)} ms${httpStatus ? ` · status ${httpStatus}` : ' (sem resposta)'}.`,
    interfaces.length ? `Interfaces IPv4: ${interfaces.join(', ')}.` : 'Nenhuma interface IPv4 ativa detectada.',
    `Diagnóstico concluído em ${(performance.now() - started).toFixed(0)} ms.`,
  ];
  if (/\bwi-?fi|rede\b/.test(normalized) && httpStatus === null) {
    lines.push('A rede pode estar bloqueando HTTPS ou o host não respondeu.');
  }
  return ok(lines.join(' '), {
    card: card('sistema', 'Diagnóstico de rede', 'Rede', lines.join('\n'), 'Runtime local'),
  });
};

function walkFiles(root: string, query: string, limit: number): string[] {
  const tokens = normalizeIntentText(query).split(' ').filter((token) => token.length > 2);
  const results: string[] = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visited = 0;
  while (stack.length > 0 && results.length < limit && visited < 20_000) {
    const { dir, depth } = stack.pop()!;
    if (depth > 6) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (results.length >= limit || visited >= 20_000) break;
      visited += 1;
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) stack.push({ dir: full, depth: depth + 1 });
        continue;
      }
      const normalizedName = normalizeIntentText(entry.name);
      if (tokens.length === 0 || tokens.every((token) => normalizedName.includes(token) || normalizeIntentText(path.relative(root, full)).includes(token))) {
        results.push(path.relative(root, full));
      }
    }
  }
  return results;
}

export const searchFiles: IntentHandler = (ctx: IntentContext): IntentResult => {
  const query =
    extractAfter(ctx.prompt, ['\\barquivo\\b', '\\bficheiro\\b', '\\bdocumento\\b', '\\banexo\\b', '\\bpasta\\b', '\\bsobre\\b', '\\bchamado\\b']) ||
    cleanTaskText(ctx.prompt);
  const results = walkFiles(WORKSPACE_ROOT, query, 12);
  if (results.length === 0) return ok(`Não encontrei arquivos correspondentes a "${query}" no workspace.`);
  return ok(`Encontrei ${results.length} arquivo(s): ${results.join('; ')}.`, {
    card: card('observacoes', `Arquivos: ${query}`, 'Arquivos', results.join('\n'), 'Workspace local'),
  });
};

function queuePendingAction(
  ctx: IntentContext,
  actionType: 'command' | 'script',
  payload: Record<string, unknown>,
  preview: string
): IntentResult {
  insertRow(ctx.db, 'pending_actions', {
    id: newId('pending'),
    user_id: ctx.userId,
    action_type: actionType,
    payload: JSON.stringify({ ...payload, preview }),
    status: 'pending',
    created_at: nowIso(),
  });
  return ok(
    `${preview} Isso é uma ação sensível. Diga “confirmo a execução” para rodar ou “cancela” para descartar.`,
    {
      card: card('sistema', 'Ação aguardando confirmação', 'Sistema', preview, 'Aprovação explícita'),
    }
  );
}

export const executeCommand: IntentHandler = (ctx: IntentContext): IntentResult => {
  const command =
    extractQuoted(ctx.prompt) ||
    extractAfter(ctx.prompt, ['\\bcomando\\b', '\\bshell\\b', '\\bterminal\\b', '\\bcmd\\b', '\\bpowershell\\b', '\\broda\\b', '\\brode\\b']) ||
    cleanTaskText(ctx.prompt);
  if (!command) return ok('Qual comando devo executar? Exemplo: “executa o comando git status”.');
  return queuePendingAction(ctx, 'command', { command }, `Comando: ${command.slice(0, 240)}`);
};

export const runScript: IntentHandler = (ctx: IntentContext): IntentResult => {
  const script =
    extractQuoted(ctx.prompt) ||
    extractAfter(ctx.prompt, ['\\bscript\\b', '\\bfluxo\\b']) ||
    cleanTaskText(ctx.prompt);
  if (!script) return ok('Qual script devo rodar? Informe o caminho do arquivo .js/.mjs.');
  const absolute = path.resolve(WORKSPACE_ROOT, script);
  if (!absolute.startsWith(WORKSPACE_ROOT)) {
    return ok('Por segurança, só executo scripts dentro do workspace do projeto.');
  }
  if (!/\.(m?js|cjs)$/.test(absolute)) {
    return ok('Por segurança, executo apenas arquivos .js/.mjs/.cjs confirmados.');
  }
  if (!fs.existsSync(absolute)) return ok(`Não encontrei o script ${script}.`);
  return queuePendingAction(
    ctx,
    'script',
    { script: path.relative(WORKSPACE_ROOT, absolute) },
    `Script: ${script}`
  );
};

export const codeHelper: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Atue como engenheiro de software sênior. Em português do Brasil, atenda: "${ctx.prompt}". ` +
      'Se for gerar código, entregue apenas o trecho relevante com linguagem indicada e explique em 2 linhas.'
  );
  if (llm) return ok(llm, { card: card('observacoes', 'Ajuda com código', 'Código', llm, 'Assistente pessoal') });
  return ok('Não há provedor de IA configurado para gerar código agora. Posso procurar arquivos ou executar comandos seguros.');
};

export const debugAssistant: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Diagnostique o erro descrito em: "${ctx.prompt}". Liste causa provável, como confirmar e correção em português do Brasil. ` +
      'Máximo de 6 linhas. Não invente stack trace.'
  );
  if (llm) return ok(llm, { card: card('sistema', 'Diagnóstico', 'Debug', llm, 'Assistente pessoal') });
  return ok(
    'Sem provedor de IA, o diagnóstico fica limitado. Envie o erro completo, a stack trace e o comando que o gerou; ' +
      'também posso executar “diagnóstico de rede” ou “saúde do PC”.'
  );
};

function haEnv(): { url: string; token: string } | null {
  const url = (process.env.HOME_ASSISTANT_URL || '').trim();
  const token = (process.env.HOME_ASSISTANT_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/$/, ''), token };
}

function deviceEntity(text: string): { domain: string; entityId: string; label: string } {
  const normalized = normalizeIntentText(text);
  if (/\b(ar.condicionado|ar condicionado|clima|temperatura)\b/.test(normalized)) {
    return { domain: 'climate', entityId: 'climate.sala', label: 'ar-condicionado' };
  }
  if (/\b(tv|televisao)\b/.test(normalized)) return { domain: 'media_player', entityId: 'media_player.tv', label: 'TV' };
  if (/\b(ventilador)\b/.test(normalized)) return { domain: 'fan', entityId: 'fan.ventilador', label: 'ventilador' };
  if (/\b(tomada)\b/.test(normalized)) return { domain: 'switch', entityId: 'switch.tomada', label: 'tomada' };
  if (/\b(cortina)\b/.test(normalized)) return { domain: 'cover', entityId: 'cover.cortina', label: 'cortina' };
  return { domain: 'light', entityId: 'light.sala', label: 'luz da sala' };
}

export const controlDevice: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const env = haEnv();
  const device = deviceEntity(ctx.prompt);
  const turnOff = /\b(desligar?|desliga|apagar?|apaga|desligue)\b/.test(normalized);
  if (!env) {
    return ok(
      `Reconheci o comando para ${device.label}, mas o Home Assistant não está configurado. ` +
        'Defina HOME_ASSISTANT_URL e HOME_ASSISTANT_TOKEN para controlar dispositivos reais.'
    );
  }
  try {
    await callHomeAssistantService(
      env.url,
      env.token,
      device.domain,
      turnOff ? 'turn_off' : 'turn_on',
      device.entityId
    );
    return ok(`${device.label} ${turnOff ? 'desligado' : 'ligado'} via Home Assistant.`, {
      card: card('sistema', device.label, 'Casa inteligente', `${turnOff ? 'Desligado' : 'Ligado'}`, 'Home Assistant'),
    });
  } catch (error) {
    return ok(`Não consegui controlar ${device.label}: ${error instanceof Error ? error.message : 'falha'}.`);
  }
};

function sceneSlug(text: string): string {
  const normalized = normalizeIntentText(text);
  const match = /\b(cinema|leitura|festa|relax|jantar|trabalho|boa noite|bom dia)\b/.exec(normalized);
  return (match?.[1] || 'padrao').replace(/\s+/g, '_');
}

export const triggerScene: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const env = haEnv();
  const scene = sceneSlug(ctx.prompt);
  if (!env) {
    return ok(
      `Cena "${scene}" reconhecida. Configure HOME_ASSISTANT_URL e HOME_ASSISTANT_TOKEN para ativar cenas reais.`
    );
  }
  try {
    await callHomeAssistantService(env.url, env.token, 'scene', 'turn_on', `scene.${scene}`);
    return ok(`Cena "${scene}" ativada.`, {
      card: card('sistema', `Cena ${scene}`, 'Casa inteligente', 'Cena ativada', 'Home Assistant'),
    });
  } catch (error) {
    return ok(`Não consegui ativar a cena ${scene}: ${error instanceof Error ? error.message : 'falha'}.`);
  }
};

export const runRoutine: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const env = haEnv();
  const normalized = normalizeIntentText(ctx.prompt);
  const name = sceneSlug(ctx.prompt);
  if (!env) {
    return ok(
      `Rotina "${name}" reconhecida. Configure HOME_ASSISTANT_URL e HOME_ASSISTANT_TOKEN para executar rotinas reais.`
    );
  }
  try {
    if (/\b(boa noite|bom dia)\b/.test(normalized)) {
      await callHomeAssistantService(env.url, env.token, 'automation', 'trigger', `automation.rotina_${name}`);
    } else {
      await callHomeAssistantService(env.url, env.token, 'script', 'turn_on', `script.${name}`);
    }
    return ok(`Rotina "${name}" executada.`);
  } catch (error) {
    return ok(`Não consegui executar a rotina: ${error instanceof Error ? error.message : 'falha'}.`);
  }
};

export const checkDeviceStatus: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const env = haEnv();
  const device = deviceEntity(ctx.prompt);
  if (!env) {
    return ok(
      `Consulta de ${device.label} reconhecida, mas o Home Assistant não está configurado. ` +
        'Defina HOME_ASSISTANT_URL e HOME_ASSISTANT_TOKEN.'
    );
  }
  try {
    const response = await fetch(`${env.url}/api/states/${device.entityId}`, {
      headers: { Authorization: `Bearer ${env.token}` },
      signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { state?: string; attributes?: Record<string, unknown> };
    const attributes = data.attributes || {};
    const readings = ['temperature', 'current_temperature', 'humidity', 'battery_level']
      .filter((key) => attributes[key] !== undefined)
      .map((key) => `${key}: ${attributes[key]}`);
    const reply = `${device.label}: ${data.state || 'indisponível'}${readings.length ? ` (${readings.join(', ')})` : ''}.`;
    return ok(reply, { card: card('sistema', device.label, 'Casa inteligente', reply, 'Home Assistant') });
  } catch (error) {
    return ok(`Não consegui ler ${device.label}: ${error instanceof Error ? error.message : 'falha'}.`);
  }
};

export const identifyMedia: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const token = (process.env.SPOTIFY_ACCESS_TOKEN || '').trim();
  const normalized = normalizeIntentText(ctx.prompt);
  if (/\b(sugerir?|recomendar?|recomenda|sugere)\b/.test(normalized)) {
    const search = await searchYouTubeVideos(cleanTaskText(ctx.prompt), process.env.YOUTUBE_API_KEY || '', 1).catch(() => null);
    const url = search?.items?.[0]?.url || `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanTaskText(ctx.prompt))}`;
    return ok(`Sugestão pronta. Abra o link para ouvir/ver.`, {
      card: card('midia', 'Sugestão de mídia', 'Mídia', cleanTaskText(ctx.prompt), 'YouTube', { linkUrl: url }),
    });
  }
  if (token) {
    const state = await fetchSpotifyPlaybackState(token).catch(() => null);
    if (state) {
      return ok(state.summary, {
        card: card('midia', 'Tocando agora', 'Spotify', state.summary, state.source),
      });
    }
  }
  return ok('Para identificar a música, conecte o Spotify (SPOTIFY_ACCESS_TOKEN) ou use o reconhecimento do sistema.');
};

export const playMedia: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const query = cleanTaskText(ctx.prompt).replace(/^(tocar?|toque|ouvir|escutar|coloca|colocar|play)\s+/i, '').trim();
  const apiKey = process.env.YOUTUBE_API_KEY || '';
  const search = apiKey ? await searchYouTubeVideos(query || ctx.prompt, apiKey, 3).catch(() => null) : null;
  const first = search?.items?.[0];
  const url = first?.url || `https://www.youtube.com/results?search_query=${encodeURIComponent(query || ctx.prompt)}`;
  const reply = first
    ? `Encontrei "${first.title}". Abra o link para tocar.`
    : `Abrindo busca de "${query || ctx.prompt}" no YouTube.`;
  return ok(reply, {
    card: card('midia', 'Mídia', 'Música', first?.title || query, first?.channel || 'YouTube', { linkUrl: url }),
    electronAction: { type: 'mediaKey', key: 'playpause' },
  });
};

export const controlMedia: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  if (/\b(aumentar?|subir?|aumenta)\b/.test(normalized)) {
    return ok('Aumentando o volume.', { electronAction: { type: 'volume', direction: 'up' } });
  }
  if (/\b(abaixar?|diminuir?|baixa)\b/.test(normalized)) {
    return ok('Diminuindo o volume.', { electronAction: { type: 'volume', direction: 'down' } });
  }
  if (/\b(silenciar?|mutar?|mudo)\b/.test(normalized)) {
    return ok('Silenciando o áudio.', { electronAction: { type: 'volume', direction: 'mute' } });
  }
  if (/\b(proxima|proximo|pular?|avancar?)\b/.test(normalized)) {
    return ok('Próxima faixa.', { electronAction: { type: 'mediaKey', key: 'nexttrack' } });
  }
  if (/\b(anterior|voltar?)\b/.test(normalized)) {
    return ok('Faixa anterior.', { electronAction: { type: 'mediaKey', key: 'prevtrack' } });
  }
  return ok('Alternando reprodução.', { electronAction: { type: 'mediaKey', key: 'playpause' } });
};

export const SYSTEM_HANDLERS: Record<string, IntentHandler> = {
  system_monitoring: systemMonitoring,
  network_diagnostics: networkDiagnostics,
  search_files: searchFiles,
  execute_command: executeCommand,
  run_script: runScript,
  code_helper: codeHelper,
  debug_assistant: debugAssistant,
  control_device: controlDevice,
  run_routine: runRoutine,
  trigger_scene: triggerScene,
  check_device_status: checkDeviceStatus,
  identify_media: identifyMedia,
  play_media: playMedia,
  control_media: controlMedia,
};
