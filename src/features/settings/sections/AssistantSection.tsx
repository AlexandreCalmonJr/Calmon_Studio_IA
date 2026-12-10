import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { PageHeader } from '../../../shared/layout/PageHeader';
import { getAccountStorageKey } from '../../../services/security/accountScope';
import { useAssistantIdentity } from '../../../context/AssistantIdentityContext';
import { Button } from '../../../components/ui';
import { renderSettingToggle } from './settingsUiHelpers';
import {
  getStoredLedRingStyle,
  LED_RING_STYLE_OPTIONS,
  saveStoredLedRingStyle,
  type LedRingStyle,
} from '../../../services/assistant/hud/assistantHudEngine';
import {
  getStoredWeatherCity,
  saveStoredWeatherCity,
} from '../../../services/assistant/hud/assistantWeather';
import {
  getVoiceAutoSpeakPref,
  getWakeWordEnabledPref,
  setVoiceAutoSpeakPref,
  setWakeWordEnabledPref,
} from '../../../hooks/useWakeWordListener';

function readBoolPref(key: string, fallback = false): boolean {
  try {
    return localStorage.getItem(getAccountStorageKey(key)) === 'true' || localStorage.getItem(getAccountStorageKey(key)) === '1';
  } catch {
    return fallback;
  }
}

function writeBoolPref(key: string, value: boolean): void {
  try {
    localStorage.setItem(getAccountStorageKey(key), value ? '1' : '0');
    window.dispatchEvent(new Event('calmon_hud_prefs_changed'));
  } catch {
    // ignore
  }
}

export const AssistantSection: React.FC = () => {
  const { assistantName, setAssistantName, profile } = useAssistantIdentity();
  const [nameDraft, setNameDraft] = useState(assistantName);
  const [cityDraft, setCityDraft] = useState(() => getStoredWeatherCity());
  const [citySavedFeedback, setCitySavedFeedback] = useState(false);
  const [density, setDensity] = useState<'focus' | 'full'>(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_hud_density')) === 'full' ? 'full' : 'focus';
    } catch {
      return 'focus';
    }
  });
  const [ledStyle, setLedStyle] = useState<LedRingStyle>(() => getStoredLedRingStyle());
  const [muted, setMuted] = useState<boolean>(() => readBoolPref('calmon_hud_muted', false));
  const [micPrivacyLocked, setMicPrivacyLocked] = useState<boolean>(() =>
    readBoolPref('calmon_mic_privacy_locked', false),
  );
  const [wakeWordEnabled, setWakeWordEnabled] = useState<boolean>(() => getWakeWordEnabledPref());
  const [autoSpeakEnabled, setAutoSpeakEnabled] = useState<boolean>(() => getVoiceAutoSpeakPref());

  useEffect(() => {
    setNameDraft(assistantName);
  }, [assistantName]);

  useEffect(() => {
    const sync = () => {
      try {
        setDensity(localStorage.getItem(getAccountStorageKey('calmon_hud_density')) === 'full' ? 'full' : 'focus');
      } catch {}
      setLedStyle(getStoredLedRingStyle());
      setMuted(readBoolPref('calmon_hud_muted', false));
      setMicPrivacyLocked(readBoolPref('calmon_mic_privacy_locked', false));
      setWakeWordEnabled(getWakeWordEnabledPref());
      setAutoSpeakEnabled(getVoiceAutoSpeakPref());
      setCityDraft(getStoredWeatherCity());
    };
    window.addEventListener('calmon_hud_prefs_changed', sync);
    window.addEventListener('calmon_voice_prefs_changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('calmon_hud_prefs_changed', sync);
      window.removeEventListener('calmon_voice_prefs_changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const saveName = async () => {
    const clean = nameDraft.trim() || 'Calmon';
    await setAssistantName(clean);
  };

  const saveCity = () => {
    saveStoredWeatherCity(cityDraft);
    setCitySavedFeedback(true);
    window.setTimeout(() => setCitySavedFeedback(false), 2000);
  };

  const saveDensity = (value: 'focus' | 'full') => {
    setDensity(value);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_hud_density'), value);
      window.dispatchEvent(new Event('calmon_hud_prefs_changed'));
    } catch {
      // ignore
    }
  };

  const saveLedStyle = (value: LedRingStyle) => {
    setLedStyle(value);
    saveStoredLedRingStyle(value);
    window.dispatchEvent(new Event('calmon_hud_prefs_changed'));
  };

  const saveMuted = (value: boolean) => {
    setMuted(value);
    writeBoolPref('calmon_hud_muted', value);
  };

  const saveMicPrivacy = (value: boolean) => {
    setMicPrivacyLocked(value);
    writeBoolPref('calmon_mic_privacy_locked', value);
  };

  return (
    <div className="calmon-settings-section">
      <PageHeader title="Assistente" subtitle="Preferências do assistente pessoal" />
      <div className="calmon-settings-card">
        <label>
          <span>Nome do assistente</span>
          <input value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} />
        </label>
        <Button onClick={() => void saveName()}>Salvar nome</Button>

        <label>
          <span>Cidade padrão (Clima)</span>
          <input
            value={cityDraft}
            onChange={(e) => setCityDraft(e.target.value)}
            placeholder="Ex.: Serpins, Coimbra, São Paulo (vazio = GPS)"
          />
        </label>
        <Button onClick={saveCity}>
          {citySavedFeedback ? 'Cidade salva' : 'Salvar cidade'}
        </Button>

        <label>
          <span>Densidade do HUD</span>
          <select value={density} onChange={(e) => saveDensity(e.target.value as 'focus' | 'full')}>
            <option value="focus">Foco</option>
            <option value="full">Completo</option>
          </select>
        </label>

        <label>
          <span>Estilo dos anéis de LED</span>
          <select value={ledStyle} onChange={(e) => saveLedStyle(e.target.value as LedRingStyle)}>
            {LED_RING_STYLE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <p>Perfil atual: {profile.experienceMode}</p>
      </div>

      <div className="calmon-settings-card" >
        <h3 className="calmon-settings-section__title">Voz do assistente</h3>
        <div className="calmon-setting-row">
          <div className="calmon-setting-row__info">
            <div className="calmon-setting-row__title">Silenciar respostas em voz</div>
            <div className="calmon-setting-row__desc">Desativa o áudio de resposta do assistente no HUD.</div>
          </div>
          <div className="calmon-setting-row__control">
            {renderSettingToggle(muted, () => saveMuted(!muted), 'Silenciar respostas em voz')}
          </div>
        </div>
        <div className="calmon-setting-row">
          <div className="calmon-setting-row__info">
            <div className="calmon-setting-row__title">Escuta contínua por nome</div>
            <div className="calmon-setting-row__desc">Permite chamar o assistente por voz sem clicar no microfone.</div>
          </div>
          <div className="calmon-setting-row__control">
            {renderSettingToggle(wakeWordEnabled, () => {
              const next = !wakeWordEnabled;
              setWakeWordEnabled(next);
              setWakeWordEnabledPref(next);
            }, 'Escuta contínua por nome')}
          </div>
        </div>
        <div className="calmon-setting-row">
          <div className="calmon-setting-row__info">
            <div className="calmon-setting-row__title">Responder falando em voz alta</div>
            <div className="calmon-setting-row__desc">Reproduz respostas em áudio automaticamente.</div>
          </div>
          <div className="calmon-setting-row__control">
            {renderSettingToggle(autoSpeakEnabled, () => {
              const next = !autoSpeakEnabled;
              setAutoSpeakEnabled(next);
              setVoiceAutoSpeakPref(next);
            }, 'Responder falando em voz alta')}
          </div>
        </div>
      </div>

      <div className="calmon-settings-card" >
        <h3 className="calmon-settings-section__title">Privacidade do microfone</h3>
        <div className="calmon-setting-row">
          <div className="calmon-setting-row__info">
            <div className="calmon-setting-row__title">Travar microfone</div>
            <div className="calmon-setting-row__desc">Bloqueia o uso do microfone no HUD até ser destravado.</div>
          </div>
          <div className="calmon-setting-row__control">
            {renderSettingToggle(micPrivacyLocked, () => saveMicPrivacy(!micPrivacyLocked), 'Travar microfone')}
          </div>
        </div>
        {micPrivacyLocked && (
          <p>
            <Lock size={12} /> Microfone bloqueado. Destrave aqui ou no HUD.
          </p>
        )}
      </div>
    </div>
  );
};
