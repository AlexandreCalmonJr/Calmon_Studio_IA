import { useState } from 'react';
import { KnowledgePage } from './KnowledgePage';
import { MemoryRagPage } from './MemoryRagPage';
import { Tabs } from './ui';

type KnowledgeMode = 'docs' | 'rag';

/** Entrada única de Conhecimento: documentos indexados e exploração da memória/RAG. */
export function KnowledgeStudioPage() {
  const [mode, setMode] = useState<KnowledgeMode>('docs');

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-[#EAE6DF] bg-[#F7F5F0] px-6 pt-2">
        <Tabs<KnowledgeMode>
          label="Modo de conhecimento"
          value={mode}
          onChange={setMode}
          items={[
            { id: 'docs', label: 'Documentos' },
            { id: 'rag', label: 'Memória & RAG' },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1">
        {mode === 'docs' ? <KnowledgePage /> : <MemoryRagPage />}
      </div>
    </div>
  );
}
