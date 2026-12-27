import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { datasetDir } from '../config.js';
import { closePool, withTransaction } from './pool.js';

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

function readJson<T>(filename: string): T[] {
  const raw = readFileSync(path.join(datasetDir, filename), 'utf8');
  return JSON.parse(raw) as T[];
}

export async function seedDataset(): Promise<{ restaurants: number; dishes: number }> {
  const restaurants = readJson<RestaurantRow>('restaurants.json');
  const dishes = readJson<DishRow>('dishes.json');

  await withTransaction(async (client) => {
    await client.query(
      `
      INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
      SELECT r->>'id', r->>'name', r->>'city', r->>'cuisine', r->>'description',
             (r->>'lat')::double precision, (r->>'lng')::double precision,
             (r->>'rating')::double precision, r->>'open_hours', (r->>'is_open')::boolean,
             (r->>'price_band')::integer
      FROM jsonb_array_elements($1::jsonb) AS r
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        city = EXCLUDED.city,
        cuisine = EXCLUDED.cuisine,
        description = EXCLUDED.description,
        lat = EXCLUDED.lat,
        lng = EXCLUDED.lng,
        rating = EXCLUDED.rating,
        open_hours = EXCLUDED.open_hours,
        is_open = EXCLUDED.is_open,
        price_band = EXCLUDED.price_band
      `,
      [JSON.stringify(restaurants)],
    );

    await client.query(
      `
      INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
      SELECT d->>'id', d->>'restaurant_id', d->>'name', d->>'veg_type',
             (d->>'jain_friendly')::boolean, (d->>'spice_level')::integer,
             ARRAY(SELECT jsonb_array_elements_text(d->'allergens')),
             (d->>'price')::integer, (d->>'prep_minutes')::integer,
             (d->>'rating')::double precision
      FROM jsonb_array_elements($1::jsonb) AS d
      ON CONFLICT (id) DO UPDATE SET
        restaurant_id = EXCLUDED.restaurant_id,
        name = EXCLUDED.name,
        veg_type = EXCLUDED.veg_type,
        jain_friendly = EXCLUDED.jain_friendly,
        spice_level = EXCLUDED.spice_level,
        allergens = EXCLUDED.allergens,
        price = EXCLUDED.price,
        prep_minutes = EXCLUDED.prep_minutes,
        rating = EXCLUDED.rating
      `,
      [JSON.stringify(dishes)],
    );
  });

  return { restaurants: restaurants.length, dishes: dishes.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  seedDataset()
    .then((seeded) => {
      console.log('Seeded:', seeded.restaurants, 'restaurants,', seeded.dishes, 'dishes');
      return closePool();
    })
    .catch(async (error) => {
      console.error(error);
      await closePool();
      process.exitCode = 1;
    });
}
