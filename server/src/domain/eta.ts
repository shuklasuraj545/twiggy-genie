import { config } from '../config.js';
import { DomainError } from './errors.js';

export const CITIES = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'] as const;
export type City = (typeof CITIES)[number];

export const CITY_DEFAULT_POINTS: Record<City, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871 },
  Chennai: { lat: 13.06893, lng: 80.27467 },
  Delhi: { lat: 28.62248, lng: 77.21457 },
  Hyderabad: { lat: 17.38923, lng: 78.48036 },
  Mumbai: { lat: 19.05897, lng: 72.87822 },
  Pune: { lat: 18.51159, lng: 73.87447 },
};

const CITY_LOOKUP: Record<string, City> = {
  bengaluru: 'Bengaluru',
  bangalore: 'Bengaluru',
  chennai: 'Chennai',
  delhi: 'Delhi',
  hyderabad: 'Hyderabad',
  mumbai: 'Mumbai',
  pune: 'Pune',
};

export function normalizeCity(input: string): City {
  const key = input.trim().toLowerCase();
  const city = CITY_LOOKUP[key];
  if (!city) {
    throw new DomainError('VALIDATION_ERROR', `Unsupported city: "${input}"`, { city: input });
  }
  return city;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function computeTravelMinutes(
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number,
): number {
  const km = haversineKm(userLat, userLng, restLat, restLng);
  return Math.ceil(((km * 1.3) / 20) * 60);
}

export function computeEtaMinutes(maxPrepMinutes: number, travelMinutes: number): number {
  return maxPrepMinutes + travelMinutes;
}

function parseHhMm(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  return h * 60 + m;
}

export function getIstMinutesOfDay(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return (hour % 24) * 60 + minute;
}

export function isRestaurantOpen(
  restaurant: { isOpen: boolean; openHours: string },
  now: Date = new Date(),
  enforceOpenHours: boolean = config.ENFORCE_OPEN_HOURS,
): boolean {
  if (!restaurant.isOpen) {
    return false;
  }
  if (!enforceOpenHours) {
    return true;
  }
  const [startStr, endStr] = restaurant.openHours.split('-');
  if (!startStr || !endStr) {
    return true;
  }
  const startMin = parseHhMm(startStr);
  const endMin = parseHhMm(endStr);
  const currentMin = getIstMinutesOfDay(now);

  if (startMin <= endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Overnight range (e.g. 18:00-02:00)
  return currentMin >= startMin || currentMin < endMin;
}
