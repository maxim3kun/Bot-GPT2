// Real weather outside Maxime's window (Breteuil/Amiens, Picardie),
// from Open-Meteo: free, no API key, CORS-friendly. Cached in memory
// (shared by every component) and in localStorage; any failure falls
// back to a sky derived from the Europe/Paris hour alone, so the
// window always shows a plausible sky.

export type LiveWeatherKind = 'clear' | 'cloudy' | 'rain' | 'snow' | 'fog' | 'storm';

export interface LiveWeather {
  kind: LiveWeatherKind;
  isDay: boolean;
  /** 0..1 */
  cloudCover: number;
  temperatureC: number | null;
  /** True when this came from the hour-only fallback, not the API. */
  estimated: boolean;
}

export const LIVE_WEATHER_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=49.89&longitude=2.30'
  + '&current=temperature_2m,weather_code,is_day,cloud_cover,precipitation'
  + '&timezone=Europe%2FParis';

const CACHE_KEY = 'maximegpt-live-weather-v1';
const CACHE_TTL_MS = 20 * 60_000;

/** WMO weather codes (Open-Meteo `weather_code`) to a renderable kind. */
export function weatherKindFromWmoCode(code: number): LiveWeatherKind {
  if (code === 0 || code === 1) return 'clear';
  if (code === 2 || code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 71 && code <= 77) return 'snow';
  if (code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  // Drizzle (51-57), rain (61-67), showers (80-82): all read as rain.
  return 'rain';
}

export function parisHourAt(date: Date = new Date()): number {
  try {
    const hour = Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Paris',
      hour: 'numeric',
      hourCycle: 'h23',
    }).format(date));
    return Number.isFinite(hour) ? hour % 24 : date.getHours();
  } catch {
    return date.getHours();
  }
}

/** Hour-only sky when the API is unreachable: day, dusk-ish, night. */
export function fallbackWeather(date: Date = new Date()): LiveWeather {
  const hour = parisHourAt(date);
  const isDay = hour >= 8 && hour < 19;
  return {
    kind: isDay ? 'cloudy' : 'clear',
    isDay,
    cloudCover: isDay ? 0.8 : 0.15,
    temperatureC: null,
    estimated: true,
  };
}

export function parseOpenMeteo(payload: unknown): LiveWeather | null {
  const current = (payload as { current?: Record<string, unknown> } | null)?.current;
  if (!current || typeof current !== 'object') return null;
  const code = Number(current.weather_code);
  if (!Number.isFinite(code)) return null;
  const cloud = Number(current.cloud_cover);
  const temperature = Number(current.temperature_2m);
  return {
    kind: weatherKindFromWmoCode(code),
    isDay: Number(current.is_day) === 1,
    cloudCover: Number.isFinite(cloud) ? Math.min(1, Math.max(0, cloud / 100)) : 0.5,
    temperatureC: Number.isFinite(temperature) ? temperature : null,
    estimated: false,
  };
}

/** What he murmurs at the window, matching the sky he is looking at. */
export function weatherThought(weather: LiveWeather): { fr: string; en: string } {
  switch (weather.kind) {
    case 'rain':
      return { fr: 'Il pleut dehors… on est bien au chaud.', en: 'It’s raining outside… cosy in here.' };
    case 'storm':
      return { fr: 'Quel orage dehors !', en: 'What a storm outside!' };
    case 'snow':
      return { fr: 'Il neige ! C’est tout blanc dehors.', en: 'It’s snowing! Everything is white.' };
    case 'fog':
      return { fr: 'Brouillard sur la Picardie ce matin…', en: 'Fog over Picardy today…' };
    case 'cloudy':
      return weather.isDay
        ? { fr: 'Ciel bien couvert aujourd’hui.', en: 'A very grey sky today.' }
        : { fr: 'Les nuages cachent les étoiles ce soir…', en: 'Clouds are hiding the stars tonight…' };
    default:
      return weather.isDay
        ? { fr: 'Beau ciel bleu dehors !', en: 'Lovely blue sky outside!' }
        : { fr: 'Le ciel est joli ce soir…', en: 'The sky looks lovely tonight…' };
  }
}

let memoryCache: { weather: LiveWeather; at: number } | null = null;
let inFlight: Promise<LiveWeather> | null = null;

function readStoredCache(): { weather: LiveWeather; at: number } | null {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { weather?: LiveWeather; at?: number };
    if (!parsed.weather || typeof parsed.at !== 'number') return null;
    return { weather: parsed.weather, at: parsed.at };
  } catch {
    return null;
  }
}

/**
 * Current weather, cached for 20 minutes across components and page
 * loads. Never rejects: failures resolve to the hour-only fallback
 * (or the last known weather when one exists).
 */
export function fetchLiveWeather(): Promise<LiveWeather> {
  const now = Date.now();
  if (memoryCache && now - memoryCache.at < CACHE_TTL_MS) {
    return Promise.resolve(memoryCache.weather);
  }
  if (typeof window !== 'undefined') {
    const stored = readStoredCache();
    if (stored && now - stored.at < CACHE_TTL_MS) {
      memoryCache = stored;
      return Promise.resolve(stored.weather);
    }
  }
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 6_000);
      const response = await fetch(LIVE_WEATHER_URL, { signal: controller.signal });
      window.clearTimeout(timer);
      if (!response.ok) throw new Error(`weather ${response.status}`);
      const weather = parseOpenMeteo(await response.json());
      if (!weather) throw new Error('weather payload');
      memoryCache = { weather, at: Date.now() };
      try {
        window.localStorage.setItem(CACHE_KEY, JSON.stringify(memoryCache));
      } catch { /* private mode: memory cache still applies */ }
      return weather;
    } catch {
      return memoryCache?.weather ?? fallbackWeather();
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}
