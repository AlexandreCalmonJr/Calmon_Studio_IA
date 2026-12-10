export type MaestroSpecialistDomain =
  | 'maestro'
  | 'dados_excel'
  | 'economia'
  | 'ciencia'
  | 'saude'
  | 'professor'
  | 'coding'
  | 'arquitetura'
  | 'seguranca'
  | 'design'
  | 'documentos'
  | 'pesquisa'
  | 'midia'
  | 'ti_sistema'
  | 'alexa_rotinas'
  | 'produtividade'
  | 'social_mensageria'
  | 'iot_casa'
  | 'negocios';

export interface MaestroRouteDecision {
  domain: MaestroSpecialistDomain;
  specialistLabelPt: string;
  explicitAgents: string[];
  webFallbackRecommended: boolean;
  requiresApproval: boolean;
  reversible: boolean;
  healthDisclaimer?: string;
  actionKind:
    | 'chat'
    | 'noticias_voz'
    | 'economia'
    | 'ciencia'
    | 'saude'
    | 'professor'
    | 'alexa_midia'
    | 'alexa_app'
    | 'alexa_volume'
    | 'alexa_calculo'
    | 'alexa_lista'
    | 'alexa_timer'
    | 'rotina_encadeada'
    | 'clima'
    | 'iot_casa'
    | 'gerar_midia'
    | 'criar_workspace'
    | 'automacao_rascunho'
    | 'excel_dashboard'
    | 'ti_sistema';
  dryRunPreviewPt?: string;
  timerMinutes?: number;
  routineId?: 'modo_aula' | 'modo_dev';
  disambiguation?: {
    questionPt: string;
    options: string[];
  };
}

export interface AgentPlaybookSpec {
  id: string;
  namePt: string;
  domain: MaestroSpecialistDomain;
  methodologyPt: string;
  tools: string[];
  validationCriteriaPt: string;
  autoWebFallback: boolean;
}

export const ENRICHED_AGENT_PLAYBOOKS: AgentPlaybookSpec[] = [
  {
    id: 'maestro_core',
    namePt: 'Maestro Orquestrador',
    domain: 'maestro',
    methodologyPt: 'Delega tarefas para os 18 especialistas, evita sobrecarga e sintetiza a resposta final.',
    tools: ['routeMaestroCommand', 'durableRun', 'disambiguation'],
    validationCriteriaPt: 'Resposta consolidada com atribuição do especialista e reversibilidade clara.',
    autoWebFallback: true,
  },
  {
    id: 'data_analyst',
    namePt: 'Especialista em Dados & Planilhas',
    domain: 'dados_excel',
    methodologyPt: 'Calcula somas, médias, tendências e gera schema GenUI sem estimativa manual.',
    tools: ['buildExcelGenUiDashboard', 'spreadsheetExport'],
    validationCriteriaPt: 'KPIs numéricos derivados diretamente das linhas reais.',
    autoWebFallback: true,
  },
  {
    id: 'economy_advisor',
    namePt: 'Especialista em Economia & Finanças',
    domain: 'economia',
    methodologyPt: 'Consulta BCB PTAX/Selic, IBGE IPCA e cita fonte + data/hora.',
    tools: ['fetchBcbSelicSnapshot', 'fetchIbgeIpcaSnapshot'],
    validationCriteriaPt: 'Indicadores sempre acompanhados de fonte oficial e carimbo temporal.',
    autoWebFallback: true,
  },
  {
    id: 'science_researcher',
    namePt: 'Especialista em Ciência & Pesquisa',
    domain: 'ciencia',
    methodologyPt: 'Consulta OpenAlex, arXiv e PubMed com citações verificáveis.',
    tools: ['fetchOpenAlexWorks', 'fetchArxivPapers'],
    validationCriteriaPt: 'Referências reais com autor/ano/título verificados.',
    autoWebFallback: true,
  },
  {
    id: 'wellness_guide',
    namePt: 'Especialista em Saúde & Bem-Estar',
    domain: 'saude',
    methodologyPt: 'Consulta Open Food Facts e hábitos com aviso informativo não-clínico.',
    tools: ['fetchOpenFoodFactsProduct', 'habitTracker'],
    validationCriteriaPt: 'Inclui obrigatoriamente aviso informativo não-clínico.',
    autoWebFallback: true,
  },
  {
    id: 'tutor_professor',
    namePt: 'Professor Interativo',
    domain: 'professor',
    methodologyPt: 'Ensina passo a passo (scaffolding) com gráficos, vídeos YouTube e quizzes adaptativos.',
    tools: ['buildProfessorLesson', 'youtubeOEmbed', 'quizEngine'],
    validationCriteriaPt: 'Explicação didática + recurso visual + verificação de aprendizado.',
    autoWebFallback: true,
  },
  {
    id: 'it_technician',
    namePt: 'Técnico de TI & Sistema',
    domain: 'ti_sistema',
    methodologyPt: 'Diagnostica drivers, Windows Update e winget; exige aprovação para alterações.',
    tools: ['sanitizeWingetPackageId', 'acquireSystemActionLock', 'buildLockWorkstationCommand'],
    validationCriteriaPt: 'Least-privilege e cartão de autorização antes de mudanças no SO.',
    autoWebFallback: true,
  },
  {
    id: 'software_architect',
    namePt: 'Arquiteto de Software',
    domain: 'arquitetura',
    methodologyPt: 'Projeta módulos desacoplados, contratos de API e fluxos resilientes.',
    tools: ['architectureAnalyzer', 'workspaceScanner'],
    validationCriteriaPt: 'Separação clara de responsabilidades e zero dependências circulares.',
    autoWebFallback: true,
  },
  {
    id: 'fullstack_coder',
    namePt: 'Engenheiro de Código Full-Stack',
    domain: 'coding',
    methodologyPt: 'Implementa código tipado, limpo e testável seguindo padrões do repositório.',
    tools: ['sandboxRunner', 'codeSearch', 'typecheck'],
    validationCriteriaPt: 'Compilação limpa e testes unitários passando.',
    autoWebFallback: true,
  },
  {
    id: 'appsec_auditor',
    namePt: 'Especialista em Segurança & Privacidade',
    domain: 'seguranca',
    methodologyPt: 'Audita PII, XSS, path traversal, HMAC e isolamento de segredos.',
    tools: ['scanAndRedactPii', 'stripPinFromOutgoingText'],
    validationCriteriaPt: 'Zero vazamento de credenciais, PIN ou segredos em logs/prompts.',
    autoWebFallback: true,
  },
  {
    id: 'uiux_designer',
    namePt: 'Designer de Produto & UI/UX',
    domain: 'design',
    methodologyPt: 'Desenha interfaces acessíveis, responsivas e 100% em português.',
    tools: ['designTokens', 'a11yAudit'],
    validationCriteriaPt: 'Contraste adequado, navegação por teclado e zero termos crus em inglês.',
    autoWebFallback: true,
  },
  {
    id: 'docs_specialist',
    namePt: 'Especialista em Documentos & Slides',
    domain: 'documentos',
    methodologyPt: 'Gera PDFs, apresentações .pptx, resumos executivos e planos estruturados.',
    tools: ['notebookStudio', 'pptxGenerator', 'pdfExporter'],
    validationCriteriaPt: 'Estrutura clara com citações e exportação validada.',
    autoWebFallback: true,
  },
  {
    id: 'media_producer',
    namePt: 'Produtor de Mídia, Voz & Vídeo',
    domain: 'midia',
    methodologyPt: 'Orquestra música (Spotify/YouTube), áudio natural e geração de mídia.',
    tools: ['ttsEngine', 'youtubeOEmbed', 'mediaPlayer'],
    validationCriteriaPt: 'Fala natural sem Markdown e links de mídia válidos.',
    autoWebFallback: true,
  },
  {
    id: 'web_researcher',
    namePt: 'Pesquisador Web & Notícias',
    domain: 'pesquisa',
    methodologyPt: 'Busca notícias e fontes atuais na web quando o conhecimento local não basta.',
    tools: ['parseRssHeadlines', 'webSearchFallback'],
    validationCriteriaPt: 'Sempre informa fonte e horário da consulta.',
    autoWebFallback: true,
  },
  {
    id: 'automation_engineer',
    namePt: 'Engenheiro de Automações & Rotinas',
    domain: 'alexa_rotinas',
    methodologyPt: 'Cria regras Quando → Se → Então com prévia dry-run antes de ativar.',
    tools: ['automationBuilder', 'cronScheduler'],
    validationCriteriaPt: 'Prévia exibida em português e ativação bloqueada até aprovação.',
    autoWebFallback: false,
  },
  {
    id: 'productivity_coach',
    namePt: 'Gestor de Agenda & Produtividade',
    domain: 'produtividade',
    methodologyPt: 'Organiza calendário, tarefas, lembretes, Pomodoro e briefing diário.',
    tools: ['calendarConnector', 'pomodoroTimer'],
    validationCriteriaPt: 'Horários sem conflito e lembretes persistidos.',
    autoWebFallback: false,
  },
  {
    id: 'social_comms',
    namePt: 'Especialista em Mensageria & Social',
    domain: 'social_mensageria',
    methodologyPt: 'Resume WhatsApp, Telegram, Instagram/Facebook Profissional com aprovação de envio.',
    tools: ['verifyMetaWebhookSignature', 'describeMetaAccountSupport'],
    validationCriteriaPt: 'Nunca envia mensagens externas sem autorização explícita.',
    autoWebFallback: false,
  },
  {
    id: 'smart_home_iot',
    namePt: 'Especialista em Casa Inteligente (IoT)',
    domain: 'iot_casa',
    methodologyPt: 'Integra Home Assistant para cenas, iluminação, sensores e rotinas locais.',
    tools: ['homeAssistantBridge'],
    validationCriteriaPt: 'Confirma estado do dispositivo após comando.',
    autoWebFallback: false,
  },
];

export const HEALTH_INFO_DISCLAIMER_PT =
  'Conteúdo informativo de bem-estar; consulte um profissional de saúde qualificado para decisões clínicas.';

export function shouldAgentTriggerWebFallback(params: {
  hasLocalEvidence: boolean;
  requiresFreshData: boolean;
}): boolean {
  return !params.hasLocalEvidence || params.requiresFreshData;
}

export function routeMaestroCommand(prompt: string): MaestroRouteDecision {
  const raw = (prompt || '').trim();
  const norm = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const explicitAgents: string[] = [];
  if (/\barquitetura\b/.test(norm)) explicitAgents.push('arquitetura');
  if (/\b(coding|codigo|codigos|programa|programacao|programar)\b/.test(norm)) {
    explicitAgents.push('coding');
  }
  if (/\bseguranca\b/.test(norm)) explicitAgents.push('seguranca');
  // Antes usávamos `includes('ui')`, que casava com "pesquise"/"arquitetura".
  // Agora só conta como pedido de design quando a palavra aparece isolada.
  if (/\b(design|designer|ui|ux|interface|usabilidade)\b/.test(norm)) {
    explicitAgents.push('design');
  }
  if (/\b(documento|documentos|slide|slides|pdf)\b/.test(norm)) {
    explicitAgents.push('documentos');
  }

  if (/\brelatorio\b/.test(norm) && !/\b(1o|2o|3o|4o|trimestre|mes|hoje|anual|202\d)\b/.test(norm)) {
    return {
      domain: 'dados_excel',
      specialistLabelPt: 'Maestro Calmon',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'chat',
      disambiguation: {
        questionPt: 'De qual período você prefere gerar o relatório?',
        options: [
          'Gerar relatório do 3º trimestre',
          'Gerar relatório do 4º trimestre',
          'Gerar relatório do mês atual',
        ],
      },
    };
  }

  if (/\b(dashboard|planilha|excel|xlsx|csv)\b/.test(norm)) {
    return {
      domain: 'dados_excel',
      specialistLabelPt: 'Dados & Planilhas',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'excel_dashboard',
    };
  }

  if (/\b(cria|criar|agendar|automacao|rotina)\b/.test(norm) && /\b(todo dia|quando|se |às )\b/.test(norm)) {
    return {
      domain: 'alexa_rotinas',
      specialistLabelPt: 'Automações',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: true,
      reversible: false,
      actionKind: 'automacao_rascunho',
      dryRunPreviewPt: `Prévia da automação: "${raw}". Nenhuma ação será executada sem sua autorização.`,
    };
  }

  if (/\b(me ensine|ensinar|professor|materia|matematica|portugues|quiz|aula sobre)\b/.test(norm)) {
    return {
      domain: 'professor',
      specialistLabelPt: 'Modo Professor',
      explicitAgents,
      webFallbackRecommended: true,
      requiresApproval: false,
      reversible: true,
      actionKind: 'professor',
    };
  }

  if (/\b(noticias|noticia|manchetes|jornal)\b/.test(norm)) {
    return {
      domain: 'pesquisa',
      specialistLabelPt: 'Notícias & Pesquisa',
      explicitAgents,
      webFallbackRecommended: true,
      requiresApproval: false,
      reversible: true,
      actionKind: 'noticias_voz',
    };
  }

  if (/\b(dolar|selic|ipca|inflacao|economia|ibge|ptax|cotacao)\b/.test(norm)) {
    return {
      domain: 'economia',
      specialistLabelPt: 'Economia',
      explicitAgents,
      webFallbackRecommended: true,
      requiresApproval: false,
      reversible: true,
      actionKind: 'economia',
    };
  }

  if (/\b(artigos?|cientific\w*|ciencias?|arxiv|pubmed|openalex|estudo sobre)\b/.test(norm)) {
    return {
      domain: 'ciencia',
      specialistLabelPt: 'Ciência',
      explicitAgents,
      webFallbackRecommended: true,
      requiresApproval: false,
      reversible: true,
      actionKind: 'ciencia',
    };
  }

  if (/\b(saude|nutricao|alimentacao|alimento|sono|dormir|dorme|descanso|hidratacao|desidratacao|dieta|emagrec\w*|sintomas|exercicio|bem-estar|calorias|ingredientes)\b/.test(norm)) {
    return {
      domain: 'saude',
      specialistLabelPt: 'Saúde & Bem-Estar',
      explicitAgents,
      webFallbackRecommended: true,
      requiresApproval: false,
      reversible: true,
      healthDisclaimer: HEALTH_INFO_DISCLAIMER_PT,
      actionKind: 'saude',
    };
  }

  if (/\b(volume|abaixar|aumentar|silenciar)\b/.test(norm)) {
    return {
      domain: 'alexa_rotinas',
      specialistLabelPt: 'Controle de Áudio',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'alexa_volume',
    };
  }

  if (/\b(spotify|youtube|musica|tocar|toca|passar de musica|pausa)\b/.test(norm)) {
    return {
      domain: 'midia',
      specialistLabelPt: 'Mídia & Música',
      explicitAgents,
      webFallbackRecommended: true,
      requiresApproval: false,
      reversible: true,
      actionKind: 'alexa_midia',
    };
  }

  if (/\b(instalar|driver|windows update|bloquear|desbloquear|winget)\b/.test(norm)) {
    return {
      domain: 'ti_sistema',
      specialistLabelPt: 'Técnico de TI',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: true,
      reversible: false,
      actionKind: 'ti_sistema',
      dryRunPreviewPt: `Ação administrativa solicitada: "${raw}". Aguardando autorização explícita.`,
    };
  }

  if (/\b(lembrete|lembre|lembra|lista de compras|adicionar na lista|anotar|me lembra)\b/.test(norm)) {
    return {
      domain: 'produtividade',
      specialistLabelPt: 'Agenda & Listas',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'alexa_lista',
    };
  }

  if (/\b(quanto e|calcule|converter|converta)\b/.test(norm) || /\d+\s*(km|kg|c)\s*(em|para)\s*(milhas|lb|f)\b/.test(norm)) {
    return {
      domain: 'alexa_rotinas',
      specialistLabelPt: 'Cálculos & Conversões',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'alexa_calculo',
    };
  }

  if (/\b(clima|tempo|temperatura|previsao do tempo|vai chover)\b/.test(norm)) {
    return {
      domain: 'pesquisa',
      specialistLabelPt: 'Clima & Tempo',
      explicitAgents,
      webFallbackRecommended: true,
      requiresApproval: false,
      reversible: true,
      actionKind: 'clima',
    };
  }

  if (/\b(home assistant|acende|acender|apaga|apagar|luz|lampada|tomada|ar condicionado)\b/.test(norm)) {
    return {
      domain: 'iot_casa',
      specialistLabelPt: 'Casa Inteligente (IoT)',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'iot_casa',
    };
  }

  if (/\b(modo aula|modo dev)\b/.test(norm)) {
    const routineId = norm.includes('modo aula') ? 'modo_aula' : 'modo_dev';
    return {
      domain: routineId === 'modo_aula' ? 'professor' : 'coding',
      specialistLabelPt: routineId === 'modo_aula' ? 'Rotina Modo Aula' : 'Rotina Modo Dev',
      explicitAgents: routineId === 'modo_aula' ? ['professor'] : ['arquitetura', 'coding'],
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'rotina_encadeada',
      routineId,
    };
  }

  if (/\b(timer|alarme|pomodoro|cronometro)\b/.test(norm)) {
    const minMatch = /(\d{1,3})\s*(?:min|minuto|minutos|m\b)/.exec(norm);
    const timerMinutes = minMatch ? Math.max(1, Math.min(180, Number(minMatch[1]))) : 25;
    return {
      domain: 'produtividade',
      specialistLabelPt: 'Timer & Foco',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'alexa_timer',
      timerMinutes,
    };
  }

  if (/\b(gera|gerar|gere|cria|criar|crie|desenhe|desenhar|pinte)\b/.test(norm)
    && /\b(imagem|imagens|foto|fotos|ilustracao|video|arte|desenho)\b/.test(norm)) {
    return {
      domain: 'midia',
      specialistLabelPt: 'Estúdio de Mídia',
      explicitAgents: ['midia'],
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'gerar_midia',
    };
  }

  if (/\b(cria|criar)\b/.test(norm) && /\b(workspace|projeto|pasta)\b/.test(norm)) {
    return {
      domain: 'arquitetura',
      specialistLabelPt: 'Arquitetura & Workspaces',
      explicitAgents: explicitAgents.length > 0 ? explicitAgents : ['arquitetura', 'coding'],
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'criar_workspace',
    };
  }

  if (/\b(abrir|abre)\b/.test(norm)) {
    return {
      domain: 'alexa_rotinas',
      specialistLabelPt: 'Controle do Sistema',
      explicitAgents,
      webFallbackRecommended: false,
      requiresApproval: false,
      reversible: true,
      actionKind: 'alexa_app',
    };
  }

  return {
    domain: explicitAgents.includes('coding') ? 'coding' : 'maestro',
    specialistLabelPt: 'Maestro Calmon',
    explicitAgents,
    webFallbackRecommended: false,
    requiresApproval: false,
    reversible: true,
    actionKind: 'chat',
  };
}

export interface ExcelGenUiDashboard {
  title: string;
  rowCount: number;
  kpis: Array<{ label: string; value: string }>;
  chartSeries: Array<{ label: string; value: number }>;
  rows: Array<{ label: string; value: number }>;
}

export function buildExcelGenUiDashboard(
  title: string,
  rows: Array<Record<string, string | number>>,
  labelKey: string,
  valueKey: string
): ExcelGenUiDashboard {
  let sum = 0;
  let max = -Infinity;
  const series: Array<{ label: string; value: number }> = [];

  for (const row of rows) {
    const label = String(row[labelKey] ?? 'Item');
    const num = Number(row[valueKey] ?? 0);
    const safeVal = Number.isFinite(num) ? num : 0;
    sum += safeVal;
    if (safeVal > max) max = safeVal;
    series.push({ label, value: safeVal });
  }

  const avg = rows.length > 0 ? sum / rows.length : 0;
  return {
    title,
    rowCount: rows.length,
    kpis: [
      { label: 'Total', value: sum.toFixed(2) },
      { label: 'Média', value: avg.toFixed(2) },
      { label: 'Máximo', value: (rows.length > 0 ? max : 0).toFixed(2) },
      { label: 'Registros', value: String(rows.length) },
    ],
    chartSeries: series.slice(0, 24),
    rows: series.slice(0, 100),
  };
}

export interface ProfessorLessonPayload {
  topic: string;
  subjectPt: string;
  scaffoldingSteps: string[];
  chartTitle: string;
  chartSeries: Array<{ label: string; value: number }>;
  diagramSvg: string;
  youtubeSearchUrl: string;
  youtubeOEmbedEndpoint: string;
  youtubeTitle: string;
  quiz: {
    questionPt: string;
    options: string[];
    correctIndex: number;
    explanationPt: string;
    reinforcementHintPt: string;
  };
}

export function buildProfessorLesson(prompt: string): ProfessorLessonPayload {
  const clean = (prompt || 'Tema Geral').trim();
  const norm = clean
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const isMath = /\b(matematica|equacao|funcao|porcentagem|juros|geometria)\b/.test(norm);
  const isPortuguese = /\b(portugues|gramatica|crase|redacao|ortografia|verbo)\b/.test(norm);

  const subjectPt = isMath
    ? 'Matemática'
    : isPortuguese
      ? 'Língua Portuguesa'
      : 'Estudo Guiado';

  const topic = clean
    .replace(/^(calmon,?\s*)?(me\s+ensine(\s+sobre)?|ensinar|aula\s+sobre|professor)\s*/i, '')
    .trim() || subjectPt;

  const chartSeries = isMath
    ? [
        { label: 'x = 1', value: 2 },
        { label: 'x = 2', value: 4 },
        { label: 'x = 3', value: 6 },
        { label: 'x = 4', value: 8 },
      ]
    : [
        { label: 'Conceito', value: 30 },
        { label: 'Exemplos', value: 65 },
        { label: 'Prática', value: 90 },
        { label: 'Domínio', value: 100 },
      ];

  const quiz = isMath
    ? {
        questionPt: 'Em uma função linear f(x) = 2x, qual é o valor de f(4)?',
        options: ['6', '8', '10'],
        correctIndex: 1,
        explanationPt: 'Substituindo x por 4, temos f(4) = 2 × 4 = 8.',
        reinforcementHintPt: 'Dica de reforço: sempre multiplique o coeficiente (2) pelo valor de x (4).',
      }
    : isPortuguese
      ? {
          questionPt: 'Quando usamos a crase ("à") antes de uma palavra?',
          options: [
            'Antes de qualquer verbo no infinitivo',
            'Na fusão da preposição "a" com o artigo definido feminino "a"',
            'Antes de substantivos masculinos no plural',
          ],
          correctIndex: 1,
          explanationPt: 'A crase ocorre na contração da preposição "a" com o artigo feminino "a(s)".',
          reinforcementHintPt: 'Dica de reforço: troque a palavra feminina por uma masculina; se virar "ao", há crase.',
        }
      : {
          questionPt: `Qual é a melhor forma de consolidar o aprendizado sobre "${topic}"?`,
          options: [
            'Apenas decorar a definição sem exemplos',
            'Entender o conceito passo a passo e praticar com exercícios',
            'Pular a base e ir direto para a prova',
          ],
          correctIndex: 1,
          explanationPt: 'O método passo a passo com prática ativa fixa o raciocínio com segurança.',
          reinforcementHintPt: 'Dica de reforço: comece pelo conceito base e teste com 1 exemplo prático.',
        };

  return {
    topic,
    subjectPt,
    scaffoldingSteps: [
      `1. Ideia central: vamos começar entendendo o porquê de "${topic}" antes das fórmulas ou regras.`,
      '2. Exemplo guiado: observe no gráfico ao lado como os valores evoluem passo a passo.',
      '3. Fixação ativa: responda ao quiz rápido abaixo para verificar se o conceito ficou claro.',
    ],
    chartTitle: `Visualização Didática — ${subjectPt}`,
    chartSeries,
    diagramSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 90" width="100%" height="84"><rect width="320" height="90" rx="10" fill="#0f172a"/><rect x="14" y="22" width="84" height="44" rx="8" fill="#1e293b" stroke="#38bdf8"/><text x="56" y="48" text-anchor="middle" fill="#e2e8f0" font-size="11" font-family="sans-serif">1. Conceito</text><path d="M98 44 H118" stroke="#34d399" stroke-width="2"/><rect x="118" y="22" width="84" height="44" rx="8" fill="#1e293b" stroke="#34d399"/><text x="160" y="48" text-anchor="middle" fill="#e2e8f0" font-size="11" font-family="sans-serif">2. Exemplo</text><path d="M202 44 H222" stroke="#34d399" stroke-width="2"/><rect x="222" y="22" width="84" height="44" rx="8" fill="#1e293b" stroke="#a78bfa"/><text x="264" y="48" text-anchor="middle" fill="#e2e8f0" font-size="11" font-family="sans-serif">3. Prática</text></svg>`,
    youtubeSearchUrl: `https://www.youtube.com/results?search_query=${encodeURIComponent(`aula ${topic} resumo didático`)}`,
    youtubeOEmbedEndpoint: `https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=dQw4w9WgXcQ')}&format=json`,
    youtubeTitle: `Videoaula recomendada: ${topic}`,
    quiz,
  };
}

export interface ParsedAutomationRule {
  triggerType: 'voz' | 'cron' | 'webhook' | 'sistema';
  triggerSpecPt: string;
  conditionPt: string;
  actionPt: string;
  dryRunPreviewPt: string;
}

export function parseAutomationRule(prompt: string): ParsedAutomationRule {
  const raw = (prompt || '').trim();
  const norm = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const triggerType: ParsedAutomationRule['triggerType'] = norm.includes('webhook')
    ? 'webhook'
    : /\b(todo dia|às |as \d|cron|horario|toda )\b/.test(norm)
      ? 'cron'
      : /\b(sistema|bateria|wifi|rede|abrir)\b/.test(norm)
        ? 'sistema'
        : 'voz';

  return {
    triggerType,
    triggerSpecPt:
      triggerType === 'cron'
        ? 'Agendamento por horário (Cron)'
        : triggerType === 'webhook'
          ? 'Webhook HTTP assinado'
          : triggerType === 'sistema'
            ? 'Evento de Sistema'
            : 'Comando de Voz',
    conditionPt: norm.includes('se ') ? 'Condição personalizada detectada' : 'Sempre que disparar',
    actionPt: raw,
    dryRunPreviewPt: `Quando [${triggerType.toUpperCase()}] → Executar: "${raw}". Aguardando autorização.`,
  };
}

export function extractScheduledHourMinute(ruleText: string): { hour: number; minute: number } | null {
  const m = /\b(\d{1,2})(?:[:h](\d{2})?|h)\b/i.exec(ruleText || '');
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function shouldCronRuleFireNow(
  ruleText: string,
  lastRunAtIso: string | null | undefined,
  now = new Date()
): boolean {
  const hm = extractScheduledHourMinute(ruleText);
  if (!hm) return false;
  if (now.getHours() !== hm.hour || now.getMinutes() !== hm.minute) return false;
  if (lastRunAtIso) {
    const last = new Date(lastRunAtIso);
    if (
      last.getFullYear() === now.getFullYear() &&
      last.getMonth() === now.getMonth() &&
      last.getDate() === now.getDate() &&
      last.getHours() === now.getHours() &&
      last.getMinutes() === now.getMinutes()
    ) {
      return false;
    }
  }
  return true;
}

export function selectCascadeTier(prompt: string): 'local_fast' | 'hybrid_specialist' | 'cloud_reasoning' {
  const decision = routeMaestroCommand(prompt);
  if (
    decision.actionKind === 'alexa_calculo' ||
    decision.actionKind === 'alexa_volume' ||
    decision.actionKind === 'alexa_app' ||
    decision.actionKind === 'alexa_lista'
  ) {
    return 'local_fast';
  }
  if (
    decision.domain === 'economia' ||
    decision.domain === 'ciencia' ||
    decision.domain === 'saude' ||
    decision.domain === 'dados_excel' ||
    decision.domain === 'professor'
  ) {
    return 'hybrid_specialist';
  }
  return 'cloud_reasoning';
}

export function adaptMaestroPlanOnFailure(
  primarySource: string,
  errorReason: string
): { fallbackStrategy: 'semantic_cache' | 'web_search'; notePt: string } {
  if (/timeout|network|fetch|offline/i.test(errorReason)) {
    return {
      fallbackStrategy: 'semantic_cache',
      notePt: `Fonte "${primarySource}" indisponível no momento; alternando para o cache semântico local.`,
    };
  }
  return {
    fallbackStrategy: 'web_search',
    notePt: `Fonte "${primarySource}" falhou; acionando busca web complementar.`,
  };
}

export function reflectBeforeDelivery(
  domain: MaestroSpecialistDomain,
  answerText: string
): { valid: boolean; refinedText: string } {
  const clean = (answerText || '').trim();
  if (!clean) {
    return {
      valid: false,
      refinedText: 'Não foi possível gerar uma resposta completa com segurança.',
    };
  }
  if (domain === 'saude' && !clean.includes('profissional de saúde')) {
    return {
      valid: true,
      refinedText: `${clean}\n\n${HEALTH_INFO_DISCLAIMER_PT}`,
    };
  }
  return { valid: true, refinedText: clean };
}

export function evaluateQuickMathOrConversion(prompt: string): string | null {
  const raw = (prompt || '').trim();
  const norm = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const pctMatch = /(\d+(?:[.,]\d+)?)\s*(?:%|por\s+cento)\s*(?:de|of)\s*(-?\d+(?:[.,]\d+)?)/i.exec(norm);
  if (pctMatch) {
    const pct = Number(pctMatch[1].replace(',', '.'));
    const base = Number(pctMatch[2].replace(',', '.'));
    const res = (pct / 100) * base;
    if (Number.isFinite(res)) {
      return `${pct}% de ${base} é ${Number.isInteger(res) ? res : Number(res.toFixed(2))}.`;
    }
  }
  const sqrtMatch = /raiz\s+quadrada\s+de\s+(\d+(?:[.,]\d+)?)/i.exec(norm);
  if (sqrtMatch) {
    const val = Number(sqrtMatch[1].replace(',', '.'));
    if (val >= 0) {
      const res = Math.sqrt(val);
      return `A raiz quadrada de ${val} é ${Number.isInteger(res) ? res : Number(res.toFixed(2))}.`;
    }
  }
  const kmMatch = /(\d+(?:[.,]\d+)?)\s*km\s*(?:em|para)\s*milhas?/i.exec(norm);
  if (kmMatch) {
    const km = Number(kmMatch[1].replace(',', '.'));
    return `${km} km equivalem a ${(km * 0.621371).toFixed(2)} milhas.`;
  }
  const cMatch = /(-?\d+(?:[.,]\d+)?)\s*(?:c|graus?)\s*(?:em|para)\s*f/i.exec(norm);
  if (cMatch) {
    const c = Number(cMatch[1].replace(',', '.'));
    return `${c} °C equivalem a ${((c * 9) / 5 + 32).toFixed(1)} °F.`;
  }
  const exprMatch = /(\d+(?:[.,]\d+)?)\s*([+\-*/x×])\s*(\d+(?:[.,]\d+)?)/.exec(norm);
  if (exprMatch) {
    const a = Number(exprMatch[1].replace(',', '.'));
    const op = exprMatch[2];
    const b = Number(exprMatch[3].replace(',', '.'));
    const res =
      op === '+'
        ? a + b
        : op === '-'
          ? a - b
          : op === '/'
            ? b !== 0
              ? a / b
              : NaN
            : a * b;
    if (Number.isFinite(res)) {
      return `Resultado: ${Number.isInteger(res) ? res : res.toFixed(2)}.`;
    }
  }
  return null;
}
