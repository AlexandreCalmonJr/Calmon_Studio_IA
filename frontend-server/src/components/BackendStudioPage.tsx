import { useState } from 'react';
import { Database, FileCode2, Plus, Server, Terminal } from 'lucide-react';
import { Badge, Button, Table, TableBody, TableHead, TableRow, Td, Th } from './ui';

type BackendSection = 'entidades' | 'rotas' | 'runtime';

const SECTIONS: Array<{ id: BackendSection; label: string }> = [
  { id: 'entidades', label: 'Entidades' },
  { id: 'rotas', label: 'Rotas' },
  { id: 'runtime', label: 'Runtime' },
];

interface Entity {
  id: string;
  name: string;
  fields: number;
}

const INITIAL_ENTITIES: Entity[] = [
  { id: 'user', name: 'User', fields: 6 },
  { id: 'project', name: 'Project', fields: 5 },
  { id: 'chat_message', name: 'ChatMessage', fields: 7 },
];

const ROUTES = [
  { method: 'GET', path: '/api/v1/models', entity: 'Model', auth: true },
  { method: 'POST', path: '/api/v1/chat/stream', entity: 'ChatMessage', auth: true },
  { method: 'GET', path: '/api/v1/workspace/projects', entity: 'Project', auth: true },
  { method: 'PATCH', path: '/api/v1/chat/sessions/:id', entity: 'ChatMessage', auth: true },
  { method: 'GET', path: '/api/v1/system/health', entity: 'System', auth: false },
];

const METHOD_TONE: Record<string, 'success' | 'accent' | 'warning' | 'danger' | 'neutral'> = {
  GET: 'success',
  POST: 'accent',
  PATCH: 'warning',
  DELETE: 'danger',
};

const RUNTIMES = [
  { name: 'Node / Express', detail: 'API principal · :3000', ok: true },
  { name: 'SQLite (WAL)', detail: 'Cérebro local · .calmon-brain', ok: true },
  { name: 'Python sidecar', detail: 'Workers de mídia/embeddings', ok: false },
  { name: 'Rust gateway (opcional)', detail: 'Control plane em migração', ok: false },
];

/** Backend Studio no molde dos demais estúdios: drawer de seções + main. */
export function BackendStudioPage() {
  const [section, setSection] = useState<BackendSection>('entidades');
  const [entities, setEntities] = useState<Entity[]>(INITIAL_ENTITIES);
  const [selectedEntity, setSelectedEntity] = useState('user');

  const entity = entities.find((item) => item.id === selectedEntity) ?? entities[0];

  const addEntity = () => {
    const id = `entidade_${entities.length + 1}`;
    setEntities((prev) => [...prev, { id, name: `Entidade${entities.length + 1}`, fields: 0 }]);
    setSelectedEntity(id);
  };

  return (
    <div className="flex h-full min-w-0 flex-1 overflow-hidden">
      <aside className="flex h-full w-[248px] shrink-0 select-none flex-col border-r border-[#EAE6DF] bg-[#F8F6F1]">
        <div className="px-3.5 pb-2.5 pt-4 text-[14px] font-semibold text-[#1E1D1B]">
          Backend Studio
        </div>

        <div className="flex items-center gap-2 px-3 pb-2.5">
          <span className="flex-1 text-[11.5px] text-[#7A756C]">Modelagem do servidor local</span>
          <button
            type="button"
            title="Nova entidade"
            onClick={addEntity}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E5E0D6] bg-white text-[#57534E] transition-colors hover:border-[#CFC9BD] hover:text-[#1E1D1B]"
          >
            <Plus className="h-4 w-4 stroke-[1.75]" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-1 border-b border-[#EAE6DF] px-3">
          {SECTIONS.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`cursor-pointer border-b-2 pb-2 text-[11.5px] transition-colors ${
                  active
                    ? 'border-[#1E1D1B] font-medium text-[#1E1D1B]'
                    : 'border-transparent text-[#7A756C] hover:text-[#1E1D1B]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-2.5 py-2.5 thin-scroll">
          {section === 'entidades'
            ? entities.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedEntity(item.id)}
                  className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                    item.id === entity?.id
                      ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                      : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Database className="h-3.5 w-3.5 shrink-0 text-[#6E6A63]" aria-hidden="true" />
                    <span className="truncate">{item.name}</span>
                  </span>
                  <span className="shrink-0 text-[10px] text-[#8C877E]">{item.fields}</span>
                </button>
              ))
            : section === 'rotas'
              ? ROUTES.map((route) => (
                  <div key={`${route.method}-${route.path}`} className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-[11.5px] text-[#4A4640]">
                    <Badge tone={METHOD_TONE[route.method] ?? 'neutral'}>{route.method}</Badge>
                    <span className="truncate font-mono text-[10.5px]">{route.path}</span>
                  </div>
                ))
              : RUNTIMES.map((item) => (
                  <div key={item.name} className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[11.5px]">
                    <span className="truncate text-[#4A4640]">{item.name}</span>
                    <Badge tone={item.ok ? 'success' : 'warning'}>{item.ok ? 'online' : 'offline'}</Badge>
                  </div>
                ))}
        </div>

        <div className="m-3 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-2.5 text-[10.5px] text-[#6E6A63]">
          <p className="m-0 font-medium text-[#4A4640]">Dica</p>
          <p className="m-0 mt-0.5">As rotas seguem o contrato /api/v1 do backend Node.</p>
        </div>
      </aside>

      <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#EAE6DF] bg-[#F7F5F0] px-6 pb-3 pt-4">
          <div>
            <h1 className="m-0 text-[20px] font-semibold leading-tight tracking-[-0.02em] text-[#1E1D1B]">
              {section === 'entidades' ? 'Entidades do Projeto' : section === 'rotas' ? 'Rotas do Backend' : 'Runtime Local'}
            </h1>
            <p className="m-0 mt-0.5 text-[12px] text-[#7A756C]">
              Modelagem, contratos e processos do servidor local.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" icon={<Terminal size={12} aria-hidden="true" />}>
              Abrir terminal
            </Button>
            <Button variant="secondary" size="sm" icon={<FileCode2 size={12} aria-hidden="true" />}>
              Ver schema SQL
            </Button>
          </div>
        </header>

        <div className="flex w-full max-w-[1100px] flex-col gap-3 px-6 py-5">
          {section === 'entidades' ? (
            <>
              {entity ? (
                <pre className="m-0 overflow-x-auto rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4 text-[11.5px] leading-relaxed text-[#4A4640]">
{`CREATE TABLE ${entity.name.toLowerCase()} (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT
);`}
                </pre>
              ) : null}
            </>
          ) : section === 'rotas' ? (
            <div className="overflow-hidden rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7]">
              <Table>
                <TableHead>
                  <tr>
                    <Th>Método</Th>
                    <Th>Rota</Th>
                    <Th>Entidade</Th>
                    <Th>Auth</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {ROUTES.map((route) => (
                    <TableRow key={`${route.method}-${route.path}`}>
                      <Td>
                        <Badge tone={METHOD_TONE[route.method] ?? 'neutral'}>{route.method}</Badge>
                      </Td>
                      <Td className="font-mono text-[11px] text-[#1E1D1B]">{route.path}</Td>
                      <Td>{route.entity}</Td>
                      <Td>{route.auth ? 'sessão' : 'pública'}</Td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {RUNTIMES.map((item) => (
                <div key={item.name} className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
                  <div className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-[#1E1D1B]">
                    <span className="flex items-center gap-1.5">
                      <Server className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
                      {item.name}
                    </span>
                    <Badge tone={item.ok ? 'success' : 'warning'}>{item.ok ? 'online' : 'offline'}</Badge>
                  </div>
                  <p className="m-0 mt-1 text-[11px] text-[#8C877E]">{item.detail}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
