import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { datasetDir } from '../config.js';
import { app, bearer, closeTestDatabase, initTestDatabase, resetUsers, signup } from './helpers.js';

interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  is_open: boolean;
  price_band: number;
  eta_minutes: number;
}

interface Dish {
  id: string;
  restaurant_id: string;
  veg_type: string;
  prep_minutes: number;
}

const restaurants = JSON.parse(
  readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf8'),
) as Restaurant[];
const dishes = JSON.parse(readFileSync(path.join(datasetDir, 'dishes.json'), 'utf8')) as Dish[];

const cityCenters: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

function expectedEta(restaurant: Restaurant, city: string): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const center = cityCenters[city]!;
  const a =
    Math.sin(rad(center.lat - restaurant.lat) / 2) ** 2 +
    Math.cos(rad(restaurant.lat)) *
      Math.cos(rad(center.lat)) *
      Math.sin(rad(center.lng - restaurant.lng) / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(a));
  const travel = Math.max(1, Math.ceil(km / 0.5));
  const maxPrep = Math.max(
    ...dishes.filter((d) => d.restaurant_id === restaurant.id).map((d) => d.prep_minutes),
  );
  return maxPrep + travel;
}

beforeAll(initTestDatabase);
beforeEach(resetUsers);
afterAll(closeTestDatabase);

describe('Restaurant search and menus', () => {
  it('returns all 120 restaurants with dataset fields and derived ETA', async () => {
    const account = await signup({ city: 'Bengaluru' });
    const res = await request(app).get('/api/restaurants').set('Authorization', bearer(account.token));
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(120);
    expect(res.body.restaurants).toHaveLength(120);

    const r001 = res.body.restaurants.find((r: Restaurant) => r.id === 'R001');
    const datasetR001 = restaurants.find((r) => r.id === 'R001')!;
    expect(r001.name).toBe(datasetR001.name);
    expect(r001.city).toBe(datasetR001.city);
    expect(r001.cuisine).toBe(datasetR001.cuisine);
    expect(r001.description).toBe(datasetR001.description);
    expect(r001.is_open).toBe(true);
    expect(r001.eta_minutes).toBe(expectedEta(datasetR001, 'Bengaluru'));
  });

  it('filters by city, cuisine, veg, price band, rating, open status and ETA', async () => {
    const account = await signup({ city: 'Bengaluru' });
    const auth = bearer(account.token);

    const cityRes = await request(app)
      .get('/api/restaurants?city=Mumbai')
      .set('Authorization', auth);
    expect(cityRes.status).toBe(200);
    expect(cityRes.body.count).toBe(20);
    expect(cityRes.body.restaurants.every((r: Restaurant) => r.city === 'Mumbai')).toBe(true);

    const cuisineRes = await request(app)
      .get('/api/restaurants?cuisine=Street Food&city=Delhi')
      .set('Authorization', auth);
    expect(cuisineRes.status).toBe(200);
    expect(cuisineRes.body.count).toBeGreaterThan(0);
    expect(
      cuisineRes.body.restaurants.every(
        (r: Restaurant) => r.cuisine === 'Street Food' && r.city === 'Delhi',
      ),
    ).toBe(true);

    const vegRes = await request(app)
      .get('/api/restaurants?veg=true&limit=120')
      .set('Authorization', auth);
    expect(vegRes.body.count).toBeGreaterThan(0);
    for (const r of vegRes.body.restaurants) {
      expect(dishes.some((d) => d.restaurant_id === r.id && d.veg_type === 'veg')).toBe(true);
    }

    const priceRes = await request(app)
      .get('/api/restaurants?price_band=3&city=Pune')
      .set('Authorization', auth);
    expect(priceRes.body.restaurants.every((r: Restaurant) => r.price_band === 3)).toBe(true);

    const ratingRes = await request(app)
      .get('/api/restaurants?min_rating=4.5')
      .set('Authorization', auth);
    expect(ratingRes.body.restaurants.every((r: Restaurant) => r.rating >= 4.5)).toBe(true);

    const etaRes = await request(app)
      .get('/api/restaurants?max_eta_minutes=25&city=Bengaluru')
      .set('Authorization', auth);
    expect(etaRes.body.restaurants.every((r: Restaurant) => r.eta_minutes <= 25)).toBe(true);

    const openRes = await request(app)
      .get('/api/restaurants?open_only=true')
      .set('Authorization', auth);
    expect(openRes.body.count).toBe(111);
    const closedRes = await request(app)
      .get('/api/restaurants?open_only=false')
      .set('Authorization', auth);
    expect(closedRes.body.count).toBe(9);
  });

  it('returns exact 25-dish menu for R001 with per-user allowed flags', async () => {
    const account = await signup({ diet: 'jain', allergens: ['gluten'], city: 'Bengaluru' });
    const res = await request(app)
      .get('/api/restaurants/R001/menu')
      .set('Authorization', bearer(account.token));
    expect(res.status).toBe(200);
    expect(res.body.restaurant.id).toBe('R001');
    expect(res.body.dishes).toHaveLength(25);
    expect(res.body.dishes.map((d: { id: string }) => d.id)).toContain('D0001');

    const d0003 = res.body.dishes.find((d: { id: string }) => d.id === 'D0003');
    expect(d0003.allowed).toBe(false);
    expect(d0003.blocked_reasons).toContain('allergens:gluten');
    const d0005 = res.body.dishes.find((d: { id: string }) => d.id === 'D0005');
    expect(d0005.allowed).toBe(true);
    expect(d0005.blocked_reasons).toEqual([]);
  });

  it('rejects invalid search parameters', async () => {
    const account = await signup();
    const res = await request(app)
      .get('/api/restaurants?price_band=9')
      .set('Authorization', bearer(account.token));
    expect(res.status).toBe(400);
  });
});
