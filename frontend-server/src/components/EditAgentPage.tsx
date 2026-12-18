import { useState } from 'react';
import { FileText, Folder, Plus, X } from 'lucide-react';
import { Badge, Button, Card, Field, SelectInput, Switch, TextInput, Textarea } from './ui';

const DEFAULT_PROMPT = `Você é Orion, um agente especialista em infraestrutura, automação de deploys, administração de sistemas Linux e monitoramento de hardware local.

Suas diretrizes principais:
1. Priorize soluções eficientes, scripts seguros e comandos documentados passo a passo.
2. Ao sugerir automações ou scripts, explique brevemente o impacto em recursos locais e dependências.
3. Mantenha um tom profissional, conciso, objetivo e focado em engenharia de sistemas.
4. Nunca execute ou recomende ações destrutivas sem aviso prévio e validação de segurança.`;

const MAX_PROMPT = 4000;

interface KnowledgeSource {
  id: string;
  name: string;
  meta: string;
  kind: 'file' | 'folder';
}

const INITIAL_SOURCES: KnowledgeSource[] = [
  { id: 'k1', name: 'Manual_Infraestrutura_Local_2026.pdf', meta: '2.4 MB • Sincronizado', kind: 'file' },
  { id: 'k2', name: 'Diretrizes_Segurança_Servidores.md', meta: '340 KB • Sincronizado', kind: 'file' },
  { id: 'k3', name: 'Scripts_Automação_Deploy/', meta: '14 arquivos • Sincronizado', kind: 'folder' },
];

const INITIAL_CAPABILITIES = [
  { id: 'code', label: 'Execução de Código Local', hint: 'Permitir teste e execução de scripts em ambiente isolado', enabled: true },
  { id: 'fs', label: 'Leitura do Sistema de Arquivos', hint: 'Acesso para leitura a pastas autorizadas em ~/Projetos', enabled: true },
  { id: 'web', label: 'Busca Web Local', hint: 'Realizar consultas na web para atualizar documentação técnica', enabled: true },
  { id: 'network', label: 'Acesso à Rede / API Externa', hint: 'Chamadas a APIs e endpoints fora da rede local', enabled: false },
  { id: 'sudo', label: 'Modificação de Sistema', hint: 'Executar comandos sudo ou alterar arquivos protegidos', enabled: false },
];

/** Página de edição de um agente (Informações, Prompt, Bases e Capabilities). */
export function EditAgentPage() {
  const [name, setName] = useState('Orion');
  const [specialty, setSpecialty] = useState('Especialista em Infraestrutura, Devops & Cérebro Local');
  const [model, setModel] = useState('Llama 3.2 8B (Calmon Local) • Quantizado Q4');
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [sources, setSources] = useState<KnowledgeSource[]>(INITIAL_SOURCES);
  const [capabilities, setCapabilities] = useState(INITIAL_CAPABILITIES);
  const [saved, setSaved] = useState(false);

  const toggleCapability = (id: string, enabled: boolean) =>
    setCapabilities((prev) => prev.map((item) => (item.id === id ? { ...item, enabled } : item)));

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Agentes</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="text-[#7A756C]">Diretório</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Editar Agente</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E0D6] bg-[#EFECE5] text-[13px] font-semibold text-[#57534E]">
              OR
            </span>
            <div>
              <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">{name}</h1>
              <p className="m-0 mt-0.5 flex items-center gap-1.5 text-[12px] text-[#7A756C]">
                {specialty} • Criado por você
                <span className="h-1.5 w-1.5 rounded-full bg-[#E5B59E]" aria-hidden="true" />
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setName('Orion');
                setPrompt(DEFAULT_PROMPT);
                setSources(INITIAL_SOURCES);
                setCapabilities(INITIAL_CAPABILITIES);
                setSaved(false);
              }}
            >
              Descartar
            </Button>
            <Button variant="primary" size="sm" onClick={() => setSaved(true)}>
              {saved ? 'Salvo!' : 'Salvar Alterações'}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <div className="flex flex-col gap-3">
            <Card title="Informações Básicas">
              <div className="flex flex-col gap-3">
                <Field label="Nome do Agente" htmlFor="agent-name">
                  <TextInput id="agent-name" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
                </Field>
                <Field label="Função / Especialidade" htmlFor="agent-specialty">
                  <TextInput id="agent-specialty" value={specialty} maxLength={80} onChange={(event) => setSpecialty(event.target.value)} />
                </Field>
                <Field
                  label="Modelo Local Preferido"
                  htmlFor="agent-model"
                  hint="Otimizado para execução rápida na GPU"
                >
                  <SelectInput id="agent-model" value={model} onChange={(event) => setModel(event.target.value)}>
                    <option>Llama 3.2 8B (Calmon Local) • Quantizado Q4</option>
                    <option>Qwen 2.5 Coder 7B (Calmon Local)</option>
                    <option>Gemini 4 Hydrogen (online)</option>
                  </SelectInput>
                </Field>
              </div>
            </Card>

            <Card
              title="Instruções do Sistema (Prompt de Sistema)"
              description="Instruções de Comportamento e Diretrizes"
            >
              <Textarea
                aria-label="Prompt de sistema do agente"
                rows={10}
                maxLength={MAX_PROMPT}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2 font-mono text-[11.5px]"
              />
              <div className="mt-2 flex items-center justify-between text-[10.5px] text-[#8C877E]">
                <span>
                  {prompt.length} / {MAX_PROMPT} caracteres
                </span>
                <button
                  type="button"
                  onClick={() => setPrompt(DEFAULT_PROMPT)}
                  className="underline underline-offset-2 hover:text-[#1E1D1B]"
                >
                  Restaurar padrão
                </button>
              </div>
            </Card>
          </div>

          <div className="flex flex-col gap-3">
            <Card
              title="Bases de Conhecimento Vinculadas"
              description="Documentos & Fontes de Dados"
              actions={
                <Button variant="secondary" size="sm" icon={<Plus className="h-3 w-3" />}>
                  Vincular Base
                </Button>
              }
            >
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {sources.map((source) => (
                  <li key={source.id} className="flex items-start gap-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2">
                    {source.kind === 'folder' ? (
                      <Folder className="mt-0.5 h-4 w-4 shrink-0 text-[#8C877E]" aria-hidden="true" />
                    ) : (
                      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-[#8C877E]" aria-hidden="true" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="m-0 truncate text-[11.5px] font-medium text-[#1E1D1B]">{source.name}</p>
                      <p className="m-0 text-[10px] text-[#8C877E]">{source.meta}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remover ${source.name}`}
                      onClick={() => setSources((prev) => prev.filter((item) => item.id !== source.id))}
                      className="rounded-md p-0.5 text-[#8C877E] hover:bg-[#EFECE5]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="m-0 mt-2 text-[10.5px] text-[#8C877E]">
                O agente consultará estas fontes antes de responder.
              </p>
            </Card>

            <Card
              title="Permissões de Ferramentas (Capabilities)"
              description="Acesso a Ferramentas e Sistema Local"
            >
              <div className="flex flex-col gap-3">
                {capabilities.map((capability) => (
                  <div key={capability.id} className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="m-0 text-[11.5px] text-[#2C2A27]">{capability.label}</p>
                      <p className="m-0 mt-0.5 text-[10px] text-[#8C877E]">{capability.hint}</p>
                    </div>
                    <Switch
                      checked={capability.enabled}
                      onChange={(next) => toggleCapability(capability.id, next)}
                      label={capability.label}
                    />
                  </div>
                ))}
              </div>
              <div className="mt-3 flex items-center gap-1.5">
                <Badge tone="neutral">Sandbox</Badge>
                <span className="text-[10px] text-[#8C877E]">
                  Permissões valem só dentro do ambiente isolado do agente.
                </span>
              </div>
            </Card>
          </div>
        </div>
      </div>
    </main>
  );
}
