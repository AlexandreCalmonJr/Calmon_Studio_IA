import React, { useEffect, useState } from 'react';
import { Bot, Lock } from 'lucide-react';
import { Alert, Button, Input, Select, Switch } from '../../../components/ui';
import { FormField, PageHeader, Section, Toolbar } from '../../../components/ui/layout';
import { getAccountStorageKey } from '../../../services/security/accountScope';
import { useAssistantIdentity } from '../../../context/AssistantIdentityContext';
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
import styles from './AssistantSection.module.css';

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
    <>
      <PageHeader
        icon={<Bot size={18} aria-hidden />}
        title="Assistente"
        subtitle="Preferências do assistente pessoal"
      />

      <Section panel title="Identidade & HUD" subtitle="Nome, clima, densidade e anéis de LED do assistente.">
        <FormField id="assistant-name" label="Nome do assistente">
          <Input
            id="assistant-name"
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            placeholder="Calmon"
          />
        </FormField>
        <Toolbar label="Ações do nome do assistente">
          <Button onClick={() => void saveName()}>Salvar nome</Button>
        </Toolbar>

        <FormField
          id="assistant-city"
          label="Cidade padrão (Clima)"
          hint="Deixe vazio para usar o GPS do dispositivo."
        >
          <Input
            id="assistant-city"
            value={cityDraft}
            onChange={(e) => setCityDraft(e.target.value)}
            placeholder="Ex.: Serpins, Coimbra, São Paulo (vazio = GPS)"
            aria-describedby="assistant-city-hint"
          />
        </FormField>
        <Toolbar label="Ações da cidade padrão">
          <Button onClick={saveCity}>{citySavedFeedback ? 'Cidade salva' : 'Salvar cidade'}</Button>
        </Toolbar>

        <div className={styles.fieldRow}>
          <FormField id="assistant-density" label="Densidade do HUD">
            <Select
              id="assistant-density"
              value={density}
              onChange={(e) => saveDensity(e.target.value as 'focus' | 'full')}
            >
              <option value="focus">Foco</option>
              <option value="full">Completo</option>
            </Select>
          </FormField>

          <FormField id="assistant-led-style" label="Estilo dos anéis de LED">
            <Select
              id="assistant-led-style"
              value={ledStyle}
              onChange={(e) => saveLedStyle(e.target.value as LedRingStyle)}
            >
              {LED_RING_STYLE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </FormField>
        </div>

        <p className={styles.profileNote}>Perfil atual: {profile.experienceMode}</p>
      </Section>

      <Section panel title="Voz do assistente" subtitle="Respostas faladas e escuta por nome.">
        <div className={styles.row}>
          <div className={styles.rowInfo}>
            <span className={styles.rowTitle}>Silenciar respostas em voz</span>
            <span className={styles.rowDesc}>Desativa o áudio de resposta do assistente no HUD.</span>
          </div>
          <div className={styles.rowControl}>
            <Switch
              checked={muted}
              onChange={(next) => saveMuted(next)}
              aria-label="Silenciar respostas em voz"
            />
          </div>
        </div>
        <div className={styles.row}>
          <div className={styles.rowInfo}>
            <span className={styles.rowTitle}>Escuta contínua por nome</span>
            <span className={styles.rowDesc}>
              Permite chamar o assistente por voz sem clicar no microfone.
            </span>
          </div>
          <div className={styles.rowControl}>
            <Switch
              checked={wakeWordEnabled}
              onChange={(next) => {
                setWakeWordEnabled(next);
                setWakeWordEnabledPref(next);
              }}
              aria-label="Escuta contínua por nome"
            />
          </div>
        </div>
        <div className={styles.row}>
          <div className={styles.rowInfo}>
            <span className={styles.rowTitle}>Responder falando em voz alta</span>
            <span className={styles.rowDesc}>Reproduz respostas em áudio automaticamente.</span>
          </div>
          <div className={styles.rowControl}>
            <Switch
              checked={autoSpeakEnabled}
              onChange={(next) => {
                setAutoSpeakEnabled(next);
                setVoiceAutoSpeakPref(next);
              }}
              aria-label="Responder falando em voz alta"
            />
          </div>
        </div>
      </Section>

      <Section panel title="Privacidade do microfone" subtitle="Controle do microfone no HUD.">
        <div className={styles.row}>
          <div className={styles.rowInfo}>
            <span className={styles.rowTitle}>Travar microfone</span>
            <span className={styles.rowDesc}>Bloqueia o uso do microfone no HUD até ser destravado.</span>
          </div>
          <div className={styles.rowControl}>
            <Switch
              checked={micPrivacyLocked}
              onChange={(next) => saveMicPrivacy(next)}
              aria-label="Travar microfone"
            />
          </div>
        </div>
        {micPrivacyLocked && (
          <Alert tone="warning" icon={<Lock size={14} aria-hidden />}>
            Microfone bloqueado. Destrave aqui ou no HUD.
          </Alert>
        )}
      </Section>
    </>
  );
};
