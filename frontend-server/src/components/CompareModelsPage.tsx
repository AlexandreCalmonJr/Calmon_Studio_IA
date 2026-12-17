import { useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  FileText,
  Paperclip,
  Play,
  Settings,
  Slash,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from 'lucide-react';

export function CompareModelsPage() {
  const [prompt, setPrompt] = useState(
    'Explique o conceito de consistência eventual em sistemas distribuídos e dê um exemplo prático de aplicação.'
  );
  const [leftModel, setLeftModel] = useState('Llama 3.2 8B (Calmon Local)');
  const [rightModel, setRightModel] = useState('Phi-3.5 3.8B (Mini Local)');
  const [copiedSide, setCopiedSide] = useState<'left' | 'right' | null>(null);
  const [isRunning, setIsRunning] = useState(false);

  const handleCopy = (side: 'left' | 'right', text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedSide(side);
    setTimeout(() => setCopiedSide(null), 1400);
  };

  const handleRun = () => {
    if (!prompt.trim()) return;
    setIsRunning(true);
    setTimeout(() => setIsRunning(false), 700);
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      {/* Breadcrumb */}
      <div className="px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
        <span className="text-[#7A756C]">Estúdio</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Modo Comparar</span>
      </div>

      <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        {/* Header Row */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Comparar Modelos
            </h1>
            <p className="text-[12.5px] text-[#7A756C] mt-1">
              Envie um prompt simultâneo e compare desempenho, latência e qualidade entre modelos locais.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              onClick={() => setPrompt('')}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5 text-[#57534E]" />
              <span>Limpar conversa</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5 text-[#57534E]" />
              <span>Configurações de Comparação</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#57534E]" />
              <span>Exportar Análise</span>
            </button>
          </div>
        </div>

        {/* Simultaneous Prompt Box */}
        <section className="rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] p-4 shadow-[0_2px_10px_rgba(30,29,27,0.03)]">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Digite um prompt para executar em ambos os modelos..."
            className="w-full resize-none bg-transparent text-[13px] text-[#1E1D1B] placeholder:text-[#8C877E] focus:outline-none leading-relaxed"
          />
          <div className="mt-3 pt-2.5 border-t border-[#EFECE5] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-3 text-[12px] text-[#57534E]">
              <button
                type="button"
                className="p-1.5 rounded-lg hover:bg-[#EFECE5] cursor-pointer"
                title="Anexar"
              >
                <Paperclip className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                className="flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-[#EFECE5] cursor-pointer"
              >
                <Slash className="w-3 h-3" />
                <span>Comandos</span>
              </button>
              <button
                type="button"
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#EFECE5] cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Contexto de Projeto</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleRun}
              className="px-4 py-2 rounded-xl bg-[#1E1D1B] hover:bg-[#33312D] text-white text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{isRunning ? 'Executando...' : 'Executar em ambos'}</span>
            </button>
          </div>
        </section>

        {/* Side-by-Side Comparison */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pb-6">
          {/* Left Model Column */}
          <div className="flex flex-col gap-3">
            <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-4">
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={leftModel}
                  onChange={(e) => setLeftModel(e.target.value)}
                  className="h-8 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] focus:outline-none cursor-pointer"
                >
                  <option>Llama 3.2 8B (Calmon Local)</option>
                  <option>DeepSeek Coder 7B (Local)</option>
                  <option>Mistral 7B Instruct (Local)</option>
                </select>
                <span className="px-2.5 py-0.5 rounded-full bg-[#EFECE5] text-[11px] text-[#57534E]">
                  Local • Quantizado Q4_K_M
                </span>
              </div>

              <div className="mt-3.5 grid grid-cols-4 gap-2 pt-3 border-t border-[#EFECE5]">
                <div>
                  <div className="text-[10.5px] text-[#8C877E]">Tempo de resposta</div>
                  <div className="text-[13px] font-semibold text-[#1E1D1B] mt-0.5">
                    1.24s
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#8C877E]">Velocidade</div>
                  <div className="text-[13px] font-semibold text-[#1E1D1B] mt-0.5">
                    42.5 tokens/s
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#8C877E]">Tokens</div>
                  <div className="text-[13px] font-semibold text-[#1E1D1B] mt-0.5">
                    210
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#8C877E]">Uso VRAM</div>
                  <div className="text-[13px] font-semibold text-[#1E1D1B] mt-0.5">
                    4.8 GB
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 flex-1 flex flex-col justify-between">
              <div className="text-[13px] leading-[1.6] text-[#2C2A27] flex flex-col gap-3">
                <p>
                  Consistência eventual é um modelo de consistência em sistemas distribuídos que garante que, se nenhuma nova atualização for feita em um dado, todas as réplicas eventualmente convergirão para o mesmo valor atualizado.
                </p>
                <div className="font-semibold text-[#1E1D1B]">
                  Exemplo Prático: Redes Sociais (Contador de Curtidas)
                </div>
                <p>
                  Quando você curte uma publicação, a alteração é gravada no nó mais próximo. Outro usuário em outra região pode demorar alguns segundos para ver o número exato atualizado, mas eventualmente todos os nós sincronizarão e exibirão o mesmo valor.
                </p>
              </div>

              <div className="mt-5 pt-3 border-t border-[#EFECE5] flex items-center justify-between text-[12px] text-[#6E6A63]">
                <div className="flex items-center gap-3">
                  <button type="button" className="hover:text-[#1E1D1B] cursor-pointer">
                    <ThumbsUp className="w-3.5 h-3.5" />
                  </button>
                  <button type="button" className="hover:text-[#1E1D1B] cursor-pointer">
                    <ThumbsDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy('left', 'Consistência eventual...')}
                    className="flex items-center gap-1 hover:text-[#1E1D1B] cursor-pointer"
                  >
                    {copiedSide === 'left' ? (
                      <Check className="w-3.5 h-3.5 text-[#3A7D52]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedSide === 'left' ? 'Copiado' : 'Copiar'}</span>
                  </button>
                </div>

                <button
                  type="button"
                  className="flex items-center gap-1 hover:text-[#1E1D1B] cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5" />
                  <span>Ver detalhes técnicos</span>
                </button>
              </div>
            </div>
          </div>

          {/* Right Model Column */}
          <div className="flex flex-col gap-3">
            <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-4">
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={rightModel}
                  onChange={(e) => setRightModel(e.target.value)}
                  className="h-8 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] focus:outline-none cursor-pointer"
                >
                  <option>Phi-3.5 3.8B (Mini Local)</option>
                  <option>Llama 3.2 8B (Calmon Local)</option>
                  <option>Qwen 2.5 7B (Local)</option>
                </select>
                <span className="px-2.5 py-0.5 rounded-full bg-[#EFECE5] text-[11px] text-[#57534E]">
                  Local • FP16
                </span>
              </div>

              <div className="mt-3.5 grid grid-cols-4 gap-2 pt-3 border-t border-[#EFECE5]">
                <div>
                  <div className="text-[10.5px] text-[#8C877E]">Tempo de resposta</div>
                  <div className="text-[13px] font-semibold text-[#1E1D1B] mt-0.5">
                    0.82s
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#8C877E]">Velocidade</div>
                  <div className="text-[13px] font-semibold text-[#1E1D1B] mt-0.5">
                    68.1 tokens/s
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#8C877E]">Tokens</div>
                  <div className="text-[13px] font-semibold text-[#1E1D1B] mt-0.5">
                    184
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#8C877E]">Uso VRAM</div>
                  <div className="text-[13px] font-semibold text-[#1E1D1B] mt-0.5">
                    2.1 GB
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 flex-1 flex flex-col justify-between">
              <div className="text-[13px] leading-[1.6] text-[#2C2A27] flex flex-col gap-3">
                <p>
                  A consistência eventual assegura que múltiplos nós de um sistema distribuído alcançarão o mesmo estado após um intervalo de tempo, sem garantir consistência imediata (forte).
                </p>
                <div className="font-semibold text-[#1E1D1B]">
                  Exemplo Prático: Sistemas de Comentários / Feed de Notícias
                </div>
                <p>
                  Em uma plataforma como o Slack ou Twitter, novas postagens são propagadas assincronamente entre servidores globais. Leitores em locais diferentes podem observar pequenas discrepâncias temporárias, mas o sistema converge para a consistência em segundos.
                </p>
              </div>

              <div className="mt-5 pt-3 border-t border-[#EFECE5] flex items-center justify-between text-[12px] text-[#6E6A63]">
                <div className="flex items-center gap-3">
                  <button type="button" className="hover:text-[#1E1D1B] cursor-pointer">
                    <ThumbsUp className="w-3.5 h-3.5" />
                  </button>
                  <button type="button" className="hover:text-[#1E1D1B] cursor-pointer">
                    <ThumbsDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy('right', 'A consistência eventual...')}
                    className="flex items-center gap-1 hover:text-[#1E1D1B] cursor-pointer"
                  >
                    {copiedSide === 'right' ? (
                      <Check className="w-3.5 h-3.5 text-[#3A7D52]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedSide === 'right' ? 'Copiado' : 'Copiar'}</span>
                  </button>
                </div>

                <button
                  type="button"
                  className="flex items-center gap-1 hover:text-[#1E1D1B] cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5" />
                  <span>Ver detalhes técnicos</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
