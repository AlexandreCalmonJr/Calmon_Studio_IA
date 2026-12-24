/**
 * Detecção determinística das 90 intenções do assistente pessoal.
 *
 * O catálogo JSON é uma especificação: este módulo transforma cada intenção em
 * gatilhos explícitos, com prioridade e confiança. É usado no HUD (frontend) e
 * pelo executor do backend, para que ambos concordem sobre o que foi pedido.
 *
 * Regras de ouro:
 * - só devolve intenção com confiança >= 0.7 (o pipeline nunca sequestra um
 *   pedido ambíguo);
 * - regras mais específicas vêm antes das genéricas;
 * - texto é normalizado (sem acentos, minúsculo) antes de qualquer regex.
 */

import additionalIntentFile from './additionalAssistantIntents.json';
import assistantIntentFile from './assistantIntents.json';
import specializedIntentFile from './specializedAssistantIntents.json';

export interface DetectedIntent {
  name: string;
  confidence: number;
  matchedBy: string;
}

interface IntentExampleIndex {
  name: string;
  normalizedExamples: string[];
  tokenSets: Set<string>[];
  keywords: Set<string>;
}

const STOPWORDS = new Set([
  'para', 'pelo', 'pela', 'com', 'sem', 'que', 'uma', 'este', 'esta', 'isso',
  'aqui', 'agora', 'hoje', 'meu', 'minha', 'meus', 'minhas', 'voce', 'pode',
  'como', 'qual', 'quais', 'quando', 'onde', 'mais', 'muito', 'sobre', 'dos',
  'das', 'por', 'nos', 'nas', 'aos', 'das', 'tem', 'ser', 'sao', 'esta',
]);

function buildExampleIndex(): IntentExampleIndex[] {
  const categories = [
    ...additionalIntentFile.additional_assistant_intents,
    ...assistantIntentFile.assistant_intents,
    ...specializedIntentFile.specialized_assistant_intents,
  ];
  const index: IntentExampleIndex[] = [];
  for (const category of categories) {
    for (const intent of category.intents) {
      const examples = (intent.examples || []).map(normalizeIntentText).filter(Boolean);
      const keywords = new Set(
        normalizeIntentText(`${intent.name.replace(/_/g, ' ')} ${intent.description}`)
          .split(' ')
          .filter((token) => token.length > 3 && !STOPWORDS.has(token))
      );
      index.push({
        name: intent.name,
        normalizedExamples: examples,
        tokenSets: examples.map((example) => tokenSet(example)),
        keywords,
      });
    }
  }
  return index;
}

const EXAMPLE_INDEX = buildExampleIndex();

function tokenSet(text: string): Set<string> {
  return new Set(
    normalizeIntentText(text)
      .split(' ')
      .filter((token) => Boolean(token) && !STOPWORDS.has(token))
  );
}

/** Coeficiente de Dice entre dois conjuntos de tokens. */
function dice(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const token of a) if (b.has(token)) overlap += 1;
  return (2 * overlap) / (a.size + b.size);
}

export function normalizeIntentText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9+%.,:\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface IntentRule {
  name: string;
  /** Regex aplicada ao texto normalizado. A primeira que casar define o match. */
  patterns: RegExp[];
  /** Quando presente, o texto também precisa casar com um destes padrões. */
  requires?: RegExp;
  /** Quando casar, a intenção é descartada. */
  excludes?: RegExp;
  /** Confiança base quando a regra casa. */
  confidence?: number;
}

/**
 * Ordem importa: intenções específicas primeiro. A primeira regra que casar
 * vence (early return), então padrões genéricos ficam no fim.
 */
const RULES: IntentRule[] = [
  // ── Saúde / bem-estar (específicos antes de log_health_metric) ────────────
  {
    name: 'log_symptom_or_vital',
    patterns: [
      /\b(registrar?|anotar?|marcar?|medir?|medi)\b.*\b(sintoma|dor|febre|pressao|glicemia|batimentos|frequencia cardiaca|exame)\b/,
      /\b(estou com|sinto)\b.*\b(dor|febre|tontura|nausea|falta de ar)\b/,
      /\b(minha|meu)\b.*\b(pressao|glicemia|frequencia cardiaca)\b.*\b(esta|foi|deu|mediu)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'query_health_history',
    patterns: [
      /\b(historico|registros?|consultas?|vacinas?|exames?)\b.*\b(saude|sintomas?|pressao|medicamentos?|vitais)\b/,
      /\b(quais|mostre|liste|ver)\b.*\b(meus|minhas)\b.*\b(registros|exames|vacinas|consultas|sintomas)\b/,
      /\b(como (esta|foi|estao|foram)|resumo|evolucao)\b.*\b(sono|humor|energia|sintomas?|pressao|glicose|peso|exercicio|medicacao|vitais)\b/,
      /\b(meus|minhas)\s+(registros?|dados|historicos?)\b.*\b(saude|sono|humor|sintomas?)\b/,
    ],
    confidence: 0.82,
  },
  {
    name: 'manage_health_appointment',
    patterns: [
      /\b(agendar|marcar|remarcar|desmarcar|cancelar|consultar)\b.*\b(consulta|exame|retorno|especialidade|medico|medica|dentista|clinica)\b/,
      /\b(consulta|exame|retorno)\b.*\b(com|no|na)\b.*\b(medico|medica|dentista|clinica|hospital)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'general_health_info',
    patterns: [
      /\b(o que e|informacoes|prevencao|cuidados|sintomas de|tratamento|como evitar|como prevenir)\b.*\b(saude|doenca|exame|vacina|diabetes|hipertensao|colesterol|gripe|fadiga|dor)\b/,
      /\b(como prevenir|prevencao de|cuidados com)\b/,
    ],
    confidence: 0.76,
  },
  {
    name: 'manage_medication',
    patterns: [
      /\b(comprimido|medicamento|remedio|medicacao|dose|tomei|tomar)\b/,
      /\b(a que horas|qual o horario|proxima dose|horarios? de (dose|medicacao))\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'track_habit',
    patterns: [
      /\b(habito|habitos|sequencia|streak|rotina diaria)\b/,
      /\b(marcar?|concluir?|fiz|fazer?)\b.*\b(leitura|exercicio|meditacao|agua|estudo)\b.*\b(hoje|feito|concluido|como)\b/,
    ],
    confidence: 0.82,
  },
  {
    name: 'log_health_metric',
    patterns: [
      /\b(bebi|tomar? agua|litros? de agua|ml de agua)\b/,
      /\b(dormi|sono de|horas de sono|acordei)\b/,
      /\b(meu )?(peso|massa muscular|gordura corporal)\b/,
      /\b(treino|exercicio fisico|academia|caminhada|corrida)\b.*\b(fiz|completei|registrar?|anotar?)\b/,
      /\b(registrar?|anotar?|marcar?)\b.*\b(agua|sono|peso|treino|refeicao)\b/,
      /\b(refeicao|almoco|jantar|cafe da manha)\b.*\b(registrar?|anotar?|comi)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'log_mood_and_energy',
    patterns: [
      /\b(registrar?|anotar?|marcar?)\b.*\b(humor|energia|estresse|cansaco|motivacao|ansiedade)\b/,
      /\b(estou|me sinto|hoje eu estou)\b.*\b(feliz|triste|cansado|cansada|ansioso|ansiosa|estressado|estressada|motivado|desanimado|com energia|sem energia)\b/,
      /\b(nivel de|minha|meu)\b.*\b(humor|energia|estresse)\b.*\b(esta|foi|e)\b/,
    ],
    confidence: 0.82,
  },
  {
    name: 'start_wellbeing_exercise',
    patterns: [
      /\b(respiracao|alongamento|relaxamento|pausa ativa|meditacao|exercicio de respiracao|higiene do sono|mindfulness)\b/,
      /\b(me guie|guiar|iniciar|comecar)\b.*\b(respiracao|alongamento|meditacao|relaxamento)\b/,
    ],
    confidence: 0.8,
  },
  {
    name: 'suggest_wind_down_routine',
    patterns: [
      /\b(rotina|sugestao|sugere|sugira)\b.*\b(descanso|dormir|sono|desconexao|desacelerar|relaxar|recuperacao)\b/,
      /\b(como|quero)\b.*\b(dormir melhor|desacelerar|desconectar|relaxar antes de dormir)\b/,
    ],
    confidence: 0.78,
  },

  // ── Finanças ───────────────────────────────────────────────────────────────
  {
    name: 'log_expense',
    patterns: [
      /\b(gastei|paguei|comprei|gasto de|despesa de|registrar? (uma )?despesa|anotar? (um )?gasto)\b/,
      /\b(despesa|gasto)\b.*\b(no|na|com|de)\b.*\b(supermercado|farmacia|restaurante|uber|combustivel|mercado|loja)\b/,
    ],
    excludes: /\b(recebi|ganhei|entrada de dinheiro)\b/,
    confidence: 0.86,
  },
  {
    name: 'log_income',
    patterns: [
      /\b(recebi|ganhei|entrou|entrada de|registrar? (uma )?receita|pagamento recebido)\b.*\b(reais|euros|dolares|r\$|valor|salario|servico|freela|cliente)\b/,
      /\b(receita|renda|salario)\b.*\b(de|do|da)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'check_budget',
    patterns: [
      /\b(quanto|qual)\b.*\b(ja )?(gastei|gasto|gastando)\b/,
      /\b(orcamento|saldo|resumo (de )?gastos|limite de gastos|fatura pendente|quanto tenho|meus gastos|minhas despesas|balanco)\b/,
    ],
    confidence: 0.82,
  },
  {
    name: 'track_bill',
    patterns: [
      /\b(fatura|boleto|conta de (luz|agua|internet|telefone|gas)|contas recorrentes)\b/,
      /\b(marcar?|pagar?|quitar?)\b.*\b(conta|fatura|boleto)\b.*\b(paga|pago|quitada)\b/,
      /\b(quando vence|vencimento)\b.*\b(conta|fatura|boleto)\b/,
    ],
    excludes: /\b(lembra|lembrar|lembrete|me lembre)\b/,
    confidence: 0.84,
  },

  // ── Estudo / foco ──────────────────────────────────────────────────────────
  {
    name: 'review_spaced_repetition',
    patterns: [
      /\b(revisao espacada|revisao espacada|spaced repetition|revisar? (os )?(cartoes|flashcards|conteudos pendentes))\b/,
      /\b(revisar?|revisao)\b.*\b(deck|cartoes|flashcards|pendentes de fixacao)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'generate_flashcards',
    patterns: [
      /\b(flashcards?|cartoes de revisao|cartoes de estudo|perguntas de pratica)\b/,
      /\b(gerar?|criar?|montar?)\b.*\b(cartoes|flashcards)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'quiz_me',
    patterns: [
      /\b(quiz|me (pergunte|teste|avalie)|teste rapido|perguntas? (de|sobre)|pratique|simulado)\b/,
      /\b(faca|fazer|aplicar?)\b.*\b(perguntas|teste|quiz)\b/,
    ],
    confidence: 0.82,
  },
  {
    name: 'plan_study_schedule',
    patterns: [
      /\b(plano de estudos|cronograma de estudos|rotina de estudos|planejar? (os )?estudos|agenda de estudos)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'log_study_session',
    patterns: [
      /\b(estudei|sessao de estudo|tempo estudado|exercicios feitos|progredi nos estudos|registrar? estudo)\b/,
      /\b(estudei|estudando)\b.*\b(por|durante|horas?|minutos?)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'build_study_guide',
    patterns: [
      /\b(resumo estruturado|mapa mental|glossario|ficha de revisao|guia de estudo|material de estudo)\b/,
      /\b(gerar?|montar?|criar?)\b.*\b(guia|resumo|ficha|mapa mental|glossario)\b.*\b(estudo|prova|entrevista)\b/,
    ],
    confidence: 0.82,
  },
  {
    name: 'start_focus_session',
    patterns: [
      /\b(pomodoro|sessao de foco|temporizador de foco|modo foco|iniciar? foco|pausar? o temporizador|pausa o foco)\b/,
      /\b(concentrar|focar)\b.*\b(estudar?|trabalhar?|por \d+)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'explain_concept',
    patterns: [
      /^(explique|explica|explicar|me explique|me explica)\b/,
      /\b(explique|explica|explicar)\b.*\b(conceito|como funciona|de forma simples|para (criancas|iniciantes|leigos)|com analogia|em niveis?)\b/,
    ],
    excludes: /\b(erro|log|stack|bug|codigo)\b/,
    confidence: 0.78,
  },

  // ── Trabalho / documentos ──────────────────────────────────────────────────
  {
    name: 'manage_project_task',
    patterns: [
      /\b(projeto|issue|sprint|backlog)\b.*\b(tarefa|criar?|adicionar?|atualizar?|listar?|concluir?|status|prioridade)\b/,
      /\b(tarefa|issue)\b.*\b(do|no|para o)\b.*\b(projeto|sprint|backlog)\b/,
    ],
    confidence: 0.82,
  },
  {
    name: 'summarize_content',
    patterns: [
      /\b(resuma|resumir|sintetize|sintetizar|resumo de|fazer? (um )?resumo)\b/,
      /\b(extrair?|extraia|liste? os principais)\b.*\b(pontos|problemas|topicos|ideias)\b/,
    ],
    excludes: /\b(mensagens|emails|e-mails|caixa de entrada|noticias|dia)\b/,
    confidence: 0.78,
  },
  {
    name: 'draft_content',
    patterns: [
      /\b(escreva|escrever|redija|redigir|rascunho|draft|componha|elabore|monte)\b.*\b(email|e-mail|mensagem|relatorio|documentacao|post|comunicado|proposta|texto)\b/,
      /\b(preciso de|quero)\b.*\b(um|uma)\b.*\b(email|e-mail|rascunho|relatorio|post|comunicado|proposta)\b/,
    ],
    confidence: 0.8,
  },
  {
    name: 'search_files',
    patterns: [
      /\b(procurar?|buscar?|localizar?|encontrar?|achar?|onde esta|onde estao)\b.*\b(arquivo|ficheiro|documento|anexo|pasta|pdf|planilha)\b/,
    ],
    confidence: 0.82,
  },

  // ── Compras / casa ─────────────────────────────────────────────────────────
  {
    name: 'track_pantry_inventory',
    patterns: [
      /\b(despensa|estoque|stock|inventario|suprimentos|acabou o|acabou a|tem na despensa)\b/,
      /\b(adicionar?|reduzir?|remover?|consultar?)\b.*\b(item|produto)\b.*\b(despensa|estoque)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'get_recipe',
    patterns: [
      /\b(receita|como (fazer|cozinhar|preparar)|sugerir? (um )?prato|o que (posso )?(fazer|cozinhar) com)\b/,
      /\b(ingredientes|porcoes|adaptar? (a )?receita)\b/,
    ],
    confidence: 0.8,
  },
  {
    name: 'compare_products',
    patterns: [
      /\b(comparar?|comparacao|qual (e )?(o )?melhor|vale mais a pena)\b.*\b(produto|celular|iphone|galaxy|notebook|tv|tablet|opcoes?|modelo|ssd|placa)\b/,
      /\b(preco|especificacoes)\b.*\b(comparar?|melhor|opcoes?)\b/,
    ],
    confidence: 0.82,
  },

  // ── Viagens ────────────────────────────────────────────────────────────────
  {
    name: 'check_booking',
    patterns: [
      /\b(reserva|reservas|check-?in|voo|hotel|passagem|booking|hospedagem)\b/,
    ],
    excludes: /\b(quero|gostaria|preciso)\b.*\b(planejar|montar|roteiro)\b/,
    confidence: 0.78,
  },
  {
    name: 'plan_itinerary',
    patterns: [
      /\b(roteiro|itinerario|planejar? (uma )?viagem|montar? (uma )?viagem|passeios?|agenda de viagem)\b/,
    ],
    confidence: 0.84,
  },

  // ── Localização ────────────────────────────────────────────────────────────
  {
    name: 'set_location_reminder',
    patterns: [
      /\b(quando (eu )?(chegar|sair|estiver perto)|lembrete de local|lembrar? (quando|ao) (chegar|sair))\b/,
      /\b(ao (chegar|sair))\b.*\b(me )?(avise|lembre|faca)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'share_location',
    patterns: [
      /\b(compartilhar?|partilhar?|enviar?|manda)\b.*\b(localizacao|onde estou|chegada|eta)\b/,
    ],
    confidence: 0.82,
  },
  {
    name: 'check_distance_and_eta',
    patterns: [
      /\b(distancia|quao longe|tempo estimado|eta|quanto tempo (ate|para chegar)|previsao de chegada)\b/,
    ],
    confidence: 0.8,
  },
  {
    name: 'get_current_location',
    patterns: [
      /\b(onde (eu )?estou|minha localizacao|localizacao atual|meu endereco|minhas coordenadas|em que lugar estou)\b/,
    ],
    confidence: 0.88,
  },
  {
    name: 'save_place',
    patterns: [
      /\b(salvar?|guardar?|adicionar?|renomear?|apagar?|remover?)\b.*\b(lugar|local|endereco|casa|trabalho|ginasio|favorito|frequente)\b/,
    ],
    confidence: 0.8,
  },

  // ── Trader / mercado ───────────────────────────────────────────────────────
  {
    name: 'calculate_position_size',
    patterns: [
      /\b(tamanho (da|de) posicao|position size|risco por operacao|stop loss|take profit|alavancagem|lote|relacao risco.retorno)\b/,
    ],
    confidence: 0.9,
  },
  {
    name: 'set_price_alert',
    patterns: [
      /\b(alerta|aviso|avisar?)\b.*\b(preco|cotacao|ativo|acao|bitcoin|dolar|abaixo de|acima de)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'track_portfolio',
    patterns: [
      /\b(carteira|portfolio|minhas acoes|meus ativos|posicao atual|registrar? (uma )?operacao|ordem)\b/,
    ],
    confidence: 0.82,
  },
  {
    name: 'analyze_chart_or_setup',
    patterns: [
      /\b(analisar?|analise|setup|grafico|suporte|resistencia|tendencia|indicadores? tecnicos?|padrao de velas)\b/,
    ],
    requires: /\b(ativo|acao|bitcoin|btc|ethereum|dolar|mercado|trade|trading|petr4|vale3|ibovespa)\b/,
    confidence: 0.84,
  },
  {
    name: 'check_market_price',
    patterns: [
      /\b(cotacao|preco|valor|quanto (esta|ta|custa))\b.*\b(dolar|euro|bitcoin|btc|ethereum|acao|acoes|ibovespa|petr4|vale3|ouro|petroleo|nasdaq|sp500)\b/,
      /^(quanto (esta|ta))\b.*\b(dolar|euro|bitcoin|ibovespa)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'check_economic_calendar',
    patterns: [
      /\b(calendario economico|eventos? macro\w*|agenda macro|eventos? economic\w*|decisao de juros|copom|payroll|pib|inflacao|selic)\b/,
    ],
    excludes: /\b(cotacao|preco|bitcoin|dolar agora)\b/,
    confidence: 0.78,
  },
  {
    name: 'explain_macro_or_market_event',
    patterns: [
      /\b(explique|explica|por que|porque|o que (aconteceu|significa))\b.*\b(mercado|economia|juros|inflacao|dolar|selic|liquidez|monetaria|bolsa|crise)\b/,
    ],
    confidence: 0.8,
  },

  // ── Comunicação ────────────────────────────────────────────────────────────
  {
    name: 'read_notifications',
    patterns: [
      /\b(notificacoes|nao lidas|mensagens nao lidas|ler (as )?mensagens|tenho mensagens|caixa de entrada)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'summarize_messages',
    patterns: [
      /\b(resumir?|resumo|sintetizar?)\b.*\b(mensagens|emails|e-mails|caixa de entrada|conversas)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'send_email',
    patterns: [
      /\b(envie|enviar|mande|mandar|escreva|compor?)\b.*\b(email|e-mail)\b/,
      /\b(email|e-mail)\b.*\b(para|com assunto)\b/,
    ],
    confidence: 0.88,
  },
  // ── Produtividade (alarmes e lembretes têm prioridade sobre chamadas/mensagens) ─
  {
    name: 'set_alarm',
    patterns: [
      /\b(alarme|despertador)\b/,
    ],
    confidence: 0.9,
  },
  {
    name: 'create_reminder',
    patterns: [
      /\b(lembra(-me)? de|lembrete|me lembra|me lembre|criar? (um )?lembrete)\b/,
    ],
    confidence: 0.9,
  },
  {
    name: 'send_message',
    patterns: [
      /\b(envie|enviar|mande|mandar)\b.*\b(mensagem|whatsapp|telegram|sms)\b/,
      /\b(mensagem|whatsapp|telegram|sms)\b.*\b(para|ao|a)\b.*\b[a-z]/,
    ],
    confidence: 0.82,
  },
  {
    name: 'make_call',
    patterns: [
      /\b(ligar?|ligue|chamada|videochamada|call)\b.*\b(para|com)\b/,
      /\b(faca|iniciar?)\b.*\b(chamada|videochamada)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'search_notes',
    patterns: [
      /\b(pesquisar?|buscar?|procurar?|encontrar?)\b.*\b(notas?|anotacoes?)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'take_note',
    patterns: [
      /\b(anote|anota|anotar|guardar? (uma )?nota|salvar? (uma )?nota|criar? (uma )?nota)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'manage_calendar',
    patterns: [
      /\b(agenda|calendario|evento|compromisso|reuniao)\b.*\b(criar?|marcar?|agendar?|cancelar?|alterar?|remarcar?|consultar?|o que tenho|listar?)\b/,
      /\b(criar?|marcar?|agendar?|cancelar?|remarcar?|consultar?)\b.*\b(agenda|calendario|evento|compromisso|reuniao)\b/,
      /\b(o que tenho|minha agenda|meus compromissos)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'manage_tasks',
    patterns: [
      /\b(tarefas?|to[\s-]do|pendencias?)\b.*\b(adicionar?|criar?|listar?|concluir?|alterar?|remover?|prioridade|status)\b/,
      /\b(adicionar?|criar?|listar?|concluir?|alterar?|remover?)\b.*\b(tarefas?|to[\s-]do|pendencias?)\b/,
      /\b(minhas tarefas|lista de tarefas|tarefas pendentes)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'todo_list',
    patterns: [
      /\b(lista de compras|lista de tarefas|lista de pendencias|adicionar? a lista|tirar? da lista)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'manage_memory',
    patterns: [
      /\b(lembra(-me)? que|guarda? (que|isso)|memoriza|esqueca|o que voce sabe sobre|minhas preferencias|salvar? (na|como) memoria)\b/,
      /\b(atualizar?|apagar?|remover?)\b.*\b(memoria|preferencia|fato)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'toggle_privacy_mode',
    patterns: [
      /\b(privacidade|modo local|air.?gapped|modo privado|historico|microfone|camera)\b.*\b(ativar?|desativar?|ligar?|desligar?|mudar?|toggle)\b/,
      /\b(ativar?|desativar?|ligar?|desligar?)\b.*\b(privacidade|modo local|modo privado|microfone|camera)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'confirm_action',
    patterns: [
      /\b(confirmo|confirmar|autorizo|aprovado|pode executar|pode prosseguir|sim,? (pode|confirma))\b/,
      /\b(recuso|recusar|nao autorizo|nao confirmo|cancela a acao)\b/,
    ],
    confidence: 0.8,
  },

  // ── Busca / conhecimento ───────────────────────────────────────────────────
  {
    name: 'get_weather',
    patterns: [
      /\b(clima|previsao do tempo|temperatura|vai chover|vai fazer sol|como esta o tempo)\b/,
    ],
    excludes: /\bservidor\s+mcp\b|\bferramenta\b.*\bmcp\b|\bmcp\b.*\bferramenta\b|\b(cpu|processador|ram|memoria|disco|gpu|hardware|placa de video)\b/,
    confidence: 0.88,
  },
  {
    name: 'get_news',
    patterns: [
      /\b(noticias?|manchetes|ultimas noticias|jornal de hoje|novidades de hoje)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'convert_units',
    patterns: [
      /\b(converter?|converta|converte|equivalente|equivale a)\b/,
      /\b(quantos?|quantas?)\b.*\b(km|quilometros|milhas|metros|centimetros|celsius|fahrenheit|quilos|kg|libras|litros|dolares|euros|reais)\b.*\b(em|para)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'calculate',
    patterns: [
      /\b(calcular?|calcule|resultado de|quanto (e|da|fica))\b/,
      /^[0-9\s+\-*/%().,]+$/,
      /\b\d+\s*%\s*(de|do|da)\s*\d+/,
    ],
    confidence: 0.84,
  },
  {
    name: 'web_search',
    patterns: [
      /\b(pesquis\w*|busc\w*|procur\w*|google|procure na web|busque na internet)\b/,
      /\b(o que (esta|ta) acontecendo|ultimas informacoes|informacoes atualizadas)\b/,
    ],
    excludes: /\b(minhas?|meus?)\b.*\b(notas?|tarefas?|mensagens|arquivos?)\b/,
    confidence: 0.78,
  },
  {
    name: 'get_answer',
    patterns: [
      /\b(o que (e|sao)|quem (e|foi)|defina|definicao de|significado de|traduzir?|traducao)\b/,
    ],
    confidence: 0.76,
  },

  // ── Mídia ──────────────────────────────────────────────────────────────────
  {
    name: 'identify_media',
    patterns: [
      /\b(que musica|qual musica|identificar? (uma )?musica|shazam|sugerir? (uma )?(musica|filme|serie|podcast))\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'control_media',
    patterns: [
      /\b(pausar?|pausa|proxima|proximo|pular?|avancar?|voltar?|continuar?|retomar?)\b.*\b(musica|video|faixa|playback|som)\b/,
      /\b(aumentar?|abaixar?|diminuir?|silenciar?|mutar?)\b.*\b(volume|som)\b/,
      /\b(pausa a musica|para a musica|proxima musica|volta a musica)\b/,
    ],
    confidence: 0.88,
  },
  {
    name: 'play_media',
    patterns: [
      /\b(tocar?|toque|reproduzir?|ouvir|escutar|colocar?|play)\b/,
      /\b(spotify|youtube|playlist|podcast)\b/,
    ],
    excludes: /\b(noticias|radio|mensagem|audio|livro)\b/,
    confidence: 0.78,
  },

  // ── Navegação ──────────────────────────────────────────────────────────────
  {
    name: 'get_directions',
    patterns: [
      /\b(rota|como chegar|caminho ate|direcoes|distancia ate|trajeto)\b/,
      /\b(quanto tempo)\b.*\b(chegar|levar)\b.*\b(ate|para)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'find_places',
    patterns: [
      /\b(onde (tem|fica|encontrar)|perto de mim|proximos?|proximas?)\b/,
      /\b(posto|farmacia|mercado|restaurante|academia|banco|cafe|padaria)\b.*\b(perto|proximo|aqui|aberto)\b/,
    ],
    confidence: 0.8,
  },
  {
    name: 'check_transit',
    patterns: [
      /\b(onibus|metro|trem|transporte publico|linha|horario do onibus|atraso)\b/,
    ],
    requires: /\b(horario|linha|atraso|onibus|metro|trem|transporte)\b/,
    confidence: 0.8,
  },

  // ── Casa inteligente ───────────────────────────────────────────────────────
  {
    name: 'control_device',
    patterns: [
      /\b(ligar?|liga|ligue|desligar?|desliga|acender?|apagar?|ajustar?|ajuste)\b.*\b(luz|lampada|ar.condicionado|ventilador|tv|televisao|dispositivo|tomada|cortina|aquecedor)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'trigger_scene',
    patterns: [
      /\b(cena|scene)\b.*\b(ativar?|ligar?|acionar?|iniciar?)\b/,
      /\b(modo|cena) (cinema|leitura|festa|relax|jantar|trabalho)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'run_routine',
    patterns: [
      /\b(rotina|routine)\b.*\b(ativar?|executar?|rodar?|acionar?)\b/,
      /\b(boa noite|bom dia)\b.*\b(rotina|modo)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'check_device_status',
    patterns: [
      /\b(status|estado|temperatura|bateria|sensor)\b.*\b(dispositivo|luz|ar.condicionado|camera|sensor|tomada)\b/,
      /\b(como esta|verificar?)\b.*\b(dispositivo|sensor|camera|ar.condicionado)\b/,
    ],
    confidence: 0.82,
  },

  // ── Sistema ────────────────────────────────────────────────────────────────
  {
    name: 'execute_command',
    patterns: [
      /\b(executar?|rode|rodar?|comando)\b.*\b(shell|terminal|cmd|powershell|comando do sistema)\b/,
      /^(exec|sudo)\s+/,
    ],
    confidence: 0.9,
  },
  {
    name: 'run_script',
    patterns: [
      /\b(script|fluxo automatizado|automacao)\b.*\b(rodar?|executar?|correr?|run)\b/,
      /\b(rodar?|executar?|correr?)\b.*\b(script|fluxo)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'network_diagnostics',
    patterns: [
      /\b(ping|latencia|dns|wi-?fi|rede|dispositivos conectados|velocidade da internet|diagnostico de rede)\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'system_monitoring',
    patterns: [
      /\b(cpu|memoria ram|memoria|disco|hardware|recursos|servicos|containers|desempenho do (pc|computador)|saude do (pc|sistema))\b/,
      /\b(saude|estado|desempenho|uso de (cpu|memoria|disco))\b.*\b(pc|computador|notebook|maquina|servidor|sistema)\b/,
      /\b(pc|computador|notebook|maquina|servidor)\b.*\b(saude|estado|desempenho|memoria|cpu|disco)\b/,
    ],
    confidence: 0.82,
  },
  // ── Conectores: servidores MCP (Calmon como cliente) e Calmon Studio ───────
  {
    name: 'mcp_call_tool',
    patterns: [
      /^\/mcp\s+/i,
      /\b(usar?|use|chamar?|chame|executar?|execute|invocar?|invoke)\b.*\b(ferramenta|tool)\b.*\bmcp\b/,
      /\b(ferramenta|tool)\b.*\bmcp\b.*\b(executa|execute|chama|chame|usa|use)\b/,
    ],
    confidence: 0.92,
  },
  {
    name: 'mcp_add_server',
    patterns: [
      /\b(adicionar?|adicione|cadastrar?|cadastre|registrar?|registre|conectar?|conecte)\b.*\bservidor\s+mcp\b/,
    ],
    confidence: 0.92,
  },
  {
    name: 'mcp_approve',
    patterns: [
      /\b(aprova|aprovar|autoriza|autorizar|revoga|revogar|bloqueia|bloquear|libera|liberar)\b.*\b(servidor\s+mcp|mcp)\b/,
    ],
    confidence: 0.93,
  },
  {
    name: 'mcp_list_tools',
    patterns: [
      /\b(ferramentas|tools|capacidades)\b.*\bmcp\b/,
      /\bmcp\b.*\b(ferramentas|tools)\b/,
      /^\/mcp$/i,
    ],
    confidence: 0.9,
  },
  {
    name: 'mcp_status',
    patterns: [
      /\b(status|estado|saude|conexao|conectado|diagnostico|servidores)\b.*\bmcp\b/,
      /\bmcp\b.*\b(status|estado|conexao|servidores|funcionando|conectado)\b/,
    ],
    confidence: 0.9,
  },
  {
    name: 'studio_status',
    patterns: [
      /\b(status|estado|saude|conexao|conectado|funcionando)\b.*\b(calmon\s+)?studio\b/,
      /\b(calmon\s+)?studio\b.*\b(status|estado|conexao|conectado|funcionando|comandos|modulos)\b/,
    ],
    confidence: 0.9,
  },
  {
    name: 'debug_assistant',
    patterns: [
      /\b(erro|stack ?trace|exception|log|logs|falha|crash|debug|traceback)\b.*\b(analisar?|analise|corrigir?|resolver?|explicar?|ver|investigar?)\b/,
      /\b(analisar?|analise|corrigir?|resolver?|explicar?|investigar?)\b.*\b(erro|stack ?trace|exception|log|logs|falha|crash|debug|traceback)\b/,
    ],
    confidence: 0.8,
  },
  {
    name: 'code_helper',
    patterns: [
      /\b(gerar?|gerar|escrever?|escreva|criar?|crie|refatorar?|refatore|corrigir?|corrija|implementar?|implemente|explicar?)\b.*\b(codigo|funcao|classe|componente|script|snippet|algoritmo)\b/,
      /\b(codigo|funcao|classe|componente)\b.*\b(typescript|javascript|python|react|sql|java|c#|rust|go)\b/,
    ],
    excludes: /\b(executar?|rodar?)\b.*\b(script|comando)\b/,
    confidence: 0.82,
  },

  // ── Meta / conversação (por último) ───────────────────────────────────────
  {
    name: 'list_capabilities',
    patterns: [
      /\b(o que (voce )?(pode|consegue) fazer|capacidades|lista de (comandos|funcionalidades)|o que voce faz|seus recursos)\b/,
    ],
    confidence: 0.92,
  },
  {
    name: 'help',
    patterns: [
      /^(ajuda|help|socorro)\b/,
      /\b(como (usar|funciona) (voce|o assistente)|preciso de ajuda|me ajude a usar)\b/,
      /\b(comandos disponiveis|mostrar? ajuda)\b/,
    ],
    confidence: 0.9,
  },
  {
    name: 'undo',
    patterns: [
      /\b(desfazer|desfaz|reverter?|reverta|undo|voltar atras|desfazer a ultima acao)\b/,
    ],
    confidence: 0.9,
  },
  {
    name: 'cancel',
    patterns: [
      /^(cancelar?|cancele|cancela)\b/,
      /\b(cancelar?|cancele)\b.*\b(execucao|operacao|acao|fluxo|comando|tarefa pendente)\b/,
    ],
    excludes: /\b(consulta|evento|reserva|alarme|lembrete|tarefa agendada)\b/,
    confidence: 0.86,
  },
  {
    name: 'stop',
    patterns: [
      /^(para|pare|parar|stop|silencio|silencia|chega)\b/,
      /\b(interromper?|interrompa|parar? (a )?(execucao|fala|audio|resposta))\b/,
    ],
    confidence: 0.84,
  },
  {
    name: 'farewell',
    patterns: [
      /^(tchau|ate mais|ate logo|adeus|falou|bye|encerrar|finalizar)\b/,
      // “boa noite” isolado é despedida; com pergunta (“tudo bem?”) vira saudação.
      /^boa noite$/,
      /\b(boa noite,? (calmon|jarvis)|pode encerrar|por hoje e so)\b/,
    ],
    confidence: 0.88,
  },
  {
    name: 'greeting',
    patterns: [
      /^(oi|ola|olá|bom dia|boa tarde|boa noite|e ai|eae|hey|salve|opa)\b/,
    ],
    confidence: 0.86,
  },
  {
    name: 'small_talk',
    patterns: [
      /\b(como (voce )?esta|tudo bem|como vai|o que (voce )?(acha|pensa)|conte (uma )?piada|fale sobre voce|quem e voce)\b/,
      /^(obrigad[oa]|valeu|agradeco|muito obrigad[oa])\b/,
    ],
    confidence: 0.8,
  },
];

const RULES_BY_NAME = new Map(RULES.map((rule) => [rule.name, rule]));

/** Nomes das intenções que possuem gatilho determinístico. */
export const DETECTABLE_INTENT_NAMES = new Set(RULES.map((rule) => rule.name));

function matchRules(normalized: string): DetectedIntent | null {
  for (const rule of RULES) {
    if (rule.requires && !rule.requires.test(normalized)) continue;
    if (rule.excludes && rule.excludes.test(normalized)) continue;
    for (const pattern of rule.patterns) {
      if (pattern.test(normalized)) {
        return {
          name: rule.name,
          confidence: rule.confidence ?? 0.8,
          matchedBy: pattern.source,
        };
      }
    }
  }
  return null;
}

function bestFuzzyMatch(normalized: string): DetectedIntent | null {
  const input = tokenSet(normalized);
  if (input.size < 2) return null;

  const ranked: Array<{ name: string; score: number }> = [];
  for (const entry of EXAMPLE_INDEX) {
    let best = 0;
    for (const exampleTokens of entry.tokenSets) {
      const score = dice(input, exampleTokens);
      if (score > best) best = score;
    }
    // Palavras da descrição/nome também contam, mas com peso menor.
    let keywordHits = 0;
    for (const keyword of entry.keywords) if (input.has(keyword)) keywordHits += 1;
    const keywordScore =
      entry.keywords.size > 0 ? keywordHits / Math.min(entry.keywords.size, 6) : 0;
    ranked.push({ name: entry.name, score: best * 0.85 + keywordScore * 0.15 });
  }
  ranked.sort((a, b) => b.score - a.score);
  const first = ranked[0];
  const second = ranked[1];
  if (!first || first.score < 0.62) return null;
  if (second && first.score - second.score < 0.06) return null;
  return {
    name: first.name,
    confidence: Math.min(0.86, 0.62 + first.score * 0.25),
    matchedBy: 'example-similarity',
  };
}

export function detectIntent(text: string): DetectedIntent | null {
  const normalized = normalizeIntentText(text);
  if (!normalized) return null;

  // 1. Exemplo do catálogo dito quase literalmente: prioridade máxima.
  const exactMatches = EXAMPLE_INDEX.filter((entry) =>
    entry.normalizedExamples.includes(normalized)
  );
  if (exactMatches.length === 1) {
    return { name: exactMatches[0].name, confidence: 1, matchedBy: 'exact-example' };
  }

  // 2. Regras explícitas (mais específicas primeiro).
  const ruleMatch = matchRules(normalized);
  if (ruleMatch) {
    // Em empate entre regra e exemplo exato, o exemplo exato manda.
    const exactForRule = exactMatches.find((entry) => entry.name === ruleMatch.name);
    if (exactForRule) return { ...ruleMatch, confidence: 1, matchedBy: 'exact-example' };
    return ruleMatch;
  }

  // 3. Vários exemplos exatos de intenções diferentes: o primeiro do catálogo.
  if (exactMatches.length > 1) {
    return { name: exactMatches[0].name, confidence: 0.95, matchedBy: 'exact-example' };
  }

  // 4. Similaridade com os exemplos (paráfrases).
  return bestFuzzyMatch(normalized);
}

/** Usado por testes e por diagnósticos: quantas intenções têm gatilho. */
export function detectorCoverage(): { rules: number; names: number } {
  return { rules: RULES.length, names: RULES_BY_NAME.size };
}
