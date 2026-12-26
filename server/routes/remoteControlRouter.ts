import crypto from 'node:crypto';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import express, { Request, Response, Router } from 'express';
import { expressRateLimit } from '../security/rateLimiter.ts';
import { requireRole } from '../security/serverHardening.ts';
import { redactSecrets } from '../security/redaction.ts';
import { sendRealtimeEventToTarget } from '../state/telemetryLogger.ts';
import {
  requireAuth,
  serverState,
  broadcastRealtimeEvent,
  nowIso,
  recordApprovalEntry,
  recordAuditEntry,
  UserAccount,
} from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';

const execFileAsync = promisify(execFile);

let latestClipboardText = '';
let latestClipboardUpdatedAt = '';
let persistentPsWorker: ChildProcessWithoutNullStreams | null = null;

function ensurePersistentPsWorker(): ChildProcessWithoutNullStreams | null {
  if (process.platform !== 'win32') return null;
  if (persistentPsWorker && !persistentPsWorker.killed && persistentPsWorker.exitCode === null) {
    return persistentPsWorker;
  }
  try {
    const child = spawn('powershell', ['-NoProfile', '-NoLogo', '-NonInteractive', '-Command', '-'], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      if (err?.code !== 'EPIPE') {
        console.warn('[RemoteControl] Erro no stdin do PowerShell worker:', redactSecrets(err?.message || ''));
      }
      if (persistentPsWorker === child) persistentPsWorker = null;
    });
    child.stdin.write(
      'Add-Type -AssemblyName System.Windows.Forms\n' +
        'Add-Type -TypeDefinition "using System; using System.Runtime.InteropServices; public class calmonWin32 { [DllImport(\\"user32.dll\\")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, UIntPtr e); }"\n'
    );
    child.on('exit', () => {
      if (persistentPsWorker === child) persistentPsWorker = null;
    });
    child.on('error', () => {
      if (persistentPsWorker === child) persistentPsWorker = null;
    });
    persistentPsWorker = child;
    return child;
  } catch {
    return null;
  }
}

export function disposePersistentPsWorker(): void {
  const worker = persistentPsWorker;
  persistentPsWorker = null;
  if (!worker) return;
  try {
    worker.stdin.end();
  } catch {
    // ignore
  }
  try {
    if (!worker.killed && worker.exitCode === null) {
      worker.kill();
    }
  } catch {
    // ignore
  }
}

async function runWindowsPowershell(script: string): Promise<{ ok: boolean; stdout: string; error?: string }> {
  if (process.platform !== 'win32') {
    return { ok: false, stdout: '', error: 'Controle Win32 disponível apenas no Windows.' };
  }
  try {
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 6000, windowsHide: true }
    );
    return { ok: true, stdout: stdout.trim() };
  } catch (err: any) {
    return { ok: false, stdout: '', error: err?.message || 'Falha ao executar comando de controle.' };
  }
}

const MEDIA_VK_MAP: Record<string, number> = {
  play_pause: 0xb3,
  next: 0xb0,
  previous: 0xb1,
  stop: 0xb2,
  volume_up: 0xaf,
  volume_down: 0xae,
  volume_mute: 0xad,
};

export async function executeRemoteInput(payload: {
  kind?: string;
  dx?: number;
  dy?: number;
  button?: string;
  text?: string;
}): Promise<{ ok: boolean; kind: string }> {
  const kind = String(payload.kind || 'move');
  if (kind === 'move') {
    const dx = Math.max(-250, Math.min(250, Math.round(Number(payload.dx) || 0)));
    const dy = Math.max(-250, Math.min(250, Math.round(Number(payload.dy) || 0)));
    const worker = ensurePersistentPsWorker();
    if (worker) {
      worker.stdin.write(
        `$p=[System.Windows.Forms.Cursor]::Position;[System.Windows.Forms.Cursor]::Position=New-Object System.Drawing.Point(($p.X+(${dx})),($p.Y+(${dy})))\n`
      );
      return { ok: true, kind };
    }
    const out = await runWindowsPowershell(
      `Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; [System.Windows.Forms.Cursor]::Position=New-Object System.Drawing.Point(($p.X+(${dx})),($p.Y+(${dy})))`
    );
    return { ok: out.ok, kind };
  }

  if (kind === 'scroll') {
    const delta = Math.max(-600, Math.min(600, Math.round(Number(payload.dy) || 0)));
    const worker = ensurePersistentPsWorker();
    if (worker) {
      worker.stdin.write(`[calmonWin32]::mouse_event(0x0800,0,0,${delta},[UIntPtr]::Zero)\n`);
      return { ok: true, kind };
    }
    const out = await runWindowsPowershell(
      `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class calmonMouseWheel { [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo); }'; [calmonMouseWheel]::mouse_event(0x0800, 0, 0, ${delta}, [UIntPtr]::Zero)`
    );
    return { ok: out.ok, kind };
  }

  if (kind === 'click') {
    const button = String(payload.button || 'left') === 'right' ? 'right' : 'left';
    const downFlag = button === 'right' ? 0x0008 : 0x0002;
    const upFlag = button === 'right' ? 0x0010 : 0x0004;
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class calmonMouseClick {
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@
[calmonMouseClick]::mouse_event(${downFlag}, 0, 0, 0, [UIntPtr]::Zero)
[calmonMouseClick]::mouse_event(${upFlag}, 0, 0, 0, [UIntPtr]::Zero)
`;
    const out = await runWindowsPowershell(ps);
    return { ok: out.ok, kind };
  }

  if (kind === 'text') {
    const rawText = String(payload.text || '').slice(0, 200);
    if (!rawText) return { ok: false, kind };
    const escaped = rawText.replace(/'/g, "''").replace(/[+^%~(){}[\]]/g, '{$&}');
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait('${escaped}')
`;
    const out = await runWindowsPowershell(ps);
    return { ok: out.ok, kind };
  }

  return { ok: false, kind };
}

export function createRemoteControlRouter(deps?: { store?: LocalSqliteBrainStore }): Router {
  const router = express.Router();
  const store = deps?.store;

  // Controle remoto executa PowerShell/entrada no host. Sem esta barreira, o
  // auto-registro público criaria uma conta `developer` capaz de controlar a
  // máquina (teclado, clipboard, upload e captura de tela) sem aprovação.
  router.use('/remote', requireAuth, requireRole('admin'));

  router.get('/remote/status', requireAuth, (_req: Request, res: Response) => {
    res.json({
      online: true,
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      uptime_seconds: Math.round(os.uptime()),
      paired_devices_count: serverState.pairedDevicesList.length,
      clipboard_preview: latestClipboardText.slice(0, 120),
      clipboard_updated_at: latestClipboardUpdatedAt || null,
      capabilities: ['touchpad', 'keyboard', 'media', 'clipboard', 'admin_actions'],
    });
  });

  router.post('/remote/media', requireAuth, async (req: Request, res: Response) => {
    const action = String(req.body?.action || '').trim();
    const vk = MEDIA_VK_MAP[action];
    if (!vk) {
      res.status(400).json({ detail: 'Ação de mídia inválida.' });
      return;
    }
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class calmonMediaKey {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
[calmonMediaKey]::keybd_event(${vk}, 0, 0, [UIntPtr]::Zero)
[calmonMediaKey]::keybd_event(${vk}, 0, 2, [UIntPtr]::Zero)
`;
    const out = await runWindowsPowershell(ps);
    res.json({ ok: out.ok, action, detail: out.error || 'Comando de mídia enviado.' });
  });

  router.post('/remote/input', requireAuth, async (req: Request, res: Response) => {
    const kind = String(req.body?.kind || 'move');
    if (!['move', 'scroll', 'click', 'text'].includes(kind)) {
      res.status(400).json({ detail: 'Tipo de entrada inválido.' });
      return;
    }
    if (kind === 'text' && !String(req.body?.text || '').trim()) {
      res.status(400).json({ detail: 'Texto vazio.' });
      return;
    }
    const out = await executeRemoteInput(req.body || {});
    res.json(out);
  });

  router.get('/remote/clipboard', requireAuth, async (_req: Request, res: Response) => {
    const out = await runWindowsPowershell('Get-Clipboard -Raw');
    if (out.ok && out.stdout) {
      latestClipboardText = out.stdout;
      latestClipboardUpdatedAt = nowIso();
    }
    res.json({ text: latestClipboardText, updated_at: latestClipboardUpdatedAt || null });
  });

  router.post('/remote/clipboard', requireAuth, async (req: Request, res: Response) => {
    const text = String(req.body?.text || '').slice(0, 16000);
    const targetSessionId =
      typeof req.body?.target_session_id === 'string' && req.body.target_session_id.trim()
        ? req.body.target_session_id.trim()
        : undefined;
    const actor = (req as Request & { calmonUser?: UserAccount }).calmonUser?.username;
    latestClipboardText = text;
    latestClipboardUpdatedAt = nowIso();
    const safeB64 = Buffer.from(text, 'utf8').toString('base64');
    await runWindowsPowershell(
      `$bytes = [Convert]::FromBase64String('${safeB64}'); $txt = [System.Text.Encoding]::UTF8.GetString($bytes); Set-Clipboard -Value $txt`
    );
    sendRealtimeEventToTarget(
      { sessionId: targetSessionId, username: actor },
      'clipboard_sync',
      { text, updated_at: latestClipboardUpdatedAt }
    );
    res.json({ ok: true, updated_at: latestClipboardUpdatedAt });
  });

  router.post('/remote/system-action', requireAuth, expressRateLimit('remote/system-action', 15, 60_000), async (req: Request, res: Response) => {
    const action = String(req.body?.action || '').trim();
    const approvalIdFromBody = typeof req.body?.approval_id === 'string' ? req.body.approval_id.trim() : '';
    const user = (req as Request & { calmonUser?: UserAccount }).calmonUser;
    const actor = user?.username || 'admin';

    if (action === 'admin_command') {
      res.status(403).json({
        ok: false,
        detail: 'Execução de comando administrativo livre desativada por segurança. Utilize apenas ações permitidas.',
      });
      return;
    }

    if (action === 'lock_screen') {
      const out = await runWindowsPowershell('rundll32.exe user32.dll,LockWorkStation');
      res.json({ ok: out.ok, action, tier: 1 });
      return;
    }

    if (action === 'list_services') {
      const out = await runWindowsPowershell(
        'Get-Service | Select-Object -First 25 Name, DisplayName, Status | ConvertTo-Json'
      );
      let services: unknown[] = [];
      try {
        services = out.stdout ? JSON.parse(out.stdout) : [];
      } catch {
        services = [];
      }
      res.json({ ok: out.ok, action, tier: 1, services });
      return;
    }

    // Nível 2 — Ações administrativas allowlistadas exigem aprovação prévia aprovada e consumida no servidor
    if (action === 'power_sleep' || action === 'restart_service' || action === 'winget_list') {
      const approvedEntry =
        user?.role === 'admin' && approvalIdFromBody
          ? serverState.approvals.find(
              (a) =>
                a.id === approvalIdFromBody &&
                a.action_type === action &&
                a.status === 'approved'
            )
          : undefined;

      if (!approvedEntry) {
        const approvalId = `apr_remote_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        recordApprovalEntry(
          {
            id: approvalId,
            task_id: `remote_${action}`,
            agent_role: 'system_admin',
            action_type: action,
            target: os.hostname(),
            reason: `Solicitação remota de ${actor}: ${action}`,
            risk_level: 'high',
            status: 'pending',
            created_at: nowIso(),
          },
          store
        );
        broadcastRealtimeEvent('approval_requested', { id: approvalId, action, actor });
        res.status(202).json({
          ok: false,
          requires_approval: true,
          approval_id: approvalId,
          tier: 2,
          detail: 'Ação administrativa aguardando aprovação explícita no servidor.',
        });
        return;
      }

      // Consome a aprovação para impedir replay
      approvedEntry.status = 'executed';

      recordAuditEntry(
        {
          actor,
          action: `remote.admin.${action}`,
          resource: os.hostname(),
          status: 'success',
          details: `Executado por ${actor} via aprovação ${approvedEntry.id}`,
        },
        store
      );

      if (action === 'power_sleep') {
        const out = await runWindowsPowershell(
          'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState("Suspend", $false, $false)'
        );
        res.json({ ok: out.ok, action, tier: 2 });
        return;
      }

      if (action === 'winget_list') {
        const out = await runWindowsPowershell('winget list --count 15');
        res.json({ ok: out.ok, action, tier: 2, output: out.stdout.slice(0, 4000) });
        return;
      }

      if (action === 'restart_service') {
        const svc = String(req.body?.service_name || '').replace(/[^a-zA-Z0-9_.-]/g, '');
        if (!svc) {
          res.status(400).json({ detail: 'Informe service_name válido.' });
          return;
        }
        const out = await runWindowsPowershell(`Restart-Service -Name '${svc}' -Force`);
        res.json({ ok: out.ok, action, service: svc, tier: 2, detail: out.error || 'Serviço reiniciado.' });
        return;
      }
    }

    res.status(400).json({ detail: 'Ação de sistema não suportada.' });
  });

  router.post('/remote/notification', requireAuth, (req: Request, res: Response) => {
    const title = String(req.body?.title || 'Notificação Mobile').slice(0, 120);
    const body = String(req.body?.body || '').slice(0, 500);
    const appName = String(req.body?.app_name || 'Android').slice(0, 60);
    broadcastRealtimeEvent('mobile_notification', {
      title,
      body,
      app_name: appName,
      received_at: nowIso(),
    });
    res.json({ ok: true });
  });

  router.post('/remote/upload', requireAuth, expressRateLimit('remote/upload', 20, 60_000), async (req: Request, res: Response) => {
    const safeBaseName = path.basename(String(req.body?.filename || `arquivo_${Date.now()}.bin`)).replace(/[^a-zA-Z0-9._-]/g, '_');
    const rawBase64 = String(req.body?.content_base64 || '').trim();
    const maxBase64Length = 10 * 1024 * 1024;
    if (!rawBase64 || rawBase64.length > maxBase64Length) {
      res.status(400).json({ detail: 'Arquivo ausente ou maior que o limite permitido (10 MB base64).' });
      return;
    }
    const actor = String((req as Request & { calmonUser?: UserAccount }).calmonUser?.username || 'admin').replace(/[^a-zA-Z0-9._-]/g, '_');
    try {
      const receiveDir = path.join(os.homedir(), 'Downloads', 'CalmonReceive', actor);
      await fs.promises.mkdir(receiveDir, { recursive: true });

      const ext = path.extname(safeBaseName);
      const stem = safeBaseName.slice(0, safeBaseName.length - ext.length) || 'arquivo';
      let finalName = safeBaseName;
      let targetPath = path.join(receiveDir, finalName);
      try {
        await fs.promises.access(targetPath);
        finalName = `${stem}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}${ext}`;
        targetPath = path.join(receiveDir, finalName);
      } catch {
        // Arquivo não existe ainda
      }

      const buf = Buffer.from(rawBase64, 'base64');
      await pipeline(Readable.from(buf), fs.createWriteStream(targetPath, { flags: 'wx' }));
      sendRealtimeEventToTarget(
        { username: actor },
        'mobile_file_received',
        { filename: finalName, size_bytes: buf.length, path: targetPath }
      );
      res.status(201).json({ ok: true, filename: finalName, size_bytes: buf.length, path: targetPath });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[RemoteControl] Falha no upload remoto:', redactSecrets(msg));
      res.status(500).json({ detail: 'Falha ao salvar arquivo recebido.' });
    }
  });

  router.get('/remote/screen-peek', requireAuth, expressRateLimit('remote/screen-peek', 12, 60_000), async (_req: Request, res: Response) => {
    const ps = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $bmp.Dispose()
[Convert]::ToBase64String($ms.ToArray())
`;
    const out = await runWindowsPowershell(ps);
    if (!out.ok || !out.stdout) {
      res.status(500).json({ detail: out.error || 'Falha ao capturar tela do PC.' });
      return;
    }
    res.json({ ok: true, mime_type: 'image/jpeg', image_base64: out.stdout });
  });

  router.post('/remote/slides', requireAuth, async (req: Request, res: Response) => {
    const cmd = String(req.body?.action || '').trim();
    const keyMap: Record<string, string> = {
      start: '{F5}',
      next: '{RIGHT}',
      prev: '{LEFT}',
      exit: '{ESC}',
    };
    const sendKey = keyMap[cmd];
    if (!sendKey) {
      res.status(400).json({ detail: 'Ação de apresentação inválida.' });
      return;
    }
    const out = await runWindowsPowershell(
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${sendKey}')`
    );
    res.json({ ok: out.ok, action: cmd });
  });

  router.post('/remote/wol', requireAuth, (req: Request, res: Response) => {
    const macClean = String(req.body?.mac || '').replace(/[^a-fA-F0-9]/g, '');
    if (macClean.length !== 12) {
      res.status(400).json({ detail: 'MAC Address inválido (esperado AA:BB:CC:DD:EE:FF).' });
      return;
    }
    const macBytes = Buffer.from(macClean, 'hex');
    const magic = Buffer.alloc(6 + 16 * 6, 0xff);
    for (let i = 0; i < 16; i += 1) {
      macBytes.copy(magic, 6 + i * 6);
    }
    const sock = dgram.createSocket('udp4');
    sock.bind(() => {
      sock.setBroadcast(true);
      sock.send(magic, 0, magic.length, 9, '255.255.255.255', (err) => {
        sock.close();
        if (err) {
          res.status(500).json({ detail: err.message });
        } else {
          res.json({ ok: true, mac: macClean });
        }
      });
    });
  });

  router.post('/remote/ring', requireAuth, (_req: Request, res: Response) => {
    broadcastRealtimeEvent('ring_phone', { triggered_at: nowIso() });
    res.json({ ok: true, message: 'Sinal enviado para tocar o celular.' });
  });

  router.post('/remote/battery', requireAuth, (req: Request, res: Response) => {
    const level = Math.max(0, Math.min(100, Math.round(Number(req.body?.level) || 0)));
    const charging = Boolean(req.body?.charging);
    broadcastRealtimeEvent('mobile_battery_updated', { level, charging, updated_at: nowIso() });
    res.json({ ok: true, level, charging });
  });

  return router;
}

