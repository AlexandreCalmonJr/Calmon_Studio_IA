import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Mic, Radio, Volume2 } from 'lucide-react';
import { Alert, Badge, Button, Select, Segmented, Switch, Tabs } from '../../../components/ui';
import { FormField, PageHeader, Section, Toolbar } from '../../../components/ui/layout';
import { notify } from '../../../shared/common/Toast';
import { getAccountStorageKey } from '../../../services/security/accountScope';
import { useAssistantIdentity } from '../../../context/AssistantIdentityContext';
import { UnifiedVoiceCatalogPanel } from '../UnifiedVoiceCatalogPanel';
import { GovernancePrivacyPanel } from '../GovernancePrivacyPanel';
import { useGeneralSettings } from './settingsUiHelpers';
import styles from './VoiceSection.module.css';

const CompanionHubView = lazy(() =>
  import('../../companion/CompanionHubView').then((m) => ({ default: m.CompanionHubView })),
);

const VOICE_CALIBRATION_PHRASES = [
  'Passo 1/3: Diga "Olá Calmon, estou calibrando minha voz"',
  'Passo 2/3: Diga "Abrir minhas tarefas de hoje"',
  'Passo 3/3: Diga "Qual o resumo do sistema?"',
];

const SPEECH_SPEEDS = [1.0, 1.25, 1.5];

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
        icon={<Mic size={18} aria-hidden />}
        title="Voz & Áudio"
        subtitle="Ajuste os modelos de fala (STT/TTS), sensibilidade VAD e controles do Companion de voz."
      />

      <Tabs
        aria-label="Modo de voz e áudio"
        value={voiceSubMode}
        onChange={setVoiceSubMode}
        items={[
          { id: 'voice', label: 'Voz, STT & TTS', icon: <Mic size={14} aria-hidden /> },
          { id: 'companion', label: 'Companion & Áudio Avançado', icon: <Radio size={14} aria-hidden /> },
        ]}
      />

      {voiceSubMode === 'companion' ? (
        <div className={styles.embedded}>
          <Suspense fallback={<Alert tone="info">A carregar Companion &amp; Áudio...</Alert>}>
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

          <Section panel title="Motores de Voz" subtitle="Reconhecimento, resposta falada e controles do assistente.">
            <FormField id="voice-stt-model" label="Motor de Reconhecimento de Fala (STT)">
              <Select
                id="voice-stt-model"
                value={settings.sttModel}
                onChange={(e) => updateGeneralSettings({ sttModel: e.target.value })}
              >
                <option value="webspeech">Reconhecimento do Navegador (Web Speech API · Gratuito)</option>
                <option value="whisper_groq">Whisper Large v3 Turbo (Backend · requer chave Groq)</option>
                <option value="whisper_openai">Whisper-1 (Backend · requer chave OpenAI)</option>
              </Select>
            </FormField>

            <FormField
              id="voice-vad-pause"
              label={
                <span className={styles.vadLabel}>
                  Pausa antes de enviar
                  <span className={styles.vadValue}>{settings.vadPauseSeconds.toFixed(1)} s</span>
                </span>
              }
              hint="Em uma conversa por voz, o assistente envia suas palavras quando você para de falar por esse tempo."
            >
              <input
                id="voice-vad-pause"
                type="range"
                min="0.5"
                max="3.0"
                step="0.1"
                value={settings.vadPauseSeconds}
                onChange={(e) => updateGeneralSettings({ vadPauseSeconds: parseFloat(e.target.value) })}
                className={styles.range}
                aria-describedby="voice-vad-pause-hint"
              />
            </FormField>

            <FormField id="voice-tts-model" label="Motor de Resposta Falada (TTS)">
              <Select
                id="voice-tts-model"
                value={settings.ttsModel}
                onChange={(e) => updateGeneralSettings({ ttsModel: e.target.value })}
              >
                <option value="edge_neural">Edge Neural PT-BR (Voz Humana Natural · Gratuito)</option>
                <option value="openai_tts">OpenAI Neural TTS (tts-1 · requer chave OpenAI)</option>
                <option value="webspeech">Voz Nativa do Sistema (Web Speech API · Offline)</option>
              </Select>
            </FormField>

            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.rowTitle}>Ler respostas em voz alta</span>
                <span className={styles.rowDesc}>
                  A {identity.assistantName || 'Calmon IA'} reproduzirá a fala automaticamente ao término
                  da resposta gerada.
                </span>
              </div>
              <div className={styles.rowControl}>
                <Switch
                  checked={settings.ttsEnabled}
                  onChange={(next) => updateGeneralSettings({ ttsEnabled: next })}
                  aria-label="Ler respostas em voz alta"
                />
              </div>
            </div>

            <div className={styles.row}>
              <FormField id="voice-selector" label="Voz do Assistente" className={styles.grow}>
                <Select
                  id="voice-selector"
                  value={settings.selectedVoice}
                  onChange={(e) => updateGeneralSettings({ selectedVoice: e.target.value })}
                >
                  <option value="female_1">Voz feminina 1 (Suave)</option>
                  <option value="male_1">Voz masculina 1 (Grave)</option>
                  <option value="neutral_1">Voz neutra (Equilibrada)</option>
                </Select>
              </FormField>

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
                <Volume2 size={14} aria-hidden />
                <span>{isPlayingVoice ? 'Reproduzindo…' : 'Ouvir Demonstração'}</span>
              </Button>
            </div>

            <div className={styles.row}>
              <div className={styles.rowInfo}>
                <span className={styles.rowTitle}>Velocidade da Fala</span>
                <span className={styles.rowDesc}>
                  Ajuste o ritmo de reprodução da síntese vocal nas respostas.
                </span>
              </div>
              <div className={styles.rowControl}>
                <Segmented
                  aria-label="Velocidade da fala"
                  size="sm"
                  value={String(settings.speechSpeed)}
                  onChange={(next) => updateGeneralSettings({ speechSpeed: Number(next) })}
                  options={SPEECH_SPEEDS.map((speed) => ({ id: String(speed), label: `${speed}x` }))}
                />
              </div>
            </div>
          </Section>

          <Section
            panel
            title="Calibração de Microfone & Diagnóstico"
            subtitle="Teste se o navegador capta o áudio do microfone e verifique o motor de reconhecimento de voz."
          >
            <Toolbar label="Ações de calibração de microfone">
              <Button
                type="button"
                onClick={() => void runThreeStepVoiceCalibration()}
                disabled={voiceCalibrationStep !== 0}
                variant={voiceCalibrationStep !== 0 ? 'primary' : 'secondary'}
                size="sm"
              >
                <Mic size={14} aria-hidden />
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
              <Button type="button" onClick={runSpeechEngineTest} variant="secondary" size="sm">
                <span>Testar Reconhecimento</span>
              </Button>
            </Toolbar>

            {voiceCalibrationSamples.length > 0 && (
              <div className={styles.samples}>
                {voiceCalibrationSamples.map((val, idx) => (
                  <Badge key={idx} tone="neutral" className={styles.sampleBadge}>
                    Amostra {idx + 1}/3: {val}%
                  </Badge>
                ))}
              </div>
            )}

            {(micCalibrating || micDeviceLabel) && (
              <div className={styles.meterBlock}>
                <div className={styles.meterHeader}>
                  <span>Dispositivo: {micDeviceLabel || '—'}</span>
                  <span className={styles.tabular}>{micLevel}%</span>
                </div>
                <progress
                  className={styles.meter}
                  max={100}
                  value={micLevel}
                  data-hot={micLevel > 65 || undefined}
                  aria-label="Nível do microfone"
                >
                  {micLevel}%
                </progress>
              </div>
            )}

            {speechTestStatus && <Alert tone="info">{speechTestStatus}</Alert>}
          </Section>
        </>
      )}
    </>
  );
};
