import React, { useEffect, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  MessageSquare,
  Mic,
  MicOff,
  Send,
  Sparkles,
  Terminal,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { sendVoiceTurn, transcribeVoiceAudio } from '../../services/api';
import {
  LiveSessionError,
  type LiveReply,
} from '../../services/assistant/voice/liveSessionClient';
import {
  LiveAudioStream,
  blobToBase64,
  pickRecorderMimeType,
} from '../../services/assistant/voice/liveAudioStream';
import { LocalVoiceCapture } from '../../services/assistant/voice/localVoiceCapture';
import { BargeInMonitor } from '../../services/assistant/voice/bargeInMonitor';
import { useLiveAssistantSession } from '../../hooks/useLiveAssistantSession';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { useOfflineQueue } from '../../shared/network/useOfflineQueue';
import { notify } from '../../shared/common/Toast';
import { Button } from '../../components/ui';
import {
  getVoiceAutoSpeakPref,
  setVoiceAutoSpeakPref,
} from '../../hooks/useWakeWordListener';
import {
  playcalmonChime,
  readVoiceSettings,
  speakText,
  stopSpeaking,
} from './voiceSpeechOutput';

interface VoiceLiveHudModalProps {
  isOpen: boolean;
  onClose: () => void;
  autoListenOnOpen?: boolean;
  initialCommand?: string | null;
  onInitialCommandConsumed?: () => void;
  wakeWordEnabled?: boolean;
  onToggleWakeWord?: () => void;
  onOpenChat?: (prompt?: string) => void;
  onNavigate?: (tab: string) => void;
}

interface VoiceTurnItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
}

export const VoiceLiveHudModal: React.FC<VoiceLiveHudModalProps> = ({
  isOpen,
  onClose,
  autoListenOnOpen = true,
  initialCommand = null,
  onInitialCommandConsumed,
  wakeWordEnabled = false,
  onToggleWakeWord,
  onOpenChat,
  onNavigate,
}) => {
  const { assistantName } = useAssistantIdentity();
  const { isOnline, addCommand } = useOfflineQueue();

  const [listening, setListening] = useState(false);
  const [micHint, setMicHint] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [speechOutEnabled, setSpeechOutEnabled] = useState<boolean>(() => getVoiceAutoSpeakPref());
  const [inputText, setInputText] = useState('');
  const [turns, setTurns] = useState<VoiceTurnItem[]>([]);
  const [voiceLogs, setVoiceLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(false);

  const live = useLiveAssistantSession({
    onServerEvent: (message) => {
      if (message.type !== 'live.audio.partial') return;
      const transcript = String(message.payload?.transcript || '').trim();
      if (!transcript) return;
      setInputText(transcript);
      appendVoiceLog(`Parcial local (${message.payload?.provider || 'worker'}): "${transcript}"`);
    },
  });
  const liveModeRef = useRef(live.mode);
  liveModeRef.current = live.mode;

  const recognitionRef = useRef<any>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const liveAudioStreamRef = useRef<LiveAudioStream | null>(null);
  const localVoiceRef = useRef<LocalVoiceCapture | null>(null);
  const bargeInMonitorRef = useRef<BargeInMonitor | null>(null);
  const bargedInRef = useRef(false);
  const vadTimerRef = useRef<number | null>(null);
  const vadAudioCtxRef = useRef<AudioContext | null>(null);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const cleanupVad = () => {
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (vadAudioCtxRef.current && vadAudioCtxRef.current.state !== 'closed') {
      try {
        void vadAudioCtxRef.current.close();
      } catch {
        // ignore
      }
      vadAudioCtxRef.current = null;
    }
  };

  const appendVoiceLog = (entry: string) => {
    const ts = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const line = `[${ts}] ${entry}`;
    console.info('[VoiceDiag]', line);
    setVoiceLogs((prev) => [...prev.slice(-24), line]);
  };

  useEffect(() => {
    const syncVoicePref = () => setSpeechOutEnabled(getVoiceAutoSpeakPref());
    window.addEventListener('calmon_voice_prefs_changed', syncVoicePref);
    return () => window.removeEventListener('calmon_voice_prefs_changed', syncVoicePref);
  }, []);

  useEffect(() => {
    if (live.status === 'connected') {
      appendVoiceLog('Live WS conectado ao /ws.');
    } else if (live.status === 'error') {
      appendVoiceLog('Live WS indisponível; usando fallback HTTP (/voice/converse).');
    }
  }, [live.status]);

  const stopMicrophone = (discard = false) => {
    cleanupVad();
    const monitor = bargeInMonitorRef.current;
    bargeInMonitorRef.current = null;
    monitor?.stop();
    const local = localVoiceRef.current;
    localVoiceRef.current = null;
    if (local) {
      if (discard) local.cancel();
      else local.stop();
    }
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    recognitionRef.current = null;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    } else {
      recordingStreamRef.current?.getTracks().forEach((t) => t.stop());
      recordingStreamRef.current = null;
    }
    setListening(false);
  };

  const handleSendCommand = async (rawTranscript?: string) => {
    const text = (rawTranscript ?? inputText).trim();
    if (!text || processing) return;
    bargedInRef.current = false;

    const nowTime = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    setTurns((prev) => [
      ...prev,
      {
        id: `u_${Date.now()}`,
        role: 'user',
        text,
        timestamp: nowTime,
      },
    ]);
    setInputText('');

    if (!isOnline) {
      addCommand(text, 'voice');
      setTurns((prev) => [
        ...prev,
        {
          id: `off_${Date.now()}`,
          role: 'assistant',
          text: `Sem conexão: "${text}" salvo na Fila Offline e será sincronizado ao reconectar.`,
          timestamp: nowTime,
        },
      ]);
      notify('Comando salvo na Fila Offline do PWA.', 'warning');
      return;
    }

    setProcessing(true);
    try {
      let replyText = '';
      let navigateTab: string | null = null;
      let pendingApprovalTitle = '';

      try {
        // Transporte primário: sessão Live por WebSocket (`live.text` → `live.reply`).
        const liveReply: LiveReply = await live.sendText(text);
        replyText = liveReply.reply || 'Comando processado.';
        if (liveReply.action?.type === 'navigate' && liveReply.action.tab) {
          navigateTab = liveReply.action.tab;
        }
        const approval = liveReply.pendingApproval as
          | { titlePt?: string; dryRunPreviewPt?: string }
          | undefined;
        if (approval) {
          pendingApprovalTitle = approval.titlePt || approval.dryRunPreviewPt || 'ação sensível';
        }
      } catch (liveErr) {
        if (liveErr instanceof LiveSessionError && liveErr.code === 'barge_in') {
          appendVoiceLog('Turno Live interrompido por barge-in.');
          return;
        }
        if (!(liveErr instanceof LiveSessionError) || !liveErr.canFallbackToHttp) {
          throw liveErr;
        }
        // Fallback: só quando o turno comprovadamente não chegou ao pipeline.
        appendVoiceLog(
          `Live WS falhou (${liveErr.code}); repetindo por HTTP /voice/converse: ${liveErr.message}`
        );
        const fallback = await sendVoiceTurn({ transcript: text, practice_mode: 'general' });
        if (fallback.detected_wake_word) playcalmonChime();
        replyText = fallback.reply || 'Comando processado.';
        if (fallback.action?.type === 'navigate' && fallback.action.tab) {
          navigateTab = fallback.action.tab;
        }
      }

      setTurns((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: replyText,
          timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        },
      ]);

      if (pendingApprovalTitle) {
        notify(`Aguardando aprovação: ${pendingApprovalTitle}.`, 'warning');
      }

      if (speechOutEnabled && liveModeRef.current !== 'discreet') {
        // Microfone separado durante o TTS: fala do usuário interrompe a
        // resposta e já reabre a captura (barge-in sem mandar áudio à nuvem).
        const monitor = new BargeInMonitor({
          onLog: appendVoiceLog,
          onBargeIn: () => {
            bargedInRef.current = true;
            stopSpeaking();
            void live.bargeIn().catch(() => {
              // best-effort: o próximo turno já cancela o anterior
            });
            if (isOpenRef.current) startMicrophone(true);
          },
        });
        bargeInMonitorRef.current = monitor;
        try {
          await monitor.start();
          await speakText(replyText, 'pt-BR');
        } finally {
          monitor.stop();
          if (bargeInMonitorRef.current === monitor) bargeInMonitorRef.current = null;
        }
      }

      if (navigateTab) {
        if (navigateTab === 'chat' && onOpenChat) {
          onOpenChat();
        } else if (onNavigate) {
          onNavigate(navigateTab);
        }
      } else if (isOpenRef.current && autoListenOnOpen && !bargedInRef.current) {
        // Ciclo contínuo mãos-livres: volta a escutar automaticamente após responder
        startMicrophone(true);
      }
    } catch (err: any) {
      notify(err?.message || 'Erro no processamento de voz.', 'error');
    } finally {
      setProcessing(false);
    }
  };

  const probeMicrophoneHardware = async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        appendVoiceLog('navigator.mediaDevices.getUserMedia indisponível (contexto não seguro?)');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const tracks = stream.getAudioTracks();
      const label = tracks[0]?.label || 'Microfone padrão';
      appendVoiceLog(`Hardware OK: "${label}" (${tracks.length} faixa(s) de áudio)`);
      tracks.forEach((t) => t.stop());
    } catch (err: any) {
      appendVoiceLog(`Falha getUserMedia: ${err?.name || 'Error'} — ${err?.message || err}`);
    }
  };

  /** Envia um WAV/blob ao endpoint HTTP quando o WS não entregou transcrição. */
  const transcribeBlobFallback = async (blob: Blob, mimeType: string) => {
    setProcessing(true);
    try {
      const base64 = await blobToBase64(blob);
      const res = await transcribeVoiceAudio({
        audio_base64: base64,
        mime_type: mimeType,
        language: 'pt',
      });
      appendVoiceLog(`Transcrito (${res.provider}/${res.model}): "${res.transcript}"`);
      setProcessing(false);
      void handleSendCommand(res.transcript);
    } catch (err: any) {
      setProcessing(false);
      const msg = err?.message || 'Falha na transcrição pelo servidor.';
      appendVoiceLog(`Erro /voice/transcribe: ${msg}`);
      setMicHint(msg);
      setShowLogs(true);
    }
  };

  /**
   * Caminho local: PCM16 pelo AudioWorklet, parciais do faster-whisper no
   * worker e transcrição final pelo WS. Sem SpeechRecognition (nuvem) e sem
   * MediaRecorder/Opus no caminho felizes.
   */
  const startLocalVoiceCapture = async () => {
    if (!live.connected) return false;
    const { vadPauseMs } = readVoiceSettings();
    const capture = new LocalVoiceCapture({
      live,
      vadPauseMs,
      onLog: appendVoiceLog,
      onListeningChange: setListening,
      onTranscript: (result) => {
        appendVoiceLog(
          `Transcrito local (${result.provider || 'ws'}/${result.model || 'pcm'}): "${result.transcript}"`
        );
        setMicHint(null);
        void handleSendCommand(result.transcript);
      },
      onFallback: (blob, mimeType) => {
        appendVoiceLog(
          `Captura local sem transcrição WS; enviando WAV de ${(blob.size / 1024).toFixed(1)} KB ao HTTP...`
        );
        void transcribeBlobFallback(blob, mimeType);
      },
      onError: (message) => {
        appendVoiceLog(`Captura local falhou: ${message}`);
        setMicHint('Captura local indisponível — usando fallback do navegador.');
        setShowLogs(true);
      },
    });
    localVoiceRef.current = capture;
    const started = await capture.start();
    if (!started) {
      localVoiceRef.current = null;
      return false;
    }
    setMicHint('Mãos-livres local — fale naturalmente; o turno fecha na pausa.');
    appendVoiceLog('PCM16 16 kHz (AudioWorklet) + VAD local iniciado — sem SpeechRecognition.');
    return true;
  };

  const startMediaRecorderFallback = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      appendVoiceLog('MediaRecorder indisponível neste navegador.');
      setMicHint('Gravação de áudio indisponível — digite abaixo.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      recordingStreamRef.current = stream;
      recordedChunksRef.current = [];
      const mimeType = pickRecorderMimeType((candidate) => MediaRecorder.isTypeSupported(candidate));

      const audioStream = live.connected
        ? new LiveAudioStream({ live, mimeType, onLog: appendVoiceLog })
        : null;
      const liveTurnActive = audioStream ? await audioStream.begin() : false;
      liveAudioStreamRef.current = audioStream;

      const recorder = new MediaRecorder(stream, { mimeType });
      recorder.ondataavailable = (ev) => {
        if (!ev.data || ev.data.size === 0) return;
        recordedChunksRef.current.push(ev.data);
        liveAudioStreamRef.current?.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        recordingStreamRef.current = null;
        mediaRecorderRef.current = null;
        const blob = new Blob(recordedChunksRef.current, { type: mimeType });
        recordedChunksRef.current = [];
        const liveStream = liveAudioStreamRef.current;
        liveAudioStreamRef.current = null;
        if (blob.size < 400) {
          liveStream?.cancel();
          appendVoiceLog('Áudio muito curto ignorado.');
          return;
        }

        if (liveStream) {
          setProcessing(true);
          const liveTranscript = await liveStream.finish();
          if (liveTranscript?.transcript?.trim()) {
            appendVoiceLog(
              `Transcrito via Live WS (${liveTranscript.provider || 'live'}/${liveTranscript.model || 'stream'}): "${liveTranscript.transcript}"`
            );
            setProcessing(false);
            void handleSendCommand(liveTranscript.transcript);
            return;
          }
          setProcessing(false);
        }

        appendVoiceLog(
          `Áudio gravado (${(blob.size / 1024).toFixed(1)} KB) → enviando para /voice/transcribe...`
        );
        void transcribeBlobFallback(blob, mimeType);
      };
      mediaRecorderRef.current = recorder;
      recorder.start(liveTurnActive ? 250 : undefined);
      setListening(true);
      setMicHint('Mãos-livres ativo — fale naturalmente, envio automático após pausa.');
      appendVoiceLog(
        `MediaRecorder + VAD iniciado (${mimeType}${liveTurnActive ? ', streaming WS' : ''})`
      );

      // Detecção automática de voz/silêncio (VAD) para envio mãos-livres
      try {
        cleanupVad();
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          vadAudioCtxRef.current = ctx;
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          src.connect(analyser);
          const data = new Uint8Array(analyser.fftSize);
          const { vadPauseMs } = readVoiceSettings();
          let speechDetected = false;
          let lastSpeechAt = Date.now();
          const startedAt = Date.now();

          vadTimerRef.current = window.setInterval(() => {
            if (!mediaRecorderRef.current || mediaRecorderRef.current.state !== 'recording') {
              cleanupVad();
              return;
            }
            analyser.getByteTimeDomainData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i += 1) {
              const v = (data[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / data.length);
            const now = Date.now();
            if (rms > 0.018) {
              speechDetected = true;
              lastSpeechAt = now;
            } else if (speechDetected && now - lastSpeechAt >= vadPauseMs) {
              cleanupVad();
              setListening(false);
              try {
                mediaRecorderRef.current?.stop();
              } catch {
                // ignore
              }
            } else if (!speechDetected && now - startedAt > 12_000) {
              // Evita gravação infinita se usuário não falar
              cleanupVad();
              setListening(false);
              try {
                mediaRecorderRef.current?.stop();
              } catch {
                // ignore
              }
            }
          }, 120);
        }
      } catch {
        // segue com controle manual se AudioContext falhar
      }
    } catch (err: any) {
      liveAudioStreamRef.current?.cancel();
      liveAudioStreamRef.current = null;
      setListening(false);
      appendVoiceLog(`Falha MediaRecorder: ${err?.name || 'Error'} — ${err?.message || err}`);
      setMicHint('Permita o microfone no navegador ou digite abaixo.');
    }
  };

  const interruptAssistant = () => {
    stopSpeaking();
    void live.bargeIn().catch(() => {
      // barge-in é best-effort; o próximo turno já cancela o anterior.
    });
  };

  const startMicrophone = (silentIfUnsupported = false, allowBargeIn = false) => {
    if (allowBargeIn && processing) {
      interruptAssistant();
    }
    const SpeechRecognitionCtor =
      (window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: any }).webkitSpeechRecognition;

    appendVoiceLog(
      `Browser: ${navigator.userAgent.includes('Chromium') ? 'Chromium' : navigator.userAgent.includes('Chrome') ? 'Chrome' : 'Outro'} | SpeechRecognition=${Boolean(SpeechRecognitionCtor)}`
    );

    if (LocalVoiceCapture.isSupported() && live.connected) {
      appendVoiceLog('Caminho local disponível: PCM16 via AudioWorklet (sem nuvem).');
      stopMicrophone(true);
      void startLocalVoiceCapture().then((started) => {
        if (started) return;
        appendVoiceLog('Captura PCM local indisponível; alternando para MediaRecorder.');
        void startMediaRecorderFallback();
      });
      return;
    }

    // Sem PCM local, o MediaRecorder ainda mantém o áudio no loopback
    // (cliente → WS/HTTP). SpeechRecognition só entra em último caso, porque
    // ele envia o áudio ao motor do navegador (fora da rota local).
    if (
      typeof MediaRecorder !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
    ) {
      appendVoiceLog('PCM local indisponível; ativando MediaRecorder (sem SpeechRecognition).');
      if (!silentIfUnsupported) void startMediaRecorderFallback();
      return;
    }

    if (!SpeechRecognitionCtor) {
      appendVoiceLog('Sem captura local nem SpeechRecognition; digite no campo de texto.');
      setMicHint('Microfone não suportado neste navegador.');
      return;
    }

    try {
      stopMicrophone();
      setMicHint(null);
      const rec = new SpeechRecognitionCtor();
      rec.lang = 'pt-BR';
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.onstart = () => appendVoiceLog('onstart: reconhecimento iniciado (pt-BR)');
      rec.onaudiostart = () => appendVoiceLog('onaudiostart: captura de áudio iniciada');
      rec.onsoundstart = () => appendVoiceLog('onsoundstart: som detectado');
      rec.onspeechstart = () => appendVoiceLog('onspeechstart: fala detectada');
      rec.onresult = (event: any) => {
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const chunk = event.results[i]?.[0]?.transcript || '';
          if (event.results[i]?.isFinal) finalText += chunk;
          else interim += chunk;
        }
        if (interim.trim()) {
          setInputText(interim.trim());
          appendVoiceLog(`onresult (parcial): "${interim.trim()}"`);
        }
        if (finalText.trim()) {
          appendVoiceLog(`onresult (final): "${finalText.trim()}"`);
          setListening(false);
          setInputText('');
          void handleSendCommand(finalText.trim());
        }
      };
      rec.onerror = (ev: any) => {
        const code = ev?.error || 'unknown';
        const detail = ev?.message ? ` (${ev.message})` : '';
        appendVoiceLog(`onerror: ${code}${detail}`);
        setListening(false);
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setMicHint('Permita o microfone no navegador ou digite abaixo.');
        } else if (code === 'network') {
          appendVoiceLog('SpeechRecognition falhou com "network" → alternando para MediaRecorder (servidor)...');
          void startMediaRecorderFallback();
        } else if (code === 'audio-capture') {
          setMicHint('Sem captura de áudio (verifique o microfone no sistema).');
          setShowLogs(true);
          void probeMicrophoneHardware();
        } else if (!silentIfUnsupported) {
          setMicHint(`Erro de voz (${code}) — toque para tentar de novo.`);
        }
      };
      rec.onend = () => {
        appendVoiceLog('onend: reconhecimento finalizado');
        setListening(false);
      };
      recognitionRef.current = rec;
      rec.start();
      setListening(true);
    } catch (err: any) {
      setListening(false);
      appendVoiceLog(`Exceção rec.start(): ${err?.message || err}`);
      setMicHint('Toque para liberar o microfone ou digite abaixo.');
    }
  };

  const toggleMicrophone = () => {
    if (listening) {
      stopMicrophone();
      return;
    }
    playcalmonChime();
    startMicrophone(false, true);
  };

  const toggleDiscreetMode = async () => {
    const next = live.mode === 'discreet' ? 'live' : 'discreet';
    try {
      await live.setMode(next);
      if (next === 'discreet') stopSpeaking();
      appendVoiceLog(`Modo Live: ${next}.`);
      setMicHint(next === 'discreet' ? 'Modo discrição: respostas só em legenda.' : null);
    } catch (err) {
      notify(
        `Não foi possível alterar o modo Live: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    }
  };

  useEffect(() => {
    if (!isOpen) {
      stopMicrophone(true);
      stopSpeaking();
      void live.stop();
      return;
    }
    playcalmonChime();
    setMicHint(null);

    void live
      .start('live')
      .then(() => live.requestAudioFallback())
      .then((fallback) => {
        if (fallback?.transcribe_endpoint) {
          appendVoiceLog(
            `Live WS ativo; áudio em HTTP: ${fallback.transcribe_endpoint} / ${fallback.tts_endpoint}`
          );
        }
      })
      .catch((err) => {
        appendVoiceLog(
          `Live WS indisponível: ${err instanceof Error ? err.message : String(err)}. Fallback HTTP pronto.`
        );
      });

    let timer: number | null = null;
    if (initialCommand && initialCommand.trim()) {
      const cmd = initialCommand.trim();
      onInitialCommandConsumed?.();
      void handleSendCommand(cmd);
    } else if (autoListenOnOpen) {
      timer = window.setTimeout(() => {
        startMicrophone(true);
      }, 180);
    }

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      stopMicrophone(true);
      stopSpeaking();
      void live.stop();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const hudStatus = !isOnline
    ? 'Modo Offline · Fila PWA'
    : processing
      ? `${assistantName} processando...`
      : listening
        ? `Ouvindo... pode falar com ${assistantName}`
        : micHint
          ? micHint
          : live.status === 'connected'
            ? `Pronto · Live WS${live.mode === 'discreet' ? ' · discrição' : ''} · Diga "Ei ${assistantName}"`
            : `Pronto · Diga "Ei ${assistantName}"`;

  const latestTurn = turns[turns.length - 1];
  const lastUserPrompt = [...turns].reverse().find((t) => t.role === 'user')?.text;

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label={`Assistente de voz ${assistantName}`}
      className="calmon-siri-pill"
      style={s.siriPill}
    >
      <div style={s.siriTopRow}>
        <button
          type="button"
          onClick={toggleMicrophone}
          aria-label={listening ? 'Parar escuta do microfone' : `Ativar microfone ${assistantName}`}
          title={listening ? 'Parar escuta' : 'Toque para falar'}
          style={{
            ...s.siriOrb,
            background: listening
              ? 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)'
              : 'linear-gradient(135deg, #f97316 0%, #c2410c 100%)',
            boxShadow: listening
              ? '0 0 0 5px rgba(34, 197, 94, 0.22), 0 0 18px rgba(34, 197, 94, 0.45)'
              : processing
                ? '0 0 0 5px rgba(249, 115, 22, 0.22), 0 0 18px rgba(249, 115, 22, 0.4)'
                : '0 4px 14px rgba(249, 115, 22, 0.35)',
          }}
        >
          {listening ? <MicOff size={16} color="#ffffff" /> : <Mic size={16} color="#ffffff" />}
        </button>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: '0.82rem',
              fontWeight: 600,
              color: 'var(--text-primary)',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <span>{assistantName} Voz</span>
            {listening && (
              <span style={{ fontSize: '0.7rem', color: '#4ade80', fontWeight: 500 }}>• Ao vivo</span>
            )}
          </div>
          <div
            style={{
              fontSize: '0.72rem',
              color: listening ? '#4ade80' : 'var(--text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={hudStatus}
          >
            {hudStatus}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
          {onToggleWakeWord && (
            <Button
              type="button"
              onClick={onToggleWakeWord}
              aria-pressed={wakeWordEnabled}
              variant={wakeWordEnabled ? 'primary' : 'ghost'}
              size="xs"
              className="ds-btn--icon"
              title={
                wakeWordEnabled
                  ? `Mãos-livres ativo ("Ei ${assistantName}")`
                  : `Ativar mãos-livres ("Ei ${assistantName}")`
              }
              aria-label="Alternar escuta mãos-livres"
            >
              <Sparkles size={13} />
            </Button>
          )}
          <Button
            type="button"
            onClick={() => {
              const next = !speechOutEnabled;
              setSpeechOutEnabled(next);
              setVoiceAutoSpeakPref(next);
            }}
            variant="ghost"
            size="xs"
            className="ds-btn--icon"
            title={speechOutEnabled ? 'Silenciar resposta falada' : 'Ativar resposta falada'}
            aria-label="Alternar áudio de resposta"
          >
            {speechOutEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </Button>
          <Button
            type="button"
            onClick={() => void toggleDiscreetMode()}
            variant={live.mode === 'discreet' ? 'secondary' : 'ghost'}
            size="xs"
            className={live.mode === 'discreet' ? 'ds-btn--icon is-active' : 'ds-btn--icon'}
            title={
              live.mode === 'discreet'
                ? 'Sair do modo discrição (volta a falar)'
                : 'Modo discrição: respostas só em legenda, sem TTS'
            }
            aria-label="Alternar modo discrição"
            aria-pressed={live.mode === 'discreet'}
          >
            {live.mode === 'discreet' ? <EyeOff size={14} /> : <Eye size={14} />}
          </Button>
          {onOpenChat && (
            <Button
              type="button"
              onClick={() => onOpenChat(lastUserPrompt)}
              variant="ghost"
              size="xs"
              className="ds-btn--icon"
              title="Continuar no Chat (histórico, câmera e PDF)"
              aria-label="Abrir conversa no Chat"
            >
              <MessageSquare size={13} />
            </Button>
          )}
          <Button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('calmon:open-voice-calibration'))}
            variant="ghost"
            size="xs"
            title="Calibrar sua voz gravando 3 vezes (Setup de Wake Word)"
            aria-label="Calibrar reconhecimento de voz"
            style={{ fontSize: '0.68rem', padding: '3px 7px' }}
          >
            Calibrar
          </Button>
          <Button
            type="button"
            onClick={() => setShowLogs((prev) => !prev)}
            variant={showLogs ? 'secondary' : 'ghost'}
            size="xs"
            className={showLogs ? 'ds-btn--icon is-active' : 'ds-btn--icon'}
            title="Ver log de diagnóstico da voz"
            aria-label="Ver log de diagnóstico da voz"
            aria-pressed={showLogs}
          >
            <Terminal size={13} />
          </Button>
          <Button
            type="button"
            onClick={onClose}
            variant="ghost"
            size="xs"
            className="ds-btn--icon"
            title="Fechar (Esc)"
            aria-label="Fechar assistente de voz"
          >
            <X size={14} />
          </Button>
        </div>
      </div>

      {showLogs && (
        <div
          style={{
            padding: '8px 10px',
            borderRadius: '12px',
            backgroundColor: 'var(--bg-primary)',
            border: '1px solid var(--border-color)',
            fontFamily: 'var(--font-mono)',
            fontSize: '0.68rem',
            color: 'var(--text-secondary)',
            maxHeight: '130px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2px' }}>
            <span style={{ color: 'var(--accent-light)', fontWeight: 600 }}>Log de Voz (Chromium/Browser)</span>
            <Button
              type="button"
              onClick={() => void probeMicrophoneHardware()}
              variant="ghost"
              size="xs"
              style={{ padding: '2px 6px', fontSize: '0.66rem' }}
            >
              Testar Mic
            </Button>
          </div>
          {voiceLogs.length === 0 ? (
            <span style={{ color: 'var(--text-muted)' }}>Nenhum evento registrado ainda.</span>
          ) : (
            voiceLogs.map((line, i) => (
              <div key={`${i}-${line.slice(0, 12)}`} style={{ wordBreak: 'break-word' }}>
                {line}
              </div>
            ))
          )}
        </div>
      )}

      {latestTurn && (
        <div style={s.siriReplyBox}>
          <div style={{ fontSize: '0.68rem', color: 'var(--accent-light)', fontWeight: 600, marginBottom: '2px' }}>
            {latestTurn.role === 'user' ? 'Você' : assistantName}
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-primary)', lineHeight: 1.45 }}>
            {latestTurn.text}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleSendCommand();
            }
          }}
          placeholder={!isOnline ? 'Offline: enfileirar comando...' : `Fale ou digite para ${assistantName}...`}
          aria-label="Comando rápido de voz ou texto"
          style={s.siriInput}
        />
        <Button
          type="button"
          onClick={() => void handleSendCommand()}
          disabled={processing || !inputText.trim()}
          variant="primary"
          size="xs"
          className="ds-btn--icon"
          title="Enviar comando"
          aria-label="Enviar comando"
          style={{ width: '32px', height: '32px', borderRadius: '999px', flexShrink: 0 }}
        >
          {!isOnline ? <WifiOff size={13} /> : <Send size={13} />}
        </Button>
      </div>
    </div>
  );
};

const s: Record<string, React.CSSProperties> = {
  siriPill: {
    position: 'fixed',
    top: '76px',
    right: '20px',
    zIndex: 850,
    width: 'min(420px, calc(100vw - 24px))',
    padding: '12px 14px',
    borderRadius: '22px',
    background: 'var(--topbar-glass-bg, rgba(18, 22, 32, 0.86))',
    backdropFilter: 'blur(24px) saturate(180%)',
    WebkitBackdropFilter: 'blur(24px) saturate(180%)',
    border: '1px solid var(--sidebar-glass-border, rgba(255, 255, 255, 0.12))',
    boxShadow: 'var(--dock-glass-shadow, 0 20px 48px -10px rgba(0, 0, 0, 0.55))',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  siriTopRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    minWidth: 0,
  },
  siriOrb: {
    width: '36px',
    height: '36px',
    borderRadius: '999px',
    border: 'none',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    flexShrink: 0,
    transition: 'box-shadow 180ms ease, transform 180ms ease',
  },
  siriReplyBox: {
    padding: '8px 11px',
    borderRadius: '14px',
    backgroundColor: 'var(--bg-primary)',
    border: '1px solid var(--border-color)',
    maxHeight: '120px',
    overflowY: 'auto',
  },
  siriInput: {
    flex: 1,
    minWidth: 0,
    height: '32px',
    padding: '0 12px',
    borderRadius: '999px',
    backgroundColor: 'var(--bg-input)',
    border: '1px solid var(--border-color)',
    color: 'var(--text-primary)',
    fontSize: '0.78rem',
    outline: 'none',
  },
};
