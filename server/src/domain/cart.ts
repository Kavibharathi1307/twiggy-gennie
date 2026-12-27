import type { PoolClient } from 'pg';
import type { PublicUser } from '../auth/service.js';
import type { DishRow, RestaurantRow } from '../db/types.js';
import { db, query, withTransaction, type Queryable } from '../db/pool.js';
import { etaMinutes } from './eta.js';
import { ApiError, assertBudget, assertDishAllowed, assertRestaurantOpen } from './guardrails.js';

export interface CartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: DishRow['veg_type'];
  jain_friendly: boolean;
  allergens: string[];
  prep_minutes: number;
  restaurant_id: string;
}

export interface CartView {
  cart_id: string;
  items: CartItemView[];
  item_count: number;
  total: number;
  restaurant_id: string | null;
  eta_minutes: number | null;
}

async function getCartRow(db: Queryable, userId: string): Promise<{ id: string }> {
  const result = await db.query<{ id: string }>('SELECT id FROM carts WHERE user_id = $1', [userId]);
  const cart = result.rows[0];
  if (cart) return cart;
  const created = await db.query<{ id: string }>(
    'INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id RETURNING id',
    [userId],
  );
  const row = created.rows[0];
  if (!row) throw new Error('Failed to create cart');
  return row;
}

async function readCartRows(db: Queryable, cartId: string): Promise<CartItemRow[]> {
  const result = await db.query<CartItemRow>(
    `SELECT ci.dish_id, ci.quantity,
            d.name, d.veg_type, d.jain_friendly, d.allergens,
            d.price, d.prep_minutes, d.restaurant_id
     FROM cart_items ci
     JOIN dishes d ON d.id = ci.dish_id
     WHERE ci.cart_id = $1
     ORDER BY ci.created_at, ci.dish_id`,
    [cartId],
  );
  return result.rows;
}

interface CartItemRow {
  dish_id: string;
  quantity: number;
  name: string;
  veg_type: DishRow['veg_type'];
  jain_friendly: boolean;
  allergens: string[];
  price: number;
  prep_minutes: number;
  restaurant_id: string;
}

export async function buildCartView(db: Queryable, userId: string): Promise<CartView> {
  const cart = await getCartRow(db, userId);
  const rows = await readCartRows(db, cart.id);
  const items: CartItemView[] = rows.map((r) => ({
    dish_id: r.dish_id,
    name: r.name,
    quantity: r.quantity,
    unit_price: r.price,
    line_total: r.price * r.quantity,
    veg_type: r.veg_type,
    jain_friendly: r.jain_friendly,
    allergens: r.allergens,
    prep_minutes: r.prep_minutes,
    restaurant_id: r.restaurant_id,
  }));
  const total = items.reduce((sum, item) => sum + item.line_total, 0);
  const restaurantIds = [...new Set(items.map((item) => item.restaurant_id))];
  const restaurantId = restaurantIds.length === 1 ? restaurantIds[0]! : null;

  let eta: number | null = null;
  if (restaurantId) {
    const restaurant = await loadRestaurant(db, restaurantId);
    eta = etaMinutes(
      Math.max(...items.map((item) => item.prep_minutes)),
      restaurant.lat,
      restaurant.lng,
      restaurant.city,
    );
  }
  return {
    cart_id: cart.id,
    items,
    item_count: items.reduce((sum, item) => sum + item.quantity, 0),
    total,
    restaurant_id: restaurantId,
    eta_minutes: eta,
  };
}

export async function getCart(userId: string): Promise<CartView> {
  return buildCartView(db, userId);
}

export async function loadRestaurant(db: Queryable, id: string): Promise<RestaurantRow> {
  const result = await db.query<RestaurantRow>('SELECT * FROM restaurants WHERE id = $1', [id]);
  const restaurant = result.rows[0];
  if (!restaurant) throw new ApiError(404, 'RESTAURANT_NOT_FOUND', `Restaurant ${id} not found`);
  return restaurant;
}

export async function loadDish(db: Queryable, id: string): Promise<DishRow> {
  const result = await db.query<DishRow>('SELECT * FROM dishes WHERE id = $1', [id]);
  const dish = result.rows[0];
  if (!dish) throw new ApiError(404, 'DISH_NOT_FOUND', `Dish ${id} not found`);
  return dish;
}

export async function invalidateConfirmations(client: PoolClient, userId: string): Promise<void> {
  await client.query(
    'DELETE FROM order_confirmations WHERE user_id = $1 AND used_at IS NULL',
    [userId],
  );
}

async function ensureSingleRestaurant(db: Queryable, cartId: string, restaurantId: string): Promise<void> {
  const result = await db.query<{ restaurant_id: string }>(
    `SELECT DISTINCT d.restaurant_id FROM cart_items ci
     JOIN dishes d ON d.id = ci.dish_id WHERE ci.cart_id = $1`,
    [cartId],
  );
  const existing = result.rows.map((r) => r.restaurant_id);
  if (existing.length > 0 && !existing.every((id) => id === restaurantId)) {
    throw new ApiError(409, 'MIXED_RESTAURANTS', 'A cart can contain dishes from only one restaurant');
  }
}

async function touchCart(client: PoolClient, cartId: string): Promise<void> {
  await client.query('UPDATE carts SET updated_at = now() WHERE id = $1', [cartId]);
}

export async function addCartItem(
  user: PublicUser,
  dishId: string,
  quantity: number,
): Promise<CartView> {
  return withTransaction(async (client) => {
    const dish = await loadDish(client, dishId);
    const restaurant = await loadRestaurant(client, dish.restaurant_id);
    assertDishAllowed(dish, user);
    assertRestaurantOpen(restaurant);

    const cart = await getCartRow(client, user.id);
    await ensureSingleRestaurant(client, cart.id, restaurant.id);
    const existing = await client.query<{ quantity: number }>(
      'SELECT quantity FROM cart_items WHERE cart_id = $1 AND dish_id = $2',
      [cart.id, dishId],
    );
    const nextQuantity = (existing.rows[0]?.quantity ?? 0) + quantity;
    if (nextQuantity > 50) {
      throw new ApiError(400, 'QUANTITY_LIMIT', 'Maximum quantity per dish in a cart is 50');
    }
    await client.query(
      `INSERT INTO cart_items (cart_id, dish_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (cart_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now()`,
      [cart.id, dishId, nextQuantity],
    );
    const view = await buildCartView(client, user.id);
    assertBudget(view.total, user);
    await touchCart(client, cart.id);
    await invalidateConfirmations(client, user.id);
    return view;
  });
}

export async function updateCartItem(
  user: PublicUser,
  dishId: string,
  quantity: number,
): Promise<CartView> {
  return withTransaction(async (client) => {
    const cart = await getCartRow(client, user.id);
    const existing = await client.query<{ id: string }>(
      'SELECT id FROM cart_items WHERE cart_id = $1 AND dish_id = $2',
      [cart.id, dishId],
    );
    if (!existing.rows[0]) {
      throw new ApiError(404, 'CART_ITEM_NOT_FOUND', `Dish ${dishId} is not in your cart`);
    }
    const dish = await loadDish(client, dishId);
    const restaurant = await loadRestaurant(client, dish.restaurant_id);
    assertDishAllowed(dish, user);
    assertRestaurantOpen(restaurant);

    await client.query('UPDATE cart_items SET quantity = $1, updated_at = now() WHERE id = $2', [
      quantity,
      existing.rows[0].id,
    ]);
    const view = await buildCartView(client, user.id);
    assertBudget(view.total, user);
    await touchCart(client, cart.id);
    await invalidateConfirmations(client, user.id);
    return view;
  });
}

export async function removeCartItem(user: PublicUser, dishId: string): Promise<CartView> {
  return withTransaction(async (client) => {
    const cart = await getCartRow(client, user.id);
    const deleted = await client.query(
      'DELETE FROM cart_items WHERE cart_id = $1 AND dish_id = $2',
      [cart.id, dishId],
    );
    if (!deleted.rowCount) {
      throw new ApiError(404, 'CART_ITEM_NOT_FOUND', `Dish ${dishId} is not in your cart`);
    }
    await touchCart(client, cart.id);
    await invalidateConfirmations(client, user.id);
    return buildCartView(client, user.id);
  });
}

export async function clearCart(user: PublicUser): Promise<CartView> {
  return withTransaction(async (client) => {
    const cart = await getCartRow(client, user.id);
    await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cart.id]);
    await touchCart(client, cart.id);
    await invalidateConfirmations(client, user.id);
    return buildCartView(client, user.id);
  });
}
