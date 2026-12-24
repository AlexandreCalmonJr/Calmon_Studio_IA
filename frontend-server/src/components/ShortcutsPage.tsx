import { useMemo, useState } from 'react';
import { Lightbulb, Play, Plus, RefreshCw, Search } from 'lucide-react';

type ShortcutCategory =
  | 'Geral & Navegação'
  | 'Controle de Chat & IA'
  | 'Gestão de Projetos & Fluxos';

interface Shortcut {
  id: string;
  label: string;
  description: string;
  keys: string[];
  category: ShortcutCategory;
}

const SHORTCUTS: Shortcut[] = [
  { id: 's1', label: 'Abrir Busca Global', description: 'Pesquisar em todo o estúdio', keys: ['Ctrl', 'K'], category: 'Geral & Navegação' },
  { id: 's2', label: 'Novo Chat / Sessão', description: 'Iniciar nova conversa com IA', keys: ['Ctrl', 'N'], category: 'Geral & Navegação' },
  { id: 's3', label: 'Modo Mãos Livres (Live)', description: 'Ativar escuta de voz contínua', keys: ['Ctrl', 'Shift', 'L'], category: 'Geral & Navegação' },
  { id: 's4', label: 'Recolher Barra Lateral', description: 'Ocultar menu esquerdo', keys: ['Ctrl', '['], category: 'Geral & Navegação' },
  { id: 's5', label: 'Abrir Central de Atalhos', description: 'Exibir esta central de ajuda', keys: ['?'], category: 'Geral & Navegação' },
  { id: 's6', label: 'Alternar Modo Simples', description: 'Janela flutuante compacta', keys: ['Ctrl', 'M'], category: 'Geral & Navegação' },
  { id: 's7', label: 'Enviar mensagem', description: 'Envia o prompt atual', keys: ['Enter'], category: 'Controle de Chat & IA' },
  { id: 's8', label: 'Cancelar geração', description: 'Interrompe a resposta em andamento', keys: ['Esc'], category: 'Controle de Chat & IA' },
  { id: 's9', label: 'Novo projeto', description: 'Cria um projeto no workspace', keys: ['Ctrl', 'Shift', 'P'], category: 'Gestão de Projetos & Fluxos' },
];

interface SlashCommand {
  command: string;
  description: string;
  tag: string;
  tagTone: string;
}

const SLASH_COMMANDS: SlashCommand[] = [
  { command: '/resumir', description: 'Gera um resumo executivo do texto fornecido ou documento atual', tag: 'Análise', tagTone: 'bg-[#F7E9E1] text-[#8C5B3E]' },
  { command: '/refatorar', description: 'Analisa e otimiza o código selecionado com boas práticas locais', tag: 'Código', tagTone: 'bg-[#EFECE5] text-[#57534E]' },
  { command: '/pesquisar', description: 'Aciona o agente Atlas para pesquisa web local e fontes', tag: 'Pesquisa', tagTone: 'bg-[#FBF1DF] text-[#8A6A24]' },
  { command: '/auditar', description: 'Inicia varredura de segurança pelo agente Sentinela', tag: 'Segurança', tagTone: 'bg-[#F9E7E5] text-[#B4473A]' },
];

const WORKSPACE_PRESETS = [
  { label: 'Foco em Código', description: 'Abre editor, terminal e chat técnico', keys: ['Ctrl', '1'] },
  { label: 'Foco em Escrita', description: 'Modo zen com documento e chat de revisão', keys: ['Ctrl', '2'] },
  { label: 'Modo Comparar', description: 'Arena de modelos lado a lado', keys: ['Ctrl', '3'] },
];

const TRIGGER_BINDINGS = [
  { label: 'Gravar nota de voz', description: 'Grava enquanto pressionado', keys: ['Segurar', 'Espaço'] },
  { label: 'Interromper geração', description: 'Cancela inferência em andamento', keys: ['Esc'] },
  { label: 'Enviar com Quebra de Linha', description: 'Nova linha sem enviar', keys: ['Shift', 'Enter'] },
];

const TABS = [
  { id: 'todos', label: 'Todos' },
  { id: 'teclado', label: 'Atalhos de Teclado' },
  { id: 'comandos', label: 'Comandos Rápidos (/)' },
  { id: 'presets', label: 'Presets de Workspace' },
  { id: 'gatilhos', label: 'Gatilhos Personalizados' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const Kbd = ({ keys }: { keys: string[] }) => (
  <span className="flex shrink-0 items-center gap-0.5">
    {keys.map((key, index) => (
      <span key={`${key}-${index}`} className="flex items-center gap-0.5">
        {index > 0 ? <span className="text-[9px] text-[#B8B2A6]">+</span> : null}
        <kbd className="rounded-md border border-[#E5E0D6] bg-white px-1.5 py-0.5 font-sans text-[9.5px] text-[#57534E]">
          {key}
        </kbd>
      </span>
    ))}
  </span>
);

const CUSTOM_SHORTCUTS_KEY = 'calmon_new_ui_custom_shortcuts';

function loadCustomShortcuts(): Shortcut[] {
  try {
    const raw = localStorage.getItem(CUSTOM_SHORTCUTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as Shortcut[]) : [];
  } catch {
    return [];
  }
}

/** Central de Atalhos e Comandos Rápidos. */
export function ShortcutsPage() {
  const [tab, setTab] = useState<TabId>('todos');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ShortcutCategory>('Geral & Navegação');
  const [customShortcuts, setCustomShortcuts] = useState<Shortcut[]>(loadCustomShortcuts);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ label: '', keys: '', description: '' });
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);

  const persistCustom = (next: Shortcut[]) => {
    setCustomShortcuts(next);
    try {
      localStorage.setItem(CUSTOM_SHORTCUTS_KEY, JSON.stringify(next));
    } catch {
      // storage indisponível: vale só a sessão
    }
  };

  const addCustomShortcut = () => {
    const label = draft.label.trim();
    if (!label) return;
    const keys = draft.keys
      .split('+')
      .map((key) => key.trim())
      .filter(Boolean);
    persistCustom([
      {
        id: `custom_${Date.now()}`,
        label,
        description: draft.description.trim() || 'Atalho personalizado',
        keys: keys.length > 0 ? keys : ['?'],
        category,
      },
      ...customShortcuts,
    ]);
    setDraft({ label: '', keys: '', description: '' });
    setAdding(false);
  };

  const restoreDefaults = () => {
    setTab('todos');
    setQuery('');
    setCategory('Geral & Navegação');
    persistCustom([]);
  };

  const testCommand = (command: string) => {
    navigator.clipboard?.writeText(`${command} `).catch(() => undefined);
    setCopiedCommand(command);
    window.setTimeout(() => setCopiedCommand(null), 1500);
  };

  const term = query.trim().toLowerCase();
  const matches = (text: string) => !term || text.toLowerCase().includes(term);

  const shortcuts = useMemo(
    () => SHORTCUTS.filter((item) => item.category === category && matches(`${item.label} ${item.description}`)),
    [category, term]
  );
  const commands = SLASH_COMMANDS.filter((item) => matches(`${item.command} ${item.description}`));
  const presets = WORKSPACE_PRESETS.filter((item) => matches(`${item.label} ${item.description}`));
  const triggers = TRIGGER_BINDINGS.filter((item) => matches(`${item.label} ${item.description}`));

  const show = {
    shortcuts: tab === 'todos' || tab === 'teclado',
    commands: tab === 'todos' || tab === 'comandos',
    presets: tab === 'todos' || tab === 'presets',
    triggers: tab === 'todos' || tab === 'gatilhos',
  };

  const categories: Array<{ label: ShortcutCategory | 'Comandos de Barra (/)' | 'Presets de Workspace' | 'Gatilhos de Teclado (Bindings)'; count: number }> = [
    { label: 'Geral & Navegação', count: SHORTCUTS.filter((s) => s.category === 'Geral & Navegação').length },
    { label: 'Controle de Chat & IA', count: SHORTCUTS.filter((s) => s.category === 'Controle de Chat & IA').length },
    { label: 'Gestão de Projetos & Fluxos', count: SHORTCUTS.filter((s) => s.category === 'Gestão de Projetos & Fluxos').length },
    { label: 'Comandos de Barra (/)', count: SLASH_COMMANDS.length },
    { label: 'Presets de Workspace', count: WORKSPACE_PRESETS.length },
    { label: 'Gatilhos de Teclado (Bindings)', count: TRIGGER_BINDINGS.length },
  ];

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[#F7F5F0]">
      <div className="shrink-0 px-6 pb-2 pt-4">
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Gerencie atalhos de teclado, comandos de barra (/), presets de workspace e gatilhos
              personalizados.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={restoreDefaults} className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <RefreshCw className="h-3.5 w-3.5" /> Restaurar Padrão
            </button>
            <button type="button" onClick={() => setAdding((value) => !value)} className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <Plus className="h-3.5 w-3.5" /> Novo Atalho
            </button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-y border-[#EAE6DF] px-6 py-2">
        <div className="relative min-w-[260px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]" aria-hidden="true" />
          <input
            type="text"
            aria-label="Buscar atalhos, comandos rápidos ou ações"
            placeholder="Buscar atalhos, comandos rápidos ou ações... (Pressione / para buscar)"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 w-full rounded-lg border border-[#E5E0D6] bg-white pl-9 pr-8 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
          />
          <kbd className="absolute right-2 top-1/2 -translate-y-1/2 rounded border border-[#E5E0D6] bg-[#FDFBF7] px-1.5 text-[10px] text-[#8C877E]">
            /
          </kbd>
        </div>
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filtrar atalhos">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`rounded-lg px-2.5 py-1 text-[11.5px] transition-colors ${
                tab === item.id
                  ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                  : 'text-[#6E6A63] hover:bg-[#EFECE5]/60'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col justify-between border-r border-[#EAE6DF] bg-[#FAF8F4] px-3 py-3">
          <div>
            <p className="m-0 pb-1.5 text-[11px] font-medium text-[#8C877E]">Categorias</p>
            <p className="m-0 pb-1 text-[10.5px] text-[#B8B2A6]">Seções</p>
            <div className="flex flex-col gap-0.5">
              {categories.map((item) => {
                const isShortcutCategory = SHORTCUTS.some((s) => s.category === item.label);
                const active = isShortcutCategory && category === item.label;
                return (
                  <button
                    key={item.label}
                    type="button"
                    disabled={!isShortcutCategory}
                    onClick={() => {
                      if (isShortcutCategory) setCategory(item.label as ShortcutCategory);
                    }}
                    className={`flex items-center justify-between rounded-lg px-2 py-1.5 text-left text-[11.5px] ${
                      active
                        ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                        : isShortcutCategory
                          ? 'text-[#4A4640] hover:bg-[#EFECE5]/60'
                          : 'cursor-default text-[#8C877E]'
                    }`}
                  >
                    <span className="min-w-0 truncate">{item.label}</span>
                    <span className="shrink-0 text-[10px] text-[#8C877E]">{item.count}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-2.5 py-2 text-[10.5px] text-[#6E6A63]">
            <p className="m-0 flex items-center gap-1 font-medium text-[#4A4640]">
              <Lightbulb className="h-3 w-3 text-[#D98A6C]" aria-hidden="true" /> Dica:
            </p>
            <p className="m-0 mt-0.5">
              Use Ctrl + K para abrir a barra de comando rápido de qualquer lugar.
            </p>
          </div>
        </aside>

        <section className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4 thin-scroll">
          <h2 className="m-0 text-[14px] font-semibold text-[#1E1D1B]">
            Atalhos de Teclado, Comandos e Presets
          </h2>

          {adding ? (
            <div className="flex flex-wrap items-end gap-2 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-2.5">
              <label className="flex min-w-[150px] flex-1 flex-col gap-1 text-[10.5px] text-[#6E6A63]">
                Nome
                <input
                  aria-label="Nome do novo atalho"
                  value={draft.label}
                  onChange={(event) => setDraft((prev) => ({ ...prev, label: event.target.value }))}
                  placeholder="Ex.: Abrir gastos"
                  className="h-8 rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                />
              </label>
              <label className="flex w-[140px] flex-col gap-1 text-[10.5px] text-[#6E6A63]">
                Teclas
                <input
                  aria-label="Teclas do novo atalho"
                  value={draft.keys}
                  onChange={(event) => setDraft((prev) => ({ ...prev, keys: event.target.value }))}
                  placeholder="Ctrl + G"
                  className="h-8 rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                />
              </label>
              <label className="flex min-w-[160px] flex-1 flex-col gap-1 text-[10.5px] text-[#6E6A63]">
                Descrição
                <input
                  aria-label="Descrição do novo atalho"
                  value={draft.description}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, description: event.target.value }))
                  }
                  placeholder="O que o atalho faz"
                  className="h-8 rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                />
              </label>
              <button
                type="button"
                onClick={addCustomShortcut}
                disabled={!draft.label.trim()}
                className="h-8 rounded-lg border border-transparent bg-[#1E1D1B] px-3 text-[11.5px] font-medium text-white disabled:opacity-50"
              >
                Adicionar
              </button>
              <button
                type="button"
                onClick={() => setAdding(false)}
                className="h-8 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[11.5px] text-[#1E1D1B]"
              >
                Cancelar
              </button>
            </div>
          ) : null}

          {customShortcuts.length > 0 ? (
            <div>
              <h3 className="m-0 text-[12px] font-semibold text-[#4A4640]">
                Atalhos Personalizados ({customShortcuts.length})
              </h3>
              <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
                {customShortcuts.map((shortcut) => (
                  <div
                    key={shortcut.id}
                    className="flex items-start justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <p className="m-0 truncate text-[11.5px] font-medium text-[#1E1D1B]">
                        {shortcut.label}
                      </p>
                      <p className="m-0 truncate text-[10px] text-[#8C877E]">
                        {shortcut.description}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Kbd keys={shortcut.keys} />
                      <button
                        type="button"
                        aria-label={`Excluir atalho ${shortcut.label}`}
                        onClick={() =>
                          persistCustom(customShortcuts.filter((item) => item.id !== shortcut.id))
                        }
                        className="rounded-md p-1 text-[#8C877E] hover:bg-[#F9E7E5] hover:text-[#B4473A]"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {show.shortcuts ? (
            <div>
              <h3 className="m-0 text-[12px] font-semibold text-[#4A4640]">
                Atalhos de Teclado Principais ({category})
              </h3>
              <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
                {shortcuts.map((shortcut) => (
                  <div key={shortcut.id} className="flex items-start justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-2.5 py-2">
                    <div className="min-w-0">
                      <p className="m-0 truncate text-[11.5px] font-medium text-[#1E1D1B]">{shortcut.label}</p>
                      <p className="m-0 truncate text-[10px] text-[#8C877E]">{shortcut.description}</p>
                    </div>
                    <Kbd keys={shortcut.keys} />
                  </div>
                ))}
                {shortcuts.length === 0 ? (
                  <p className="m-0 text-[11px] text-[#8C877E]">Nenhum atalho nesta categoria.</p>
                ) : null}
              </div>
            </div>
          ) : null}

          {show.commands ? (
            <div>
              <h3 className="m-0 text-[12px] font-semibold text-[#4A4640]">
                Comandos de Barra Rápidos (/ Slash Commands)
              </h3>
              <div className="mt-2 overflow-hidden rounded-xl border border-[#EAE6DF] bg-[#FDFBF7]">
                {commands.map((command) => (
                  <div key={command.command} className="flex flex-wrap items-center gap-2 border-b border-[#EFECE5] px-3 py-2 last:border-b-0 text-[11.5px]">
                    <code className="w-[76px] shrink-0 font-mono text-[#1E1D1B]">{command.command}</code>
                    <span className="min-w-0 flex-1 truncate text-[#6E6A63]">{command.description}</span>
                    <span className={`rounded-full px-1.5 py-0.5 text-[9.5px] ${command.tagTone}`}>{command.tag}</span>
                    <span className="text-[10px] text-[#8C877E]">Digite {command.command} no prompt</span>
                    <button type="button" onClick={() => testCommand(command.command)} className="flex items-center gap-1 rounded-md border border-[#E5E0D6] bg-white px-2 py-0.5 text-[10.5px] text-[#4A4640] hover:border-[#CFC9BD]">
                      <Play className="h-2.5 w-2.5" /> {copiedCommand === command.command ? 'Copiado' : 'Testar'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            {show.presets ? (
              <div>
                <h3 className="m-0 text-[12px] font-semibold text-[#4A4640]">Presets de Workspace</h3>
                <div className="mt-2 flex flex-col gap-1.5 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-2.5">
                  {presets.map((preset) => (
                    <div key={preset.label} className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="m-0 text-[11.5px] font-medium text-[#1E1D1B]">{preset.label}</p>
                        <p className="m-0 text-[10px] text-[#8C877E]">{preset.description}</p>
                      </div>
                      <Kbd keys={preset.keys} />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {show.triggers ? (
              <div>
                <h3 className="m-0 text-[12px] font-semibold text-[#4A4640]">
                  Gatilhos Customizados (Trigger Bindings)
                </h3>
                <div className="mt-2 flex flex-col gap-1.5 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-2.5">
                  {triggers.map((trigger) => (
                    <div key={trigger.label} className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="m-0 text-[11.5px] font-medium text-[#1E1D1B]">{trigger.label}</p>
                        <p className="m-0 text-[10px] text-[#8C877E]">{trigger.description}</p>
                      </div>
                      <Kbd keys={trigger.keys} />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}
