import { useState } from 'react';
import { FilesPage } from './FilesPage';
import { LocalFilesPage } from './LocalFilesPage';
import { Tabs } from './ui';

type FilesMode = 'ide' | 'explorer';

/**
 * Entrada única de Arquivos: IDE (editor, abas, preview, terminal) e
 * Explorador (locais, tabela, inspetor) no mesmo lugar.
 */
export function FilesStudioPage() {
  const [mode, setMode] = useState<FilesMode>('ide');

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-[#EAE6DF] bg-[#F7F5F0] px-6 pt-2">
        <h1 className="sr-only">Arquivos</h1>
        <Tabs<FilesMode>
          label="Modo de arquivos"
          value={mode}
          onChange={setMode}
          items={[
            { id: 'ide', label: 'IDE' },
            { id: 'explorer', label: 'Explorador' },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1">
        {mode === 'ide' ? <FilesPage /> : <LocalFilesPage />}
      </div>
    </div>
  );
}
