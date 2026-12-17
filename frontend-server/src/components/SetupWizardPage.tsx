import { useState } from 'react';
import {
  ArrowRight,
  Box,
  Check,
  CheckCircle2,
  Cpu,
  Folder,
  FolderOpen,
  Lock,
  Shield,
  X,
} from 'lucide-react';
import { OrbAvatar } from './OrbAvatar';

interface SetupWizardPageProps {
  onFinishToStudio: () => void;
  onGoToSettings: () => void;
}

interface LocalModelItem {
  id: string;
  name: string;
  desc: string;
  meta: string;
  badge?: string;
  sizeGb: number;
}

const LOCAL_MODELS: LocalModelItem[] = [
  {
    id: 'llama32',
    name: 'Llama 3.2 8B (Calmon Local)',
    desc: 'Modelo geral recomendado • Excelente para chat, códigos e tarefas cotidianas.',
    meta: '4.7 GB • Otimizado para GPU (VRAM)',
    badge: 'Pronto para baixar',
    sizeGb: 4.7,
  },
  {
    id: 'phi35',
    name: 'Phi-3.5 3.8B (Mini Local)',
    desc: 'Ultra-rápido, baixo consumo de memória • Ideal para fluxos e tarefas de baixa latência.',
    meta: '2.2 GB • Baixo consumo de RAM',
    badge: 'Recomendado',
    sizeGb: 2.2,
  },
  {
    id: 'deepseek',
    name: 'DeepSeek Coder 7B (Local)',
    desc: 'Especialista em programação, arquitetura de sistemas e scripts.',
    meta: '4.3 GB • Otimizado para código',
    sizeGb: 4.3,
  },
  {
    id: 'mistral',
    name: 'Mistral 7B Instruct (Local)',
    desc: 'Alta precisão em português e raciocínio lógico.',
    meta: '4.1 GB',
    sizeGb: 4.1,
  },
];

export function SetupWizardPage({
  onFinishToStudio,
  onGoToSettings,
}: SetupWizardPageProps) {
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [workspacePath, setWorkspacePath] = useState('~/Documents/CalmonStudio');
  const [selectedModels, setSelectedModels] = useState<string[]>(['llama32']);
  const [downloadedModels, setDownloadedModels] = useState<string[]>([]);
  const [cloudFallback, setCloudFallback] = useState(false);

  const toggleModel = (id: string) => {
    setSelectedModels((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]
    );
  };

  const handleDownloadModel = (id: string) => {
    if (!downloadedModels.includes(id)) {
      setDownloadedModels((prev) => [...prev, id]);
    }
    if (!selectedModels.includes(id)) {
      setSelectedModels((prev) => [...prev, id]);
    }
  };

  const totalGb = LOCAL_MODELS.filter((m) => selectedModels.includes(m.id))
    .reduce((acc, m) => acc + m.sizeGb, 0)
    .toFixed(1);

  return (
    <div className="h-screen w-screen bg-[#F7F5F0] text-[#1E1D1B] flex flex-col overflow-hidden">
      {/* Top Bar */}
      <header className="px-6 py-3 border-b border-[#EAE6DF] flex items-center justify-between shrink-0 bg-[#F7F5F0]">
        <div className="flex items-center gap-2.5">
          <OrbAvatar size="xs" />
          <span className="text-[13.5px] font-semibold text-[#1E1D1B]">
            Calmon Studio
          </span>
        </div>

        <div className="flex items-center gap-3">
          {step === 0 && (
            <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-white border border-[#E5E0D6] text-[11.5px] text-[#4A4640]">
              <span className="w-2 h-2 rounded-full bg-[#B8A258]" />
              <span>Local-First • Dados no dispositivo</span>
            </div>
          )}
          {step === 3 && (
            <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-white border border-[#E5E0D6] text-[11.5px] text-[#4A4640]">
              <span className="w-2 h-2 rounded-full bg-[#3A9B5C]" />
              <span>Modo Local • Offline por padrão</span>
            </div>
          )}
          <button
            type="button"
            onClick={onGoToSettings}
            title="Fechar Setup"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#6E6A63] hover:text-[#1E1D1B] hover:bg-[#EFECE5] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Centered Container */}
      <main className="flex-1 overflow-y-auto thin-scroll flex flex-col items-center px-6 py-6">
        {/* STEP 0: Welcome / Initial Landing */}
        {step === 0 && (
          <div className="my-auto w-full max-w-[540px] rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_8px_30px_rgba(30,29,27,0.05)] px-7 py-7 shrink-0">
            <div className="flex flex-col items-center text-center">
              <OrbAvatar size="lg" className="mb-3.5" />

              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F7F5F0] border border-[#E5E0D6] text-[11px] text-[#57534E]">
                <Lock className="w-3 h-3" />
                <span>Armazenamento Local</span>
              </div>

              <h1 className="mt-3.5 text-[23px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
                Bem-vindo ao Calmon Studio
              </h1>
              <p className="mt-1.5 text-[12.5px] text-[#6E6A63]">
                Ambiente local-first, privado e rápido no seu computador.
              </p>
              <div className="mt-2 text-[11px] text-[#8C877E]">
                Privacidade total • Sem nuvem • Modelos locais • Velocidade nativa
              </div>
            </div>

            <hr className="my-5 border-[#EFECE5]" />

            <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-2.5">
              Configuração Inicial do Sistema
            </div>

            <div className="flex flex-col gap-2.5">
              <div className="rounded-xl bg-[#FAF8F4] border border-[#E5E0D6] px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0">
                    <Folder className="w-4 h-4 text-[#57534E]" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                      Diretório de Dados Local
                    </div>
                    <div className="text-[11px] text-[#7A756C] truncate">
                      ~/CalmonStudio/data • Espaço disponível: 420 GB
                    </div>
                  </div>
                </div>
                <span className="flex items-center gap-1 text-[11px] text-[#57534E] shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#57534E]" />
                  Pasta selecionada • Pronto
                </span>
              </div>

              <div className="rounded-xl bg-[#FAF8F4] border border-[#E5E0D6] px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0">
                    <Cpu className="w-4 h-4 text-[#57534E]" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                      Motor de IA Local (Local LLM)
                    </div>
                    <div className="text-[11px] text-[#7A756C] truncate">
                      Calmon LLM / Llama 3 (8B) pré-instalado e otimizado
                    </div>
                  </div>
                </div>
                <span className="flex items-center gap-1 text-[11px] text-[#57534E] shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#57534E]" />
                  Pronto para execução local
                </span>
              </div>

              <div className="rounded-xl bg-[#FAF8F4] border border-[#E5E0D6] px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0">
                    <Shield className="w-4 h-4 text-[#57534E]" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                      Privacidade &amp; Conectividade
                    </div>
                    <div className="text-[11px] text-[#7A756C] truncate">
                      Modo 100% offline ativo • Zero telemetria externa
                    </div>
                  </div>
                </div>
                <span className="flex items-center gap-1 text-[11px] text-[#57534E] shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#57534E]" />
                  Ativado
                </span>
              </div>
            </div>

            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="w-full h-10 rounded-xl bg-[#1E1D1B] hover:bg-[#33312D] text-white text-[13px] font-medium transition-colors cursor-pointer"
              >
                Começar configuração
              </button>
              <button
                type="button"
                onClick={onFinishToStudio}
                className="w-full h-10 rounded-xl bg-white border border-[#E5E0D6] hover:border-[#CFC9BD] text-[#1E1D1B] text-[13px] font-medium transition-colors cursor-pointer"
              >
                Abrir workspace local existente
              </button>
            </div>

            <div className="mt-3 text-center text-[11.5px] text-[#6E6A63]">
              or{' '}
              <button
                type="button"
                onClick={() => setStep(1)}
                className="hover:underline text-[#1E1D1B] font-medium cursor-pointer"
              >
                Importar backup
              </button>
            </div>

            <div className="mt-4 flex items-center justify-center gap-1.5 text-[11px] text-[#8C877E]">
              <Lock className="w-3 h-3" />
              <span>Seus dados, modelos e chats nunca saem deste computador.</span>
            </div>
          </div>
        )}

        {/* STEP 1: Armazenamento Local */}
        {step === 1 && (
          <div className="my-auto w-full max-w-[740px] rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_8px_30px_rgba(30,29,27,0.05)] overflow-hidden shrink-0">
            {/* Stepper Header */}
            <div className="px-8 py-5 border-b border-[#EFECE5] flex items-center justify-center gap-8 text-[11.5px]">
              <div className="flex flex-col items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#D9A183]" />
                <span className="font-semibold text-[#1E1D1B]">
                  1. Armazenamento Local
                </span>
              </div>
              <div className="w-16 h-px bg-[#E5E0D6]" />
              <div className="flex flex-col items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#DDD7CC]" />
                <span className="text-[#8C877E]">2. Modelos de IA</span>
              </div>
              <div className="w-16 h-px bg-[#E5E0D6]" />
              <div className="flex flex-col items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#DDD7CC]" />
                <span className="text-[#8C877E]">3. Inicialização</span>
              </div>
            </div>

            <div className="px-8 py-7">
              <div className="text-center">
                <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
                  Configuração Inicial • Local-First
                </h1>
                <p className="mt-2 text-[12.5px] text-[#6E6A63] max-w-[520px] mx-auto leading-relaxed">
                  Calmon Studio funciona 100% offline. Todos os seus dados, chats, documentos e modelos permanecem estritamente no seu computador.
                </p>
              </div>

              {/* Diretório */}
              <div className="mt-7">
                <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                  Diretório do Espaço de Trabalho
                </div>
                <p className="text-[11.5px] text-[#7A756C] mt-0.5">
                  Escolha a pasta local onde todos os seus projetos, agentes e índices de busca serão salvos:
                </p>
                <div className="mt-2.5 flex items-center gap-2.5">
                  <input
                    type="text"
                    value={workspacePath}
                    onChange={(e) => setWorkspacePath(e.target.value)}
                    className="flex-1 h-9 px-3.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6]"
                  />
                  <button
                    type="button"
                    className="h-9 px-3.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] flex items-center gap-1.5 hover:border-[#CFC9BD] transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-[#57534E]" />
                    <span>Alterar pasta...</span>
                  </button>
                </div>
                <div className="mt-2 flex items-center gap-1.5 text-[11px] text-[#7A756C]">
                  <Shield className="w-3.5 h-3.5" />
                  <span>Privado, offline e criptografado localmente</span>
                </div>
              </div>

              {/* Bancos de Dados Locais */}
              <div className="mt-6">
                <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                  Bancos de Dados Locais
                </div>
                <p className="text-[11.5px] text-[#7A756C] mt-0.5">
                  Os bancos de dados locais com motores leves e offline inicializados.
                </p>

                <div className="mt-2.5 rounded-xl bg-[#FAF8F4] border border-[#E5E0D6] divide-y divide-[#EFECE5]">
                  <div className="px-4 py-3 flex items-center justify-between gap-4 text-[12px]">
                    <span className="font-medium text-[#1E1D1B]">
                      Banco de Dados Local (SQLite)
                    </span>
                    <div className="flex items-center gap-6">
                      <span className="flex items-center gap-1.5 text-[#57534E]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#D9A183]" />
                        Pronto
                      </span>
                      <span className="text-[#7A756C] font-mono text-[11px] hidden sm:inline">
                        {workspacePath}/db.sqlite
                      </span>
                    </div>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-4 text-[12px]">
                    <span className="font-medium text-[#1E1D1B]">
                      Base Vetorial (Vector DB - Chroma/Faiss)
                    </span>
                    <div className="flex items-center gap-6">
                      <span className="flex items-center gap-1.5 text-[#57534E]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#D9A183]" />
                        Pronto
                      </span>
                      <span className="text-[#7A756C] font-mono text-[11px] hidden sm:inline">
                        {workspacePath}/vectors
                      </span>
                    </div>
                  </div>
                </div>
                <p className="mt-2 text-[11px] text-[#7A756C]">
                  Os índices locais permitem que seus agentes pesquisem em seus documentos sem enviar dados para a nuvem.
                </p>
              </div>

              {/* Privacidade */}
              <div className="mt-6">
                <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-2">
                  Privacidade e Modo Offline
                </div>
                <div className="rounded-xl bg-[#FAF8F4] border border-[#EAE6DF] px-4 py-2.5 flex items-center justify-between flex-wrap gap-2 text-[11.5px] text-[#4A4640]">
                  <span className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#57534E]" />
                    Zero dados enviados para terceiros
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#57534E]" />
                    Sem necessidade de conexão com a internet
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-[#57534E]" />
                    Controle total dos seus arquivos
                  </span>
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="px-8 py-4 border-t border-[#EFECE5] flex items-center justify-between">
              <div className="text-[11.5px] text-[#7A756C]">
                Precisa de ajuda?{' '}
                <button
                  type="button"
                  onClick={onGoToSettings}
                  className="underline hover:text-[#1E1D1B] cursor-pointer"
                >
                  Ler documentação
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setStep(0)}
                  className="px-3.5 py-1.5 rounded-xl bg-white border border-[#E5E0D6] hover:border-[#CFC9BD] text-[12px] text-[#1E1D1B] cursor-pointer"
                >
                  Voltar
                </button>
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="px-4 py-1.5 rounded-xl bg-white border border-[#CFC9BD] hover:border-[#9E978B] text-[12px] font-medium text-[#1E1D1B] flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <span>Próximo</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: Modelos Locais & Hardware */}
        {step === 2 && (
          <div className="my-auto w-full max-w-[1040px] rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_8px_30px_rgba(30,29,27,0.05)] overflow-hidden shrink-0">
            {/* Top Card Header */}
            <div className="px-6 py-3.5 border-b border-[#EFECE5] flex items-center gap-2.5">
              <OrbAvatar size="xs" />
              <div>
                <div className="text-[12.5px] font-semibold text-[#1E1D1B] leading-tight">
                  Calmon Studio
                </div>
                <div className="text-[10.5px] text-[#8C877E] leading-tight">
                  Configuração Inicial • Local-First
                </div>
              </div>
            </div>

            <div className="px-7 py-6">
              {/* Stepper */}
              <div className="text-center">
                <div className="text-[11.5px] font-medium text-[#57534E]">
                  Passo 2 de 3 • Modelos Locais &amp; Hardware
                </div>
                <div className="mt-2 flex items-center justify-center gap-1.5">
                  <span className="w-5 h-1 rounded-full bg-[#CFC9BD]" />
                  <span className="w-2 h-2 rounded-full bg-[#D9A183]" />
                  <span className="w-5 h-1 rounded-full bg-[#E5E0D6]" />
                </div>

                <h1 className="mt-4 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
                  Configuração de Modelos Locais &amp; Hardware
                </h1>
                <p className="mt-1.5 text-[12.5px] text-[#6E6A63] max-w-[580px] mx-auto">
                  Detectamos seu hardware. Escolha e baixe os modelos que rodarão 100% localmente em sua máquina, com privacidade total e sem necessidade de internet.
                </p>
              </div>

              {/* 2-Column Hardware + Models */}
              <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Left Hardware Card */}
                <div className="lg:col-span-4 rounded-2xl bg-[#FAF8F4] border border-[#EAE6DF] p-5 flex flex-col justify-between">
                  <div>
                    <div className="text-[11px] text-[#8C877E]">
                      Hardware Detectado &amp; Recursos
                    </div>
                    <h2 className="text-[14px] font-semibold text-[#1E1D1B] mt-0.5">
                      Hardware &amp; Aceleração Local
                    </h2>

                    <div className="mt-4 rounded-xl bg-white border border-[#E5E0D6] p-3.5">
                      <div className="text-[11px] text-[#7A756C]">
                        Aceleração GPU
                      </div>
                      <div className="text-[12.5px] font-semibold text-[#1E1D1B] mt-0.5">
                        NVIDIA GeForce RTX 4070 (12GB VRAM)
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#4B7B5C]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#3A9B5C]" />
                        <span>Ativo • Recomendado</span>
                      </div>
                    </div>

                    <div className="mt-4 flex flex-col gap-3 text-[12px]">
                      <div>
                        <div className="text-[11px] text-[#8C877E]">Processador</div>
                        <div className="font-medium text-[#1E1D1B]">
                          Intel Core i7 • 16 núcleos
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#8C877E]">
                          Memória RAM disponível
                        </div>
                        <div className="font-medium text-[#1E1D1B]">
                          32 GB (Recomendado para modelos 7B-14B)
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#8C877E]">
                          Armazenamento disponível
                        </div>
                        <div className="font-medium text-[#1E1D1B]">
                          240 GB livres em SSD NVMe
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 rounded-xl bg-[#F3F0EA] border border-[#E5E0D6] px-3.5 py-2.5 text-[11px] text-[#57534E] leading-relaxed">
                    Seu sistema está pronto para rodar modelos locais de até 14B parâmetros com alto desempenho.
                  </div>
                </div>

                {/* Right Models Library */}
                <div className="lg:col-span-8 flex flex-col gap-3">
                  <div className="rounded-2xl bg-[#FAF8F4] border border-[#EAE6DF] p-5">
                    <div className="text-[11px] text-[#8C877E]">
                      Biblioteca de Modelos Locais
                    </div>
                    <h2 className="text-[14px] font-semibold text-[#1E1D1B] mt-0.5 mb-3.5">
                      Selecione os modelos locais para instalar
                    </h2>

                    <div className="flex flex-col gap-2.5">
                      {LOCAL_MODELS.map((model) => {
                        const checked = selectedModels.includes(model.id);
                        const downloaded = downloadedModels.includes(model.id);
                        return (
                          <div
                            key={model.id}
                            className="rounded-xl bg-white border border-[#E5E0D6] px-4 py-3 flex items-center justify-between gap-4"
                          >
                            <div className="flex items-start gap-3 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleModel(model.id)}
                                className="mt-1 accent-[#1E1D1B] cursor-pointer"
                              />
                              <div className="min-w-0">
                                <div className="text-[13px] font-semibold text-[#1E1D1B]">
                                  {model.name}
                                </div>
                                <div className="text-[11.5px] text-[#6E6A63] mt-0.5">
                                  {model.desc}
                                </div>
                                <div className="text-[11px] text-[#8C877E] mt-1">
                                  {model.meta}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {model.badge && (
                                <span className="hidden sm:inline-block px-2.5 py-1 rounded-lg bg-[#F5EAE1] text-[#8C5B3E] text-[11px] font-medium">
                                  {model.badge}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDownloadModel(model.id)}
                                className={`px-3 py-1.5 rounded-lg border text-[12px] font-medium transition-colors cursor-pointer ${
                                  downloaded
                                    ? 'bg-[#E7F4EC] border-[#C5E3D0] text-[#2F7A4D]'
                                    : 'bg-white border-[#E5E0D6] text-[#1E1D1B] hover:border-[#CFC9BD]'
                                }`}
                              >
                                {downloaded ? 'Baixado ✓' : 'Baixar'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Cloud Fallback */}
                  <div className="rounded-2xl bg-[#FAF8F4] border border-[#EAE6DF] px-5 py-3.5 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                        Fallback em nuvem opcional (Calmon Cloud)
                      </div>
                      <div className="text-[11px] text-[#7A756C] mt-0.5">
                        Permitir o uso de modelos em nuvem apenas se o hardware local estiver sobrecarregado ou offline.
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={cloudFallback}
                        onClick={() => setCloudFallback((v) => !v)}
                        className={`w-9 h-5 rounded-full p-0.5 transition-colors cursor-pointer ${
                          cloudFallback ? 'bg-[#1E1D1B]' : 'bg-[#D6D0C4]'
                        }`}
                      >
                        <span
                          className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                            cloudFallback ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>
                      <span className="text-[11.5px] text-[#6E6A63]">
                        {cloudFallback ? 'Ativado' : 'Desativado • 100% Local'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="px-7 py-4 border-t border-[#EFECE5] flex items-center justify-between gap-4 flex-wrap">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="px-4 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
              >
                Voltar
              </button>

              <div className="text-[11.5px] text-[#7A756C]">
                Os modelos baixados serão salvos em{' '}
                <span className="font-mono">~/.calmon/models</span> • Armazenamento estimado:{' '}
                {totalGb} GB
              </div>

              <button
                type="button"
                onClick={() => setStep(3)}
                className="px-4 py-2 rounded-xl bg-[#1E1D1B] hover:bg-[#33312D] text-white text-[12px] font-medium transition-colors cursor-pointer"
              >
                Avançar para Finalização
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: Ambiente Local Pronto */}
        {step === 3 && (
          <div className="my-auto flex flex-col items-center w-full max-w-[640px] shrink-0">
            <div className="w-full rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_8px_30px_rgba(30,29,27,0.05)] overflow-hidden">
              {/* Top Card Header */}
              <div className="px-6 py-4 border-b border-[#EFECE5] flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#1E1D1B]">
                  Setup de Configuração Inicial - Local-First
                </span>
                <span className="text-[11.5px] text-[#7A756C]">
                  Passo 3 de 3 • Finalização
                </span>
              </div>

              {/* 3-Step Indicator */}
              <div className="px-6 py-4 border-b border-[#EFECE5] flex items-center justify-between text-[11px]">
                <div className="flex flex-col items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#D6D0C4]" />
                  <span className="text-[#7A756C]">1. Banco de Dados Local (OK)</span>
                </div>
                <div className="flex-1 h-px bg-[#E5E0D6] mx-2" />
                <div className="flex flex-col items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#D6D0C4]" />
                  <span className="text-[#7A756C]">2. Modelos &amp; Embeddings (OK)</span>
                </div>
                <div className="flex-1 h-px bg-[#E5E0D6] mx-2" />
                <div className="flex flex-col items-center gap-1">
                  <span className="w-3 h-3 rounded-full border-2 border-[#D9A183] bg-[#D9A183]/40" />
                  <span className="font-semibold text-[#1E1D1B]">
                    3. Configuração Concluída (Ativo)
                  </span>
                </div>
              </div>

              <div className="px-8 py-7 flex flex-col items-center">
                {/* 3D Cube Badge */}
                <div className="w-20 h-20 rounded-full border border-[#E5E0D6] bg-[#FAF8F4] flex items-center justify-center shadow-inner mb-4">
                  <div className="w-14 h-14 rounded-full border border-[#EAE6DF] bg-white flex items-center justify-center">
                    <Box className="w-7 h-7 text-[#C4967E] stroke-[1.5]" />
                  </div>
                </div>

                <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
                  Ambiente Local Pronto
                </h1>
                <p className="mt-1.5 text-[12.5px] text-[#6E6A63] text-center">
                  Seu estúdio local-first está totalmente configurado e pronto para uso offline.
                </p>

                {/* Verificação Box */}
                <div className="w-full mt-6 rounded-2xl bg-[#FAF8F4] border border-[#E5E0D6] p-5">
                  <div className="text-[12.5px] font-semibold text-[#1E1D1B] mb-3.5">
                    Verificação do Sistema Local:
                  </div>

                  <div className="flex flex-col gap-3.5">
                    {[
                      {
                        title: 'Banco de Dados Local Ativo',
                        desc: 'SQLite & Vetorial local (100% privado, sem nuvem).',
                      },
                      {
                        title: 'Modelos Locais Carregados',
                        desc: 'Llama & Embeddings indexados localmente na máquina.',
                      },
                      {
                        title: 'Cofre de Dados Criptografado',
                        desc: 'Diretório ~/.calmon-studio configurado com sucesso.',
                      },
                      {
                        title: 'Assistente de Voz Mãos Livres',
                        desc: 'Reconhecimento e síntese offline prontos.',
                      },
                    ].map((item) => (
                      <div key={item.title} className="flex items-start gap-2.5">
                        <CheckCircle2 className="w-4 h-4 text-[#57534E] shrink-0 mt-0.5" />
                        <div>
                          <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                            {item.title}
                          </div>
                          <div className="text-[11.5px] text-[#7A756C] mt-0.5">
                            {item.desc}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                  <Shield className="w-3.5 h-3.5" />
                  <span>
                    Seus dados, conversas, documentos e agentes nunca saem do seu computador.
                  </span>
                </div>

                <div className="mt-5 flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onFinishToStudio}
                    className="px-4 py-2 rounded-xl bg-[#1E1D1B] hover:bg-[#33312D] text-white text-[12.5px] font-medium transition-colors cursor-pointer"
                  >
                    Entrar no Estúdio
                  </button>
                  <button
                    type="button"
                    onClick={onGoToSettings}
                    className="px-4 py-2 rounded-xl bg-white border border-[#E5E0D6] hover:border-[#CFC9BD] text-[12.5px] font-medium text-[#1E1D1B] transition-colors cursor-pointer"
                  >
                    Verificar configurações locais
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-4 text-[11.5px] text-[#8C877E]">
              Calmon Studio v1.0.0 • Rodando localmente em localhost • 100% Privado
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
