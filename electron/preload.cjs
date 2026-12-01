/**
 * Calmon Studio — Electron Preload Bridge
 * Expõe ações seguras e parametrizadas para o frontend sem habilitar nodeIntegration.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('calmonDesktop', {
  isDesktop: true,
  platform: process.platform,
  appVersion: process.env.CALMON_APP_VERSION || '3.2.0',
  lockWorkstation: () => ipcRenderer.invoke('calmon:lock-workstation'),
  openAllowedApp: (appName) => ipcRenderer.invoke('calmon:open-allowed-app', appName),
  revealInExplorer: (targetPath) => ipcRenderer.invoke('calmon:reveal-in-explorer', targetPath),
  openValidatedFile: (targetPath) => ipcRenderer.invoke('calmon:open-validated-file', targetPath),
  setSystemVolume: (direction) => ipcRenderer.invoke('calmon:set-system-volume', direction),
  setAudioDucking: (active) => ipcRenderer.invoke('calmon:set-audio-ducking', active),
  sendMediaKey: (key) => ipcRenderer.invoke('calmon:media-key', key),
  readClipboardText: () => ipcRenderer.invoke('calmon:read-clipboard'),
  runWingetInstall: (packageId) => ipcRenderer.invoke('calmon:run-winget-install', packageId),
  runUacUpdate: (action) => ipcRenderer.invoke('calmon:run-uac-update', action),
});
