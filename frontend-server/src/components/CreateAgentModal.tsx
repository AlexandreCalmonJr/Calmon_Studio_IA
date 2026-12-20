import { useState, type FormEvent } from 'react';
import { Alert, Button, Field, Modal, SelectInput, TextInput } from './ui';
import { createAgent, type AgentRecord, type ModelOption } from '../lib/agentEditor';

const CATEGORIES = [
  { value: 'studies', label: 'Estudos' },
  { value: 'orchestration', label: 'Orquestração' },
  { value: 'security', label: 'Segurança' },
  { value: 'creative', label: 'Criativo' },
  { value: 'business', label: 'Negócios' },
  { value: 'dev', label: 'Engenharia' },
  { value: 'data', label: 'Dados' },
];

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

/** Criação de especialista (`POST /agents`), mantendo o padrão visual do editor. */
export function CreateAgentModal({
  modelOptions,
  onClose,
  onCreated,
}: {
  modelOptions: ModelOption[];
  onClose: () => void;
  onCreated: (agent: AgentRecord) => void;
}) {
  const [properName, setProperName] = useState('');
  const [mission, setMission] = useState('');
  const [category, setCategory] = useState('studies');
  const [model, setModel] = useState('auto');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const name = properName.trim();
    if (name.length < 2 || creating) return;
    setCreating(true);
    setError('');
    try {
      const created = await createAgent({
        proper_name: name,
        mission: mission.trim() || undefined,
        category,
        preferred_model: model || undefined,
      });
      onCreated(created);
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao criar o especialista.'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal
      title="Novo especialista"
      description="Cria um agente no diretório e abre o editor nele."
      onClose={() => {
        if (!creating) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose} disabled={creating}>
            Cancelar
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            form="create-agent-form"
            disabled={creating || properName.trim().length < 2}
          >
            {creating ? 'Criando…' : 'Criar agente'}
          </Button>
        </div>
      }
    >
      <form id="create-agent-form" onSubmit={submit} className="flex flex-col gap-3">
        {error ? (
          <Alert tone="danger" title="Não foi possível criar">
            {error}
          </Alert>
        ) : null}
        <Field label="Nome do agente" htmlFor="create-agent-name" hint="Mínimo de 2 caracteres.">
          <TextInput
            id="create-agent-name"
            value={properName}
            onChange={(event) => setProperName(event.target.value)}
            placeholder="ex.: Sofia"
            disabled={creating}
            autoFocus
          />
        </Field>
        <Field label="Missão / especialidade" htmlFor="create-agent-mission">
          <TextInput
            id="create-agent-mission"
            value={mission}
            onChange={(event) => setMission(event.target.value)}
            placeholder="ex.: Analista financeira e de orçamento"
            disabled={creating}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Categoria" htmlFor="create-agent-category">
            <SelectInput
              id="create-agent-category"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              disabled={creating}
            >
              {CATEGORIES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </SelectInput>
          </Field>
          <Field label="Modelo preferido" htmlFor="create-agent-model">
            <SelectInput
              id="create-agent-model"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              disabled={creating}
            >
              {modelOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </SelectInput>
          </Field>
        </div>
      </form>
    </Modal>
  );
}
