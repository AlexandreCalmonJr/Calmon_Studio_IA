import { useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { Alert, Badge, Button, Card, Spinner, Switch, Tabs, Textarea } from './ui';
import {
  agentPackageExportUrl,
  fetchAgentPackage,
  importAgentPackage,
  restoreAgentPackage,
  saveAgentPackage,
  saveAgentSkills,
  type AgentPackagePatch,
  type AgentPackageSection,
  type AgentPackageView,
} from '../lib/agentEditor';
import { fetchSkills, type SkillInfo } from '../lib/skills';

const SECTIONS: Array<{
  id: AgentPackageSection;
  label: string;
  field: keyof AgentPackagePatch;
  hint: string;
}> = [
  {
    id: 'soul',
    label: 'SOUL.md',
    field: 'soul_markdown',
    hint: 'Identidade, missão, voz e limites do especialista.',
  },
  {
    id: 'memory',
    label: 'MEMORY.md',
    field: 'memory_markdown',
    hint: 'Contexto durável que o agente carrega entre conversas.',
  },
  {
    id: 'skill',
    label: 'SKILL.md',
    field: 'skill_markdown',
    hint: 'Procedimentos e quando carregar cada referência.',
  },
];

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

function draftsFrom(view: AgentPackageView | null): Record<AgentPackageSection, string> {
  return {
    soul: view?.soul_markdown ?? '',
    memory: view?.memory_markdown ?? '',
    skill: view?.skill_markdown ?? '',
  };
}

/** Edição do pacote do agente (SOUL/MEMORY/SKILL) contra `/agents/:role/package`. */
export function AgentPackagePanel({
  role,
  onChanged,
}: {
  role: string;
  onChanged?: () => void;
}) {
  const [view, setView] = useState<AgentPackageView | null>(null);
  const [drafts, setDrafts] = useState<Record<AgentPackageSection, string>>(draftsFrom(null));
  const [section, setSection] = useState<AgentPackageSection>('soul');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    if (!role) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const loaded = await fetchAgentPackage(role);
      setView(loaded);
      setDrafts(draftsFrom(loaded));
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar o pacote do agente.'));
    } finally {
      setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    void load();
  }, [load]);

  const active = SECTIONS.find((item) => item.id === section) ?? SECTIONS[0];
  const dirty = SECTIONS.filter((item) => drafts[item.id] !== (view?.[item.field] ?? ''));

  const save = async () => {
    if (dirty.length === 0 || saving) return;
    setSaving(true);
    setError('');
    try {
      const patch: AgentPackagePatch = {};
      for (const item of dirty) patch[item.field] = drafts[item.id];
      const updated = await saveAgentPackage(role, patch);
      setView(updated);
      setDrafts(draftsFrom(updated));
      setNotice(`${dirty.map((item) => item.label).join(', ')} salvo(s).`);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao salvar o pacote do agente.'));
    } finally {
      setSaving(false);
    }
  };

  const restore = async () => {
    if (restoring) return;
    if (!window.confirm('Restaurar SOUL, MEMORY e SKILL do blueprint? Edições locais serão perdidas.')) {
      return;
    }
    setRestoring(true);
    setError('');
    try {
      const updated = await restoreAgentPackage(role, ['soul', 'memory', 'skill']);
      setView(updated);
      setDrafts(draftsFrom(updated));
      setNotice('Pacote restaurado do blueprint.');
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao restaurar o pacote do agente.'));
    } finally {
      setRestoring(false);
    }
  };

  const handleImportFile = async (file: File | null) => {
    if (!file || importing) return;
    setImporting(true);
    setError('');
    setNotice('');
    try {
      const imported = await importAgentPackage(role, file);
      setView(imported);
      setDrafts(draftsFrom(imported));
      setNotice(`Pacote importado (${imported.files ?? 0} arquivo(s)).`);
      onChanged?.();
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao importar o pacote.'));
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <Card
      title="Pacote do Agente"
      description="SOUL, MEMORY e SKILL que moldam o comportamento"
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <a
            href={agentPackageExportUrl(role)}
            download
            aria-label="Exportar pacote em .zip"
            className="inline-flex h-8 items-center gap-1 rounded-xl px-2 text-[12px] text-[#4A4640] transition-colors hover:bg-[#EFECE5]/60"
          >
            <Download className="h-3 w-3" aria-hidden="true" /> .zip
          </a>
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            aria-label="Arquivo do pacote para importar"
            onChange={(event) => void handleImportFile(event.target.files?.[0] ?? null)}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={loading || importing}
          >
            {importing ? 'Importando…' : 'Importar .zip'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void restore()}
            disabled={loading || restoring}
          >
            {restoring ? 'Restaurando…' : 'Restaurar blueprint'}
          </Button>
        </div>
      }
    >
      {loading ? (
        <div role="status" className="flex items-center justify-center gap-2 py-6 text-[12px] text-[#7A756C]">
          <Spinner label="Carregando pacote" /> Carregando pacote…
        </div>
      ) : error ? (
        <Alert tone="danger" title="Falha no pacote do agente">
          {error}
          <button type="button" onClick={() => void load()} className="mt-1.5 block text-[10.5px] underline">
            Tentar novamente
          </button>
        </Alert>
      ) : (
        <>
          <Tabs
            label="Seções do pacote do agente"
            value={section}
            onChange={setSection}
            items={SECTIONS.map((item) => ({ id: item.id, label: item.label }))}
          />
          <p className="m-0 mt-2 text-[10.5px] text-[#8C877E]">{active.hint}</p>
          <Textarea
            aria-label={`Conteúdo de ${active.label}`}
            rows={9}
            value={drafts[section]}
            onChange={(event) =>
              setDrafts((prev) => ({ ...prev, [section]: event.target.value }))
            }
            className="mt-1.5 rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 font-mono text-[11px]"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[#8C877E]">
            <span>
              {drafts[section].length} caracteres
              {view?.blueprint
                ? ` • blueprint v${view.blueprint.version} (aplicado v${view.blueprint.appliedVersion})`
                : ''}
            </span>
            <div className="flex items-center gap-2">
              {notice ? <span className="text-[#3A7D52]">{notice}</span> : null}
              <Button
                variant="primary"
                size="sm"
                onClick={() => void save()}
                disabled={dirty.length === 0 || saving}
              >
                {saving
                  ? 'Salvando…'
                  : dirty.length > 0
                    ? `Salvar ${dirty.length} seção(ões)`
                    : 'Sem alterações'}
              </Button>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

/** Atribuição de skills ao agente (`PUT /agents/:role/skills`). */
export function AgentSkillsPanel({ role }: { role: string }) {
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busySkillId, setBusySkillId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setSkills(await fetchSkills());
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao carregar o catálogo de skills.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const assigned = (skill: SkillInfo): boolean =>
    Array.isArray(skill.assigned_agents) && skill.assigned_agents.includes(role);

  const toggle = async (skill: SkillInfo) => {
    if (busySkillId) return;
    const nextIds = new Set(skills.filter(assigned).map((item) => item.id));
    if (nextIds.has(skill.id)) nextIds.delete(skill.id);
    else nextIds.add(skill.id);
    setBusySkillId(skill.id);
    setError('');
    setNotice('');
    try {
      await saveAgentSkills(role, Array.from(nextIds));
      setSkills(await fetchSkills());
      setNotice(
        nextIds.has(skill.id)
          ? `"${skill.name}" vinculada ao agente.`
          : `"${skill.name}" desvinculada do agente.`
      );
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao atualizar as skills do agente.'));
    } finally {
      setBusySkillId(null);
    }
  };

  return (
    <Card title="Skills do Agente" description="Habilidades atribuídas a este especialista">
      {loading ? (
        <div role="status" className="flex items-center justify-center gap-2 py-6 text-[12px] text-[#7A756C]">
          <Spinner label="Carregando skills" /> Carregando skills…
        </div>
      ) : error ? (
        <Alert tone="danger" title="Falha nas skills do agente">
          {error}
          <button type="button" onClick={() => void load()} className="mt-1.5 block text-[10.5px] underline">
            Tentar novamente
          </button>
        </Alert>
      ) : skills.length === 0 ? (
        <p className="m-0 text-[11.5px] text-[#8C877E]">Nenhuma skill no catálogo.</p>
      ) : (
        <ul className="m-0 flex max-h-[300px] list-none flex-col gap-1 overflow-y-auto p-0 thin-scroll">
          {skills.map((skill) => (
            <li
              key={skill.id}
              className="flex items-start justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2"
            >
              <div className="min-w-0">
                <p className="m-0 flex items-center gap-1.5 text-[11.5px] font-medium text-[#1E1D1B]">
                  <span className="truncate">{skill.name}</span>
                  {skill.is_approved ? null : <Badge tone="neutral">pendente</Badge>}
                </p>
                <p className="m-0 mt-0.5 line-clamp-2 text-[10px] leading-snug text-[#8C877E]">
                  {skill.description}
                </p>
              </div>
              <Switch
                checked={assigned(skill)}
                onChange={() => void toggle(skill)}
                disabled={busySkillId !== null}
                label={`Vincular ${skill.name}`}
              />
            </li>
          ))}
        </ul>
      )}
      {notice ? <p className="m-0 mt-2 text-[10.5px] text-[#3A7D52]">{notice}</p> : null}
    </Card>
  );
}
