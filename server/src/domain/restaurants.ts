import type { z } from 'zod';
import { db, query, type Queryable } from '../db/pool.js';
import type { PublicUser } from '../auth/service.js';
import type { DishRow, RestaurantRow } from '../db/types.js';
import type { restaurantSearchSchema } from '../schemas.js';
import { ApiError, dishBlockedReasons } from './guardrails.js';
import { etaMinutes, travelMinutes } from './eta.js';

type SearchFilters = z.infer<typeof restaurantSearchSchema>;

interface RestaurantWithPrep extends RestaurantRow {
  max_prep_minutes: number;
}

export interface RestaurantSearchResult extends RestaurantRow {
  eta_minutes: number;
  travel_minutes: number;
  max_prep_minutes: number;
}

async function getRestaurantRow(db: Queryable, id: string): Promise<RestaurantRow> {
  const result = await db.query<RestaurantRow>('SELECT * FROM restaurants WHERE id = $1', [id]);
  const restaurant = result.rows[0];
  if (!restaurant) throw new ApiError(404, 'RESTAURANT_NOT_FOUND', `Restaurant ${id} not found`);
  return restaurant;
}

async function getMaxPrepMinutes(db: Queryable, id: string): Promise<number> {
  const result = await db.query<{ max_prep_minutes: number }>(
    'SELECT COALESCE(MAX(prep_minutes), 0)::integer AS max_prep_minutes FROM dishes WHERE restaurant_id = $1',
    [id],
  );
  return result.rows[0]?.max_prep_minutes ?? 0;
}

export async function searchRestaurants(
  user: PublicUser,
  filters: SearchFilters,
): Promise<RestaurantSearchResult[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  function add(param: unknown): string {
    params.push(param);
    return `$${params.length}`;
  }

  if (filters.city) conditions.push(`r.city = ${add(filters.city)}`);
  if (filters.cuisine) conditions.push(`r.cuisine ILIKE ${add(filters.cuisine)}`);
  if (filters.price_band !== undefined) conditions.push(`r.price_band = ${add(filters.price_band)}`);
  if (filters.min_rating !== undefined) conditions.push(`r.rating >= ${add(filters.min_rating)}`);
  if (filters.open_only === 'true') conditions.push('r.is_open = TRUE');
  if (filters.open_only === 'false') conditions.push('r.is_open = FALSE');
  if (filters.q) {
    const pattern = `%${filters.q}%`;
    conditions.push(`(r.name ILIKE ${add(pattern)} OR r.cuisine ILIKE ${add(pattern)})`);
  }
  if (filters.veg === 'true') {
    conditions.push("EXISTS (SELECT 1 FROM dishes vd WHERE vd.restaurant_id = r.id AND vd.veg_type = 'veg')");
  }
  if (filters.veg === 'false') {
    conditions.push("EXISTS (SELECT 1 FROM dishes vd WHERE vd.restaurant_id = r.id AND vd.veg_type <> 'veg')");
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await query<RestaurantWithPrep>(
    `SELECT r.*, COALESCE(MAX(d.prep_minutes), 0)::integer AS max_prep_minutes
     FROM restaurants r
     LEFT JOIN dishes d ON d.restaurant_id = r.id
     ${where}
     GROUP BY r.id
     ORDER BY r.rating DESC, r.id`,
    params,
  );

  const destinationCity = filters.city || user.city || '';
  const withEta: RestaurantSearchResult[] = result.rows.map((row) => {
    const city = destinationCity || row.city;
    const travel = travelMinutes(row.lat, row.lng, city);
    return {
      ...row,
      travel_minutes: travel,
      eta_minutes: etaMinutes(row.max_prep_minutes, row.lat, row.lng, city),
    };
  });

  const filtered =
    filters.max_eta_minutes !== undefined
      ? withEta.filter((row) => row.eta_minutes <= filters.max_eta_minutes!)
      : withEta;

  const offset = filters.offset ?? 0;
  const limit = filters.limit ?? filtered.length;
  return filtered.slice(offset, offset + limit);
}

export async function getRestaurantWithEta(
  id: string,
  user: PublicUser,
): Promise<RestaurantSearchResult> {
  const restaurant = await getRestaurantRow(db, id);
  const maxPrepMinutes = await getMaxPrepMinutes(db, id);
  const city = user.city || restaurant.city;
  const travel = travelMinutes(restaurant.lat, restaurant.lng, city);
  return {
    ...restaurant,
    max_prep_minutes: maxPrepMinutes,
    travel_minutes: travel,
    eta_minutes: etaMinutes(maxPrepMinutes, restaurant.lat, restaurant.lng, city),
  };
}

export async function getMenu(id: string, user: PublicUser) {
  const restaurant = await getRestaurantWithEta(id, user);
  const dishes = await query<DishRow>('SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id', [id]);
  return {
    restaurant,
    dishes: dishes.rows.map((dish) => {
      const blockedReasons = dishBlockedReasons(dish, user);
      return {
        ...dish,
        allowed: blockedReasons.length === 0,
        blocked_reasons: blockedReasons,
      };
    }),
  };
}
