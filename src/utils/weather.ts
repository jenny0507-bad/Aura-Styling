import { Outfit, WardrobeItem } from '../types/wardrobe';

export type DayWeatherCondition =
  | 'Warm & Sunny'
  | 'Mild & Breezy'
  | 'Cool & Crisp'
  | 'Cold & Layered'
  | 'Rainy & Overcast';

export interface DayWeatherInfo {
  condition: DayWeatherCondition;
  tempMax?: number;
  tempMin?: number;
  source: 'forecast' | 'manual' | 'default';
}

export interface SavedLocation {
  name: string;
  latitude: number;
  longitude: number;
}

export const WEATHER_OPTIONS: DayWeatherCondition[] = [
  'Warm & Sunny',
  'Mild & Breezy',
  'Cool & Crisp',
  'Cold & Layered',
  'Rainy & Overcast',
];

export function mapConditionToStylistWeather(condition: DayWeatherCondition): string {
  switch (condition) {
    case 'Warm & Sunny':
      return 'Warm / Summer';
    case 'Mild & Breezy':
      return 'Mild / Spring';
    case 'Cool & Crisp':
      return 'Cool / Autumn';
    case 'Cold & Layered':
      return 'Cold / Winter';
    case 'Rainy & Overcast':
      return 'Rainy & Overcast';
  }
}

export function mapWmoCodeToCondition(code: number, tempMax: number): DayWeatherCondition {
  // Rain, drizzle, showers, thunderstorms
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) {
    return 'Rainy & Overcast';
  }
  // Snow / freezing
  if ((code >= 71 && code <= 77) || code === 85 || code === 86 || tempMax <= 10) {
    return 'Cold & Layered';
  }
  if (tempMax >= 26) {
    return 'Warm & Sunny';
  }
  if (tempMax >= 18) {
    return 'Mild & Breezy';
  }
  return 'Cool & Crisp';
}

export async function searchCityCoordinates(query: string): Promise<SavedLocation[]> {
  const res = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=5&language=en&format=json`
  );
  if (!res.ok) throw new Error('City search failed');
  const data = await res.json();
  if (!Array.isArray(data.results)) return [];
  return data.results.map((r: any) => ({
    name: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
    latitude: r.latitude,
    longitude: r.longitude,
  }));
}

export async function fetchDailyForecast(
  latitude: number,
  longitude: number
): Promise<Record<string, DayWeatherInfo>> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&daily=weathercode,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=14`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('Weather fetch failed');
  const data = await res.json();

  const result: Record<string, DayWeatherInfo> = {};
  const dates: string[] = data?.daily?.time || [];
  const codes: number[] = data?.daily?.weathercode || [];
  const maxTemps: number[] = data?.daily?.temperature_2m_max || [];
  const minTemps: number[] = data?.daily?.temperature_2m_min || [];

  dates.forEach((dateStr, idx) => {
    const tempMax = Math.round(maxTemps[idx] ?? 22);
    const tempMin = Math.round(minTemps[idx] ?? 15);
    const condition = mapWmoCodeToCondition(codes[idx] ?? 0, tempMax);
    result[dateStr] = {
      condition,
      tempMax,
      tempMin,
      source: 'forecast',
    };
  });

  return result;
}

export function toIsoDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getWeekDates(weekOffset = 0): {
  date: Date;
  dateKey: string;
  weekday: string;
  shortDay: string;
  dayNumber: number;
  monthShort: string;
  isToday: boolean;
}[] {
  const now = new Date();
  const todayKey = toIsoDateKey(now);
  // Compute Monday of the current week
  const jsDay = now.getDay(); // 0=Sun..6=Sat
  const diffToMonday = jsDay === 0 ? -6 : 1 - jsDay;

  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(now.getDate() + diffToMonday + weekOffset * 7);

  const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const shortNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const dateKey = toIsoDateKey(d);
    const w = d.getDay();
    return {
      date: d,
      dateKey,
      weekday: weekdayNames[w],
      shortDay: shortNames[w],
      dayNumber: d.getDate(),
      monthShort: monthNames[d.getMonth()],
      isToday: dateKey === todayKey,
    };
  });
}

export function scoreOutfitForWeather(
  outfit: Outfit,
  wardrobe: WardrobeItem[],
  condition: DayWeatherCondition
): { score: number; label: string } {
  const items = outfit.itemIds
    .map((id) => wardrobe.find((w) => w.id === id))
    .filter((x): x is WardrobeItem => Boolean(x));

  if (items.length === 0) {
    return { score: 0, label: `Scheduled for ${condition}` };
  }

  const text = items
    .map(
      (i) =>
        `${i.name} ${i.subcategory} ${i.material} ${(i.season || []).join(' ')}`.toLowerCase()
    )
    .join(' ');

  let score = 1;

  if (condition === 'Warm & Sunny') {
    if (/(linen|cotton|silk|sundress|slip|sandal|tank|camisole|skirt|summer|spring)/.test(text)) {
      score += 3;
    }
    if (/(wool|cashmere|coat|sweater|boot|winter)/.test(text)) {
      score -= 1;
    }
    return {
      score,
      label: score >= 3 ? 'Breathable for warm weather' : 'Light layers recommended',
    };
  }

  if (condition === 'Mild & Breezy') {
    if (/(blazer|shirt|trouser|jean|loafer|sneaker|dress|spring|all season)/.test(text)) {
      score += 3;
    }
    return {
      score,
      label: 'Well-balanced for mild weather',
    };
  }

  if (condition === 'Cool & Crisp') {
    if (/(blazer|knit|cardigan|jacket|trouser|jean|loafer|boot|autumn)/.test(text)) {
      score += 3;
    }
    return {
      score,
      label: score >= 3 ? 'Cozy structure for crisp air' : 'Add a light jacket or cardigan',
    };
  }

  if (condition === 'Cold & Layered') {
    if (/(wool|cashmere|coat|jacket|knit|sweater|blazer|boot|winter)/.test(text)) {
      score += 3;
    } else {
      score -= 1;
    }
    return {
      score,
      label: score >= 3 ? 'Warm layers for cold weather' : 'Pair with warm coat & closed shoes',
    };
  }

  // Rainy & Overcast
  if (/(blazer|jacket|trench|jean|trouser|boot|loafer|sneaker)/.test(text)) {
    score += 3;
  }
  if (/(sandal|silk|suede)/.test(text)) {
    score -= 1;
  }
  return {
    score,
    label: score >= 3 ? 'Practical picks for rainy skies' : 'Protect delicate fabrics from rain',
  };
}
