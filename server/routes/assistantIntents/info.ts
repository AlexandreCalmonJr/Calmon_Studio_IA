import { parseRssHeadlines, runAgentWebSearchFallback } from '../../integrations/domainConnectors.ts';

const USER_AGENT = 'CalmonStudio/3.2 (assistente pessoal; +https://github.com/calmon)';

export async function fetchJson(url: string, timeoutMs = 7000): Promise<any | null> {
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

export async function fetchText(url: string, timeoutMs = 7000): Promise<string | null> {
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

export interface GeoPoint {
  label: string;
  latitude: number;
  longitude: number;
}

const DEFAULT_POINT: GeoPoint = { label: 'São Paulo, Brasil', latitude: -23.5505, longitude: -46.6333 };

export async function geocodePlace(query: string): Promise<GeoPoint | null> {
  const clean = String(query || '').trim();
  if (!clean) return null;
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=pt-BR&q=${encodeURIComponent(
    clean
  )}`;
  const data = await fetchJson(url, 8000);
  if (!Array.isArray(data) || data.length === 0) return null;
  const first = data[0] as { lat?: string; lon?: string; display_name?: string };
  const latitude = Number(first.lat);
  const longitude = Number(first.lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return {
    label: String(first.display_name || clean).split(',').slice(0, 3).join(',').trim(),
    latitude,
    longitude,
  };
}

export async function reverseGeocode(latitude: number, longitude: number): Promise<GeoPoint | null> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=json&accept-language=pt-BR&lat=${latitude}&lon=${longitude}`;
  const data = await fetchJson(url, 8000);
  const display = data?.display_name ? String(data.display_name) : '';
  if (!display) return null;
  return { label: display.split(',').slice(0, 3).join(',').trim(), latitude, longitude };
}

export async function getIpLocation(): Promise<GeoPoint | null> {
  const viaIpApi = await fetchJson('https://ipapi.co/json/', 6000);
  if (viaIpApi && Number.isFinite(Number(viaIpApi.latitude)) && Number.isFinite(Number(viaIpApi.longitude))) {
    return {
      label: [viaIpApi.city, viaIpApi.region, viaIpApi.country_name].filter(Boolean).join(', '),
      latitude: Number(viaIpApi.latitude),
      longitude: Number(viaIpApi.longitude),
    };
  }
  const viaIpApiCom = await fetchJson('https://ip-api.com/json/?fields=status,country,regionName,city,lat,lon', 6000);
  if (viaIpApiCom?.status === 'success') {
    return {
      label: [viaIpApiCom.city, viaIpApiCom.regionName, viaIpApiCom.country].filter(Boolean).join(', '),
      latitude: Number(viaIpApiCom.lat),
      longitude: Number(viaIpApiCom.lon),
    };
  }
  return null;
}

export const WEATHER_CODE_PT: Record<number, string> = {
  0: 'céu limpo',
  1: 'principalmente limpo',
  2: 'parcialmente nublado',
  3: 'nublado',
  45: 'neblina',
  48: 'neblina com geada',
  51: 'garoa leve',
  53: 'garoa moderada',
  55: 'garoa intensa',
  61: 'chuva leve',
  63: 'chuva moderada',
  65: 'chuva forte',
  71: 'neve leve',
  73: 'neve moderada',
  75: 'neve forte',
  80: 'pancadas de chuva leves',
  81: 'pancadas de chuva moderadas',
  82: 'pancadas de chuva fortes',
  95: 'trovoada',
  96: 'trovoada com granizo',
  99: 'trovoada forte com granizo',
};

export interface WeatherReport {
  place: string;
  temperature: number;
  apparent: number;
  humidity: number;
  wind: number;
  description: string;
  daily: Array<{ date: string; min: number; max: number; rain: number; description: string }>;
}

export async function getWeather(location?: string): Promise<WeatherReport | null> {
  const point = (location ? await geocodePlace(location) : null) || DEFAULT_POINT;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${point.latitude}&longitude=${point.longitude}` +
    '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
    '&timezone=auto&forecast_days=3';
  const data = await fetchJson(url, 8000);
  if (!data?.current) return null;
  const current = data.current;
  const daily = data.daily || {};
  const days: WeatherReport['daily'] = [];
  for (let index = 0; index < (daily.time?.length || 0); index += 1) {
    days.push({
      date: String(daily.time[index]),
      min: Number(daily.temperature_2m_min?.[index] ?? 0),
      max: Number(daily.temperature_2m_max?.[index] ?? 0),
      rain: Number(daily.precipitation_probability_max?.[index] ?? 0),
      description: WEATHER_CODE_PT[Number(daily.weather_code?.[index])] || 'condição variável',
    });
  }
  return {
    place: point.label,
    temperature: Number(current.temperature_2m ?? 0),
    apparent: Number(current.apparent_temperature ?? 0),
    humidity: Number(current.relative_humidity_2m ?? 0),
    wind: Number(current.wind_speed_10m ?? 0),
    description: WEATHER_CODE_PT[Number(current.weather_code)] || 'condição variável',
    daily: days,
  };
}

export interface NewsReport {
  topic: string;
  items: Array<{ title: string; link: string }>;
  source: string;
}

export async function getNews(topic = ''): Promise<NewsReport | null> {
  const clean = String(topic || '').trim();
  const googleUrl = clean
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(clean)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`
    : 'https://g1.globo.com/rss/g1/';
  const xml = await fetchText(googleUrl, 7000);
  if (xml) {
    const items = parseRssHeadlines(xml, 6);
    if (items.length) {
      return {
        topic: clean || 'principais notícias',
        items,
        source: clean ? 'Google News RSS' : 'G1',
      };
    }
  }
  const fallback = await fetchText('https://g1.globo.com/rss/g1/tecnologia/', 7000);
  if (fallback) {
    const items = parseRssHeadlines(fallback, 5);
    if (items.length) {
      return { topic: clean || 'tecnologia', items, source: 'RSS G1 Tecnologia' };
    }
  }
  return null;
}

export interface MarketQuote {
  asset: string;
  label: string;
  price: number;
  changePercent: number | null;
  currency: string;
  source: string;
  updatedAt: string;
}

const CRYPTO_IDS: Record<string, string> = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  DOGE: 'dogecoin',
  ADA: 'cardano',
  XRP: 'ripple',
};

export async function getMarketQuote(asset: string): Promise<MarketQuote | null> {
  const upper = String(asset || '').toUpperCase();
  const now = new Date().toISOString();

  if (CRYPTO_IDS[upper]) {
    const data = await fetchJson(
      `https://api.coingecko.com/api/v3/simple/price?ids=${CRYPTO_IDS[upper]}&vs_currencies=brl,usd&include_24hr_change=true`,
      7000
    );
    const entry = data?.[CRYPTO_IDS[upper]];
    if (entry) {
      const price = Number(entry.brl ?? entry.usd ?? 0);
      return {
        asset: upper,
        label: upper,
        price,
        changePercent: Number.isFinite(Number(entry.brl_24h_change))
          ? Number(entry.brl_24h_change)
          : null,
        currency: entry.brl ? 'BRL' : 'USD',
        source: 'CoinGecko',
        updatedAt: now,
      };
    }
  }

  if (upper === 'USD' || upper === 'EUR' || upper === 'GBP' || upper === 'ARS' || upper === 'JPY') {
    const data = await fetchJson(
      `https://economia.awesomeapi.com.br/json/last/${upper}-BRL`,
      7000
    );
    const pair = `${upper}BRL`;
    const entry = data?.[pair];
    if (entry) {
      return {
        asset: upper,
        label: `${upper}/BRL`,
        price: Number(entry.bid ?? entry.ask ?? 0),
        changePercent: Number(entry.pctChange ?? 0) || null,
        currency: 'BRL',
        source: 'AwesomeAPI',
        updatedAt: now,
      };
    }
  }

  if (upper === 'IBOV') {
    const data = await fetchJson('https://brapi.dev/api/quote/%5EBVSP?range=1d&interval=1d', 7000);
    const result = data?.results?.[0];
    if (result) {
      return {
        asset: 'IBOV',
        label: 'Ibovespa',
        price: Number(result.regularMarketPrice ?? 0),
        changePercent: Number(result.regularMarketChangePercent ?? 0),
        currency: 'BRL',
        source: 'Brapi',
        updatedAt: now,
      };
    }
  }

  if (/^[A-Z]{3,6}\d{1,2}$/.test(upper)) {
    const data = await fetchJson(
      `https://brapi.dev/api/quote/${encodeURIComponent(upper)}?range=1mo&interval=1d`,
      7000
    );
    const result = data?.results?.[0];
    if (result) {
      return {
        asset: upper,
        label: String(result.longName || result.shortName || upper),
        price: Number(result.regularMarketPrice ?? 0),
        changePercent: Number(result.regularMarketChangePercent ?? 0),
        currency: String(result.currency || 'BRL'),
        source: 'Brapi',
        updatedAt: now,
      };
    }
  }

  return null;
}

/** Histórico de fechamentos para indicadores simples. */
export async function getMarketHistory(asset: string, days = 30): Promise<number[]> {
  const upper = String(asset || '').toUpperCase();
  if (CRYPTO_IDS[upper]) {
    const data = await fetchJson(
      `https://api.coingecko.com/api/v3/coins/${CRYPTO_IDS[upper]}/market_chart?vs_currency=brl&days=${days}&interval=daily`,
      8000
    );
    const prices = (data?.prices || []) as Array<[number, number]>;
    return prices.map((entry) => Number(entry[1])).filter((value) => Number.isFinite(value));
  }
  if (upper === 'USD' || upper === 'EUR') {
    const data = await fetchJson(
      `https://economia.awesomeapi.com.br/json/daily/${upper}-BRL/${days}`,
      8000
    );
    if (Array.isArray(data)) {
      return data
        .map((entry: { bid?: string }) => Number(entry.bid))
        .filter((value: number) => Number.isFinite(value))
        .reverse();
    }
  }
  if (/^[A-Z]{3,6}\d{1,2}$/.test(upper)) {
    const data = await fetchJson(
      `https://brapi.dev/api/quote/${encodeURIComponent(upper)}?range=3mo&interval=1d`,
      8000
    );
    const history = data?.results?.[0]?.historicalDataPrice as Array<{ close?: number }> | undefined;
    return (history || [])
      .map((entry) => Number(entry.close))
      .filter((value) => Number.isFinite(value));
  }
  return [];
}

export function simpleMovingAverage(values: number[], window: number): number | null {
  if (values.length < window) return null;
  const slice = values.slice(-window);
  return slice.reduce((sum, value) => sum + value, 0) / slice.length;
}

export function computeRsi(values: number[], period = 14): number | null {
  if (values.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let index = values.length - period; index < values.length; index += 1) {
    const delta = values[index] - values[index - 1];
    if (delta >= 0) gains += delta;
    else losses -= delta;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

export function supportResistance(values: number[]): { support: number; resistance: number } | null {
  if (values.length < 5) return null;
  const slice = values.slice(-20);
  return { support: Math.min(...slice), resistance: Math.max(...slice) };
}

export interface RouteEstimate {
  distanceKm: number;
  durationMin: number;
  origin: GeoPoint;
  destination: GeoPoint;
  mode: string;
}

export async function estimateRoute(
  origin: GeoPoint,
  destination: GeoPoint,
  mode = 'driving'
): Promise<RouteEstimate | null> {
  const profile = mode === 'walking' ? 'foot' : mode === 'cycling' ? 'bike' : 'driving';
  const url =
    `https://router.project-osrm.org/route/v1/${profile}/` +
    `${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}` +
    '?overview=false&alternatives=false';
  const data = await fetchJson(url, 9000);
  const route = data?.routes?.[0];
  if (!route) return null;
  return {
    distanceKm: Number(route.distance || 0) / 1000,
    durationMin: Number(route.duration || 0) / 60,
    origin,
    destination,
    mode: profile,
  };
}

export async function searchPlacesNear(
  query: string,
  near: GeoPoint
): Promise<Array<{ name: string; address: string; distanceKm: number | null }>> {
  const url =
    'https://nominatim.openstreetmap.org/search?format=json&limit=8&accept-language=pt-BR' +
    `&q=${encodeURIComponent(query)}&lat=${near.latitude}&lon=${near.longitude}&bounded=0`;
  const data = await fetchJson(url, 9000);
  if (!Array.isArray(data)) return [];
  return data.map((entry: { display_name?: string; lat?: string; lon?: string }) => {
    const latitude = Number(entry.lat);
    const longitude = Number(entry.lon);
    let distanceKm: number | null = null;
    if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
      distanceKm = haversineKm(near.latitude, near.longitude, latitude, longitude);
    }
    const display = String(entry.display_name || '').split(',');
    return {
      name: display[0]?.trim() || query,
      address: display.slice(1, 4).join(',').trim(),
      distanceKm,
    };
  });
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const earthRadius = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.sqrt(a));
}

export async function webSearch(query: string): Promise<{ summary: string; url?: string } | null> {
  const card = await runAgentWebSearchFallback(query);
  if (!card) return null;
  return { summary: card.summary, url: card.items?.[0]?.url };
}

export function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'variação indisponível';
  return `${value >= 0 ? '+' : ''}${value.toFixed(2).replace('.', ',')}%`;
}
