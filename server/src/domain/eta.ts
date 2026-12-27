import { config } from '../config.js';
import type { City } from '../schemas.js';

const cityCenters: Record<City, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const earthRadiusKm = 6371;
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadiusKm * Math.asin(Math.sqrt(a));
}

export function travelMinutes(
  restaurantLat: number,
  restaurantLng: number,
  city: string,
): number {
  const center = cityCenters[city as City] ?? cityCenters.Bengaluru;
  const km = haversineKm(restaurantLat, restaurantLng, center.lat, center.lng);
  return Math.max(1, Math.ceil(km / config.travelKmPerMinute));
}

export function etaMinutes(
  maxPrepMinutes: number,
  restaurantLat: number,
  restaurantLng: number,
  city: string,
): number {
  return maxPrepMinutes + travelMinutes(restaurantLat, restaurantLng, city);
}
