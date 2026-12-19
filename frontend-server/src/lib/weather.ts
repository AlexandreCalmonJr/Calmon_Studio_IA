/**
 * Clima atual do Modo Live via Open-Meteo (sem chave).
 *
 * Coordenadas de Serpins, Portugal (mesma localização mostrada no HUD). A CSP
 * do app já libera `api.open-meteo.com`.
 */

export interface LiveWeather {
  temperature: number;
  description: string;
  humidity: number;
  wind: number;
}

/** Códigos WMO → descrição curta em português. */
const WEATHER_CODES: Record<number, string> = {
  0: 'Céu limpo',
  1: 'Predominantemente limpo',
  2: 'Parcialmente nublado',
  3: 'Nublado',
  45: 'Nevoeiro',
  48: 'Nevoeiro com geada',
  51: 'Chuvisco leve',
  53: 'Chuvisco',
  55: 'Chuvisco forte',
  61: 'Chuva leve',
  63: 'Chuva',
  65: 'Chuva forte',
  71: 'Neve leve',
  73: 'Neve',
  75: 'Neve forte',
  80: 'Aguaceiros leves',
  81: 'Aguaceiros',
  82: 'Aguaceiros fortes',
  95: 'Trovoada',
  96: 'Trovoada com granizo',
  99: 'Trovoada forte com granizo',
};

interface OpenMeteoResponse {
  current?: {
    temperature_2m?: number;
    relative_humidity_2m?: number;
    wind_speed_10m?: number;
    weather_code?: number;
  };
}

export async function fetchLiveWeather(): Promise<LiveWeather> {
  const url =
    'https://api.open-meteo.com/v1/forecast?latitude=40.15&longitude=-8.2' +
    '&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code' +
    '&timezone=Europe%2FLisbon';
  const res = await fetch(url);
  if (!res.ok) throw new Error(`clima indisponível (HTTP ${res.status})`);
  const data = (await res.json()) as OpenMeteoResponse;
  const current = data.current || {};
  return {
    temperature: Math.round(Number(current.temperature_2m ?? 0)),
    description: WEATHER_CODES[Number(current.weather_code)] || 'Sem dados',
    humidity: Math.round(Number(current.relative_humidity_2m ?? 0)),
    wind: Math.round(Number(current.wind_speed_10m ?? 0)),
  };
}
