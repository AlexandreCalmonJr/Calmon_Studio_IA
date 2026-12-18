import { useState } from 'react';
import { Database, FileCode2, Plus, Server, Terminal } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  Page,
  PageHeader,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from './ui';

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

/** Backend Studio: entidades, rotas e runtime do backend local. */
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
    <Page scroll={false}>
      <PageHeader
        title="Backend Studio"
        subtitle="Modele entidades, inspecione rotas e acompanhe o runtime local do backend."
        actions={
          <Button variant="secondary" size="sm" icon={<Plus size={13} aria-hidden="true" />} onClick={addEntity}>
            Nova Entidade
          </Button>
        }
      />

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[200px] shrink-0 flex-col gap-0.5 border-r border-[#EAE6DF] bg-[#FAF8F4] p-3">
          <p className="m-0 px-2 pb-1.5 text-[11px] font-medium text-[#8C877E]">Seções</p>
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              aria-current={section === item.id ? 'page' : undefined}
              className={`rounded-xl px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                section === item.id
                  ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                  : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
              }`}
            >
              {item.label}
            </button>
          ))}
          <div className="mt-auto rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-2.5 text-[10.5px] text-[#6E6A63]">
            <p className="m-0 font-medium text-[#4A4640]">Dica</p>
            <p className="m-0 mt-0.5">As rotas seguem o contrato /api/v1 do backend Node.</p>
          </div>
        </aside>

        <section className="min-w-0 flex-1 overflow-y-auto bg-[#F7F5F0] p-5 thin-scroll">
          {section === 'entidades' ? (
            <Card
              title="Entidades do projeto"
              description="Esquema base do banco local (SQLite)."
              actions={<Badge tone="neutral">{entities.length}</Badge>}
            >
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {entities.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedEntity(item.id)}
                      aria-current={item.id === entity?.id ? 'true' : undefined}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[12px] transition-colors ${
                        item.id === entity?.id
                          ? 'border-[#D98A6C] bg-[#FDF6F2]'
                          : 'border-[#EAE6DF] bg-white hover:border-[#CFC9BD]'
                      }`}
                    >
                      <span className="flex items-center gap-2 font-medium text-[#1E1D1B]">
                        <Database size={13} aria-hidden="true" className="text-[#8C877E]" />
                        {item.name}
                      </span>
                      <span className="text-[10.5px] text-[#8C877E]">{item.fields} campos</span>
                    </button>
                  </li>
                ))}
              </ul>
              {entity ? (
                <pre className="m-0 mt-3 overflow-x-auto rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-3 text-[11px] leading-relaxed text-[#4A4640]">
{`CREATE TABLE ${entity.name.toLowerCase()} (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT
);`}
                </pre>
              ) : null}
            </Card>
          ) : section === 'rotas' ? (
            <Card title="Rotas do backend" description="Endpoints reais servidos pelo /api/v1.">
              <div className="overflow-hidden rounded-xl border border-[#EAE6DF]">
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
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              <Card title="Runtime local" description="Processos ativos do backend.">
                <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[12px]">
                  {[
                    { name: 'Node / Express', detail: 'API principal · :3000', ok: true },
                    { name: 'SQLite (WAL)', detail: 'Cérebro local · .calmon-brain', ok: true },
                    { name: 'Python sidecar', detail: 'Workers de mídia/embeddings', ok: false },
                    { name: 'Rust gateway (opcional)', detail: 'Control plane em migração', ok: false },
                  ].map((item) => (
                    <li key={item.name} className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-[#1E1D1B]">
                        <Server size={12} aria-hidden="true" className="text-[#8C877E]" />
                        {item.name}
                      </span>
                      <span className="flex items-center gap-2 text-[10.5px] text-[#8C877E]">
                        {item.detail}
                        <Badge tone={item.ok ? 'success' : 'warning'}>{item.ok ? 'online' : 'offline'}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
              <Card title="Ferramentas" description="Atalhos do estúdio.">
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" icon={<Terminal size={12} aria-hidden="true" />}>
                    Abrir terminal
                  </Button>
                  <Button variant="secondary" size="sm" icon={<FileCode2 size={12} aria-hidden="true" />}>
                    Ver schema SQL
                  </Button>
                </div>
              </Card>
            </div>
          )}
        </section>
      </div>
    </Page>
  );
}
