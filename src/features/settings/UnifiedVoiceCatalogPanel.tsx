import React, { useEffect, useState } from 'react';
import { Volume2, CheckCircle2, AlertCircle } from 'lucide-react';
import { apiFetch } from '../../services/chat/sessionTransport';
import { API_BASE } from '../../services/api/client';
import { getAccountStorageKey } from '../../services/security/accountScope';
import { extractTtsAudio, speakWithBrowserSynthesis } from '../../services/voice/browserSpeech';
import { LIVE_VOICE_FLAG_KEY } from '../../services/assistant/voice/liveCapability';
import { notify } from '../../shared/common/Toast';
import { Button } from '../../components/ui';

interface VoiceOptionItem {
  id: string;
  engine: string;
  label: string;
  locale: string;
  gender: string;
  offlineCapable: boolean;
}

interface VoiceCatalogResponse {
  engines: Record<string, string>;
  voices: VoiceOptionItem[];
  localStatus: {
    kokoro_local: string;
    piper_local: string;
  };
  manifest?: Array<{
    id: string;
    labelPt: string;
    filename: string;
    expectedSha256: string;
    sizeHintMb: number;
  }>;
}

export const UnifiedVoiceCatalogPanel: React.FC = () => {
  const [catalog, setCatalog] = useState<VoiceCatalogResponse | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<string>(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_unified_tts_engine')) || 'google_chirp3';
    } catch {
      return 'google_chirp3';
    }
  });
  const [selectedVoice, setSelectedVoice] = useState<string>(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_unified_tts_voice')) || 'pt-BR-Chirp3-HD-Aoede';
    } catch {
      return 'pt-BR-Chirp3-HD-Aoede';
    }
  });
  const [audioDucking, setAudioDucking] = useState<boolean>(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_audio_ducking')) !== '0';
    } catch {
      return true;
    }
  });
  const [bargeIn, setBargeIn] = useState<boolean>(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_voice_barge_in')) !== '0';
    } catch {
      return true;
    }
  });
  const [speechSpeed, setSpeechSpeed] = useState<number>(() => {
    try {
      const val = Number(localStorage.getItem(getAccountStorageKey('calmon_unified_tts_speed')) || '1');
      return Number.isFinite(val) && val >= 0.75 && val <= 1.35 ? val : 1;
    } catch {
      return 1;
    }
  });
  // Modo Live (WebSocket) do Modo Assistente: auto, ligado ou desligado.
  const [liveVoice, setLiveVoice] = useState<'auto' | 'on' | 'off'>(() => {
    try {
      const raw = localStorage.getItem(LIVE_VOICE_FLAG_KEY);
      return raw === 'on' || raw === 'off' ? raw : 'auto';
    } catch {
      return 'auto';
    }
  });
  const [testing, setTesting] = useState(false);

  const handleLiveVoiceChange = (value: 'auto' | 'on' | 'off') => {
    setLiveVoice(value);
    try {
      if (value === 'auto') localStorage.removeItem(LIVE_VOICE_FLAG_KEY);
      else localStorage.setItem(LIVE_VOICE_FLAG_KEY, value);
    } catch {
      // armazenamento indisponível: mantém o padrão automático
    }
  };

  useEffect(() => {
    let active = true;
    apiFetch(`${API_BASE}/voice/engines`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: VoiceCatalogResponse | null) => {
        if (active && data) setCatalog(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const voicesForEngine = (catalog?.voices || []).filter((v) => v.engine === selectedEngine);

  const handleEngineChange = (engine: string) => {
    setSelectedEngine(engine);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_unified_tts_engine'), engine);
    } catch {}
    const first = (catalog?.voices || []).find((v) => v.engine === engine);
    if (first) {
      setSelectedVoice(first.id);
      try {
        localStorage.setItem(getAccountStorageKey('calmon_unified_tts_voice'), first.id);
      } catch {}
    }
  };

  const handleVoiceChange = (voiceId: string) => {
    setSelectedVoice(voiceId);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_unified_tts_voice'), voiceId);
    } catch {}
  };

  const handleTestVoice = async () => {
    setTesting(true);
    try {
      const res = await apiFetch(`${API_BASE}/voice/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: selectedEngine,
          voice: selectedVoice,
          text: 'Olá! Esta é a voz unificada ativa para o seu Assistente Pessoal e para o Studio.',
        }),
      });
      if (!res.ok) throw new Error('Falha ao testar voz.');
      const { audioBase64, mimeType } = extractTtsAudio(await res.json());
      if (audioBase64) {
        const audio = new Audio(`data:${mimeType};base64,${audioBase64}`);
        audio.playbackRate = speechSpeed;
        void audio.play().catch(() => {});
      } else {
        await speakWithBrowserSynthesis(
          'Olá! Esta é a voz unificada ativa para o seu Assistente Pessoal e para o Studio.',
          { rate: speechSpeed }
        );
      }
      notify(`Teste concluído (${selectedEngine}).`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao testar voz.', 'error');
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="calmon-settings-card" style={{ gap: '14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '0.96rem' }}>Voz Natural Unificada (Assistente + Studio)</h3>
          <p style={{ margin: '2px 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            A mesma voz configurada aqui é usada no Modo Assistente Pessoal e no Modo Studio.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={testing}
          onClick={() => void handleTestVoice()}
        >
          <Volume2 size={14} />
          <span>{testing ? 'Testando...' : 'Testar Voz'}</span>
        </Button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
        <div>
          <label className="user-profile-field-label" htmlFor="unified-tts-engine">
            Motor de Voz (TTS)
          </label>
          <select
            id="unified-tts-engine"
            className="calmon-select"
            value={selectedEngine}
            onChange={(e) => handleEngineChange(e.target.value)}
          >
            {Object.entries(
              catalog?.engines || {
                google_chirp3: 'Google Chirp 3 HD / Gemini TTS',
                kokoro_local: 'Kokoro-82M Local (Offline)',
                piper_local: 'Piper TTS Local (Offline CPU)',
                cartesia_sonic: 'Cartesia Sonic (Baixa Latência)',
                elevenlabs_flash: 'ElevenLabs Flash v2.5',
                openai_tts: 'OpenAI Voz Neural',
                edge_neural: 'Edge Neural PT-BR (Gratuito)',
              }
            ).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="user-profile-field-label" htmlFor="unified-tts-voice">
            Voz PT-BR
          </label>
          <select
            id="unified-tts-voice"
            className="calmon-select"
            value={selectedVoice}
            onChange={(e) => handleVoiceChange(e.target.value)}
          >
            {(voicesForEngine.length > 0 ? voicesForEngine : catalog?.voices || []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', fontSize: '0.82rem' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={audioDucking}
            onChange={(e) => {
              setAudioDucking(e.target.checked);
              try {
                localStorage.setItem(getAccountStorageKey('calmon_audio_ducking'), e.target.checked ? '1' : '0');
              } catch {}
            }}
          />
          <span>Abaixar música automaticamente ao ouvir comando (Audio Ducking)</span>
        </label>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={bargeIn}
            onChange={(e) => {
              setBargeIn(e.target.checked);
              try {
                localStorage.setItem(getAccountStorageKey('calmon_voice_barge_in'), e.target.checked ? '1' : '0');
              } catch {}
            }}
          />
          <span>Permitir interrupção natural da fala (Barge-in)</span>
        </label>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '0.82rem', flexWrap: 'wrap' }}>
        <label htmlFor="unified-live-voice" style={{ minWidth: '150px' }}>
          Voz do Assistente (WebSocket):
        </label>
        <select
          id="unified-live-voice"
          className="calmon-select"
          style={{ maxWidth: '260px' }}
          value={liveVoice}
          onChange={(e) => handleLiveVoiceChange(e.target.value as 'auto' | 'on' | 'off')}
        >
          <option value="auto">Automático (usa Live quando possível)</option>
          <option value="on">Sempre Live</option>
          <option value="off">Desligado (voz do navegador)</option>
        </select>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '0.82rem' }}>
        <label htmlFor="unified-tts-speed" style={{ minWidth: '150px' }}>
          Velocidade da fala: <strong className="tabular-nums">{speechSpeed.toFixed(2)}x</strong>
        </label>
        <input
          id="unified-tts-speed"
          type="range"
          min={0.75}
          max={1.35}
          step={0.05}
          value={speechSpeed}
          onChange={(e) => {
            const v = Number(e.target.value);
            setSpeechSpeed(v);
            try {
              localStorage.setItem(getAccountStorageKey('calmon_unified_tts_speed'), String(v));
            } catch {}
          }}
        />
      </div>

      {catalog && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              {catalog.localStatus.kokoro_local === 'online' ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
              Kokoro-82M local: {catalog.localStatus.kokoro_local === 'online' ? 'Ativo' : 'Não iniciado'}
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              {catalog.localStatus.piper_local === 'configurado' ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
              Piper local: {catalog.localStatus.piper_local === 'configurado' ? 'Configurado' : 'Não configurado'}
            </span>
          </div>
          {catalog.manifest && catalog.manifest.length > 0 && (
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', opacity: 0.85 }}>
              {catalog.manifest.map((m) => (
                <span key={m.id}>
                  {m.labelPt} ({m.sizeHintMb} MB · SHA-256: {m.expectedSha256.slice(0, 12)}…)
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
