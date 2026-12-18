import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { writeProjectFile } from '../lib/files';
import { CodeEditor } from './CodeEditor';
import { Alert, Badge, Button, EmptyState, Spinner } from './ui';

export interface OpenFile {
  path: string;
  content: string;
  savedContent: string;
  loading?: boolean;
  error?: string | null;
}

interface FileEditorProps {
  projectId: string;
  file: OpenFile | null;
  onChange: (path: string, content: string) => void;
  onSaved: (path: string, content: string) => void;
  onCaretChange?: (caret: { line: number; column: number }) => void;
}

export const languageFromPath = (path: string): string => {
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'TypeScript',
    tsx: 'TSX',
    js: 'JavaScript',
    jsx: 'JSX',
    json: 'JSON',
    css: 'CSS',
    html: 'HTML',
    md: 'Markdown',
    py: 'Python',
    rs: 'Rust',
    yml: 'YAML',
    yaml: 'YAML',
    sql: 'SQL',
    sh: 'Shell',
  };
  return map[extension] ?? (extension ? extension.toUpperCase() : 'Texto');
};

const isDirty = (file: OpenFile): boolean => !file.loading && file.content !== file.savedContent;

/** Editor de arquivo com gutter de linhas, confirmação de gravação e barra de status. */
export function FileEditor({ projectId, file, onChange, onSaved, onCaretChange }: FileEditorProps) {
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setConfirming(false);
    setNotice(null);
    setError(null);
    onCaretChange?.({ line: 1, column: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.path]);

  const updateCaret = (element: HTMLTextAreaElement) => {
    const position = element.selectionStart ?? 0;
    const before = element.value.slice(0, position);
    const line = before.split('\n').length;
    const column = position - before.lastIndexOf('\n');
    onCaretChange?.({ line, column });
  };

  const save = async () => {
    if (!file) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await writeProjectFile(
        projectId,
        file.path,
        file.content,
        `Edição de ${file.path} pelo Estúdio de Código`
      );
      onSaved(file.path, file.content);
      setNotice(`Salvo${result.checkpoint?.id ? ` · checkpoint ${result.checkpoint.id}` : ''}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar o arquivo.');
    } finally {
      setSaving(false);
      setConfirming(false);
    }
  };

  if (!file) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 items-start bg-white p-4">
        <EmptyState
          title="Selecione um arquivo"
          description="A árvore à esquerda abre o arquivo aqui para leitura e edição."
        />
      </div>
    );
  }

  const language = languageFromPath(file.path);
  const dirty = isDirty(file);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAE6DF] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[12px] font-medium text-[#1E1D1B]">
            {file.path.split('/').pop()}
          </span>
          <Badge tone="neutral">{language}</Badge>
          <span className="text-[11px] text-[#8C877E]">
            {dirty ? 'Alterações não salvas' : 'Salvo localmente'}
          </span>
        </div>
        <Button
          variant="primary"
          size="sm"
          disabled={!dirty || saving || file.loading}
          onClick={() => setConfirming(true)}
          icon={<Save size={12} aria-hidden="true" />}
        >
          Salvar
        </Button>
      </div>

      <div className="flex flex-col gap-2 p-3">
        {confirming ? (
          <Alert tone="warning" title="Gravar alterações?">
            <p className="m-0">
              O conteúdo anterior de <span className="font-mono">{file.path}</span> fica em um
              checkpoint no backend.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button variant="primary" size="sm" disabled={saving} onClick={() => void save()}>
                {saving ? 'Gravando…' : 'Confirmar gravação'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={() => setConfirming(false)}
              >
                Cancelar
              </Button>
            </div>
          </Alert>
        ) : null}

        {notice ? <Alert tone="success">{notice}</Alert> : null}
        {error ? (
          <Alert tone="danger" title="Falha ao salvar">
            {error}
          </Alert>
        ) : null}
        {file.error ? (
          <Alert tone="danger" title="Falha ao ler o arquivo">
            {file.error}
          </Alert>
        ) : null}

        {file.loading ? (
          <div className="flex items-center gap-2 py-4 text-[12px] text-[#8C877E]" role="status">
            <Spinner label="Carregando arquivo" />
            Carregando arquivo…
          </div>
        ) : (
          <CodeEditor
            path={file.path}
            value={file.content}
            onChange={(value) => onChange(file.path, value)}
            onCaretChange={updateCaret}
            ariaLabel={`Conteúdo de ${file.path}`}
          />
        )}
      </div>
    </div>
  );
}
