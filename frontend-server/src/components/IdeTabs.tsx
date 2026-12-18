import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { OpenFile } from './FileEditor';
import { Button, Modal, TextInput } from './ui';

interface IdeTabsProps {
  files: OpenFile[];
  activePath: string | null;
  onActivate: (path: string) => void;
  onClose: (path: string) => void;
  onNewFile: (path: string) => void;
}

/** Abas estilo IDE com indicador de alterações e criação de arquivo por caminho. */
export function IdeTabs({ files, activePath, onActivate, onClose, onNewFile }: IdeTabsProps) {
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [pendingClose, setPendingClose] = useState<OpenFile | null>(null);

  const requestClose = (file: OpenFile) => {
    if (!file.loading && file.content !== file.savedContent) setPendingClose(file);
    else onClose(file.path);
  };

  const submitNew = () => {
    const clean = newPath.trim().replace(/^\/+/, '');
    if (!clean) return;
    onNewFile(clean);
    setNewPath('');
    setCreating(false);
  };

  return (
    <div
      role="tablist"
      aria-label="Arquivos abertos"
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto thin-scroll"
    >
      {files.map((file) => {
        const selected = file.path === activePath;
        const dirty = !file.loading && file.content !== file.savedContent;
        return (
          <div
            key={file.path}
            className={`flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] ${
              selected
                ? 'border-[#CFC9BD] bg-[#EFECE5] font-medium text-[#1E1D1B]'
                : 'border-transparent text-[#6E6A63] hover:bg-[#F3F0EA]'
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onActivate(file.path)}
              className="max-w-[180px] cursor-pointer truncate bg-transparent p-0 text-left"
              title={file.path}
            >
              {file.path.split('/').pop()}
              {dirty ? <span aria-label="alterações não salvas"> •</span> : null}
            </button>
            <button
              type="button"
              aria-label={`Fechar ${file.path}`}
              onClick={() => requestClose(file)}
              className="cursor-pointer rounded p-0.5 text-[#8C877E] hover:bg-[#E2DCD0] hover:text-[#1E1D1B]"
            >
              <X size={11} aria-hidden="true" />
            </button>
          </div>
        );
      })}

      {creating ? (
        <TextInput
          autoFocus
          value={newPath}
          onChange={(event) => setNewPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submitNew();
            if (event.key === 'Escape') {
              setCreating(false);
              setNewPath('');
            }
          }}
          onBlur={() => {
            if (!newPath.trim()) setCreating(false);
          }}
          placeholder="caminho/do/arquivo.tsx"
          aria-label="Caminho do novo arquivo"
          className="h-7 w-[190px] shrink-0 text-[11.5px]"
        />
      ) : (
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] text-[#6E6A63] transition-colors hover:bg-[#F3F0EA]"
        >
          <Plus size={12} aria-hidden="true" />
          Novo
        </button>
      )}

      {pendingClose ? (
        <Modal
          title="Descartar alterações?"
          description={pendingClose.path}
          size="sm"
          onClose={() => setPendingClose(null)}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setPendingClose(null)}>
                Cancelar
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  onClose(pendingClose.path);
                  setPendingClose(null);
                }}
              >
                Descartar e fechar
              </Button>
            </div>
          }
        >
          <p className="m-0 text-[12px] text-[#4A4640]">
            O arquivo tem alterações não salvas. Fechar agora descarta a edição.
          </p>
        </Modal>
      ) : null}
    </div>
  );
}
