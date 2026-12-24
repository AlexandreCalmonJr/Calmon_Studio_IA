import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import { insertRow, listRows, newId, nowIso, updateRow } from './dbHelpers.ts';
import {
  cleanTaskText,
  extractAfter,
  extractDurationMinutes,
  extractNumber,
  extractQuoted,
  extractRecipient,
  humanizeDate,
  normalizeIntentText,
  resolveDateTime,
} from './parsing.ts';
import { getOutboundChannelsReadiness, sendChannelOutboundReply } from '../../infra/channelsAndScheduler.ts';
import { getChannelCredentialOverrides } from '../../integrations/personalChannels.ts';
import {
  estimateRoute,
  geocodePlace,
  getIpLocation,
  reverseGeocode,
  searchPlacesNear,
  webSearch,
  type GeoPoint,
} from './info.ts';

async function currentPoint(ctx: IntentContext): Promise<GeoPoint | null> {
  const savedHome = listRows(ctx.db, 'places', ctx.userId, {
    where: "label = 'casa'",
    limit: 1,
  })[0];
  if (savedHome?.address) {
    const geo = await geocodePlace(String(savedHome.address));
    if (geo) return geo;
  }
  const ip = await getIpLocation();
  if (ip) {
    const reverse = await reverseGeocode(ip.latitude, ip.longitude).catch(() => null);
    return reverse || ip;
  }
  return null;
}

function mapsLink(point: GeoPoint): string {
  return `https://www.openstreetmap.org/?mlat=${point.latitude}&mlon=${point.longitude}#map=16/${point.latitude}/${point.longitude}`;
}

export const getCurrentLocation: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const point = await currentPoint(ctx);
  if (!point) return ok('Não consegui obter sua localização agora. Verifique a conexão ou salve um local com “salva casa como ...”.');
  const reply = `Você está próximo de ${point.label}.`;
  return ok(reply, {
    card: card('clima', 'Localização atual', 'Localização', reply, 'IP + OpenStreetMap', {
      linkUrl: mapsLink(point),
    }),
    data: point,
  });
};

export const savePlace: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsList = /\b(listar?|quais|ver|mostrar?)\b/.test(normalized) && !/\b(salvar?|guardar?|adicionar?|atualizar?)\b/.test(normalized);
  if (wantsList) {
    const rows = listRows(ctx.db, 'places', ctx.userId, { orderBy: 'label ASC', limit: 30 });
    if (rows.length === 0) return ok('Nenhum local salvo.');
    return ok(
      `Locais salvos: ${rows.map((row) => `${row.label} (${row.address || 'sem endereço'})`).join('; ')}.`
    );
  }

  const labelMatch = /\b(casa|trabalho|escritorio|ginasio|academia|escola|faculdade|estacao|aeroporto|mercado)\b/.exec(
    normalized
  );
  const label = labelMatch?.[1] || extractQuoted(ctx.prompt) || 'local';
  const address =
    extractAfter(ctx.prompt, ['\\bcomo\\b', '\\bendereco\\b', '\\bem\\b', '\\bfica\\b', '\\bpara\\b']) ||
    cleanTaskText(ctx.prompt);

  if (/\b(apagar?|remover?|deletar?)\b/.test(normalized)) {
    ctx.db.prepare('DELETE FROM assistant_intent_places WHERE user_id = ? AND label = ?').run(ctx.userId, label);
    return ok(`Local "${label}" removido.`);
  }

  const geocoded = await geocodePlace(address);
  const existing = listRows(ctx.db, 'places', ctx.userId, {
    where: 'label = ?',
    params: [label],
    limit: 1,
  })[0];
  const nextAddress = geocoded?.label || address;
  if (existing) {
    updateRow(ctx.db, 'places', ctx.userId, String(existing.id), {
      address: nextAddress,
      updated_at: nowIso(),
    });
  } else {
    insertRow(ctx.db, 'places', {
      id: newId('place'),
      user_id: ctx.userId,
      label,
      address: nextAddress,
      category: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    });
  }
  return ok(`Local "${label}" salvo: ${nextAddress}.`, {
    card: card('clima', 'Local salvo', 'Localização', `${label}: ${nextAddress}`, 'OpenStreetMap'),
  });
};

export const setLocationReminder: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const triggerType = /\b(sair|saida|partindo)\b/.test(normalized) ? 'departure' : 'arrival';
  const place =
    extractAfter(ctx.prompt, ['\\bquando (eu )?(chegar|sair|passar) (no|na|pelo|pela|em)\\b', '\\bperto de\\b', '\\bno\\b', '\\bna\\b']) ||
    'local';
  const task = cleanTaskText(ctx.prompt)
    .replace(/\b(quando|ao|chegar|sair|passar|pelo|pela|no|na|em|perto de)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  insertRow(ctx.db, 'location_reminders', {
    id: newId('locrem'),
    user_id: ctx.userId,
    task: task || 'Lembrete de local',
    place,
    trigger_type: triggerType,
    status: 'active',
    created_at: nowIso(),
  });
  const reply = `Lembrete de local criado: "${task || 'tarefa'}" ${
    triggerType === 'arrival' ? 'ao chegar em' : 'ao sair de'
  } ${place}.`;
  return ok(reply, { card: card('clima', 'Lembrete de local', 'Localização', reply, 'Assistente pessoal') });
};

async function resolveRoute(ctx: IntentContext): Promise<{ origin: GeoPoint; destination: GeoPoint } | null> {
  const normalized = normalizeIntentText(ctx.prompt);
  const destinationText =
    extractAfter(ctx.prompt, ['\\bate\\b', '\\bpara\\b', '\\bchegar (?:ao|na|no|em)\\b', '\\bate o\\b', '\\bate a\\b']) ||
    '';
  const destination = destinationText ? await geocodePlace(destinationText.replace(/\?.*$/, '')) : null;
  let origin = await currentPoint(ctx);
  if (/\bde\s+(casa|trabalho|escritorio)\b/.test(normalized)) {
    const label = /\bde\s+(casa|trabalho|escritorio)\b/.exec(normalized)?.[1] || 'casa';
    const saved = listRows(ctx.db, 'places', ctx.userId, {
      where: 'label = ?',
      params: [label],
      limit: 1,
    })[0];
    if (saved?.address) {
      const geo = await geocodePlace(String(saved.address));
      if (geo) origin = geo;
    }
  }
  if (!destination || !origin) return null;
  return { origin, destination };
}

export const checkDistanceAndEta: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const points = await resolveRoute(ctx);
  if (!points) return ok('Para onde você quer ir? Exemplo: “quanto tempo até o aeroporto de Guarulhos?”.');
  const mode = /\b(a pe|andando|caminhando)\b/.test(normalizeIntentText(ctx.prompt))
    ? 'walking'
    : /\b(bicicleta|bike)\b/.test(normalizeIntentText(ctx.prompt))
      ? 'cycling'
      : 'driving';
  const estimate = await estimateRoute(points.origin, points.destination, mode);
  if (!estimate) return ok('Não consegui calcular a rota agora. Tente novamente em instantes.');
  const reply = `De ${estimate.origin.label} até ${estimate.destination.label}: ${estimate.distanceKm.toFixed(
    1
  )} km, cerca de ${Math.round(estimate.durationMin)} min (${mode === 'walking' ? 'a pé' : mode === 'cycling' ? 'de bicicleta' : 'de carro'}).`;
  return ok(reply, {
    card: card('clima', 'Rota', 'Localização', reply, 'OSRM + OpenStreetMap'),
    data: estimate,
  });
};

export const getDirections: IntentHandler = checkDistanceAndEta;

export const findPlaces: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const query =
    /\b(farmacia|posto|mercado|restaurante|academia|banco|cafe|padaria|hospital|clinica)\b/.exec(normalized)?.[1] ||
    extractAfter(ctx.prompt, ['\\bperto de mim\\b', '\\bot?nde tem\\b', '\\bencontrar?\\b']) ||
    'lugares';
  const near = await currentPoint(ctx);
  if (!near) return ok('Não consegui obter sua localização para buscar lugares próximos.');
  const places = await searchPlacesNear(query, near);
  if (places.length === 0) return ok(`Não encontrei "${query}" perto de ${near.label}.`);
  const lines = places.slice(0, 5).map(
    (place) =>
      `${place.name}${place.distanceKm !== null ? ` (${place.distanceKm.toFixed(1)} km)` : ''}${
        place.address ? ` — ${place.address}` : ''
      }`
  );
  return ok(`Encontrei perto de ${near.label}: ${lines.join('; ')}.`, {
    card: card('clima', `Perto de você: ${query}`, 'Localização', lines.join('\n'), 'OpenStreetMap'),
  });
};

export const checkTransit: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const search = await webSearch(`transporte público horários ${ctx.prompt}`);
  const note =
    'Não há uma API pública de transporte configurada; posso consultar horários na web ou abrir o app da sua cidade.';
  if (search) {
    return ok(`${search.summary} ${note}`, {
      card: card('clima', 'Transporte público', 'Mobilidade', search.summary, 'Busca web', {
        linkUrl: search.url,
      }),
    });
  }
  return ok(note);
};

export const checkBooking: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const type = /\b(voo|passagem)\b/.test(normalized)
    ? 'voo'
    : /\b(hotel|hospedagem)\b/.test(normalized)
      ? 'hotel'
      : /\b(consulta|evento|ingresso)\b/.test(normalized)
        ? 'evento'
        : null;
  const rows = listRows(ctx.db, 'bookings', ctx.userId, {
    where: type ? 'booking_type = ?' : undefined,
    params: type ? [type] : [],
    orderBy: 'starts_at ASC',
    limit: 20,
  });
  const events = listRows(ctx.db, 'events', ctx.userId, {
    where: "status = 'confirmed' AND starts_at >= ?",
    params: [new Date(Date.now() - 86_400_000).toISOString()],
    orderBy: 'starts_at ASC',
    limit: 10,
  });
  if (rows.length === 0 && events.length === 0) {
    return ok('Não encontrei reservas cadastradas. Você pode criar um evento na agenda ou informar a reserva para eu guardar.');
  }
  const lines = [
    ...rows.map(
      (row) =>
        `${row.booking_type || 'Reserva'} ${row.reference || ''}${row.provider ? ` (${row.provider})` : ''}${
          row.starts_at ? ` — ${humanizeDate(String(row.starts_at))}` : ''
        }`
    ),
    ...events.map((event) => `${event.title} — ${humanizeDate(String(event.starts_at))}`),
  ];
  return ok(`Reservas e compromissos: ${lines.join('; ')}.`, {
    card: card('agenda', 'Reservas', 'Viagens', lines.join('\n'), 'Assistente pessoal'),
  });
};

export const planItinerary: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Monte um roteiro de viagem em português do Brasil para: "${ctx.prompt}". ` +
      'Organize por dia, inclua manhã/tarde/noite, deslocamentos e uma dica de orçamento. Seja conciso.'
  );
  const itinerary =
    llm ||
    `Roteiro base — ${cleanTaskText(ctx.prompt)}\nDia 1: chegada, check-in e centro histórico.\nDia 2: atrações principais pela manhã e bairro local à tarde.\nDia 3: passeio livre, gastronomia e retorno.`;
  insertRow(ctx.db, 'bookings', {
    id: newId('book'),
    user_id: ctx.userId,
    booking_type: 'roteiro',
    reference: null,
    provider: 'Assistente pessoal',
    starts_at: resolveDateTime(ctx.prompt, { defaultHour: 9, defaultMinute: 0 }),
    details: itinerary.slice(0, 2000),
    created_at: nowIso(),
  });
  return ok(itinerary, { card: card('agenda', 'Roteiro de viagem', 'Viagens', itinerary, 'Assistente pessoal') });
};

export const trackPantryInventory: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsQuery = /\b(temos|tem|quanto|consultar?|listar?|estoque|acabou)\b/.test(normalized) && !/\b(adicionar?|reduzir?|remover?)\b/.test(normalized);
  const itemMatch = /\b(arroz|feijao|azeite|leite|ovos?|pao|cafe|acucar|sal|macarrao|farinha|manteiga|queijo|frango|carne)\b/.exec(
    normalized
  );
  const item = itemMatch?.[1] || extractQuoted(ctx.prompt) || 'item';
  const quantity = extractNumber(ctx.prompt);

  if (/\bacabou\b/.test(normalized) || /\b(reduzir?|remover?|gastei|usei)\b/.test(normalized)) {
    ctx.db
      .prepare(
        `INSERT INTO assistant_intent_pantry (id, user_id, item, quantity, unit, updated_at)
         VALUES (?, ?, ?, 0, NULL, ?)
         ON CONFLICT(user_id, item) DO UPDATE SET quantity = MAX(0, quantity - ?), updated_at = excluded.updated_at`
      )
      .run(newId('pantry'), ctx.userId, item, nowIso(), quantity ?? 1);
    return ok(`Atualizei a despensa: ${item}${quantity ? ` (-${quantity})` : ' esgotado'}.`);
  }

  if (wantsQuery) {
    const rows = listRows(ctx.db, 'pantry', ctx.userId, { orderBy: 'item ASC', limit: 100 });
    if (rows.length === 0) return ok('A despensa está vazia. Diga “adiciona 2 kg de arroz à despensa”.');
    const lines = rows.map((row) => `${row.item}: ${row.quantity}${row.unit ? ` ${row.unit}` : ''}`);
    return ok(`Despensa: ${lines.join('; ')}.`, {
      card: card('observacoes', 'Despensa', 'Casa', lines.join('\n'), 'Assistente pessoal'),
    });
  }

  const unitMatch = /\b(kg|g|litros?|l|unidades?|pacotes?|caixas?)\b/i.exec(ctx.prompt)?.[1] || null;
  ctx.db
    .prepare(
      `INSERT INTO assistant_intent_pantry (id, user_id, item, quantity, unit, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, item) DO UPDATE SET quantity = quantity + ?, unit = excluded.unit, updated_at = excluded.updated_at`
    )
    .run(newId('pantry'), ctx.userId, item, quantity ?? 1, unitMatch, nowIso(), quantity ?? 1);
  return ok(`Adicionei à despensa: ${item}${quantity ? ` (${quantity}${unitMatch ? ` ${unitMatch}` : ''})` : ''}.`);
};

export const getRecipe: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Sugira uma receita em português do Brasil para: "${ctx.prompt}". ` +
      'Inclua ingredientes, modo de preparo em passos e tempo total. Considere os ingredientes citados.'
  );
  if (llm) return ok(llm, { card: card('observacoes', 'Receita', 'Cozinha', llm, 'Assistente pessoal') });
  const search = await webSearch(`receita ${ctx.prompt}`);
  if (search) {
    return ok(search.summary, {
      card: card('noticias', 'Receita', 'Cozinha', search.summary, 'Busca web', { linkUrl: search.url }),
    });
  }
  return ok('Não consegui montar a receita agora. Tente informar os ingredientes disponíveis.');
};

export const compareProducts: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Compare os produtos citados em: "${ctx.prompt}". ` +
      'Faça uma tabela curta com preço aproximado, prós, contras e veredito para cada perfil de uso. ' +
      'Deixe claro quando um dado for estimado.'
  );
  if (llm) return ok(llm, { card: card('observacoes', 'Comparação de produtos', 'Compras', llm, 'Assistente pessoal') });
  const search = await webSearch(`comparar ${ctx.prompt} preço`);
  if (search) {
    return ok(search.summary, {
      card: card('noticias', 'Comparação de produtos', 'Compras', search.summary, 'Busca web', {
        linkUrl: search.url,
      }),
    });
  }
  return ok('Não consegui comparar agora. Informe os modelos e o critério mais importante (preço, bateria, etc.).');
};

function detectShareChannel(text: string): 'telegram' | 'whatsapp' | 'discord' | 'slack' {
  const normalized = normalizeIntentText(text);
  if (/\btelegram\b/.test(normalized)) return 'telegram';
  if (/\bdiscord\b/.test(normalized)) return 'discord';
  if (/\bslack\b/.test(normalized)) return 'slack';
  return 'whatsapp';
}

export const shareLocation: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const point = await currentPoint(ctx);
  if (!point) {
    return ok('Não consegui obter sua localização agora. Salve um local com “salva casa como ...” ou tente novamente.');
  }
  const link = mapsLink(point);
  const minutes = extractDurationMinutes(ctx.prompt);
  const wantsEta = /\b(chegada|eta|previsao de chegada|quanto falta)\b/.test(normalized);
  const body = wantsEta
    ? `Estou a caminho de ${point.label}. Previsão de chegada em breve. Localização: ${link}`
    : `Minha localização atual: ${point.label}. ${link}${minutes ? ` (compartilhada por ${minutes} min)` : ''}`;

  const channel = detectShareChannel(ctx.prompt);
  const rawRecipient = extractAfter(ctx.prompt, ['\\bpara\\b', '\\bvia\\b', '\\bno\\b', '\\bcom\\b'])?.trim();
  const recipient =
    extractRecipient(ctx.prompt) ||
    (rawRecipient && normalizeIntentText(rawRecipient) !== normalizeIntentText(ctx.prompt)
      ? rawRecipient
      : '');
  const credentialOverrides = getChannelCredentialOverrides(ctx.store);
  const readiness = getOutboundChannelsReadiness(process.env, credentialOverrides);
  if (!readiness[channel].configured || !recipient) {
    insertRow(ctx.db, 'messages_log', {
      id: newId('msg'),
      user_id: ctx.userId,
      channel,
      recipient: recipient || '(destinatário não informado)',
      body,
      status: 'pending_configuration',
      detail: readiness[channel].configured
        ? 'Destinatário não informado'
        : `Configure ${readiness[channel].env_vars.join(', ')}`,
      created_at: nowIso(),
    });
    const reason = !readiness[channel].configured
      ? `o canal ${channel} não está configurado (defina ${readiness[channel].env_vars.join(', ')} ou configure em Configurações > Integrações > Google, WhatsApp & Telegram)`
      : 'não identifiquei o destinatário';
    return ok(
      `Localização preparada, mas ${reason}. O conteúdo ficou registrado como rascunho para envio posterior.`,
      { card: card('clima', 'Compartilhar localização', 'Localização', body, 'OpenStreetMap') }
    );
  }

  const result = await sendChannelOutboundReply({
    provider: channel,
    externalChatId: recipient,
    text: body,
    credentials: credentialOverrides,
  });
  insertRow(ctx.db, 'messages_log', {
    id: newId('msg'),
    user_id: ctx.userId,
    channel,
    recipient,
    body,
    status: result.status,
    detail: result.detail,
    created_at: nowIso(),
  });
  if (result.status === 'sent') {
    return ok(`Localização compartilhada com ${recipient} via ${channel}.`, {
      card: card('clima', 'Localização compartilhada', 'Localização', body, channel, { linkUrl: link }),
    });
  }
  return ok(`Não consegui compartilhar agora: ${result.detail}`);
};

export const PLACES_HANDLERS: Record<string, IntentHandler> = {
  get_current_location: getCurrentLocation,
  save_place: savePlace,
  set_location_reminder: setLocationReminder,
  share_location: shareLocation,
  check_distance_and_eta: checkDistanceAndEta,
  get_directions: getDirections,
  find_places: findPlaces,
  check_transit: checkTransit,
  check_booking: checkBooking,
  plan_itinerary: planItinerary,
  track_pantry_inventory: trackPantryInventory,
  get_recipe: getRecipe,
  compare_products: compareProducts,
};
