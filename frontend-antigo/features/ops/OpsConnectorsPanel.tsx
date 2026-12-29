import React, { useEffect, useState } from 'react';
import { Bot, Home, RefreshCw, Save, Search, Video } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  callHomeAssistant,
  createBrainBackup,
  fetchBrainBackups,
  fetchBrainSchedulerStatus,
  fetchLocalVoiceModels,
  fetchMetaSupport,
  patchBrainIdentity,
  provisionCalmonIaLocal,
  searchYouTube,
  splitTtsSentences,
  tickBrainScheduler,
  type LocalVoiceModel,
} from '../../services/api/opsCenter';
import { JsonBlock, OpsEmpty, OpsError, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

export const OpsConnectorsPanel: React.FC = () => {
  const [busy, setBusy] = useState<string | null>(null);

  const [ha, setHa] = useState({ baseUrl: 'http://homeassistant.local:8123', token: '', domain: 'light', service: 'turn_on', entityId: '' });
  const [haResult, setHaResult] = useState<unknown>(null);

  const [youtubeQuery, setYoutubeQuery] = useState('');
  const [youtubeResult, setYoutubeResult] = useState<unknown>(null);

  const [metaType, setMetaType] = useState<'pessoal' | 'profissional' | 'pagina'>('pessoal');
  const [metaResult, setMetaResult] = useState<unknown>(null);

  const [voiceModels, setVoiceModels] = useState<LocalVoiceModel[]>([]);
  const [piperConfigured, setPiperConfigured] = useState(false);
  const [voiceLoading, setVoiceLoading] = useState(true);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [ttsText, setTtsText] = useState('');
  const [ttsSentences, setTtsSentences] = useState<string[]>([]);

  const [ollamaUrl, setOllamaUrl] = useState('http://127.0.0.1:11434');
  const [baseModel, setBaseModel] = useState('llama3.2:3b');
  const [provisionResult, setProvisionResult] = useState<unknown>(null);

  const [identity, setIdentity] = useState({ name: '', assistant_name: '' });
  const [identityResult, setIdentityResult] = useState<unknown>(null);
  const [backups, setBackups] = useState<{ backups_dir: string; backups: Array<Record<string, unknown>> } | null>(null);
  const [scheduler, setScheduler] = useState<unknown>(null);

  useEffect(() => {
    let active = true;
    setVoiceLoading(true);
    fetchLocalVoiceModels()
      .then((data) => {
        if (!active) return;
        setVoiceModels(data.manifest || []);
        setPiperConfigured(Boolean(data.piperConfigured));
        setVoiceError(null);
      })
      .catch((err) => {
        if (active) setVoiceError(err instanceof Error ? err.message : 'Falha ao carregar modelos de voz.');
      })
      .finally(() => {
        if (active) setVoiceLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <OpsSection title="Home Assistant" description="Aciona um serviço de domínio em uma entidade do HA.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Base URL
            <input className="calmon-input" value={ha.baseUrl} onChange={(e) => setHa({ ...ha, baseUrl: e.target.value })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Token
            <input className="calmon-input" type="password" value={ha.token} onChange={(e) => setHa({ ...ha, token: e.target.value })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Domínio
            <input className="calmon-input" value={ha.domain} onChange={(e) => setHa({ ...ha, domain: e.target.value })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Serviço
            <input className="calmon-input" value={ha.service} onChange={(e) => setHa({ ...ha, service: e.target.value })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Entidade
            <input className="calmon-input" value={ha.entityId} onChange={(e) => setHa({ ...ha, entityId: e.target.value })} placeholder="light.sala" />
          </label>
        </div>
        <div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'ha'}
            onClick={async () => {
              setBusy('ha');
              try {
                setHaResult(await callHomeAssistant(ha));
                notify('Serviço do Home Assistant acionado.', 'success');
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha no Home Assistant.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Home size={13} /> Acionar
          </Button>
        </div>
        {haResult !== null && <JsonBlock value={haResult} />}
      </OpsSection>

      <OpsSection title="YouTube" description="Busca três vídeos e devolve um card pronto para o HUD.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input
            className="calmon-input"
            value={youtubeQuery}
            onChange={(e) => setYoutubeQuery(e.target.value)}
            placeholder="Ex.: lofi para estudar"
            style={{ flex: '1 1 260px' }}
          />
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'youtube' || !youtubeQuery.trim()}
            onClick={async () => {
              setBusy('youtube');
              try {
                setYoutubeResult(await searchYouTube(youtubeQuery.trim()));
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha na busca do YouTube.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Video size={13} /> Buscar
          </Button>
        </div>
        {youtubeResult !== null && <JsonBlock value={youtubeResult} />}
      </OpsSection>

      <OpsSection title="Suporte Meta" description="Diagnóstico de conta pessoal, profissional ou página.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Tipo de conta
            <select className="calmon-input" value={metaType} onChange={(e) => setMetaType(e.target.value as typeof metaType)}>
              <option value="pessoal">pessoal</option>
              <option value="profissional">profissional</option>
              <option value="pagina">página</option>
            </select>
          </label>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'meta'}
            onClick={async () => {
              setBusy('meta');
              try {
                setMetaResult(await fetchMetaSupport(metaType));
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha no suporte Meta.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Search size={13} /> Consultar
          </Button>
        </div>
        {metaResult !== null && <JsonBlock value={metaResult} />}
      </OpsSection>

      <OpsSection
        title="Modelos de voz locais"
        description="Manifesto Kokoro/Piper com checksum; o streaming por sentença reduz latência."
      >
        {voiceLoading ? (
          <OpsLoading label="Carregando manifesto…" />
        ) : voiceError ? (
          <OpsError message={voiceError} />
        ) : voiceModels.length === 0 ? (
          <OpsEmpty>Nenhum modelo local listado.</OpsEmpty>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {voiceModels.map((model) => (
              <li
                key={model.id}
                style={{
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '7px 9px',
                  fontSize: '0.76rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <strong>{model.labelPt}</strong>
                  <span className="badge badge-info">{model.engine}</span>
                  <span className="badge">{model.sizeHintMb} MB</span>
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                  {model.filename} · sha256 {model.expectedSha256.slice(0, 16)}…
                </div>
              </li>
            ))}
          </ul>
        )}
        <div style={{ fontSize: '0.72rem', color: piperConfigured ? 'var(--success-text)' : 'var(--text-muted)' }}>
          Piper {piperConfigured ? 'configurado' : 'não configurado'} (PIPER_BIN_PATH).
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input
            className="calmon-input"
            value={ttsText}
            onChange={(e) => setTtsText(e.target.value)}
            placeholder="Texto para dividir em sentenças"
            style={{ flex: '1 1 260px' }}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'tts' || !ttsText.trim()}
            onClick={async () => {
              setBusy('tts');
              try {
                const result = await splitTtsSentences(ttsText);
                setTtsSentences(result.sentences || []);
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao dividir texto.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            Dividir sentenças
          </Button>
        </div>
        {ttsSentences.length > 0 && (
          <ol style={{ margin: 0, paddingLeft: '18px', fontSize: '0.75rem' }}>
            {ttsSentences.map((sentence, index) => (
              <li key={`${index}-${sentence.slice(0, 12)}`}>{sentence}</li>
            ))}
          </ol>
        )}
      </OpsSection>

      <OpsSection title="Calmon IA local (Ollama)" description="Cria o modelo calmon-ia a partir de um modelo base.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem', flex: '1 1 220px' }}>
            URL do Ollama
            <input className="calmon-input" value={ollamaUrl} onChange={(e) => setOllamaUrl(e.target.value)} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem', flex: '1 1 180px' }}>
            Modelo base
            <input className="calmon-input" value={baseModel} onChange={(e) => setBaseModel(e.target.value)} />
          </label>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'provision'}
            onClick={async () => {
              setBusy('provision');
              try {
                const result = await provisionCalmonIaLocal({ ollama_url: ollamaUrl, base_model: baseModel });
                setProvisionResult(result);
                notify('Provisionamento solicitado ao Ollama.', 'success');
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao provisionar.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Bot size={13} /> Provisionar
          </Button>
        </div>
        {provisionResult !== null && <JsonBlock value={provisionResult} />}
      </OpsSection>

      <OpsSection
        title="Cérebro: identidade, backups e agendador"
        description="Operação direta do banco e da rotina de backups."
        actions={
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy === 'brain'}
              onClick={async () => {
                setBusy('brain');
                const results = await Promise.allSettled([fetchBrainBackups(), fetchBrainSchedulerStatus()]);
                if (results[0].status === 'fulfilled') setBackups(results[0].value);
                if (results[1].status === 'fulfilled') setScheduler(results[1].value);
                setBusy(null);
              }}
            >
              <RefreshCw size={13} /> Carregar
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy === 'backup'}
              onClick={async () => {
                setBusy('backup');
                try {
                  const result = await createBrainBackup();
                  setBackups({ backups_dir: backups?.backups_dir || '', backups: result.backups || [] });
                  notify(result.message || 'Backup criado.', 'success');
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Falha ao criar backup.', 'error');
                } finally {
                  setBusy(null);
                }
              }}
            >
              Criar backup
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy === 'tick'}
              onClick={async () => {
                setBusy('tick');
                try {
                  const result = await tickBrainScheduler();
                  setScheduler({ tick: result });
                  notify('Ciclo do agendador executado.', 'success');
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Falha no ciclo do agendador.', 'error');
                } finally {
                  setBusy(null);
                }
              }}
            >
              Executar ciclo
            </Button>
          </div>
        }
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Nome do Cérebro
            <input className="calmon-input" value={identity.name} onChange={(e) => setIdentity({ ...identity, name: e.target.value })} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Nome do assistente
            <input className="calmon-input" value={identity.assistant_name} onChange={(e) => setIdentity({ ...identity, assistant_name: e.target.value })} />
          </label>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'identity'}
            onClick={async () => {
              setBusy('identity');
              try {
                const patch: { name?: string; assistant_name?: string } = {};
                if (identity.name.trim()) patch.name = identity.name.trim();
                if (identity.assistant_name.trim()) patch.assistant_name = identity.assistant_name.trim();
                setIdentityResult(await patchBrainIdentity(patch));
                notify('Identidade atualizada.', 'success');
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao atualizar identidade.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Save size={13} /> Salvar
          </Button>
        </div>
        {identityResult !== null && <JsonBlock value={identityResult} />}
        {backups && (
          <div style={{ fontSize: '0.74rem' }}>
            <strong>Backups:</strong> {backups.backups.length} arquivo(s) em{' '}
            <code style={{ fontSize: '0.7rem' }}>{backups.backups_dir}</code>
          </div>
        )}
        {scheduler != null && <JsonBlock value={scheduler} />}
      </OpsSection>
    </div>
  );
};
