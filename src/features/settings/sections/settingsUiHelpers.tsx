import React, { useState, useEffect } from 'react';
import { getAccountStorageKey } from '../../../services/security/accountScope';

export interface GeneralSettingsState {
  sendShortcut: 'enter' | 'ctrl_enter';
  orderConversations: 'unread_group' | 'recent' | 'manual';
  showAgentSteps: boolean;
  compactMessageActions: boolean;
  openExternalLinksIn: 'default_browser' | 'embedded';
  linkTelemetryToAccount: boolean;
  sttModel: string;
  vadPauseSeconds: number;
  ttsModel: string;
  ttsEnabled: boolean;
  selectedVoice: string;
  speechSpeed: number;
}

const DEFAULT_GENERAL_SETTINGS: GeneralSettingsState = {
  sendShortcut: 'enter',
  orderConversations: 'unread_group',
  showAgentSteps: false,
  compactMessageActions: true,
  openExternalLinksIn: 'default_browser',
  linkTelemetryToAccount: false,
  sttModel: 'webspeech',
  vadPauseSeconds: 1.5,
  ttsModel: 'edge_neural',
  ttsEnabled: true,
  selectedVoice: 'female_1',
  speechSpeed: 1.0,
};

export function useGeneralSettings() {
  const [settings, setSettings] = useState<GeneralSettingsState>(DEFAULT_GENERAL_SETTINGS);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(getAccountStorageKey('jarvis_openbot_general_settings'));
      if (!raw) return;
      const parsed = JSON.parse(raw);
      setSettings((prev) => ({
        ...prev,
        ...(parsed.sendShortcut ? { sendShortcut: parsed.sendShortcut } : {}),
        ...(parsed.orderConversations ? { orderConversations: parsed.orderConversations } : {}),
        ...(typeof parsed.showAgentSteps === 'boolean' ? { showAgentSteps: parsed.showAgentSteps } : {}),
        ...(typeof parsed.compactMessageActions === 'boolean'
          ? { compactMessageActions: parsed.compactMessageActions }
          : {}),
        ...(parsed.openExternalLinksIn ? { openExternalLinksIn: parsed.openExternalLinksIn } : {}),
        ...(typeof parsed.linkTelemetryToAccount === 'boolean'
          ? { linkTelemetryToAccount: parsed.linkTelemetryToAccount }
          : {}),
        ...(typeof parsed.vadPauseSeconds === 'number' ? { vadPauseSeconds: parsed.vadPauseSeconds } : {}),
        ...(typeof parsed.sttModel === 'string' &&
        ['webspeech', 'whisper_groq', 'whisper_openai'].includes(parsed.sttModel)
          ? { sttModel: parsed.sttModel }
          : {}),
        ...(typeof parsed.ttsModel === 'string' &&
        ['edge_neural', 'webspeech', 'openai_tts'].includes(parsed.ttsModel)
          ? { ttsModel: parsed.ttsModel }
          : {}),
        ...(typeof parsed.ttsEnabled === 'boolean' ? { ttsEnabled: parsed.ttsEnabled } : {}),
        ...(typeof parsed.selectedVoice === 'string' ? { selectedVoice: parsed.selectedVoice } : {}),
        ...(typeof parsed.speechSpeed === 'number' ? { speechSpeed: parsed.speechSpeed } : {}),
      }));
    } catch {
      // ignore malformed localStorage
    }
  }, []);

  const updateGeneralSettings = (updates: Partial<GeneralSettingsState>) => {
    setSettings((prev) => {
      const next = { ...prev, ...updates };
      try {
        localStorage.setItem(getAccountStorageKey('jarvis_openbot_general_settings'), JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  };

  return { settings, updateGeneralSettings };
}

export const renderSettingToggle = (
  checked: boolean,
  onToggle: () => void,
  ariaLabel: string,
): React.ReactNode => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    onClick={onToggle}
    className={`jarvis-switch ${checked ? 'is-checked' : ''}`}
  >
    <span className="jarvis-switch__thumb" />
  </button>
);

export const renderPolicyStatus = (label: string): React.ReactNode => (
  <span
    style={{
      fontSize: '0.76rem',
      fontWeight: 600,
      color: '#4ade80',
      whiteSpace: 'nowrap',
    }}
  >
    {label}
  </span>
);

