import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Mic, Radio, Volume2 } from 'lucide-react';
import { PageHeader } from '../../../shared/layout/PageHeader';
import { notify } from '../../../shared/common/Toast';
import { getAccountStorageKey } from '../../../services/security/accountScope';
import { useAssistantIdentity } from '../../../context/AssistantIdentityContext';
import { UnifiedVoiceCatalogPanel } from '../UnifiedVoiceCatalogPanel';
import { GovernancePrivacyPanel } from '../GovernancePrivacyPanel';
import { renderSettingToggle, useGeneralSettings } from './settingsUiHelpers';
import { Button } from '../../../components/ui';

const CompanionHubView = lazy(() =>
  import('../../companion/CompanionHubView').then((m) => ({ default: m.CompanionHubView })),
);

const VOICE_CALIBRATION_PHRASES = [
  'Passo 1/3: Diga "Olá Calmon, estou calibrando minha voz"',
  'Passo 2/3: Diga "Abrir minhas tarefas de hoje"',
  'Passo 3/3: Diga "Qual o resumo do sistema?"',
];

export interface VoiceSectionProps {
  voiceSubMode: 'voice' | 'companion';
  setVoiceSubMode: (mode: 'voice' | 'companion') => void;
  onOpenVoiceHud?: () => void;
  onNavigate?: (tab: string) => void;
}

export const VoiceSection: React.FC<VoiceSectionProps> = ({
  voiceSubMode,
  setVoiceSubMode,
  onOpenVoiceHud,
  onNavigate,
}) => {
  const identity = useAssistantIdentity();
  const { settings, updateGeneralSettings } = useGeneralSettings();

  const [micCalibrating, setMicCalibrating] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micDeviceLabel, setMicDeviceLabel] = useState<string | null>(null);
  const [speechTestStatus, setSpeechTestStatus] = useState<string | null>(null);
  const [voiceCalibrationStep, setVoiceCalibrationStep] = useState<0 | 1 | 2 | 3>(0);
  const [voiceCalibrationSamples, setVoiceCalibrationSamples] = useState<number[]>([]);
  const [savedVoiceThreshold, setSavedVoiceThreshold] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem(getAccountStorageKey('calmon_voice_calibration_v1'));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return typeof parsed?.threshold === 'number' ? parsed.threshold : null;
    } catch {
      return null;
    }
  });
  const [isPlayingVoice, setIsPlayingVoice] = useState(false);

  const micStreamRef = useRef<MediaStream | null>(null);
  const micAudioCtxRef = useRef<AudioContext | null>(null);
  const micRafRef = useRef<number | null>(null);

  const stopMicCalibration = () => {
    if (micRafRef.current !== null) {
      cancelAnimationFrame(micRafRef.current);
      micRafRef.current = null;
    }
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    if (micAudioCtxRef.current) {
      void micAudioCtxRef.current.close().catch(() => {});
      micAudioCtxRef.current = null;
    }
    setMicCalibrating(false);
    setMicLevel(0);
  };

  useEffect(() => {
    return () => stopMicCalibration();
  }, []);

  const runThreeStepVoiceCalibration = async () => {
    if (voiceCalibrationStep !== 0) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      const track = stream.getAudioTracks()[0];
      setMicDeviceLabel(track?.label || 'Microfone padrão do sistema');
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        stream.getTracks().forEach((t) => t.stop());
        notify('AudioContext indisponível neste navegador.', 'warning');
        return;
      }
      const ctx = new AudioCtx();
      micAudioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const collected: number[] = [];
      for (let step = 1 as 1 | 2 | 3; step <= 3; step = (step + 1) as 1 | 2 | 3) {
        setVoiceCalibrationStep(step);
        setSpeechTestStatus(VOICE_CALIBRATION_PHRASES[step - 1]);
        const peaks: number[] = [];
        await new Promise<void>((resolve) => {
          const started = performance.now();
          const sampleTick = () => {
            analyser.getByteFrequencyData(data);
            const avg = data.reduce((sum, v) => sum + v, 0) / (data.length || 1);
            const lvl = Math.min(100, Math.round((avg / 128) * 100));
            setMicLevel(lvl);
            peaks.push(lvl);
            if (performance.now() - started >= 2200) {
              resolve();
              return;
            }
            micRafRef.current = requestAnimationFrame(sampleTick);
          };
          sampleTick();
        });
        const stepAvg = Math.round(peaks.reduce((a, b) => a + b, 0) / Math.max(1, peaks.length));
        collected.push(stepAvg);
        setVoiceCalibrationSamples([...collected]);
      }

      const overallAvg = Math.round(collected.reduce((a, b) => a + b, 0) / collected.length);
      const threshold = Math.max(8, Math.min(45, Math.round(overallAvg * 0.45)));
      setSavedVoiceThreshold(threshold);
      try {
        localStorage.setItem(
          getAccountStorageKey('calmon_voice_calibration_v1'),
          JSON.stringify({ threshold, samples: collected, updatedAt: new Date().toISOString() }),
        );
      } catch {}
      setSpeechTestStatus(
        `Voz calibrada com 3 amostras (${collected.join('%, ')}%). Sensibilidade ajustada para ${threshold}%.`,
      );
      notify('Calibração de voz concluída com 3 amostras!', 'success');
    } catch (err: any) {
      notify(`Erro ao calibrar voz: ${err?.name || ''} ${err?.message || ''}`.trim(), 'error');
      setSpeechTestStatus(`Erro getUserMedia: ${err?.name || 'Error'} — ${err?.message || 'Permissão negada'}`);
    } finally {
      setVoiceCalibrationStep(0);
      stopMicCalibration();
    }
  };

  const startMicCalibration = async () => {
    if (micCalibrating) {
      stopMicCalibration();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      const track = stream.getAudioTracks()[0];
      setMicDeviceLabel(track?.label || 'Microfone padrão do sistema');
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        micAudioCtxRef.current = ctx;
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteFrequencyData(data);
          const avg = data.reduce((sum, v) => sum + v, 0) / (data.length || 1);
          setMicLevel(Math.min(100, Math.round((avg / 128) * 100)));
          micRafRef.current = requestAnimationFrame(tick);
        };
        tick();
      }
      setMicCalibrating(true);
    } catch (err: any) {
      notify(`Erro ao acessar microfone: ${err?.name || ''} ${err?.message || ''}`.trim(), 'error');
      setSpeechTestStatus(`Erro getUserMedia: ${err?.name || 'Error'} — ${err?.message || 'Permissão negada'}`);
    }
  };

  const runSpeechEngineTest = () => {
    const SpeechRecognitionCtor =
      (window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: any }).webkitSpeechRecognition;
    if (!SpeechRecognitionCtor) {
      setSpeechTestStatus('SpeechRecognition indisponível neste navegador.');
      return;
    }
    try {
      const rec = new SpeechRecognitionCtor();
      rec.lang = 'pt-BR';
      rec.interimResults = true;
      setSpeechTestStatus('Ouvindo por alguns segundos... fale algo agora.');
      rec.onresult = (ev: any) => {
        const text = ev?.results?.[0]?.[0]?.transcript || '';
        if (text) setSpeechTestStatus(`Reconhecido: "${text}"`);
      };
      rec.onerror = (ev: any) => {
        setSpeechTestStatus(
          `Erro SpeechRecognition: "${ev?.error || 'unknown'}"${ev?.message ? ` (${ev.message})` : ''}${
            ev?.error === 'network'
              ? ' — Chromium no Linux costuma bloquear o serviço de voz online do Google.'
              : ''
          }`,
        );
      };
      rec.start();
    } catch (err: any) {
      setSpeechTestStatus(`Falha ao iniciar SpeechRecognition: ${err?.message || err}`);
    }
  };

  return (
    <>
      <PageHeader
        icon={<Mic size={18} />}
        title="Voz & Áudio"
        subtitle="Ajuste os modelos de fala (STT/TTS), sensibilidade VAD e controles do Companion de voz."
      />

      <div className="calmon-settings-tabs" role="tablist" aria-label="Modo de voz e áudio">
        <button
          type="button"
          role="tab"
          aria-selected={voiceSubMode === 'voice'}
          onClick={() => setVoiceSubMode('voice')}
          className={`calmon-settings-tab-btn ${voiceSubMode === 'voice' ? 'is-active' : ''}`}
        >
          <Mic size={14} />
          <span>Voz, STT &amp; TTS</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={voiceSubMode === 'companion'}
          onClick={() => setVoiceSubMode('companion')}
          className={`calmon-settings-tab-btn ${voiceSubMode === 'companion' ? 'is-active' : ''}`}
        >
          <Radio size={14} />
          <span>Companion &amp; Áudio Avançado</span>
        </button>
      </div>

      {voiceSubMode === 'companion' ? (
        <div className="calmon-settings-embedded">
          <Suspense
            fallback={
              <div className="calmon-settings-card" style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
                A carregar Companion &amp; Áudio...
              </div>
            }
          >
            <CompanionHubView
              onOpenVoiceHud={onOpenVoiceHud || (() => {})}
              onNavigate={onNavigate || (() => {})}
            />
          </Suspense>
        </div>
      ) : (
        <>
          <UnifiedVoiceCatalogPanel />
          <GovernancePrivacyPanel />

          <section className="calmon-settings-card" style={{ gap: '18px' }}>
            <div>
              <label className="user-profile-field-label" htmlFor="voice-stt-model">
                Motor de Reconhecimento de Fala (STT)
              </label>
              <select
                id="voice-stt-model"
                value={settings.sttModel}
                onChange={(e) => updateGeneralSettings({ sttModel: e.target.value })}
                className="calmon-select"
              >
                <option value="webspeech">Reconhecimento do Navegador (Web Speech API · Gratuito)</option>
                <option value="whisper_groq">Whisper Large v3 Turbo (Backend · requer chave Groq)</option>
                <option value="whisper_openai">Whisper-1 (Backend · requer chave OpenAI)</option>
              </select>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                <label
                  htmlFor="voice-vad-pause"
                  style={{ fontSize: '0.84rem', color: 'var(--text-primary)', fontWeight: 500 }}
                >
                  Pausa antes de enviar
                </label>
                <span
                  className="calmon-tabular"
                  style={{ fontSize: '0.82rem', fontFamily: 'var(--font-mono)', color: 'var(--accent-light)', fontWeight: 600 }}
                >
                  {settings.vadPauseSeconds.toFixed(1)} s
                </span>
              </div>
              <p className="calmon-setting-row__desc" style={{ margin: '0 0 8px 0' }}>
                Em uma conversa por voz, o assistente envia suas palavras quando você para de falar por esse tempo.
              </p>
              <input
                id="voice-vad-pause"
                type="range"
                min="0.5"
                max="3.0"
                step="0.1"
                value={settings.vadPauseSeconds}
                onChange={(e) => updateGeneralSettings({ vadPauseSeconds: parseFloat(e.target.value) })}
                style={{ width: '100%', accentColor: 'var(--accent-color)' }}
              />
            </div>

            <div>
              <label className="user-profile-field-label" htmlFor="voice-tts-model">
                Motor de Resposta Falada (TTS)
              </label>
              <select
                id="voice-tts-model"
                value={settings.ttsModel}
                onChange={(e) => updateGeneralSettings({ ttsModel: e.target.value })}
                className="calmon-select"
              >
                <option value="edge_neural">Edge Neural PT-BR (Voz Humana Natural · Gratuito)</option>
                <option value="openai_tts">OpenAI Neural TTS (tts-1 · requer chave OpenAI)</option>
                <option value="webspeech">Voz Nativa do Sistema (Web Speech API · Offline)</option>
              </select>
            </div>

            <div
              className="calmon-setting-row"
              style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '14px' }}
            >
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Ler respostas em voz alta</div>
                <div className="calmon-setting-row__desc">
                  A {identity.assistantName || 'Calmon IA'} reproduzirá a fala automaticamente ao término da resposta gerada.
                </div>
              </div>
              <div className="calmon-setting-row__control">
                {renderSettingToggle(
                  settings.ttsEnabled,
                  () => updateGeneralSettings({ ttsEnabled: !settings.ttsEnabled }),
                  'Ler respostas em voz alta',
                )}
              </div>
            </div>

            <div className="calmon-setting-row" style={{ alignItems: 'flex-end' }}>
              <div style={{ flex: 1, minWidth: '200px' }}>
                <label className="user-profile-field-label" htmlFor="voice-selector">
                  Voz do Assistente
                </label>
                <select
                  id="voice-selector"
                  value={settings.selectedVoice}
                  onChange={(e) => updateGeneralSettings({ selectedVoice: e.target.value })}
                  className="calmon-select"
                >
                  <option value="female_1">Voz feminina 1 (Suave)</option>
                  <option value="male_1">Voz masculina 1 (Grave)</option>
                  <option value="neutral_1">Voz neutra (Equilibrada)</option>
                </select>
              </div>

              <Button
                type="button"
                onClick={() => {
                  if ('speechSynthesis' in window) {
                    window.speechSynthesis.cancel();
                    const utt = new SpeechSynthesisUtterance(
                      'Olá! Esta é uma demonstração da voz configurada no Calmon Studio.',
                    );
                    utt.lang = 'pt-BR';
                    utt.rate = settings.speechSpeed;
                    setIsPlayingVoice(true);
                    utt.onend = () => setIsPlayingVoice(false);
                    utt.onerror = () => setIsPlayingVoice(false);
                    window.speechSynthesis.speak(utt);
                  } else {
                    notify('Navegador não suporta síntese de áudio.', 'warning');
                  }
                }}
                disabled={isPlayingVoice}
                variant="secondary"
                size="sm"
              >
                <Volume2 size={14} />
                <span>{isPlayingVoice ? 'Reproduzindo…' : 'Ouvir Demonstração'}</span>
              </Button>
            </div>

            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Velocidade da Fala</div>
                <div className="calmon-setting-row__desc">
                  Ajuste o ritmo de reprodução da síntese vocal nas respostas.
                </div>
              </div>
              <div className="calmon-segmented" role="group" aria-label="Velocidade da fala">
                {[1.0, 1.25, 1.5].map((speed) => (
                  <button
                    key={speed}
                    type="button"
                    onClick={() => updateGeneralSettings({ speechSpeed: speed })}
                    className={`calmon-segmented-btn calmon-tabular ${settings.speechSpeed === speed ? 'is-active' : ''}`}
                    aria-pressed={settings.speechSpeed === speed}
                  >
                    {speed}x
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="calmon-settings-card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="calmon-setting-row">
              <div className="calmon-setting-row__info">
                <div className="calmon-setting-row__title">Calibração de Microfone &amp; Diagnóstico</div>
                <div className="calmon-setting-row__desc">
                  Teste se o navegador capta o áudio do microfone e verifique o motor de reconhecimento de voz.
                </div>
              </div>
              <div className="calmon-setting-row__control" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <Button
                  type="button"
                  onClick={() => void runThreeStepVoiceCalibration()}
                  disabled={voiceCalibrationStep !== 0}
                  variant={voiceCalibrationStep !== 0 ? 'primary' : 'secondary'}
                  size="sm"
                >
                  <Mic size={14} />
                  <span>
                    {voiceCalibrationStep !== 0
                      ? `Gravando ${voiceCalibrationStep}/3...`
                      : savedVoiceThreshold !== null
                        ? `Recalibrar Voz (3x · ${savedVoiceThreshold}%)`
                        : 'Calibrar Voz (3x)'}
                  </span>
                </Button>
                <Button
                  type="button"
                  onClick={() => void startMicCalibration()}
                  variant={micCalibrating ? 'primary' : 'ghost'}
                  size="sm"
                >
                  <span>{micCalibrating ? 'Parar Medidor' : 'Testar Nível'}</span>
                </Button>
                <Button
                  type="button"
                  onClick={runSpeechEngineTest}
                  variant="secondary"
                  size="sm"
                >
                  <span>Testar Reconhecimento</span>
                </Button>
              </div>
            </div>

            {voiceCalibrationSamples.length > 0 && (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                {voiceCalibrationSamples.map((val, idx) => (
                  <span
                    key={idx}
                    className="calmon-tabular"
                    style={{
                      padding: '3px 8px',
                      borderRadius: '8px',
                      backgroundColor: 'var(--bg-primary)',
                      border: '1px solid var(--border-color)',
                    }}
                  >
                    Amostra {idx + 1}/3: {val}%
                  </span>
                ))}
              </div>
            )}

            {(micCalibrating || micDeviceLabel) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                  <span>Dispositivo: {micDeviceLabel || '—'}</span>
                  <span className="calmon-tabular">{micLevel}%</span>
                </div>
                <div style={{ height: '8px', borderRadius: '999px', backgroundColor: 'var(--bg-tertiary)', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${micLevel}%`,
                      height: '100%',
                      background: micLevel > 65 ? '#22c55e' : 'var(--accent-color)',
                      transition: 'width 80ms linear',
                    }}
                  />
                </div>
              </div>
            )}

            {speechTestStatus && (
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: '10px',
                  backgroundColor: 'var(--bg-primary)',
                  border: '1px solid var(--border-color)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '0.75rem',
                  color: 'var(--text-secondary)',
                }}
              >
                {speechTestStatus}
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
};

