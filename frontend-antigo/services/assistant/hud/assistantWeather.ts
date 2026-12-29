import { getAccountStorageKey } from '../../security/accountScope';

export const WEATHER_CITY_STORAGE_KEY = 'calmon_assistant_weather_city';

const DEFAULT_WEATHER_POINT = {
  latitude: -23.55,
  longitude: -46.63,
  label: 'São Paulo',
};

const GENERIC_CITY_TOKENS = new Set([
  'aqui',
  'hoje',
  'agora',
  'amanha',
  'amanhã',
  'minha cidade',
  'minha regiao',
  'minha região',
]);

export function getStoredWeatherCity(): string {
  try {
    return (localStorage.getItem(getAccountStorageKey(WEATHER_CITY_STORAGE_KEY)) || '').trim();
  } catch {
    return '';
  }
}

export function saveStoredWeatherCity(city: string): void {
  try {
    const clean = city.trim();
    const key = getAccountStorageKey(WEATHER_CITY_STORAGE_KEY);
    if (clean) {
      localStorage.setItem(key, clean);
    } else {
      localStorage.removeItem(key);
    }
    window.dispatchEvent(new Event('calmon_hud_prefs_changed'));
  } catch {
    // ignore
  }
}

export function extractWeatherCityFromPrompt(prompt: string): string | null {
  const match = /\b(?:clima|previs[aã]o(?:\s+do\s+tempo)?|tempo(?:\s+agora)?)\s+(?:em|de|no|na|para)\s+([^?!.,;\n]+)/i.exec(
    prompt || '',
  );
  if (!match) return null;
  const candidate = match[1]
    .replace(/\b(hoje|agora|amanh[aã])\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!candidate || GENERIC_CITY_TOKENS.has(candidate.toLowerCase())) return null;
  return candidate;
}

async function geocodeCity(
  city: string,
): Promise<{ latitude: number; longitude: number; label: string } | null> {
  try {
    const res = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=pt&format=json`,
      { signal: AbortSignal.timeout(4000) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      results?: Array<{ latitude: number; longitude: number; name?: string; admin1?: string }>;
    };
    const first = data.results?.[0];
    if (!first || typeof first.latitude !== 'number' || typeof first.longitude !== 'number') {
      return null;
    }
    const label = [first.name, first.admin1].filter(Boolean).join(', ') || city;
    return { latitude: first.latitude, longitude: first.longitude, label };
  } catch {
    return null;
  }
}

function getBrowserCoordinates(): Promise<{ latitude: number; longitude: number } | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 3500, maximumAge: 300_000 },
    );
  });
}

export interface AssistantWeatherSnapshot {
  temperature: number;
  windspeed?: number;
  locationLabel: string;
}

/**
 * Resolve o clima atual usando:
 * 1) cidade citada no comando; 2) cidade salva nas configurações;
 * 3) geolocalização do navegador; 4) fallback São Paulo.
 */
export async function fetchCurrentWeatherForAssistant(
  explicitCity?: string | null,
): Promise<AssistantWeatherSnapshot | null> {
  const city = (explicitCity || '').trim() || getStoredWeatherCity();
  let point: { latitude: number; longitude: number; label: string } | null = null;

  if (city) {
    point = await geocodeCity(city);
  } else {
    const coords = await getBrowserCoordinates();
    if (coords) {
      point = { ...coords, label: 'sua localização' };
    }
  }

  const resolved = point || DEFAULT_WEATHER_POINT;
  try {
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${resolved.latitude}&longitude=${resolved.longitude}&current_weather=true`,
      { signal: AbortSignal.timeout(4000) },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      current_weather?: { temperature?: number; windspeed?: number };
    };
    const temp = json.current_weather?.temperature;
    if (typeof temp !== 'number') return null;
    return {
      temperature: temp,
      windspeed: json.current_weather?.windspeed,
      locationLabel: resolved.label,
    };
  } catch {
    return null;
  }
}
