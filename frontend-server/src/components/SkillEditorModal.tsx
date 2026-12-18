import { useState } from 'react';
import { Plus, Upload } from 'lucide-react';
import type { AgentSummary } from '../lib/agents';
import { createSkill, importEccSkill } from '../lib/skills';
import { Alert, Button, Field, Modal, TextInput, Textarea } from './ui';

interface SkillEditorModalProps {
  agents: AgentSummary[];
  onCreated: () => Promise<void>;
  onClose: () => void;
}

/**
 * Modal de criação de habilidade manual ou importação de especificação ECC
 * Markdown. Fecha ao concluir com sucesso.
 */
export function SkillEditorModal({ agents, onCreated, onClose }: SkillEditorModalProps) {
  const [mode, setMode] = useState<'create' | 'import'>('create');
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('general');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [assigned, setAssigned] = useState<string[]>([]);
  const [ecc, setEcc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAgent = (role: string) =>
    setAssigned((prev) =>
      prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role]
    );

  const submit = async () => {
    setError(null);
    if (mode === 'create' && !name.trim()) {
      setError('Informe o nome da habilidade.');
      return;
    }
    if (mode === 'import' && !ecc.trim()) {
      setError('Cole o Markdown ECC com frontmatter.');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'create') {
        await createSkill({
          name: name.trim(),
          description: description.trim(),
          domain: domain.trim() || 'general',
          instructions: instructions.trim(),
          assigned_agents: assigned,
        });
      } else {
        await importEccSkill(ecc.trim());
      }
      await onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar a habilidade.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={mode === 'create' ? 'Nova habilidade' : 'Importar habilidade (ECC)'}
      description={
        mode === 'create'
          ? 'Capacidade modular que pode ser anexada aos agentes instalados.'
          : 'Cole a especificação Markdown com frontmatter (name e license obrigatórios).'
      }
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Salvando…' : mode === 'create' ? 'Criar habilidade' : 'Importar ECC'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-1.5">
          <Button
            variant="chip"
            size="sm"
            active={mode === 'create'}
            onClick={() => setMode('create')}
            icon={<Plus size={12} aria-hidden="true" />}
          >
            Criar
          </Button>
          <Button
            variant="chip"
            size="sm"
            active={mode === 'import'}
            onClick={() => setMode('import')}
            icon={<Upload size={12} aria-hidden="true" />}
          >
            Importar
          </Button>
        </div>

        {mode === 'create' ? (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Nome" htmlFor="skill-name">
                <TextInput
                  id="skill-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Ex: Auditoria de SQL"
                />
              </Field>
              <Field label="Domínio" htmlFor="skill-domain" hint="Ex: security, qa, general.">
                <TextInput
                  id="skill-domain"
                  value={domain}
                  onChange={(event) => setDomain(event.target.value)}
                />
              </Field>
            </div>
            <Field label="Descrição" htmlFor="skill-description">
              <TextInput
                id="skill-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="O que a habilidade faz, em uma frase."
              />
            </Field>
            <Field
              label="Instruções"
              htmlFor="skill-instructions"
              hint="Diretrizes que o agente segue ao usar a habilidade."
            >
              <Textarea
                id="skill-instructions"
                rows={3}
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2"
              />
            </Field>
            <div>
              <p className="m-0 mb-1.5 text-[12.5px] text-[#2C2A27]">Agentes vinculados</p>
              <div className="flex flex-wrap gap-1.5">
                {agents.map((agent) => (
                  <Button
                    key={agent.role}
                    variant="chip"
                    size="sm"
                    active={assigned.includes(agent.role)}
                    onClick={() => toggleAgent(agent.role)}
                  >
                    {agent.proper_name || agent.name || agent.role}
                  </Button>
                ))}
              </div>
            </div>
          </>
        ) : (
          <Field
            label="Markdown ECC"
            htmlFor="skill-ecc"
            hint="Frontmatter YAML entre --- com name, license, description, domain e o corpo de instruções."
          >
            <Textarea
              id="skill-ecc"
              rows={8}
              value={ecc}
              onChange={(event) => setEcc(event.target.value)}
              placeholder={'---\nname: Minha Habilidade\nlicense: MIT\ndomain: general\n---\nInstruções...'}
              className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2 font-mono text-[11.5px]"
            />
          </Field>
        )}

        {error ? (
          <Alert tone="danger" title="Falha ao salvar">
            {error}
          </Alert>
        ) : null}
      </div>
    </Modal>
  );
}
