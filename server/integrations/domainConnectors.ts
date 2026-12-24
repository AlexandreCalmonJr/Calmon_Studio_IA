import crypto from 'node:crypto';

export interface DomainDataCard {
  source: string;
  timestamp: string;
  summary: string;
  items: Array<{ label: string; value: string; delta?: string; url?: string }>;
  disclaimer?: string;
}

export function verifyWhatsAppSignature(
  rawBody: string | Buffer,
  headerSignature: string | undefined,
  appSecret: string
): boolean {
  if (!headerSignature || !appSecret || !headerSignature.startsWith('sha256=')) {
    return false;
  }
  const expected =
    'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(headerSignature);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function parseRssHeadlines(xml: string, limit = 5): Array<{ title: string; link: string }> {
  const items: Array<{ title: string; link: string }> = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null && items.length < limit) {
    const block = match[1];
    const titleMatch = /<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i.exec(block);
    const linkMatch = /<link>([\s\S]*?)<\/link>/i.exec(block);
    const title = (titleMatch?.[1] || '').trim();
    const link = (linkMatch?.[1] || '').trim();
    if (title) {
      items.push({ title, link });
    }
  }
  return items;
}

export async function fetchBcbSelicSnapshot(): Promise<DomainDataCard> {
  const url =
    'https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados/ultimos/1?formato=json';
  const resp = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!resp.ok) {
    throw new Error(`BCB SGS retornou HTTP ${resp.status}`);
  }
  const rows = (await resp.json()) as Array<{ data: string; valor: string }>;
  const latest = rows[0];
  return {
    source: 'Banco Central do Brasil (SGS 432)',
    timestamp: latest?.data || new Date().toISOString(),
    summary: `Taxa Selic meta oficial: ${latest?.valor || 'indisponível'}% ao ano.`,
    items: [{ label: 'Selic Meta', value: `${latest?.valor || '--'}% a.a.` }],
  };
}

export async function fetchOpenAlexWorks(query: string, limit = 3): Promise<DomainDataCard> {
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${limit}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!resp.ok) {
    throw new Error(`OpenAlex retornou HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    results?: Array<{ title?: string; publication_year?: number; id?: string }>;
  };
  const items = (data.results || []).map((w) => ({
    label: String(w.publication_year || 'Artigo'),
    value: String(w.title || 'Sem título'),
    url: w.id,
  }));
  return {
    source: 'OpenAlex (Catálogo Científico Aberto)',
    timestamp: new Date().toISOString(),
    summary: `Encontrados ${items.length} artigos científicos sobre "${query}".`,
    items,
  };
}

export async function fetchOpenFoodFactsProduct(barcode: string): Promise<DomainDataCard> {
  const clean = barcode.replace(/[^0-9]/g, '');
  if (!clean) throw new Error('Código de barras inválido.');
  const url = `https://world.openfoodfacts.org/api/v0/product/${clean}.json`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!resp.ok) {
    throw new Error(`Open Food Facts retornou HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    status?: number;
    product?: { product_name?: string; nutriscore_grade?: string; ingredients_text?: string };
  };
  const p = data.product || {};
  return {
    source: 'Open Food Facts',
    timestamp: new Date().toISOString(),
    summary: p.product_name
      ? `Produto: ${p.product_name} (Nutri-Score: ${(p.nutriscore_grade || 'N/D').toUpperCase()}).`
      : 'Produto não encontrado na base Open Food Facts.',
    items: [
      { label: 'Produto', value: p.product_name || 'Não identificado' },
      { label: 'Nutri-Score', value: (p.nutriscore_grade || 'N/D').toUpperCase() },
    ],
    disclaimer:
      'Informação nutricional aberta; consulte um nutricionista ou médico para orientações clínicas.',
  };
}

export function describeMetaAccountSupport(accountType: 'pessoal' | 'profissional' | 'pagina'): {
  supported: boolean;
  messagePt: string;
} {
  if (accountType === 'pessoal') {
    return {
      supported: false,
      messagePt:
        'A Meta bloqueia por política oficial a leitura automática de DMs/feed em contas pessoais comuns do Instagram e Facebook. Conecte uma conta Profissional/Criador ou Página para usar a Meta Graph API oficial.',
    };
  }
  return {
    supported: true,
    messagePt:
      'Conta Profissional/Página compatível com leitura de mensagens, comentários e métricas via Meta Graph API oficial.',
  };
}

export async function fetchIbgeIpcaSnapshot(): Promise<DomainDataCard> {
  const url = 'https://servicodados.ibge.gov.br/api/v3/agregados/1737/periodos/-1/variaveis/63?localidades=N1[all]';
  const resp = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!resp.ok) throw new Error(`IBGE SIDRA retornou HTTP ${resp.status}`);
  const data = (await resp.json()) as Array<{
    resultados?: Array<{ series?: Array<{ serie?: Record<string, string> }> }>;
  }>;
  const serie = data?.[0]?.resultados?.[0]?.series?.[0]?.serie || {};
  const entries = Object.entries(serie);
  const [period, val] = entries[entries.length - 1] || ['atual', '--'];
  return {
    source: 'IBGE (SIDRA · IPCA Mensal)',
    timestamp: period,
    summary: `IPCA mensal oficial (${period}): ${val}%.`,
    items: [{ label: `IPCA (${period})`, value: `${val}%` }],
  };
}

export function parseArxivEntries(
  xml: string,
  limit = 3
): Array<{ title: string; url: string; published: string }> {
  const results: Array<{ title: string; url: string; published: string }> = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
  let match: RegExpExecArray | null;
  while ((match = entryRegex.exec(xml)) !== null && results.length < limit) {
    const block = match[1];
    const title = (/<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] || '').replace(/\s+/g, ' ').trim();
    const url = (/<id>([\s\S]*?)<\/id>/i.exec(block)?.[1] || '').trim();
    const published = (/<published>([\s\S]*?)<\/published>/i.exec(block)?.[1] || '').slice(0, 10);
    if (title) results.push({ title, url, published });
  }
  return results;
}

export async function fetchArxivPapers(query: string, limit = 3): Promise<DomainDataCard> {
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${limit}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!resp.ok) throw new Error(`arXiv retornou HTTP ${resp.status}`);
  const xml = await resp.text();
  const entries = parseArxivEntries(xml, limit);
  return {
    source: 'arXiv (Preprints Científicos)',
    timestamp: new Date().toISOString(),
    summary: `Encontrados ${entries.length} preprints no arXiv sobre "${query}".`,
    items: entries.map((e) => ({ label: e.published || 'arXiv', value: e.title, url: e.url })),
  };
}

export async function fetchPubMedSummary(query: string, limit = 3): Promise<DomainDataCard> {
  const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json&retmax=${limit}&term=${encodeURIComponent(query)}`;
  const sResp = await fetch(searchUrl, { signal: AbortSignal.timeout(7000) });
  if (!sResp.ok) throw new Error(`PubMed esearch retornou HTTP ${sResp.status}`);
  const sData = (await sResp.json()) as { esearchresult?: { idlist?: string[] } };
  const ids = sData.esearchresult?.idlist || [];
  if (ids.length === 0) {
    return {
      source: 'PubMed / NCBI',
      timestamp: new Date().toISOString(),
      summary: `Nenhum estudo encontrado no PubMed para "${query}".`,
      items: [],
    };
  }
  const sumUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(',')}`;
  const sumResp = await fetch(sumUrl, { signal: AbortSignal.timeout(7000) });
  const sumData = (await sumResp.json()) as {
    result?: Record<string, { title?: string; pubdate?: string }>;
  };
  const items = ids.map((id) => ({
    label: sumData.result?.[id]?.pubdate || 'PubMed',
    value: sumData.result?.[id]?.title || `PMID ${id}`,
    url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
  }));
  return {
    source: 'PubMed / NCBI',
    timestamp: new Date().toISOString(),
    summary: `Encontrados ${items.length} estudos biomédicos no PubMed.`,
    items,
  };
}

export async function fetchSpotifyPlaybackState(accessToken: string): Promise<DomainDataCard> {
  if (!accessToken.trim()) throw new Error('Token OAuth2 do Spotify não configurado.');
  const resp = await fetch('https://api.spotify.com/v1/me/player', {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(6000),
  });
  if (resp.status === 204) {
    return {
      source: 'Spotify Connect',
      timestamp: new Date().toISOString(),
      summary: 'Nenhum dispositivo Spotify tocando no momento.',
      items: [],
    };
  }
  if (!resp.ok) throw new Error(`Spotify retornou HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    is_playing?: boolean;
    item?: { name?: string; artists?: Array<{ name?: string }> };
  };
  const track = data.item?.name || 'Faixa desconhecida';
  const artist = data.item?.artists?.[0]?.name || 'Artista';
  return {
    source: 'Spotify Connect (OAuth2)',
    timestamp: new Date().toISOString(),
    summary: `${data.is_playing ? 'Tocando agora' : 'Pausado'}: ${track} — ${artist}.`,
    items: [{ label: data.is_playing ? 'Em reprodução' : 'Pausado', value: `${track} — ${artist}` }],
  };
}

export async function controlSpotifyPlayback(
  accessToken: string,
  action: 'next' | 'prev' | 'pause' | 'play'
): Promise<{ ok: boolean; status: number }> {
  if (!accessToken.trim()) throw new Error('Token OAuth2 do Spotify não configurado.');
  const endpoint =
    action === 'next'
      ? { method: 'POST', path: '/v1/me/player/next' }
      : action === 'prev'
        ? { method: 'POST', path: '/v1/me/player/previous' }
        : action === 'pause'
          ? { method: 'PUT', path: '/v1/me/player/pause' }
          : { method: 'PUT', path: '/v1/me/player/play' };
  const resp = await fetch(`https://api.spotify.com${endpoint.path}`, {
    method: endpoint.method,
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(5000),
  });
  return { ok: resp.ok || resp.status === 204, status: resp.status };
}

const youtubeQuotaCache = new Map<string, { expiresAt: number; card: DomainDataCard }>();

export async function searchYouTubeVideos(
  query: string,
  apiKey: string,
  limit = 3
): Promise<DomainDataCard> {
  const key = `${query.toLowerCase().trim()}::${limit}`;
  const cached = youtubeQuotaCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.card;
  }
  if (!apiKey.trim()) throw new Error('Chave YouTube Data API v3 não configurada.');
  const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=${limit}&q=${encodeURIComponent(query)}&key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!resp.ok) throw new Error(`YouTube Data API retornou HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    items?: Array<{ id?: { videoId?: string }; snippet?: { title?: string; channelTitle?: string } }>;
  };
  const items = (data.items || []).map((v) => ({
    label: v.snippet?.channelTitle || 'YouTube',
    value: v.snippet?.title || 'Vídeo',
    url: v.id?.videoId ? `https://www.youtube.com/watch?v=${v.id.videoId}` : undefined,
  }));
  const card: DomainDataCard = {
    source: 'YouTube Data API v3 (cache de cota)',
    timestamp: new Date().toISOString(),
    summary: `Encontrados ${items.length} vídeos no YouTube para "${query}".`,
    items,
  };
  youtubeQuotaCache.set(key, { expiresAt: Date.now() + 10 * 60_000, card });
  return card;
}

export async function fetchTelegramUpdates(botToken: string, limit = 5): Promise<DomainDataCard> {
  if (!botToken.trim()) throw new Error('Token do Bot Telegram não configurado.');
  const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/getUpdates?limit=${limit}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!resp.ok) throw new Error(`Telegram Bot API retornou HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    result?: Array<{ message?: { from?: { first_name?: string }; text?: string } }>;
  };
  const items = (data.result || [])
    .filter((u) => u.message?.text)
    .map((u) => ({
      label: u.message?.from?.first_name || 'Contato',
      value: String(u.message?.text || ''),
    }));
  return {
    source: 'Telegram Bot API',
    timestamp: new Date().toISOString(),
    summary: `${items.length} mensagens recentes no Telegram.`,
    items,
  };
}

export async function callHomeAssistantService(
  baseUrl: string,
  token: string,
  domain: string,
  service: string,
  entityId: string
): Promise<{ ok: boolean; status: number }> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanDomain = domain.replace(/[^a-z0-9_]/gi, '');
  const cleanService = service.replace(/[^a-z0-9_]/gi, '');
  const resp = await fetch(`${cleanBase}/api/services/${cleanDomain}/${cleanService}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ entity_id: entityId }),
    signal: AbortSignal.timeout(6000),
  });
  return { ok: resp.ok, status: resp.status };
}

export async function fetchAwesomeApiRates(): Promise<DomainDataCard> {
  const url = 'https://economia.awesomeapi.com.br/json/last/USD-BRL,EUR-BRL';
  const resp = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!resp.ok) throw new Error(`AwesomeAPI retornou HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    USDBRL?: { bid?: string; pctChange?: string };
    EURBRL?: { bid?: string; pctChange?: string };
  };
  const usd = Number(data.USDBRL?.bid || 0);
  const usdPct = Number(data.USDBRL?.pctChange || 0);
  const eur = Number(data.EURBRL?.bid || 0);
  const eurPct = Number(data.EURBRL?.pctChange || 0);
  const fmtPct = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;

  return {
    source: 'AwesomeAPI (Câmbio Tempo Real)',
    timestamp: new Date().toISOString(),
    summary: `Dólar comercial: R$ ${usd.toFixed(2)} (${fmtPct(usdPct)}) • Euro: R$ ${eur.toFixed(2)} (${fmtPct(eurPct)}).`,
    items: [
      { label: 'Dólar (USD/BRL)', value: `R$ ${usd.toFixed(2)}`, delta: fmtPct(usdPct) },
      { label: 'Euro (EUR/BRL)', value: `R$ ${eur.toFixed(2)}`, delta: fmtPct(eurPct) },
    ],
  };
}

export async function runAgentWebSearchFallback(query: string): Promise<DomainDataCard | null> {
  const clean = (query || '')
    .replace(
      /^(calmon,?\s*)?(me\s+)?(fale|fala|conte|conta|explique|explica|quero saber|gostaria de saber|descobre|descubra|busque|busca|procure|procura|pesquise|pesquisar|o que (e|é)|quem (foi|e|é)|sobre|informa[cç][oõ]es( sobre)?)\s+/i,
      ''
    )
    .replace(/^(na internet|na web|no google)\s+/i, '')
    .trim()
    .slice(0, 100);
  if (!clean) return null;

  try {
    const wikiUrl = `https://pt.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(clean.replace(/\s+/g, '_'))}`;
    const wResp = await fetch(wikiUrl, { signal: AbortSignal.timeout(3500) });
    if (wResp.ok) {
      const wData = (await wResp.json()) as {
        title?: string;
        extract?: string;
        content_urls?: { desktop?: { page?: string } };
      };
      if (wData.extract) {
        return {
          source: 'Wikipedia PT-BR',
          timestamp: new Date().toISOString(),
          summary: wData.extract,
          items: [
            {
              label: wData.title || clean,
              value: wData.extract,
              url: wData.content_urls?.desktop?.page,
            },
          ],
        };
      }
    }
  } catch {
    // tenta DuckDuckGo abaixo
  }

  try {
    const searchUrl =
      `https://pt.wikipedia.org/w/api.php?action=query&list=search` +
      `&srsearch=${encodeURIComponent(clean)}&format=json&srlimit=3&utf8=1`;
    const sResp = await fetch(searchUrl, { signal: AbortSignal.timeout(4000) });
    if (sResp.ok) {
      const sData = (await sResp.json()) as {
        query?: { search?: Array<{ title?: string; snippet?: string }> };
      };
      const hits = (sData.query?.search || []).filter((hit) => hit.title);
      if (hits.length > 0) {
        const stripHtml = (html: string) =>
          html
            .replace(/<[^>]+>/g, '')
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&')
            .replace(/&#39;/g, "'")
            .trim();
        const topTitle = String(hits[0].title);
        let summary = stripHtml(String(hits[0].snippet || ''));
        let topUrl = `https://pt.wikipedia.org/wiki/${encodeURIComponent(topTitle.replace(/ /g, '_'))}`;
        try {
          const sumResp = await fetch(
            `https://pt.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle.replace(/ /g, '_'))}`,
            { signal: AbortSignal.timeout(3500) }
          );
          if (sumResp.ok) {
            const sumData = (await sumResp.json()) as {
              extract?: string;
              content_urls?: { desktop?: { page?: string } };
            };
            if (sumData.extract) {
              summary = sumData.extract;
              topUrl = sumData.content_urls?.desktop?.page || topUrl;
            }
          }
        } catch {
          // mantém o snippet da busca
        }
        return {
          source: 'Wikipedia PT-BR (busca)',
          timestamp: new Date().toISOString(),
          summary: summary || topTitle,
          items: hits.map((hit, index) => {
            const title = String(hit.title);
            return {
              label: title,
              value:
                index === 0
                  ? summary || stripHtml(String(hit.snippet || ''))
                  : stripHtml(String(hit.snippet || '')),
              url: `https://pt.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
            };
          }),
        };
      }
    }
  } catch {
    // tenta DuckDuckGo abaixo
  }

  try {
    const ddgUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(clean)}&format=json&no_html=1&skip_disambig=1`;
    const dResp = await fetch(ddgUrl, { signal: AbortSignal.timeout(3500) });
    if (dResp.ok) {
      const dData = (await dResp.json()) as {
        Heading?: string;
        AbstractText?: string;
        AbstractURL?: string;
      };
      if (dData.AbstractText) {
        return {
          source: 'DuckDuckGo Instant Answer',
          timestamp: new Date().toISOString(),
          summary: dData.AbstractText,
          items: [
            {
              label: dData.Heading || clean,
              value: dData.AbstractText,
              url: dData.AbstractURL,
            },
          ],
        };
      }
    }
  } catch {
    // sem resultado web
  }

  return null;
}

export async function fetchBcbPtaxSnapshot(date = new Date()): Promise<DomainDataCard> {
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const yyyy = date.getFullYear();
  const dateStr = `${mm}-${dd}-${yyyy}`;
  const url = `https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoDolarDia(dataCotacao=@d)?@d='${dateStr}'&$top=1&$format=json`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!resp.ok) throw new Error(`BCB PTAX retornou HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    value?: Array<{ cotacaoCompra?: number; cotacaoVenda?: number; dataHoraCotacao?: string }>;
  };
  const row = data.value?.[0];
  const venda = row?.cotacaoVenda;
  return {
    source: 'Banco Central do Brasil (PTAX)',
    timestamp: row?.dataHoraCotacao || dateStr,
    summary: venda
      ? `Dólar PTAX oficial (venda): R$ ${venda.toFixed(4)}.`
      : 'Cotação PTAX ainda não publicada hoje (feriado/fim de semana).',
    items: [{ label: 'PTAX Venda', value: venda ? `R$ ${venda.toFixed(4)}` : 'Indisponível' }],
  };
}

export async function fetchGoogleCalendarEvents(
  accessToken: string,
  maxResults = 5
): Promise<DomainDataCard> {
  if (!accessToken.trim()) throw new Error('Token OAuth2 do Google Calendar não configurado.');
  const nowIso = encodeURIComponent(new Date().toISOString());
  const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${nowIso}&maxResults=${maxResults}&singleEvents=true&orderBy=startTime`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(6000),
  });
  if (!resp.ok) throw new Error(`Google Calendar retornou HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    items?: Array<{ summary?: string; start?: { dateTime?: string; date?: string }; htmlLink?: string }>;
  };
  const items = (data.items || []).map((ev) => ({
    label: (ev.start?.dateTime || ev.start?.date || '').slice(0, 16),
    value: ev.summary || 'Compromisso',
    url: ev.htmlLink,
  }));
  return {
    source: 'Google Calendar',
    timestamp: new Date().toISOString(),
    summary: items.length > 0 ? `Você tem ${items.length} próximo(s) compromisso(s).` : 'Agenda livre.',
    items,
  };
}

export async function sendDiscordWebhookMessage(
  webhookUrl: string,
  content: string
): Promise<{ ok: boolean; status: number }> {
  if (!webhookUrl.startsWith('https://discord.com/api/webhooks/')) {
    throw new Error('URL de webhook Discord inválida.');
  }
  const resp = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: content.slice(0, 1900) }),
    signal: AbortSignal.timeout(5000),
  });
  return { ok: resp.ok || resp.status === 204, status: resp.status };
}

export async function sendSlackWebhookMessage(
  webhookUrl: string,
  text: string
): Promise<{ ok: boolean; status: number }> {
  if (!webhookUrl.startsWith('https://hooks.slack.com/services/')) {
    throw new Error('URL de webhook Slack inválida.');
  }
  const resp = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: text.slice(0, 3000) }),
    signal: AbortSignal.timeout(5000),
  });
  return { ok: resp.ok, status: resp.status };
}

export class ProactivityEngine {
  private readonly seenKeys = new Map<string, number>();

  constructor(
    private readonly quietStartHour = 22,
    private readonly quietEndHour = 7,
    private readonly dedupWindowMs = 30 * 60_000
  ) {}

  public isQuietHour(hour: number): boolean {
    if (this.quietStartHour > this.quietEndHour) {
      return hour >= this.quietStartHour || hour < this.quietEndHour;
    }
    return hour >= this.quietStartHour && hour < this.quietEndHour;
  }

  public shouldEmitAlert(
    dedupKey: string,
    severity: 'info' | 'warning' | 'critical',
    nowMs = Date.now(),
    currentHour = new Date(nowMs).getHours()
  ): { emit: boolean; reason?: string } {
    if (severity !== 'critical' && this.isQuietHour(currentHour)) {
      return { emit: false, reason: 'Horário de silêncio ativo.' };
    }
    const last = this.seenKeys.get(dedupKey);
    if (last !== undefined && nowMs - last < this.dedupWindowMs) {
      return { emit: false, reason: 'Alerta deduplicado na janela recente.' };
    }
    this.seenKeys.set(dedupKey, nowMs);
    return { emit: true };
  }
}

export async function fetchGmailRecentMessages(
  accessToken: string,
  maxResults = 5
): Promise<DomainDataCard> {
  if (!accessToken.trim()) throw new Error('Token OAuth2 do Gmail não configurado.');
  const listResp = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}`,
    { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(6000) }
  );
  if (!listResp.ok) throw new Error(`Gmail API retornou HTTP ${listResp.status}`);
  const listData = (await listResp.json()) as { messages?: Array<{ id: string }> };
  const ids = listData.messages || [];
  return {
    source: 'Gmail API',
    timestamp: new Date().toISOString(),
    summary: `Encontrados ${ids.length} e-mail(s) recente(s) na caixa de entrada.`,
    items: ids.map((m, idx) => ({ label: `E-mail ${idx + 1}`, value: `ID ${m.id}` })),
  };
}

export async function fetchOutlookRecentEmails(
  accessToken: string,
  maxResults = 5
): Promise<DomainDataCard> {
  if (!accessToken.trim()) throw new Error('Token OAuth2 do Microsoft Graph não configurado.');
  const resp = await fetch(
    `https://graph.microsoft.com/v1.0/me/messages?$top=${maxResults}&$select=subject,from`,
    { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(6000) }
  );
  if (!resp.ok) throw new Error(`Microsoft Graph retornou HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    value?: Array<{ subject?: string; from?: { emailAddress?: { name?: string } } }>;
  };
  const items = (data.value || []).map((m) => ({
    label: m.from?.emailAddress?.name || 'Remetente',
    value: m.subject || 'Sem assunto',
  }));
  return {
    source: 'Microsoft Outlook (Graph API)',
    timestamp: new Date().toISOString(),
    summary: `${items.length} e-mail(s) recente(s) no Outlook.`,
    items,
  };
}

export async function sendWhatsAppMessage24h(
  phoneNumberId: string,
  accessToken: string,
  toPhone: string,
  bodyText: string
): Promise<{ ok: boolean; status: number }> {
  if (!phoneNumberId || !accessToken || !toPhone) {
    throw new Error('Credenciais ou destinatário do WhatsApp Cloud API incompletos.');
  }
  const resp = await fetch(
    `https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: toPhone.replace(/[^0-9]/g, ''),
        type: 'text',
        text: { body: bodyText.slice(0, 1024) },
      }),
      signal: AbortSignal.timeout(6000),
    }
  );
  return { ok: resp.ok, status: resp.status };
}

export async function fetchMetaProfessionalInsights(
  igUserId: string,
  accessToken: string
): Promise<DomainDataCard> {
  if (!igUserId || !accessToken) {
    throw new Error('ID profissional e token Meta Graph API obrigatórios.');
  }
  const resp = await fetch(
    `https://graph.facebook.com/v20.0/${encodeURIComponent(igUserId)}?fields=username,followers_count,media_count&access_token=${encodeURIComponent(accessToken)}`,
    { signal: AbortSignal.timeout(6000) }
  );
  if (!resp.ok) throw new Error(`Meta Graph API retornou HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    username?: string;
    followers_count?: number;
    media_count?: number;
  };
  return {
    source: 'Meta Graph API (Profissional)',
    timestamp: new Date().toISOString(),
    summary: `@${data.username || igUserId}: ${data.followers_count ?? '--'} seguidores • ${data.media_count ?? '--'} publicações.`,
    items: [
      { label: 'Seguidores', value: String(data.followers_count ?? '--') },
      { label: 'Publicações', value: String(data.media_count ?? '--') },
    ],
  };
}
