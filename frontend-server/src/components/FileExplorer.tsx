import { useState } from 'react';
import { FilePlus2, FolderOpen, FolderPlus, Search } from 'lucide-react';
import { FileTree } from './FileTree';
import { Button, TextInput } from './ui';

interface FileExplorerProps {
  paths: string[];
  selectedPath: string;
  openPaths: string[];
  onSelect: (path: string) => void;
  onNewFile: (path: string) => void;
  onOpenFolder?: () => void;
}

const iconButton =
  'flex h-6 w-6 items-center justify-center rounded-md text-[#7A756C] transition-colors hover:bg-[#EFECE5] hover:text-[#1E1D1B] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

/** Coluna do explorador: busca, criação de arquivo e a árvore do projeto. */
export function FileExplorer({
  paths,
  selectedPath,
  openPaths,
  onSelect,
  onNewFile,
  onOpenFolder,
}: FileExplorerProps) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState('');

  const filtered = query.trim()
    ? paths.filter((path) => path.toLowerCase().includes(query.trim().toLowerCase()))
    : paths;

  const submitNew = () => {
    const clean = newPath.trim().replace(/^\/+/, '');
    if (!clean) return;
    onNewFile(clean);
    setNewPath('');
    setCreating(false);
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#9A948A]">
          Explorador
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label="Buscar arquivos"
            aria-pressed={searching}
            className={iconButton}
            onClick={() => setSearching((value) => !value)}
          >
            <Search size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Novo arquivo"
            className={iconButton}
            onClick={() => setCreating(true)}
          >
            <FilePlus2 size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Nova pasta"
            title="Criar pasta exige rotas novas no backend (Fase 2)."
            disabled
            className={iconButton}
          >
            <FolderPlus size={13} aria-hidden="true" />
          </button>
          {onOpenFolder ? (
            <button
              type="button"
              aria-label="Abrir pasta do projeto"
              className={iconButton}
              onClick={onOpenFolder}
            >
              <FolderOpen size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {searching ? (
        <TextInput
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar caminho…"
          aria-label="Buscar caminho"
          className="h-8 text-[11.5px]"
        />
      ) : null}

      {creating ? (
        <div className="flex items-center gap-1.5">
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
            placeholder="src/components/Novo.tsx"
            aria-label="Caminho do novo arquivo"
            className="h-8 text-[11.5px]"
          />
          <Button variant="secondary" size="sm" onClick={submitNew}>
            Abrir
          </Button>
        </div>
      ) : null}

      <FileTree
        paths={filtered}
        selectedPath={selectedPath}
        openPaths={openPaths}
        onSelect={onSelect}
      />
    </div>
  );
}
