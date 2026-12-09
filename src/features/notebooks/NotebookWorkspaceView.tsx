import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  FolderPlus,
  FilePlus2,
  Send,
  Headphones,
  BookOpen,
  Network,
  HelpCircle,
  Presentation,
  Code2,
  Sparkles,
  Upload,
  Trash2,
  Volume2,
  Layers,
  FileText,
  Table2,
  Download,
  X,
} from 'lucide-react';
import {
  addFolderSource,
  createNotebookFolder,
  deleteFolderSource,
  deleteNotebookFolder,
  fetchFolderDeliverables,
  fetchFolderSources,
  fetchNotebookFolders,
  generateFolderDeliverable,
  queryNotebookFolder,
  toggleFolderSource,
  type NotebookCitationHit,
  type NotebookDeliverable,
  type NotebookDeliverableKind,
  type NotebookFolder,
  type NotebookSource,
} from '../../services/api/notebooks';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { notify } from '../../shared/common/Toast';
import { apiFetch } from '../../services/chat/sessionTransport';
import { API_BASE } from '../../services/api/client';
import { getAccountStorageKey } from '../../services/security/accountScope';
import { extractTtsAudio, speakWithBrowserSynthesis } from '../../services/voice/browserSpeech';
import { exportArtifactToPdf, exportArtifactToPptx } from '../../services/studios/artifactExporters';
import { Button } from '../../components/ui';

const FOLDER_COLORS = ['#10b981', '#38bdf8', '#8b5cf6', '#f59e0b', '#ec4899', '#06b6d4'];

const STUDIO_ACTIONS: Array<{
  kind: NotebookDeliverableKind;
  label: string;
  icon: React.ReactNode;
}> = [
  { kind: 'audio_overview', label: 'Resumo em Áudio', icon: <Headphones size={14} /> },
  { kind: 'plano_aula', label: 'Plano de Aula', icon: <BookOpen size={14} /> },
  { kind: 'mapa_mental', label: 'Mapa Mental', icon: <Network size={14} /> },
  { kind: 'flashcards', label: 'Flashcards', icon: <Layers size={14} /> },
  { kind: 'quiz', label: 'Quiz Interativo', icon: <HelpCircle size={14} /> },
  { kind: 'slides', label: 'Slides', icon: <Presentation size={14} /> },
  { kind: 'pdf', label: 'Resumo PDF', icon: <FileText size={14} /> },
  { kind: 'planilha', label: 'Planilha', icon: <Table2 size={14} /> },
  { kind: 'programa', label: 'Programa / Script', icon: <Code2 size={14} /> },
];

export const NotebookWorkspaceView: React.FC = () => {
  const { assistantName } = useAssistantIdentity();
  const [folders, setFolders] = useState<NotebookFolder[]>([]);
  const [activeFolderId, setActiveFolderId] = useState<string>('');
  const [sources, setSources] = useState<NotebookSource[]>([]);
  const [deliverables, setDeliverables] = useState<NotebookDeliverable[]>([]);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState(FOLDER_COLORS[0]);
  const [newSourceTitle, setNewSourceTitle] = useState('');
  const [newSourceType, setNewSourceType] = useState<'texto' | 'link'>('texto');
  const [newSourceContent, setNewSourceContent] = useState('');
  const [expandedDeliverableId, setExpandedDeliverableId] = useState<string | null>(null);
  const [flippedCards, setFlippedCards] = useState<Record<string, boolean>>({});
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [citations, setCitations] = useState<NotebookCitationHit[]>([]);
  const [highlightedCitation, setHighlightedCitation] = useState<NotebookCitationHit | null>(null);
  const [busy, setBusy] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const loadFolders = useCallback(async () => {
    try {
      const list = await fetchNotebookFolders();
      setFolders(list);
      if (list.length > 0 && !activeFolderId) {
        setActiveFolderId(list[0].id);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao carregar pastas.', 'error');
    }
  }, [activeFolderId]);

  const loadFolderData = useCallback(async (folderId: string) => {
    if (!folderId) return;
    try {
      const [srcList, delivList] = await Promise.all([
        fetchFolderSources(folderId),
        fetchFolderDeliverables(folderId),
      ]);
      setSources(srcList);
      setDeliverables(delivList);
      setHighlightedCitation(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao abrir pasta.', 'error');
    }
  }, []);

  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  useEffect(() => {
    if (activeFolderId) {
      void loadFolderData(activeFolderId);
    }
  }, [activeFolderId, loadFolderData]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const activeFolder = folders.find((f) => f.id === activeFolderId) || null;

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    setBusy(true);
    try {
      const created = await createNotebookFolder({
        name: newFolderName.trim(),
        color_hex: newFolderColor,
      });
      setFolders((prev) => [created, ...prev]);
      setActiveFolderId(created.id);
      setNewFolderName('');
      notify('Pasta criada com sucesso.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao criar pasta.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteActiveFolder = async () => {
    if (!activeFolder) return;
    setBusy(true);
    try {
      await deleteNotebookFolder(activeFolder.id);
      const remaining = folders.filter((f) => f.id !== activeFolder.id);
      setFolders(remaining);
      setActiveFolderId(remaining[0]?.id || '');
      setSources([]);
      setDeliverables([]);
      notify('Pasta removida.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao remover pasta.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeFolderId || !newSourceTitle.trim() || !newSourceContent.trim()) return;
    setBusy(true);
    try {
      const added = await addFolderSource(activeFolderId, {
        title: newSourceTitle.trim(),
        source_type: newSourceType,
        content: newSourceContent.trim(),
      });
      setSources((prev) => [...prev, added]);
      setNewSourceTitle('');
      setNewSourceContent('');
      notify('Fonte adicionada à pasta.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao adicionar fonte.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeFolderId) return;
    setBusy(true);
    try {
      const lower = file.name.toLowerCase();
      const isBinary =
        lower.endsWith('.xlsx') ||
        lower.endsWith('.pdf') ||
        lower.endsWith('.docx') ||
        lower.endsWith('.mp3') ||
        lower.endsWith('.wav') ||
        lower.endsWith('.ogg') ||
        lower.endsWith('.m4a');

      if (isBinary) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i]);
        }
        const base64 = btoa(binary);
        const res = await apiFetch(
          `${API_BASE}/notebooks/folders/${encodeURIComponent(activeFolderId)}/sources/upload`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: file.name, base64 }),
          }
        );
        if (!res.ok) throw new Error('Falha no upload');
        const data = (await res.json()) as { source: NotebookSource };
        setSources((prev) => [...prev, data.source]);
        notify(`Arquivo "${file.name}" processado e indexado na pasta.`, 'success');
        return;
      }

      const text = await file.text();
      const sourceType: NotebookSource['source_type'] = lower.endsWith('.csv')
        ? 'planilha'
        : lower.endsWith('.ts') || lower.endsWith('.py') || lower.endsWith('.json')
          ? 'codigo'
          : 'texto';
      const added = await addFolderSource(activeFolderId, {
        title: file.name,
        source_type: sourceType,
        content: text.slice(0, 120_000),
      });
      setSources((prev) => [...prev, added]);
      notify(`Arquivo "${file.name}" indexado na pasta.`, 'success');
    } catch {
      notify('Não foi possível ler o arquivo selecionado.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSource = async (sourceId: string) => {
    if (!activeFolderId) return;
    try {
      await deleteFolderSource(activeFolderId, sourceId);
      setSources((prev) => prev.filter((s) => s.id !== sourceId));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao remover fonte.', 'error');
    }
  };

  const handleToggleSource = async (src: NotebookSource) => {
    const next = !src.selected;
    setSources((prev) => prev.map((s) => (s.id === src.id ? { ...s, selected: next } : s)));
    try {
      await toggleFolderSource(activeFolderId, src.id, next);
    } catch {
      setSources((prev) => prev.map((s) => (s.id === src.id ? { ...s, selected: !next } : s)));
    }
  };

  const handleQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeFolderId || !question.trim()) return;
    setBusy(true);
    try {
      const res = await queryNotebookFolder(activeFolderId, question.trim());
      setAnswer(res.answer);
      setCitations(res.citations);
      setHighlightedCitation(res.citations[0] || null);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao consultar pasta.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateDeliverable = async (kind: NotebookDeliverableKind) => {
    if (!activeFolderId) return;
    setBusy(true);
    try {
      const created = await generateFolderDeliverable(activeFolderId, kind);
      setDeliverables((prev) => [created, ...prev]);
      notify(`${created.title} salvo na pasta.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao gerar entrega.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleListenDeliverable = async (deliv: NotebookDeliverable) => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setPlayingId(deliv.id);
    try {
      const engine =
        localStorage.getItem(getAccountStorageKey('calmon_unified_tts_engine')) || 'google_chirp3';
      const voice =
        localStorage.getItem(getAccountStorageKey('calmon_unified_tts_voice')) ||
        'pt-BR-Chirp3-HD-Aoede';
      const res = await apiFetch(`${API_BASE}/voice/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: engine, voice, text: deliv.content.slice(0, 900) }),
      });
      if (!res.ok) throw new Error('Falha ao sintetizar áudio.');
      const { audioBase64, mimeType } = extractTtsAudio(await res.json());
      if (audioBase64) {
        const audio = new Audio(`data:${mimeType};base64,${audioBase64}`);
        audioRef.current = audio;
        audio.onended = () => setPlayingId(null);
        await audio.play().catch(() => setPlayingId(null));
      } else {
        // Sem áudio do servidor: usa a voz nativa do sistema.
        await speakWithBrowserSynthesis(deliv.content.slice(0, 900));
        setPlayingId(null);
      }
    } catch (err) {
      setPlayingId(null);
      notify(err instanceof Error ? err.message : 'Erro ao reproduzir áudio.', 'error');
    }
  };

  return (
    <section className="calmon-nb-root" aria-label="Pastas Inteligentes estilo NotebookLM">
      <div className="calmon-nb-folder-bar">
        <div className="calmon-nb-folder-pills">
          {folders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              onClick={() => setActiveFolderId(folder.id)}
              className={`calmon-nb-folder-pill ${folder.id === activeFolderId ? 'is-active' : ''}`}
              style={{ borderColor: folder.color_hex }}
            >
              <span
                className="calmon-nb-color-dot"
                style={{ backgroundColor: folder.color_hex }}
                aria-hidden="true"
              />
              <span>{folder.name}</span>
            </button>
          ))}
          {activeFolder && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ds-btn--icon"
              onClick={() => void handleDeleteActiveFolder()}
              title="Excluir pasta selecionada"
              aria-label="Excluir pasta selecionada"
            >
              <Trash2 size={14} />
            </Button>
          )}
        </div>

        <form className="calmon-nb-new-folder-form" onSubmit={handleCreateFolder}>
          <input
            type="text"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="Nova pasta (ex.: Aulas de História)"
            className="input input-sm"
            aria-label="Nome da nova pasta"
          />
          <div className="calmon-nb-color-picker">
            {FOLDER_COLORS.map((hex) => (
              <button
                key={hex}
                type="button"
                onClick={() => setNewFolderColor(hex)}
                className={`calmon-nb-color-swatch ${newFolderColor === hex ? 'is-selected' : ''}`}
                style={{ backgroundColor: hex }}
                aria-label={`Cor ${hex}`}
              />
            ))}
          </div>
          <Button type="submit"
            variant="primary"
            size="sm" disabled={busy || !newFolderName.trim()}>
            <FolderPlus size={14} />
            <span>Criar Pasta</span>
          </Button>
        </form>
      </div>

      {/* Layout Clássico de 3 Painéis: Fontes | Conversa | Estúdio da Pasta */}
      <div className="calmon-nb-3pane">
        <aside className="calmon-nb-pane" aria-label="Fontes da pasta">
          <div className="calmon-nb-pane-head">
            <h3>Fontes</h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.md,.csv,.json,.log,.ts,.py,.xlsx,.pdf,.docx,.mp3,.wav,.ogg,.m4a"
                style={{ display: 'none' }}
                onChange={(e) => void handleFilePicked(e)}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!activeFolder || busy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={13} />
                <span>Arquivo</span>
              </Button>
              <span className="tabular-nums">{sources.length}</span>
            </div>
          </div>

          <form className="calmon-nb-source-form" onSubmit={handleAddSource}>
            <div style={{ display: 'flex', gap: '6px' }}>
              <select
                value={newSourceType}
                onChange={(e) => setNewSourceType(e.target.value as 'texto' | 'link')}
                className="input input-sm"
                aria-label="Tipo de fonte"
                style={{ width: '125px' }}
                disabled={!activeFolder}
              >
                <option value="texto">Texto / Nota</option>
                <option value="link">Link da Web</option>
              </select>
              <input
                type="text"
                value={newSourceTitle}
                onChange={(e) => setNewSourceTitle(e.target.value)}
                placeholder="Título da fonte ou aula"
                className="input input-sm"
                style={{ flex: 1 }}
                disabled={!activeFolder}
              />
            </div>
            <textarea
              value={newSourceContent}
              onChange={(e) => setNewSourceContent(e.target.value)}
              placeholder={
                newSourceType === 'link'
                  ? 'Cole a URL pública (https://...) para indexar o conteúdo...'
                  : 'Cole o texto, resumo ou anotações aqui...'
              }
              rows={3}
              className="input input-sm"
              disabled={!activeFolder}
            />
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              disabled={!activeFolder || busy || !newSourceTitle.trim() || !newSourceContent.trim()}
            >
              <FilePlus2 size={14} />
              <span>Adicionar Fonte</span>
            </Button>
          </form>

          <div className="calmon-nb-list">
            {sources.map((src) => (
              <div key={src.id} className="calmon-nb-source-item" style={{ justifyContent: 'space-between' }}>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', flex: 1, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={src.selected}
                    onChange={() => void handleToggleSource(src)}
                  />
                  <div className="calmon-nb-source-info">
                    <strong>{src.title}</strong>
                    <span>{src.source_type}</span>
                  </div>
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ds-btn--icon"
                  onClick={() => void handleDeleteSource(src.id)}
                  aria-label={`Remover fonte ${src.title}`}
                >
                  <Trash2 size={13} />
                </Button>
              </div>
            ))}
          </div>
        </aside>

        <main className="calmon-nb-pane calmon-nb-pane-center" aria-label={`Conversa com ${assistantName}`}>
          <div className="calmon-nb-pane-head">
            <h3>Conversa com {assistantName}</h3>
            {activeFolder && (
              <span className="calmon-nb-active-badge" style={{ color: activeFolder.color_hex }}>
                {activeFolder.name}
              </span>
            )}
          </div>

          <div className="calmon-nb-chat-body">
            {answer ? (
              <div className="calmon-nb-answer-box">
                <pre className="calmon-nb-answer-text">{answer}</pre>
                {citations.length > 0 && (
                  <div className="calmon-nb-citations-row">
                    {citations.map((cit) => (
                      <button
                        key={cit.citationIndex}
                        type="button"
                        className={`calmon-nb-citation-btn ${
                          highlightedCitation?.citationIndex === cit.citationIndex ? 'is-active' : ''
                        }`}
                        onClick={() => setHighlightedCitation(cit)}
                      >
                        [{cit.citationIndex}] {cit.sourceTitle}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p className="calmon-nb-empty-hint">
                Selecione uma pasta, marque as fontes à esquerda e pergunte ao {assistantName} para
                receber respostas com citações diretas.
              </p>
            )}

            {highlightedCitation && (() => {
              const matchedSource = sources.find((s) => s.id === highlightedCitation.sourceId);
              const fullText = matchedSource?.content || highlightedCitation.excerpt;
              const idx = fullText.indexOf(highlightedCitation.excerpt);
              return (
                <div className="calmon-nb-citation-preview" style={{ borderLeft: '3px solid #38bdf8', paddingLeft: '10px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                    <strong>
                      Fonte original [{highlightedCitation.citationIndex}] — {highlightedCitation.sourceTitle}
                    </strong>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="ds-btn--icon"
                      onClick={() => setHighlightedCitation(null)}
                      aria-label="Fechar prévia da fonte"
                    >
                      <X size={13} />
                    </Button>
                  </div>
                  <div style={{ maxHeight: 160, overflowY: 'auto', fontSize: '0.82rem', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                    {idx >= 0 ? (
                      <>
                        {fullText.slice(0, idx)}
                        <mark style={{ background: 'rgba(56, 189, 248, 0.3)', color: 'inherit', padding: '0 2px', borderRadius: '3px' }}>
                          {highlightedCitation.excerpt}
                        </mark>
                        {fullText.slice(idx + highlightedCitation.excerpt.length)}
                      </>
                    ) : (
                      highlightedCitation.excerpt
                    )}
                  </div>
                </div>
              );
            })()}
          </div>

          <form className="calmon-nb-query-form" onSubmit={handleQuery}>
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={`Pergunte sobre as fontes desta pasta ao ${assistantName}...`}
              className="input"
              disabled={!activeFolder}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!activeFolder || busy || !question.trim()}
            >
              <Send size={14} />
              <span>Consultar</span>
            </Button>
          </form>
        </main>

        <aside className="calmon-nb-pane" aria-label="Estúdio da pasta">
          <div className="calmon-nb-pane-head">
            <h3>Estúdio da Pasta</h3>
            <Sparkles size={14} />
          </div>

          <div className="calmon-nb-studio-actions">
            {STUDIO_ACTIONS.map((act) => (
              <Button
                key={act.kind}
                type="button"
                variant="secondary"
                size="sm"
                disabled={!activeFolder || busy}
                onClick={() => void handleGenerateDeliverable(act.kind)}
              >
                {act.icon}
                <span>{act.label}</span>
              </Button>
            ))}
          </div>

          <div className="calmon-nb-list">
            {deliverables.map((deliv) => {
              const isExpanded = expandedDeliverableId === deliv.id;
              return (
                <article key={deliv.id} className="calmon-nb-deliv-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                    <button
                      type="button"
                      style={{
                        cursor: 'pointer',
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        font: 'inherit',
                        fontWeight: 700,
                        color: 'inherit',
                        textAlign: 'left',
                      }}
                      onClick={() => setExpandedDeliverableId(isExpanded ? null : deliv.id)}
                    >
                      {deliv.title}
                    </button>
                    <div style={{ display: 'flex', gap: '4px' }}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          if (deliv.kind === 'slides') {
                            const lines = deliv.content.split(/\r?\n/).filter((l) => l.trim().length > 0);
                            await exportArtifactToPptx({
                              id: deliv.id,
                              title: deliv.title,
                              subtitle: activeFolder?.name || 'Estúdio da Pasta',
                              author: assistantName,
                              model_used: 'NotebookStudio',
                              kind: 'pptx',
                              slides: [
                                {
                                  title: deliv.title,
                                  bullets: lines.slice(0, 8),
                                },
                              ],
                              created_at: deliv.created_at,
                            });
                            return;
                          }
                          if (deliv.kind === 'pdf') {
                            await exportArtifactToPdf({
                              id: deliv.id,
                              title: deliv.title,
                              subtitle: activeFolder?.name || 'Estúdio da Pasta',
                              author: assistantName,
                              model_used: 'NotebookStudio',
                              kind: 'pdf',
                              sections: [{ heading: deliv.title, body: deliv.content }],
                              created_at: deliv.created_at,
                            });
                            return;
                          }
                          const ext =
                            deliv.kind === 'planilha'
                              ? 'csv'
                              : deliv.kind === 'programa'
                                ? 'py'
                                : 'md';
                          const prefix = ext === 'csv' ? '\uFEFF' : '';
                          const blob = new Blob([prefix + deliv.content], { type: 'text/plain;charset=utf-8' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `${deliv.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${ext}`;
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                        aria-label={`Baixar ${deliv.title}`}
                      >
                        <Download size={13} />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleListenDeliverable(deliv)}
                        aria-label={`Ouvir ${deliv.title}`}
                      >
                        <Volume2 size={13} />
                        <span>{playingId === deliv.id ? 'Tocando...' : 'Ouvir'}</span>
                      </Button>
                    </div>
                  </div>
                  {isExpanded && deliv.kind === 'flashcards' ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
                      {deliv.content
                        .split(/\r?\n/)
                        .filter((l) => l.trim().length > 0)
                        .slice(0, 6)
                        .map((line, i) => {
                          const key = `${deliv.id}_${i}`;
                          const flipped = Boolean(flippedCards[key]);
                          return (
                            <button
                              key={key}
                              type="button"
                              className="calmon-hud-chip"
                              style={{ textAlign: 'left', padding: '8px' }}
                              onClick={() =>
                                setFlippedCards((prev) => ({ ...prev, [key]: !prev[key] }))
                              }
                            >
                              {flipped ? `Verso: ${line}` : `Cartão ${i + 1} (clique para virar)`}
                            </button>
                          );
                        })}
                    </div>
                  ) : isExpanded && deliv.kind === 'mapa_mental' ? (
                    <div style={{ borderLeft: `2px solid ${activeFolder?.color_hex || '#38bdf8'}`, paddingLeft: '10px', marginTop: '6px', fontSize: '0.8rem' }}>
                      {deliv.content
                        .split(/\r?\n/)
                        .filter((l) => l.trim().length > 0)
                        .slice(0, 10)
                        .map((node, i) => (
                          <div key={i} style={{ padding: '2px 0' }}>
                            • {node.replace(/^[-*•#\s]+/, '')}
                          </div>
                        ))}
                    </div>
                  ) : (
                    <button
                      type="button"
                      style={{
                        cursor: 'pointer',
                        whiteSpace: isExpanded ? 'pre-wrap' : undefined,
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        font: 'inherit',
                        color: 'inherit',
                        textAlign: 'left',
                        width: '100%',
                      }}
                      onClick={() => setExpandedDeliverableId(isExpanded ? null : deliv.id)}
                    >
                      {isExpanded ? deliv.content : `${deliv.content.slice(0, 140)}...`}
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        </aside>
      </div>
    </section>
  );
};
