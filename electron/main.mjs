/**
 * Calmon Studio — Processo Principal Electron (.exe / Desktop)
 *
 * Responsabilidades:
 *  - Garantir instância única do aplicativo
 *  - Gerar segredos criptográficos únicos na primeira execução (%APPDATA%/CalmonStudio/runtime-secrets.json)
 *  - Alocar porta local livre (preferência 3000) e iniciar o servidor Express embarcado
 *  - Exibir splash de carregamento enquanto o servidor sobe
 *  - Fornecer System Tray (bandeja) e encerramento limpo do SQLite WAL
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, globalShortcut, ipcMain, nativeImage, shell } from 'electron';
import pkg from 'electron-updater';

const { autoUpdater } = pkg;

const APP_NAME = 'Calmon Studio';
let mainWindow = null;
let spotlightWindow = null;
let tray = null;
let serverHandle = null;
let pythonWorkerProc = null;
let isQuitting = false;

// Modo de teste automatizado (Playwright): dados em pasta temporária, sem tray,
// sem atalho global, sem updater e sem mostrar janela ao usuário.
const E2E_MODE = process.env.CALMON_E2E === '1';
if (process.env.CALMON_USER_DATA_DIR) {
  try {
    app.setPath('userData', path.resolve(process.env.CALMON_USER_DATA_DIR));
  } catch {
    // caminho inválido: mantém o padrão do sistema
  }
}

// Fallback opcional para GPUs problemáticas (white screen / driver crash).
if (process.env.CALMON_DISABLE_GPU === '1') {
  app.disableHardwareAcceleration();
}

/** Valida URLs externas (HTTPS estrito) sem depender de `.startsWith()` ingênuo. */
function isSafeExternalUrl(raw) {
  try {
    const parsed = new URL(String(raw || ''));
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isInternalAppUrl(raw, port) {
  try {
    const parsed = new URL(String(raw || ''));
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      parsed.port === String(port)
    );
  } catch {
    return false;
  }
}

/** Aplica bloqueio de navegação externa e popups em todas as janelas Electron. */
function attachWindowNavigationGuards(win, port) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url) && !isInternalAppUrl(url, port)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (isInternalAppUrl(url, port)) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });
}

function startOptionalPythonWorker(appRoot) {
  if (process.env.CALMON_ENABLE_PYTHON_WORKER === '0') return;
  const workerDir = path.join(appRoot, 'services', 'python-worker');
  if (!fs.existsSync(path.join(workerDir, 'app', 'main.py'))) return;

  const venvPy =
    process.platform === 'win32'
      ? path.join(appRoot, '.venv', 'Scripts', 'python.exe')
      : path.join(appRoot, '.venv', 'bin', 'python3');
  const pythonBin =
    process.env.PYTHON_BIN ||
    (fs.existsSync(venvPy) ? venvPy : process.platform === 'win32' ? 'python' : 'python3');

  try {
    const child = spawn(
      pythonBin,
      ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8001'],
      {
        cwd: workerDir,
        shell: false,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
      }
    );
    child.on('error', () => {
      pythonWorkerProc = null;
    });
    child.on('exit', () => {
      if (pythonWorkerProc === child) pythonWorkerProc = null;
    });
    pythonWorkerProc = child;
    process.env.PYTHON_WORKER_URL = process.env.PYTHON_WORKER_URL || 'http://127.0.0.1:8001';
  } catch {
    pythonWorkerProc = null;
  }
}

function findAvailablePort(preferredPort = 3000) {
  return new Promise((resolve, reject) => {
    const tester = net.createServer();
    tester.once('error', () => {
      const fallback = net.createServer();
      fallback.once('error', reject);
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address();
        const port = typeof addr === 'object' && addr ? addr.port : 3000;
        fallback.close(() => resolve(port));
      });
    });
    tester.listen(preferredPort, '127.0.0.1', () => {
      tester.close(() => resolve(preferredPort));
    });
  });
}

function ensureRuntimeSecrets(userDataDir) {
  const secretsFile = path.join(userDataDir, 'runtime-secrets.json');
  try {
    if (fs.existsSync(secretsFile)) {
      const parsed = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
      if (parsed?.jwtSecret && parsed?.keyvaultMasterKey) {
        return parsed;
      }
    }
  } catch {
    // Recria arquivo se estiver corrompido
  }

  const generated = {
    jwtSecret: crypto.randomBytes(32).toString('hex'),
    keyvaultMasterKey: crypto.randomBytes(32).toString('hex'),
    createdAt: new Date().toISOString(),
  };
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(secretsFile, JSON.stringify(generated, null, 2), { mode: 0o600 });
  return generated;
}

function createTrayIcon() {
  // Ícone SVG minimalista embutido convertido para data URL (funciona sem arquivo externo obrigatório)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#0f172a"/>
    <circle cx="32" cy="32" r="20" fill="none" stroke="#f97316" stroke-width="5"/>
    <text x="32" y="39" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="bold" fill="#f8fafc">C</text>
  </svg>`;
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return nativeImage.createFromDataURL(dataUrl);
}

function setupTray(port) {
  if (tray) return;
  tray = new Tray(createTrayIcon());
  tray.setToolTip(`${APP_NAME} · Controle & IA`);

  const loginSettings = app.getLoginItemSettings ? app.getLoginItemSettings() : { openAtLogin: false };
  const contextMenu = Menu.buildFromTemplate([
    {
      label: `Abrir ${APP_NAME}`,
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Modo Assistente (Calmon)',
      click: () => {
        if (mainWindow) {
          void mainWindow.loadURL(`http://127.0.0.1:${port}/assistente`);
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Abrir Controle Remoto (KDE Connect)',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
          void mainWindow.loadURL(`http://127.0.0.1:${port}/remote`);
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Iniciar com o Sistema',
      type: 'checkbox',
      checked: Boolean(loginSettings.openAtLogin),
      click: (item) => {
        try {
          app.setLoginItemSettings({ openAtLogin: item.checked });
        } catch {
          // ignorado em plataformas sem suporte
        }
      },
    },
    {
      label: `Modo Rede LAN (${process.env.calmon_ALLOW_LAN === '1' ? 'Visível no Wi-Fi' : 'Somente Local'})`,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'Sair com segurança',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function showDesktopNotification(title, body) {
  try {
    if (Notification.isSupported()) {
      const notif = new Notification({ title, body });
      notif.on('click', () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      });
      notif.show();
    }
  } catch {
    // ignorado se o SO bloquear notificações
  }
}

function buildSplashDataUrl() {
  const html = `<!doctype html>
  <html lang="pt-BR">
  <head><meta charset="utf-8"><title>${APP_NAME}</title></head>
  <body style="margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#09090b;color:#f4f4f5;font-family:system-ui,sans-serif;">
    <div style="width:52px;height:52px;border-radius:14px;border:3px solid #f97316;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:24px;margin-bottom:16px;">C</div>
    <div style="font-size:18px;font-weight:700;letter-spacing:-0.01em;">${APP_NAME}</div>
    <div style="font-size:13px;color:#94a3b8;margin-top:6px;">Iniciando banco local e serviços...</div>
  </body>
  </html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function bootDesktopApp() {
  const userDataDir = app.getPath('userData');
  const brainDataDir = path.join(userDataDir, 'calmon-brain');
  const secrets = ensureRuntimeSecrets(userDataDir);
  const port = await findAvailablePort(3000);

  const appRoot = app.getAppPath();
  const distDir = path.join(appRoot, 'dist');
  const serverBundlePath = path.join(appRoot, 'dist-server', 'server.mjs');

  process.env.NODE_ENV = 'production';
  process.env.HOST = '127.0.0.1';
  process.env.PORT = String(port);
  process.env.SQLITE_DATA_DIR = brainDataDir;
  process.env.STATIC_DIST_DIR = distDir;
  process.env.BRAIN_NAME = 'Calmon Studio · Local';
  process.env.ASSISTANT_NAME = 'Calmon IA';
  process.env.JWT_SECRET = process.env.JWT_SECRET || secrets.jwtSecret;
  process.env.KEYVAULT_MASTER_KEY = process.env.KEYVAULT_MASTER_KEY || secrets.keyvaultMasterKey;
  process.env.CALMON_APP_VERSION = app.getVersion();

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: APP_NAME,
    backgroundColor: '#09090b',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#09090b',
      symbolColor: '#a1a1aa',
      height: 49,
    },
    show: false,
    webPreferences: {
      preload: path.join(appRoot, 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
    },
  });

  attachWindowNavigationGuards(mainWindow, port);

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[Calmon Studio Desktop] Renderer encerrado:', details?.reason);
    if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.reload();
      } catch {
        // recuperação best-effort
      }
    }
  });

  mainWindow.on('unresponsive', () => {
    console.warn('[Calmon Studio Desktop] Janela não responsiva; aguardando recuperação.');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && process.platform !== 'darwin' && !E2E_MODE) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  await mainWindow.loadURL(buildSplashDataUrl());
  mainWindow.once('ready-to-show', () => {
    if (E2E_MODE) return;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
  if (!E2E_MODE) setupTray(port);

  startOptionalPythonWorker(appRoot);
  const serverModule = await import(pathToFileURL(serverBundlePath).href);
  serverHandle = await serverModule.startServer();

  await mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  if (!E2E_MODE) {
    showDesktopNotification(APP_NAME, 'Pronto na bandeja para Controle Remoto e IA.');
  }

  try {
    globalShortcut.register('CommandOrControl+Shift+Space', () => {
      if (spotlightWindow && !spotlightWindow.isDestroyed()) {
        if (spotlightWindow.isVisible()) {
          spotlightWindow.hide();
        } else {
          spotlightWindow.show();
          spotlightWindow.focus();
        }
        return;
      }
      spotlightWindow = new BrowserWindow({
        width: 720,
        height: 480,
        frame: false,
        alwaysOnTop: true,
        resizable: true,
        backgroundColor: '#0b0d12',
        webPreferences: {
          preload: path.join(appRoot, 'electron', 'preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      attachWindowNavigationGuards(spotlightWindow, port);
      spotlightWindow.on('blur', () => {
        if (spotlightWindow && !spotlightWindow.isDestroyed()) spotlightWindow.hide();
      });
      spotlightWindow.on('closed', () => {
        spotlightWindow = null;
      });
      void spotlightWindow.loadURL(`http://127.0.0.1:${port}/chat`);
    });
  } catch {
    // atalho global indisponível
  }

  if (E2E_MODE) {
    try {
      globalShortcut.unregisterAll();
    } catch {
      // sem atalho no teste
    }
  }

  try {
    ipcMain.handle('calmon:lock-workstation', (event) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      if (process.platform === 'win32') {
        spawn('rundll32.exe', ['user32.dll,LockWorkStation'], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true };
      }
      return { ok: false, reason: 'Bloqueio nativo disponível apenas no Windows.' };
    });

    const ALLOWED_DESKTOP_APPS = new Set([
      'calc.exe',
      'notepad.exe',
      'explorer.exe',
      'code',
      'spotify:',
      'https://www.google.com',
    ]);
    ipcMain.handle('calmon:open-allowed-app', (event, rawTarget) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      const target = String(rawTarget || '').trim();
      if (!ALLOWED_DESKTOP_APPS.has(target)) {
        throw new Error('Aplicativo não autorizado pela política de segurança.');
      }
      if (target === 'spotify:' || target.startsWith('https://')) {
        void shell.openExternal(target);
      } else {
        spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
      }
      return { ok: true, target };
    });

    ipcMain.handle('calmon:reveal-in-explorer', (event, rawTargetPath) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      const raw = String(rawTargetPath || '').trim();
      if (!raw || raw.includes('..') || raw.includes('\0')) {
        throw new Error('Caminho bloqueado por proteção contra path traversal.');
      }
      const resolved = path.resolve(raw);
      shell.showItemInFolder(resolved);
      return { ok: true, path: resolved };
    });

    ipcMain.handle('calmon:open-validated-file', async (event, rawTargetPath) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      const raw = String(rawTargetPath || '').trim();
      if (!raw || raw.includes('..') || raw.includes('\0')) {
        throw new Error('Caminho bloqueado por proteção contra path traversal.');
      }
      const resolved = path.resolve(raw);
      const errMsg = await shell.openPath(resolved);
      return { ok: !errMsg, path: resolved, error: errMsg || undefined };
    });

    const ALLOWED_UAC_ACTIONS = new Set(['windows_update', 'winget_upgrade', 'sfc_scan']);
    ipcMain.handle('calmon:run-uac-update', (event, rawAction) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      const action = String(rawAction || '').trim();
      if (!ALLOWED_UAC_ACTIONS.has(action)) {
        throw new Error('Ação administrativa não permitida.');
      }
      if (process.platform !== 'win32') {
        return { ok: false, reason: 'Elevação UAC disponível apenas no Windows.' };
      }
      const inner =
        action === 'winget_upgrade'
          ? 'winget upgrade --all --accept-source-agreements --accept-package-agreements'
          : action === 'sfc_scan'
            ? 'sfc /scannow'
            : 'UsoClient StartScan';
      spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `Start-Process powershell.exe -ArgumentList '-NoProfile -Command ${inner}' -Verb RunAs -Wait`],
        { detached: true, stdio: 'ignore' }
      ).unref();
      return { ok: true, action };
    });

    ipcMain.handle('calmon:set-system-volume', (event, rawDirection) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      if (process.platform !== 'win32') {
        return { ok: false, reason: 'Controle de volume nativo disponível apenas no Windows.' };
      }
      const dir = String(rawDirection || 'down');
      const keyCode = dir === 'up' ? 175 : dir === 'mute' ? 173 : 174;
      const psScript = `(New-Object -ComObject WScript.Shell).SendKeys([char]${keyCode})`;
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      return { ok: true, direction: dir };
    });

    ipcMain.handle('calmon:set-audio-ducking', (event, active) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      if (process.platform !== 'win32') {
        return { ok: false, active: Boolean(active) };
      }
      // Atenua/restaura discretamente 2 passos de volume quando o ducking é acionado
      const keyCode = active ? 174 : 175;
      const psScript = `$w = New-Object -ComObject WScript.Shell; $w.SendKeys([char]${keyCode}); $w.SendKeys([char]${keyCode})`;
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      return { ok: true, active: Boolean(active) };
    });

    ipcMain.handle('calmon:media-key', (event, rawKey) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      if (process.platform !== 'win32') {
        return { ok: false, reason: 'Teclas de mídia disponíveis apenas no Windows.' };
      }
      const key = String(rawKey || 'play_pause');
      const keyCode = key === 'next' ? 176 : key === 'prev' ? 177 : 179;
      const psScript = `(New-Object -ComObject WScript.Shell).SendKeys([char]${keyCode})`;
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      return { ok: true, key };
    });

    ipcMain.handle('calmon:read-clipboard', (event) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      return { text: clipboard.readText().slice(0, 4000) };
    });

    ipcMain.handle('calmon:run-winget-install', (event, rawPackageId) => {
      const senderUrl = event.senderFrame?.url || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${port}`) && !senderUrl.startsWith('file://')) {
        throw new Error('Origem IPC não autorizada.');
      }
      const pkg = String(rawPackageId || '').trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$/.test(pkg) || pkg.includes('..')) {
        throw new Error('Identificador winget inválido.');
      }
      if (process.platform !== 'win32') {
        return { ok: false, reason: 'winget disponível apenas no Windows.' };
      }
      spawn(
        'winget.exe',
        ['install', '--id', pkg, '-e', '--accept-source-agreements', '--accept-package-agreements'],
        { detached: true, stdio: 'ignore' }
      ).unref();
      return { ok: true, packageId: pkg };
    });
  } catch {
    // handlers já registrados
  }

  try {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-downloaded', (info) => {
      showDesktopNotification('Atualização Pronta', `Versão ${info?.version || ''} baixada. Clique para reiniciar.`);
      void dialog
        .showMessageBox(mainWindow, {
          type: 'info',
          buttons: ['Reiniciar e Atualizar', 'Depois'],
          defaultId: 0,
          title: 'Calmon Studio · Atualização Disponível',
          message: `A versão ${info?.version || 'mais recente'} foi baixada e está pronta para instalar.`,
        })
        .then((res) => {
          if (res.response === 0) {
            isQuitting = true;
            autoUpdater.quitAndInstall();
          }
        });
    });
    if (!E2E_MODE) {
      void autoUpdater.checkForUpdatesAndNotify().catch(() => {});
      setInterval(
        () => void autoUpdater.checkForUpdatesAndNotify().catch(() => {}),
        6 * 60 * 60 * 1000
      );
    }
  } catch {
    // auto-updater ignorado em dev sem publish
  }
}

const gotSingleLock = E2E_MODE ? true : app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    bootDesktopApp().catch((err) => {
      console.error('[Calmon Studio Desktop] Erro fatal no boot:', err);
      app.quit();
    });
  });

  app.on('before-quit', async () => {
    isQuitting = true;
    try {
      if (pythonWorkerProc && !pythonWorkerProc.killed) {
        pythonWorkerProc.kill();
        pythonWorkerProc = null;
      }
      if (serverHandle?.close) {
        await serverHandle.close();
      }
    } catch {
      // ignora erro no shutdown
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && isQuitting) {
      app.quit();
    }
  });
}
