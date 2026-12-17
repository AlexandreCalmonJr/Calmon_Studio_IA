import { useState } from 'react';
import {
  ArrowUp,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileText,
  History,
  MessageSquare,
  Mic,
  Pencil,
  Plus,
  Settings,
  Share2,
  Sparkles,
} from 'lucide-react';

type ArtifactMode = 'Documento' | 'Código (TypeScript)' | 'Visualização';

const CODE_SNIPPET = `interface MetricasCardProps {
  titulo: string;
  valor: string | number;
  tendencia: number; // Ex: +12.4%
  dados: number[];   // Sparkline points
  periodo?: string;  // Ex: "esta semana"
}

export const MetricasCard = ({ titulo, valor, tendencia, dados }: MetricasCardProps) => {
  return (
    <div className="card-minimalista">
      <span className="titulo">{titulo}</span>
      <div className="valor-container">
        <h2>{valor}</h2>
        <Tendencia valor={tendencia} />
      </div>
      <Sparkline data={dados} />
    </div>
  );
};`;

export function ArtifactsWorkspacePage() {
  const [artifactTab, setArtifactTab] = useState<ArtifactMode>('Documento');
  const [chatInput, setChatInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [messages, setMessages] = useState([
    {
      id: 'm1',
      role: 'assistant' as const,
      text: 'Aqui está o artefato inicial para a documentação e implementação do componente de UI. Você pode visualizar e editar o documento e o código ao lado.',
    },
    {
      id: 'm2',
      role: 'user' as const,
      text: 'Pode criar a documentação e o código para o novo componente de cartão de métricas com suporte a gráfico?',
    },
    {
      id: 'm3',
      role: 'assistant' as const,
      text: 'Gerando artefato: `componente-metricas.md` e `MetricasCard.tsx`. Você pode editá-los diretamente no painel à direita.',
    },
  ]);

  const handleSend = () => {
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: 'user', text: trimmed },
      {
        id: `a-${Date.now() + 1}`,
        role: 'assistant',
        text: `Atualizando artefato \`componente-metricas.md\` com base em: "${trimmed}"`,
      },
    ]);
    setChatInput('');
  };

  const handleCopy = () => {
    navigator.clipboard?.writeText(CODE_SNIPPET).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] flex flex-col overflow-hidden">
      {/* Top Breadcrumb + Toolbar */}
      <header className="px-6 pt-3.5 pb-2.5 border-b border-[#EAE6DF] flex flex-col gap-2.5 shrink-0">
        <div className="text-[12.5px] text-[#7A756C]">
          Projetos <span className="mx-1.5">/</span> Desenvolvimento Web{' '}
          <span className="mx-1.5">/</span>
          <span className="font-semibold text-[#1E1D1B]">
            Workspace de Artefatos
          </span>
        </div>

        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 text-[12px]">
            <button
              type="button"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[#57534E] hover:bg-[#EFECE5] cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Chat</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#EFECE5] text-[#1E1D1B] font-medium cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Artefatos</span>
            </button>
            <button
              type="button"
              onClick={() => setArtifactTab('Código (TypeScript)')}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[#57534E] hover:bg-[#EFECE5] cursor-pointer"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>Código</span>
            </button>
            <button
              type="button"
              onClick={() => setArtifactTab('Visualização')}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[#57534E] hover:bg-[#EFECE5] cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Visualização</span>
            </button>
          </div>

          <div className="flex items-center gap-2 text-[12px] text-[#4A4640]">
            <button
              type="button"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-[#EFECE5] cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Compartilhar</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-[#EFECE5] cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              <span>Histórico de Versões</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-[#EFECE5] cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Configurações</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg hover:bg-[#EFECE5] font-medium text-[#1E1D1B] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Novo</span>
            </button>
          </div>
        </div>
      </header>

      {/* Split Workspace */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left Chat Panel */}
        <section className="w-full lg:w-[390px] xl:w-[420px] shrink-0 border-r border-[#EAE6DF] bg-[#F7F5F0] flex flex-col h-full">
          {/* Chat Subheader */}
          <div className="px-5 py-3.5 border-b border-[#EAE6DF] flex items-center gap-3 shrink-0">
            <div className="w-8 h-8 rounded-xl bg-[#EFECE5] flex items-center justify-center">
              <MessageSquare className="w-4 h-4 text-[#4A4640]" />
            </div>
            <div>
              <div className="text-[13px] font-semibold text-[#1E1D1B]">
                Chat com Assistente • Projeto Alpha
              </div>
              <div className="text-[11px] text-[#4B7B5C]">
                Ativo • <span className="text-[#7A756C]">Modelo Local</span>
              </div>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto thin-scroll px-5 py-4 flex flex-col gap-3.5">
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[90%] rounded-2xl px-4 py-3 text-[12.5px] leading-[1.55] ${
                    m.role === 'user'
                      ? 'bg-[#EAE6DF] text-[#1E1D1B]'
                      : 'bg-[#FDFBF7] border border-[#E5E0D6] text-[#2C2A27]'
                  }`}
                >
                  {m.text}
                </div>
              </div>
            ))}
          </div>

          {/* Chat Input */}
          <div className="p-4 shrink-0">
            <div className="rounded-2xl bg-white border border-[#E5E0D6] px-4 py-3 shadow-[0_2px_10px_rgba(30,29,27,0.03)]">
              <textarea
                rows={2}
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder="Escreva uma mensagem ou peça alterações..."
                className="w-full resize-none bg-transparent text-[12.5px] text-[#1E1D1B] placeholder:text-[#8C877E] focus:outline-none"
              />
              <div className="mt-2 flex items-center justify-between">
                <div className="flex items-center gap-2 text-[#6E6A63]">
                  <button type="button" className="p-1 hover:text-[#1E1D1B] cursor-pointer">
                    <Mic className="w-4 h-4" />
                  </button>
                  <button type="button" className="p-1 hover:text-[#1E1D1B] cursor-pointer">
                    <FileText className="w-4 h-4" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleSend}
                  className="w-7 h-7 rounded-full bg-[#ECE9E2] hover:bg-[#1E1D1B] hover:text-white text-[#6E6A63] flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Right Artifact Panel */}
        <section className="flex-1 min-w-0 h-full bg-[#FDFBF7] flex flex-col overflow-hidden">
          {/* Artifact Header */}
          <div className="px-6 py-3.5 border-b border-[#EAE6DF] flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-[#EFECE5] flex items-center justify-center">
                <FileText className="w-4 h-4 text-[#4A4640]" />
              </div>
              <div>
                <div className="text-[13px] font-semibold text-[#1E1D1B]">
                  Artefato: componente-metricas.md
                </div>
                <div className="text-[11px] text-[#7A756C]">
                  v2.1 • Atualizado agora
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
              <Pencil className="w-3.5 h-3.5" />
              <span>Editável localmente</span>
            </div>
          </div>

          {/* Artifact Sub-Tabs */}
          <div className="px-6 py-2.5 border-b border-[#EAE6DF] flex items-center justify-between gap-3 flex-wrap shrink-0">
            <div className="flex items-center gap-5">
              {(
                ['Documento', 'Código (TypeScript)', 'Visualização'] as ArtifactMode[]
              ).map((tab) => {
                const active = artifactTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setArtifactTab(tab)}
                    className={`pb-1 text-[12px] border-b-2 transition-colors cursor-pointer ${
                      active
                        ? 'border-[#1E1D1B] text-[#1E1D1B] font-semibold'
                        : 'border-transparent text-[#6E6A63] hover:text-[#1E1D1B]'
                    }`}
                  >
                    {tab}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E5E0D6] text-[11.5px] text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
                <span>Editar</span>
              </button>
              <button
                type="button"
                onClick={handleCopy}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E5E0D6] text-[11.5px] text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
              >
                {copied ? (
                  <Check className="w-3 h-3 text-[#3A7D52]" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copied ? 'Copiado' : 'Copiar'}</span>
              </button>
              <button
                type="button"
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E5E0D6] text-[11.5px] text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
              >
                <Download className="w-3 h-3" />
                <span>Exportar</span>
              </button>
            </div>
          </div>

          {/* Artifact Body */}
          <div className="flex-1 overflow-y-auto thin-scroll px-8 py-6">
            {artifactTab === 'Visualização' ? (
              <div className="max-w-sm rounded-2xl bg-[#F7F5F0] border border-[#E5E0D6] p-5">
                <div className="text-[12px] text-[#6E6A63]">Receita Mensal</div>
                <div className="mt-1 flex items-baseline gap-2.5">
                  <span className="text-[28px] font-semibold text-[#1E1D1B]">
                    R$ 48.200
                  </span>
                  <span className="text-[12px] font-medium text-[#4B7B5C]">
                    +12.4%
                  </span>
                </div>
                <div className="mt-3 text-[11px] text-[#8C877E] flex items-center gap-1">
                  <Sparkles className="w-3 h-3" />
                  <span>Preview ao vivo do MetricasCard</span>
                </div>
              </div>
            ) : (
              <div className="max-w-[740px]">
                {artifactTab === 'Documento' && (
                  <>
                    <h2 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
                      <span className="text-[#9A948A] mr-2 font-normal">#</span>
                      Componente de Cartão de Métricas
                    </h2>
                    <p className="mt-3 text-[13px] leading-[1.6] text-[#2C2A27]">
                      Este componente exibe dados quantitativos, variações percentuais e um gráfico de tendência (sparkline) em um contêiner responsivo e minimalista.
                    </p>
                    <div className="mt-4 pl-3 border-l-2 border-[#D6CFC3] text-[12px] text-[#6E6A63]">
                      Propriedades recomendadas: título, valor principal, tendência (%) e dados históricos.
                    </div>
                  </>
                )}

                <pre className="mt-5 rounded-xl bg-[#F7F5F0] border border-[#EAE6DF] p-4 text-[12px] leading-[1.6] font-mono text-[#2C2A27] overflow-x-auto">
                  <code>{CODE_SNIPPET}</code>
                </pre>

                <p className="mt-4 text-[12px] text-[#6E6A63]">
                  Nota: A estilização utiliza classes utilitárias em conformidade com o guia de design minimalista do estúdio.
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
