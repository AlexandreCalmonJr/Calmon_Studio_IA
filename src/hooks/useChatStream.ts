import { useState, useEffect, useRef } from 'react';
import {
  streamChatMessage,
  savePonytailLevel,
  rollbackWorkspaceProject,
  exportChatSessionMarkdown,
  transcribeAudio,
} from '../api';
import { ChatMessage, ChatAttachmentItem, ChatSessionSettings, MessageTelemetry } from '../types';
import { buildCompletedTaskData, detectStreamArtifacts } from './chatStreamHelpers';
import { getAccountStorageKey } from '../services/security/accountScope';
import { subscribeAppEvent } from '../shared/state/appBus';
import { notify } from '../shared/common/Toast';
import { CanvasArtifact } from '../features/chat/ArtifactCanvas';
import type { StreamRunEventPayload } from '../services/api/chat';
import {
  saveSessionMessagesLocally,
  getLocalSessionsCatalog,
  saveLocalSessionsCatalog,
} from '../features/chat/ChatHistoryDrawer';

const STORAGE_MESSAGES_KEY = 'calmon_chat_messages_v1';
/** Teto de mensagens persistidas por sessão (as mais recentes). */
const MAX_PERSISTED_MESSAGES = 200;
const STORAGE_SESSION_KEY = 'calmon_chat_session_id_v1';

export const INITIAL_GREETING: ChatMessage = {
  sender: 'calmon',
  text: 'Olá! Sou o Calmon IA. Posso ajudar a planear, analisar e executar tarefas com os agentes e ferramentas efetivamente disponíveis, respeitando as permissões e aprovações configuradas no ambiente.',
  timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
};

export function generateSessionId(): string {
  return 'sess_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7);
}

function extractReadableProviderError(raw: string): string {
  let text = String(raw || '').trim();
  if (!text) return 'Falha inesperada na comunicação com o provedor de IA.';

  // Desembrulha JSON aninhado retornado por gateways (Google/OpenAI/NVIDIA)
  for (let depth = 0; depth < 3; depth += 1) {
    if (!(text.startsWith('{') || text.startsWith('['))) break;
    try {
      const parsed = JSON.parse(text);
      const next =
        parsed?.error?.message ??
        parsed?.detail ??
        parsed?.message ??
        (typeof parsed?.error === 'string' ? parsed.error : null);
      if (typeof next === 'string' && next.trim()) {
        text = next.trim();
        continue;
      }
      break;
    } catch {
      break;
    }
  }

  if (/UNAUTHENTICATED|API key not valid|invalid api key|incorrect api key|401/i.test(text)) {
    return 'Credenciais do provedor inválidas ou expiradas. Verifique sua chave em Modelos & Chaves.';
  }
  if (/quota|rate limit|429|resource_exhausted/i.test(text)) {
    return 'Limite de requisições ou cota do provedor atingido no momento. Tente novamente em instantes ou troque o modelo.';
  }
  return text.length > 280 ? `${text.slice(0, 277)}...` : text;
}

export function useChatStream(
  activeProjectId: string | null,
  activeProjectName: string | null,
  onArtifactDetected?: (artifact: CanvasArtifact) => void,
  onProjectsNeedRefresh?: () => void,
  onModelChange?: (modelId: string) => void
) {
  const [loading, setLoading] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const streamTrackRef = useRef<MediaStreamTrack[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const vadTimerRef = useRef<any>(null);
  const isListeningRef = useRef<boolean>(false);
  const speechRecognitionRef = useRef<any>(null);

  // Mensagens carregadas do localStorage ou boas-vindas
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    try {
      const saved = localStorage.getItem(getAccountStorageKey(STORAGE_MESSAGES_KEY));
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch (e) {
      console.warn('Falha ao ler mensagens do localStorage:', e);
    }
    return [INITIAL_GREETING];
  });

  // Session ID ativo
  const [sessionId, setSessionId] = useState<string>(() => {
    try {
      const savedSession = localStorage.getItem(getAccountStorageKey(STORAGE_SESSION_KEY));
      if (savedSession) return savedSession;
    } catch (e) {
      console.warn('Falha ao ler sessionId do localStorage:', e);
    }
    const newId = generateSessionId();
    try {
      localStorage.setItem(getAccountStorageKey(STORAGE_SESSION_KEY), newId);
    } catch {}
    return newId;
  });

  const deletedSessionsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return subscribeAppEvent('calmon:session-deleted', (detail) => {
      if (detail?.sessionId) deletedSessionsRef.current.add(detail.sessionId);
    });
  }, []);

  // Persistência automática: salva imediatamente quando novas mensagens entram e ao finalizar streaming.
  // Janela limitada para não serializar conversas inteiras no main thread.
  useEffect(() => {
    if (deletedSessionsRef.current.has(sessionId)) return;
    if (loading && messages.length === 0) return;
    const toPersist = messages.length > MAX_PERSISTED_MESSAGES ? messages.slice(-MAX_PERSISTED_MESSAGES) : messages;
    try {
      localStorage.setItem(getAccountStorageKey(STORAGE_MESSAGES_KEY), JSON.stringify(toPersist));
      if (toPersist.length > 0) {
        saveSessionMessagesLocally(sessionId, toPersist);
      }
    } catch (e) {
      console.warn('Falha ao salvar mensagens no localStorage:', e);
    }
  }, [messages.length, sessionId, loading]);

  useEffect(() => {
    try {
      localStorage.setItem(getAccountStorageKey(STORAGE_SESSION_KEY), sessionId);
    } catch (e) {
      console.warn('Falha ao salvar sessionId no localStorage:', e);
    }
  }, [sessionId]);

  // Limpeza de recursos de áudio do microfone e analisador de silêncio
  const cleanupAudio = () => {
    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.onresult = null;
        speechRecognitionRef.current.onerror = null;
        speechRecognitionRef.current.onend = null;
        speechRecognitionRef.current.stop();
      } catch {}
      speechRecognitionRef.current = null;
    }
    if (vadTimerRef.current) {
      clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      try {
        audioContextRef.current.close();
      } catch {}
      audioContextRef.current = null;
    }
    streamTrackRef.current.forEach((t) => {
      try {
        t.stop();
      } catch {}
    });
    streamTrackRef.current = [];
    isListeningRef.current = false;
    setIsListening(false);
  };

  // Encerra microfone, gravador, VAD e stream SSE quando o hook sai de cena.
  // Sem isto, navegar durante uma gravação deixava o microfone aberto e o
  // AbortController pendente a escrever estado num componente desmontado.
  useEffect(() => {
    return () => {
      try {
        if (speechRecognitionRef.current) {
          speechRecognitionRef.current.stop();
        }
      } catch {}
      speechRecognitionRef.current = null;
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
          mediaRecorderRef.current.stop();
        }
      } catch {
        /* gravador já finalizado */
      }
      mediaRecorderRef.current = null;
      try {
        abortControllerRef.current?.abort();
      } catch {
        /* já abortado */
      }
      abortControllerRef.current = null;
      cleanupAudio();
    };
    // `cleanupAudio` apenas manipula refs estáveis e setters do próprio hook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Entrada por Voz Inteligente (Digitação em Tempo Real no chat com SpeechRecognition + fallback Whisper)
  const handleToggleVoiceInput = async (
    onTranscript: (text: string, isLive?: boolean) => void,
    baseText?: string
  ) => {
    // Se já estiver gravando/ouvindo, encerra imediatamente
    if (isListeningRef.current) {
      if (speechRecognitionRef.current) {
        try {
          speechRecognitionRef.current.stop();
        } catch {}
        speechRecognitionRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        try {
          mediaRecorderRef.current.stop();
        } catch {}
      } else {
        cleanupAudio();
      }
      return;
    }

    // 1. Tenta SpeechRecognition nativo para digitação em tempo real ao vivo (ChatGPT style)
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (SpeechRec) {
      try {
        const recognition = new SpeechRec();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = 'pt-BR';
        speechRecognitionRef.current = recognition;

        let finalAccumulated = '';
        const startingText = (baseText || '').trim();

        recognition.onresult = (event: any) => {
          let interim = '';
          for (let i = event.resultIndex; i < event.results.length; ++i) {
            const item = event.results[i];
            if (item.isFinal) {
              finalAccumulated += (finalAccumulated ? ' ' : '') + item[0].transcript.trim();
            } else {
              interim += item[0].transcript;
            }
          }

          const activeText = [finalAccumulated, interim].filter(Boolean).join(' ').trim();
          if (activeText) {
            const full = startingText ? `${startingText} ${activeText}` : activeText;
            onTranscript(full, true);
          }
        };

        recognition.onerror = (event: any) => {
          console.warn('SpeechRecognition erro:', event.error);
          if (event.error === 'not-allowed') {
            notify('Acesso ao microfone negado no navegador.', 'warning');
          }
          cleanupAudio();
        };

        recognition.onend = () => {
          cleanupAudio();
        };

        recognition.start();
        isListeningRef.current = true;
        setIsListening(true);
        notify('Ouvindo... Fale normalmente que o texto será digitado no chat.', 'info');
        return;
      } catch (recErr) {
        console.warn('Falha ao iniciar SpeechRecognition, utilizando Whisper:', recErr);
      }
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      notify('Microfone requer contexto seguro. Acesse o painel pelo endereço http://127.0.0.1:8000.', 'warning');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamTrackRef.current = stream.getTracks();
      audioChunksRef.current = [];

      let mimeType = '';
      const candidateTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
        'audio/wav',
      ];
      for (const candidate of candidateTypes) {
        if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(candidate)) {
          mimeType = candidate;
          break;
        }
      }

      const recorderOptions: MediaRecorderOptions = mimeType ? { mimeType } : {};
      const mediaRecorder = new MediaRecorder(stream, recorderOptions);
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        cleanupAudio();

        if (audioChunksRef.current.length === 0) return;

        const audioBlob = new Blob(audioChunksRef.current, {
          type: mimeType || 'audio/webm',
        });

        if (audioBlob.size < 600) {
          notify('Áudio muito curto. Clique no microfone e fale seu comando.', 'info');
          return;
        }

        notify('Transcrevendo sua fala com Whisper ultra-rápido...', 'info');
        try {
          const text = await transcribeAudio(audioBlob);
          if (text && text.trim()) {
            onTranscript(text.trim());
            notify(`Comando de voz capturado: "${text.trim()}"`, 'success');
          } else {
            notify('Nenhuma fala audível detectada. Tente falar mais próximo ao microfone.', 'warning');
          }
        } catch (err: any) {
          notify(`Falha ao transcrever: ${err.message}`, 'error');
        }
      };

      // Inicia captura de áudio com fatias de 200ms
      mediaRecorder.start(200);
      isListeningRef.current = true;
      setIsListening(true);
      notify('Microfone ativado! Fale agora... (transcrição automática ao pausar ou clique para enviar)', 'info');

      // Detecção de Silêncio Inteligente (VAD via Web Audio API)
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const audioCtx = new AudioCtx();
          audioContextRef.current = audioCtx;
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);

          const pcmData = new Uint8Array(analyser.frequencyBinCount);
          let hasSpoken = false;
          let silenceStartTime = Date.now();

          vadTimerRef.current = setInterval(() => {
            if (!isListeningRef.current || !mediaRecorderRef.current || mediaRecorderRef.current.state !== 'recording') {
              return;
            }
            analyser.getByteFrequencyData(pcmData);
            let sum = 0;
            for (let i = 0; i < pcmData.length; i++) {
              sum += pcmData[i];
            }
            const avgVolume = sum / pcmData.length;

            if (avgVolume > 14) {
              hasSpoken = true;
              silenceStartTime = Date.now();
            } else if (hasSpoken && Date.now() - silenceStartTime > 1800) {
              // Pausa de 1.8 segundos após a fala: finaliza gravação automaticamente
              if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
                mediaRecorderRef.current.stop();
              }
            }
          }, 150);
        }
      } catch (vadErr) {
        console.warn('VAD não suportado, usando modo clique-para-parar:', vadErr);
      }
    } catch (mediaErr: any) {
      cleanupAudio();
      const errName = mediaErr.name || '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        notify('Acesso ao microfone negado. Clique no ícone de permissão na barra do navegador (127.0.0.1) e permita o microfone.', 'warning');
        return;
      }
      if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        notify('Nenhum microfone detectado no seu computador.', 'warning');
        return;
      }
      console.warn('Erro ao acessar microfone:', mediaErr);
      notify(`Erro ao acessar microfone: ${mediaErr.message || 'Verifique as permissões de áudio.'}`, 'warning');
    }
  };

  const handleStopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setLoading(false);
    setMessages((prev) => {
      const next = [...prev];
      const lastIdx = next.length - 1;
      if (lastIdx >= 0 && next[lastIdx].sender === 'calmon') {
        const cur = next[lastIdx].text;
        next[lastIdx] = {
          ...next[lastIdx],
          text: cur ? `${cur}\n\n*(Geração interrompida pelo usuário)*` : 'Geração interrompida pelo usuário.',
        };
      }
      return next;
    });
  };

  const handleNewChat = (customSessionId?: string): string => {
    const newSession = customSessionId || generateSessionId();
    setSessionId(newSession);
    setMessages([INITIAL_GREETING]);
    return newSession;
  };

  const handleExportChat = async () => {
    try {
      if (messages.length === 0) {
        notify('Nenhuma mensagem na conversa para exportar', 'info');
        return;
      }
      let mdText = '';
      try {
        mdText = await exportChatSessionMarkdown(sessionId);
      } catch {
        mdText = `# 📜 Conversa Calmon Studio\n**Sessão:** \`${sessionId}\`\n\n---\n\n` +
          messages.map((m) => `### ${m.sender === 'user' ? '👤 Usuário' : '🤖 Calmon IA'} (${m.timestamp}):\n${m.text}\n`).join('\n---\n\n');
      }

      const blob = new Blob([mdText], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `conversa-calmon-${sessionId.slice(0, 8)}.md`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      notify('Histórico exportado com sucesso em .md!', 'success');
    } catch (err: any) {
      notify(`Erro ao exportar chat: ${err.message}`, 'error');
    }
  };

  const handleSubmit = async (
    promptToSend: string,
    modelOverride?: string,
    options?: {
      enableWebSearch?: boolean;
      assistantName?: string;
      onRunEvent?: (ev: StreamRunEventPayload) => void;
      attachments?: ChatAttachmentItem[];
      studioProjectId?: string | null;
      parentMessageId?: string | null;
      sessionSettings?: ChatSessionSettings;
      onSessionSynced?: () => void;
    }
  ) => {
    const rawTrimmed = promptToSend.trim();
    const hasAttachments = Boolean(options?.attachments && options.attachments.length > 0);
    if ((!rawTrimmed && !hasAttachments) || loading) return;
    const trimmed = rawTrimmed || 'Analise os arquivos anexados e me ajude com eles.';

    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const lowerCmd = trimmed.toLowerCase();

    // --- INTERCEPTOR DE COMANDOS RÁPIDOS LOCAIS ---
    if (lowerCmd === '/export') {
      handleExportChat();
      return;
    }

    if (lowerCmd === '/clear') {
      setMessages([INITIAL_GREETING]);
      notify('Histórico da conversa limpo!', 'info');
      return;
    }

    if (lowerCmd.startsWith('/ponytail')) {
      const parts = lowerCmd.split(' ');
      const sub = parts[1] || 'senior';
      let targetLevel = 'senior';
      if (['off', 'desligado', 'desativar'].includes(sub)) targetLevel = 'off';
      else if (['lite', 'leve'].includes(sub)) targetLevel = 'lite';
      else if (['ultra', 'minimo'].includes(sub)) targetLevel = 'ultra';

      try {
        await savePonytailLevel(targetLevel);
        notify(`Modo Ponytail atualizado para '${targetLevel.toUpperCase()}'!`, 'success');
      } catch (e) {
        // ignora
      }

      setMessages((prev) => [
        ...prev,
        { sender: 'user', text: trimmed, timestamp: timeStr },
        {
          sender: 'calmon',
          text: `🌿 **Modo Ponytail Atualizado: ${targetLevel.toUpperCase()}**\n\n` +
            (targetLevel === 'off'
              ? 'O modo Ponytail foi desativado. Os agentes operarão em modo de criação livre.'
              : `A **Escada da Preguiça Técnica** (Ladder of Laziness) foi ativada com nível **${targetLevel}**.\n\n` +
                '1. **YAGNI Estrito**: Não crie código que não seja estritamente necessário.\n' +
                '2. **Reaproveitamento**: Reutilize funções e classes já existentes no repositório.\n' +
                '3. **Standard Library**: Prefira recursos nativos da linguagem ou plataforma (evite instalar pacotes redundantes).\n' +
                '4. **Menor Código Possível**: Entregue soluções limpas, concisas e fáceis de manter.'),
          timestamp: timeStr,
        },
      ]);
      return;
    }

    if (lowerCmd.startsWith('/model')) {
      const parts = trimmed.split(' ');
      const requestedModel = parts.slice(1).join(' ').trim();
      if (!requestedModel) {
        setMessages((prev) => [
          ...prev,
          { sender: 'user', text: trimmed, timestamp: timeStr },
          {
            sender: 'calmon',
            text: '🦙 **Comando /model:**\n\n' +
              'Uso: `/model <nome_do_modelo>` ou `/model auto` (para voltar ao modelo padrão de cada agente)\n\n' +
              'Exemplos de modelos disponíveis:\n' +
              '- `auto` (Segue o modelo configurado em cada agente)\n' +
              '- `nvidia/nemotron-3.5-lightning-30b-a3b` (NVIDIA Online)\n' +
              '- `qwen2.5-coder:7b` (Local Ollama — código)\n' +
              '- `llama3.2:3b` (Local Ollama — leve)\n\n' +
              '*Exemplo:* `/model qwen2.5-coder:7b`',
            timestamp: timeStr,
          },
        ]);
        return;
      }

      const normalizedModel = requestedModel.toLowerCase() === 'auto' ? 'auto' : requestedModel;
      onModelChange?.(normalizedModel);

      setMessages((prev) => [
        ...prev,
        { sender: 'user', text: trimmed, timestamp: timeStr },
        {
          sender: 'calmon',
          text:
            normalizedModel === 'auto'
              ? '✅ **Seleção de modelo redefinida para Automático (Agente).**\n\nAs próximas mensagens usarão o modelo configurado individualmente em cada especialista.'
              : `✅ **Modelo ativo alterado para** \`${normalizedModel}\`\n\nAs próximas mensagens desta conversa solicitarão diretamente o modelo **${normalizedModel}**. Caso ele esteja indisponível ou offline, o sistema avisará claramente qual modelo respondeu.`,
          timestamp: timeStr,
        },
      ]);
      notify(
        normalizedModel === 'auto'
          ? 'Modelo redefinido para Automático (Agente)'
          : `Modelo de inferência alterado para: ${normalizedModel}`,
        'success'
      );
      return;
    }

    if (lowerCmd === '/rollback' || lowerCmd === '/undo' || lowerCmd === '/desfazer') {
      if (!activeProjectId) {
        setMessages((prev) => [
          ...prev,
          { sender: 'user', text: trimmed, timestamp: timeStr },
          {
            sender: 'calmon',
            text: '⚠️ **Nenhum projeto anexado ao Chat.**\n\n' +
              'Para desfazer uma alteração de código via Git rollback, anexe um projeto ao chat clicando no botão **"Anexar Projeto"** no topo.',
            timestamp: timeStr,
          },
        ]);
        return;
      }

      try {
        notify(`Executando rollback Git no projeto '${activeProjectName || activeProjectId}'...`, 'info');
        const res = await rollbackWorkspaceProject(activeProjectId);
        setMessages((prev) => [
          ...prev,
          { sender: 'user', text: trimmed, timestamp: timeStr },
          {
            sender: 'calmon',
            text: `↩ **Rollback Git Executado:**\n\n` +
              (res.status === 'cannot_rollback'
                ? `ℹ️ *${res.message}*`
                : `✅ **${res.message}**\n\n- **Commit revertido**: \`${res.undone_commit}\`\n- **Estado atual do HEAD**: \`${res.current_head}\``),
            timestamp: timeStr,
          },
        ]);
        notify(res.message || 'Rollback concluído!', 'success');
      } catch (err: any) {
        notify(`Falha no rollback: ${err.message}`, 'error');
      }
      return;
    }

    if (lowerCmd === '/help' || lowerCmd === '/comandos') {
      setMessages((prev) => [
        ...prev,
        { sender: 'user', text: trimmed, timestamp: timeStr },
        {
          sender: 'calmon',
          text: '🛠️ **Comandos Rápidos Disponíveis no Calmon Studio:**\n\n' +
            '- `🌿 /ponytail [senior|lite|ultra|off]`: Ajusta a disciplina de código limpo e YAGNI.\n' +
            '- `🦙 /model <nome>`: Altera o modelo de inferência (ex: /model qwen2.5-coder:7b).\n' +
            '- `🏛️ /debate`: Aciona a Mesa Redonda Técnica entre Arquiteto, Cibersegurança e Revisor.\n' +
            '- `↩ /rollback`: Desfaz a última alteração de código via Git no projeto ativo.\n' +
            '- `🛡️ /audit`: Dispara auditoria profunda de segurança OWASP no projeto atual.\n' +
            '- `🧪 /test`: O Especialista em QA elabora a suíte completa de testes unitários.\n' +
            '- `📖 /doc`: O Arquiteto de Software documenta a arquitetura e gera Swagger/OpenAPI.\n' +
            '- `📥 /export`: Exporta o histórico da conversa em arquivo Markdown (.md).\n' +
            '- `🧹 /clear`: Limpa o histórico de mensagens da conversa atual.\n\n' +
            '*Você também pode clicar nos atalhos rápidos logo acima do campo de envio.*',
          timestamp: timeStr,
        },
      ]);
      return;
    }

    let finalPrompt = trimmed;
    if (lowerCmd === '/debate' || lowerCmd === '/mesaredonda' || lowerCmd === '/consenso') {
      finalPrompt = 'Realizem uma Mesa Redonda Técnica com Arquiteto, Cibersegurança e Revisor de Código para analisar a melhor abordagem arquitetural e de segurança para o projeto atual.';
    } else if (lowerCmd === '/audit') {
      finalPrompt = 'Atue como o Engenheiro de Cibersegurança e realize uma auditoria estrita de segurança no projeto atual, verificando vulnerabilidades OWASP Top 10, sanitização de inputs e mitigação de riscos.';
    } else if (lowerCmd === '/test') {
      finalPrompt = 'Atue como o Engenheiro de QA e elabore a suíte completa de testes unitários e de integração para o projeto atual, incluindo casos de borda e asserções claras.';
    } else if (lowerCmd === '/doc') {
      finalPrompt = 'Atue como o Arquiteto de Software e gere uma documentação técnica completa contendo visão geral, arquitetura, dependências e guia de execução.';
    }

    // Atualiza catálogo de sessões locais
    const catalog = getLocalSessionsCatalog();
    const existingIdx = catalog.findIndex((s) => s.id === sessionId);
    const title = finalPrompt.length > 50 ? finalPrompt.slice(0, 50) + '...' : finalPrompt;
    if (existingIdx >= 0) {
      catalog[existingIdx].updatedAt = new Date().toISOString();
      catalog[existingIdx].messageCount = messages.length + 2;
    } else {
      catalog.unshift({
        id: sessionId,
        title,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messageCount: 2,
      });
    }
    saveLocalSessionsCatalog(catalog);

    setMessages((prev) => [
      ...prev,
      {
        sender: 'user',
        text: finalPrompt,
        timestamp: timeStr,
        parentMessageId: options?.parentMessageId ?? null,
        attachments: options?.attachments,
      },
      { sender: 'calmon', text: '', timestamp: timeStr },
    ]);
    setLoading(true);

    const abortCtrl = new AbortController();
    abortControllerRef.current = abortCtrl;

    let accumulatedText = '';
    let metaInfo: NonNullable<ChatMessage['taskData']> | null = null;
    let rafId: number | null = null;
    let streamFinished = false;
    const finishStream = () => {
      streamFinished = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    try {
      await streamChatMessage(
        finalPrompt,
        activeProjectId || undefined,
        sessionId,
        (token: string) => {
          accumulatedText += token;
          if (rafId !== null || streamFinished) return;
          rafId = requestAnimationFrame(() => {
            rafId = null;
            if (streamFinished) return;
            setMessages((prev) => {
              const next = [...prev];
              const lastIdx = next.length - 1;
              if (lastIdx >= 0 && next[lastIdx].sender === 'calmon') {
                next[lastIdx] = {
                  ...next[lastIdx],
                  text: accumulatedText,
                  taskData: metaInfo ? { ...metaInfo, final_summary: accumulatedText } : undefined,
                };
              }
              return next;
            });
          });
        },
        (meta: NonNullable<ChatMessage['taskData']>) => {
          metaInfo = meta;
          setMessages((prev) => {
            const next = [...prev];
            const lastIdx = next.length - 1;
            if (lastIdx >= 0 && next[lastIdx].sender === 'calmon') {
              next[lastIdx] = {
                ...next[lastIdx],
                taskData: {
                  ...next[lastIdx].taskData,
                  ...meta,
                },
              };
            }
            return next;
          });
        },
        (done: any) => {
          finishStream();
          const finalText = done.final_summary || accumulatedText || 'Tarefa concluída.';
          setMessages((prev) => {
            const next = [...prev];
            const lastIdx = next.length - 1;
            if (lastIdx >= 1 && next[lastIdx - 1].sender === 'user' && done.user_message_id) {
              next[lastIdx - 1] = {
                ...next[lastIdx - 1],
                id: String(done.user_message_id),
              };
            }
            if (lastIdx >= 0 && next[lastIdx].sender === 'calmon') {
              next[lastIdx] = {
                ...next[lastIdx],
                id: done.assistant_message_id ? String(done.assistant_message_id) : next[lastIdx].id,
                text: finalText,
                telemetry: done.telemetry || next[lastIdx].telemetry || null,
                citations: Array.isArray(done.citations) ? done.citations : next[lastIdx].citations,
                taskData: buildCompletedTaskData(done, metaInfo, finalText),
              };
            }
            return next;
          });

          const { artifact, projectsNeedRefresh } = detectStreamArtifacts(done, finalText);
          if (artifact && onArtifactDetected) {
            onArtifactDetected(artifact);
          }
          if (projectsNeedRefresh && onProjectsNeedRefresh) {
            onProjectsNeedRefresh();
          }
          options?.onSessionSynced?.();
        },
        (errStr: string, code?: string) => {
          finishStream();
          const errorLabel = code === 'provider_unavailable'
            ? 'Provedor de IA indisponível'
            : code === 'timeout'
              ? 'Tempo limite excedido'
              : code === 'policy_denied'
                ? 'Ação bloqueada por política'
                : 'Erro interno';
          const readableError = extractReadableProviderError(errStr);
          setMessages((prev) => {
            const next = [...prev];
            const lastIdx = next.length - 1;
            if (lastIdx >= 0 && next[lastIdx].sender === 'calmon') {
              next[lastIdx] = {
                ...next[lastIdx],
                text: `[${errorLabel}]: ${readableError}`,
              };
            }
            return next;
          });
        },
        (statusPayload: any) => {
          setMessages((prev) => {
            const next = [...prev];
            const lastIdx = next.length - 1;
            if (lastIdx >= 0 && next[lastIdx].sender === 'calmon') {
              next[lastIdx] = {
                ...next[lastIdx],
                statusMessage: statusPayload.message || 'Calmon IA · Maestro delegando ao especialista...',
              };
            }
            return next;
          });
        },
        abortCtrl.signal,
        modelOverride,
        options
      );
    } catch (err: any) {
      finishStream();
      if (err.name === 'AbortError') {
        return;
      }
      // Não repetir o POST em bloco: o pedido pode já ter criado uma tarefa no
      // backend e o reenvio duplicaria execuções (e custos). Mostra o erro e
      // deixa o utilizador decidir, mantendo a tarefa original intacta.
      const message =
        err?.message ||
        'A ligação de streaming falhou. A tarefa pode continuar em execução no servidor.';
      setMessages((prev) => {
        const next = [...prev];
        const lastIdx = next.length - 1;
        if (lastIdx >= 0 && next[lastIdx].sender === 'calmon') {
          next[lastIdx] = {
            ...next[lastIdx],
            text: `[Erro de ligação]: ${message}`,
            timestamp: new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            }),
          };
        }
        return next;
      });
    } finally {
      finishStream();
      setLoading(false);
    }
  };

  const handleEditAndResend = async (
    messageIndex: number,
    newText: string,
    modelOverride?: string,
    options?: Parameters<typeof handleSubmit>[2]
  ) => {
    const cleaned = newText.trim();
    if (!cleaned || loading) return;
    const prevMessageId = messageIndex > 0 ? messages[messageIndex - 1]?.id ?? null : null;
    const originalAttachments = messages[messageIndex]?.attachments;
    setMessages((prev) => prev.slice(0, messageIndex));
    await handleSubmit(cleaned, modelOverride, {
      ...options,
      attachments: options?.attachments ?? originalAttachments,
      parentMessageId: prevMessageId,
    });
  };

  const handleRegenerate = async (
    assistantIndex: number,
    modelOverride?: string,
    options?: Parameters<typeof handleSubmit>[2]
  ) => {
    if (loading) return;
    let userIdx = -1;
    for (let i = Math.min(assistantIndex - 1, messages.length - 1); i >= 0; i -= 1) {
      if (messages[i]?.sender === 'user') {
        userIdx = i;
        break;
      }
    }
    if (userIdx < 0) {
      notify('Não há mensagem do usuário anterior para regenerar.', 'info');
      return;
    }
    const userMsg = messages[userIdx];
    const prevMessageId = userIdx > 0 ? messages[userIdx - 1]?.id ?? null : null;
    setMessages((prev) => prev.slice(0, userIdx));
    await handleSubmit(userMsg.text, modelOverride, {
      ...options,
      attachments: userMsg.attachments,
      parentMessageId: prevMessageId,
    });
  };

  const handleAdoptComparison = (
    promptText: string,
    modelUsed: string,
    answerText: string,
    telemetry?: MessageTelemetry | null
  ) => {
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setMessages((prev) => [
      ...prev,
      { sender: 'user', text: promptText, timestamp: timeStr },
      {
        sender: 'calmon',
        text: answerText,
        timestamp: timeStr,
        telemetry: telemetry || null,
        taskData: {
          task_id: `cmp_${Date.now()}`,
          session_id: sessionId,
          user_prompt: promptText,
          plan_steps: [],
          selected_agents: [],
          policy_verified: true,
          policy_violations: [],
          approval_required: false,
          is_completed: true,
          model_used: modelUsed,
          final_summary: answerText,
        },
      },
    ]);
  };

  return {
    messages,
    setMessages,
    sessionId,
    setSessionId,
    loading,
    isListening,
    handleToggleVoiceInput,
    handleStopGeneration,
    handleNewChat,
    handleExportChat,
    handleSubmit,
    handleEditAndResend,
    handleRegenerate,
    handleAdoptComparison,
  };
}
