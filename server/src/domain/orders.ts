import { config } from '../config.js';
import { db, query, withTransaction, type Queryable } from '../db/pool.js';
import type { PublicUser } from '../auth/service.js';
import { fingerprintCart, generateConfirmationId, hashConfirmationId } from '../auth/tokens.js';
import { buildCartView, loadDish, loadRestaurant, type CartView } from './cart.js';
import {
  ApiError,
  assertBudget,
  assertDishAllowed,
  assertHighValueConfirmed,
  assertRestaurantOpen,
} from './guardrails.js';

export interface OrderItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  allergens: string[];
}

export interface OrderView {
  id: string;
  user_id: string;
  restaurant_id: string;
  status: string;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  placed_at: Date;
  updated_at: Date;
  cancelled_at: Date | null;
  items: OrderItemView[];
}

interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  status: string;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  placed_at: Date;
  updated_at: Date;
  cancelled_at: Date | null;
}

interface OrderItemRow {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  veg_type: string;
  allergens: string[];
}

const nextStatus: Record<string, string | undefined> = {
  placed: 'confirmed',
  confirmed: 'preparing',
  preparing: 'out_for_delivery',
  out_for_delivery: 'delivered',
};

export interface PreviewView {
  confirmation_id: string;
  expires_at: Date;
  restaurant_id: string;
  restaurant_name: string;
  item_count: number;
  total: number;
  eta_minutes: number;
  requires_high_value_confirmation: boolean;
  high_value_threshold: number;
  items: CartView['items'];
}

async function validateCartForOrder(db: Queryable, user: PublicUser, cart: CartView) {
  if (cart.items.length === 0) {
    throw new ApiError(400, 'EMPTY_CART', 'Your cart is empty');
  }
  if (!cart.restaurant_id || cart.eta_minutes === null) {
    throw new ApiError(409, 'MIXED_RESTAURANTS', 'A cart can contain dishes from only one restaurant');
  }
  const restaurant = await loadRestaurant(db, cart.restaurant_id);
  assertRestaurantOpen(restaurant);
  for (const item of cart.items) {
    const dish = await loadDish(db, item.dish_id);
    assertDishAllowed(dish, user);
  }
  return restaurant;
}

export async function previewOrder(
  user: PublicUser,
  options: { max_total?: number; high_value_confirmed?: boolean },
): Promise<PreviewView> {
  return withTransaction(async (client) => {
    const cart = await buildCartView(client, user.id);
    const restaurant = await validateCartForOrder(client, user, cart);
    assertBudget(cart.total, user, options.max_total);
    const highValueRequired = assertHighValueConfirmed(cart.total, options.high_value_confirmed);

    const confirmationId = generateConfirmationId();
    const tokenHash = hashConfirmationId(confirmationId);
    const fingerprint = fingerprintCart(
      cart.items.map((item) => ({ dish_id: item.dish_id, quantity: item.quantity })),
      cart.total,
    );
    const expiresAt = new Date(Date.now() + config.confirmationTtlSeconds * 1000);

    await client.query(
      'DELETE FROM order_confirmations WHERE user_id = $1 AND used_at IS NULL',
      [user.id],
    );
    await client.query(
      `INSERT INTO order_confirmations
         (token_hash, user_id, cart_fingerprint, total, requires_high_value_confirmation, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tokenHash, user.id, fingerprint, cart.total, highValueRequired, expiresAt],
    );

    return {
      confirmation_id: confirmationId,
      expires_at: expiresAt,
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
      item_count: cart.item_count,
      total: cart.total,
      eta_minutes: cart.eta_minutes!,
      requires_high_value_confirmation: highValueRequired,
      high_value_threshold: config.highValueThreshold,
      items: cart.items,
    };
  });
}

async function loadOrderView(db: Queryable, orderId: string, userId: string): Promise<OrderView> {
  const result = await db.query<OrderRow>(
    'SELECT * FROM orders WHERE id = $1 AND user_id = $2',
    [orderId, userId],
  );
  const order = result.rows[0];
  if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found');
  const itemsResult = await db.query<OrderItemRow>(
    'SELECT dish_id, name, quantity, unit_price, veg_type, allergens FROM order_items WHERE order_id = $1 ORDER BY dish_id',
    [order.id],
  );
  return {
    ...order,
    items: itemsResult.rows.map((i) => ({
      ...i,
      line_total: i.unit_price * i.quantity,
    })),
  };
}

export async function createOrder(
  user: PublicUser,
  input: { confirmation_id: string; delivery_address?: string },
): Promise<OrderView> {
  return withTransaction(async (client) => {
    const tokenHash = hashConfirmationId(input.confirmation_id);
    const result = await client.query<{
      id: string;
      user_id: string;
      cart_fingerprint: string;
      total: number;
      requires_high_value_confirmation: boolean;
      expires_at: Date;
      used_at: Date | null;
    }>('SELECT * FROM order_confirmations WHERE token_hash = $1', [tokenHash]);
    const confirmation = result.rows[0];
    if (!confirmation || confirmation.user_id !== user.id) {
      throw new ApiError(400, 'INVALID_CONFIRMATION_ID', 'Invalid confirmation ID');
    }
    if (confirmation.used_at) {
      throw new ApiError(409, 'CONFIRMATION_ALREADY_USED', 'Confirmation ID has already been used');
    }
    if (confirmation.expires_at.getTime() <= Date.now()) {
      throw new ApiError(410, 'CONFIRMATION_EXPIRED', 'Confirmation ID has expired');
    }

    const cart = await buildCartView(client, user.id);
    const restaurant = await validateCartForOrder(client, user, cart);
    assertBudget(cart.total, user);
    const fingerprint = fingerprintCart(
      cart.items.map((item) => ({ dish_id: item.dish_id, quantity: item.quantity })),
      cart.total,
    );
    if (fingerprint !== confirmation.cart_fingerprint || cart.total !== confirmation.total) {
      throw new ApiError(409, 'CART_CHANGED', 'Cart changed after preview; request a new confirmation');
    }
    if (cart.total > config.highValueThreshold && !confirmation.requires_high_value_confirmation) {
      throw new ApiError(
        409,
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
        'Explicit high-value confirmation is required',
      );
    }

    const deliveryAddress = input.delivery_address || user.address || user.city;
    if (!deliveryAddress) {
      throw new ApiError(400, 'DELIVERY_ADDRESS_REQUIRED', 'A delivery address is required');
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO orders (user_id, restaurant_id, status, total, delivery_address, eta_minutes, confirmation_id)
       VALUES ($1, $2, 'placed', $3, $4, $5, $6)
       RETURNING id`,
      [user.id, restaurant.id, cart.total, deliveryAddress, cart.eta_minutes!, confirmation.id],
    );
    const orderId = inserted.rows[0]!.id;

    for (const item of cart.items) {
      await client.query(
        `INSERT INTO order_items (order_id, dish_id, quantity, unit_price, name, veg_type, allergens)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [orderId, item.dish_id, item.quantity, item.unit_price, item.name, item.veg_type, item.allergens],
      );
    }

    await client.query('UPDATE order_confirmations SET used_at = now() WHERE id = $1', [confirmation.id]);
    await client.query(
      `DELETE FROM cart_items WHERE cart_id = (SELECT id FROM carts WHERE user_id = $1)`,
      [user.id],
    );
    return loadOrderView(client, orderId, user.id);
  });
}

export async function getOrder(user: PublicUser, orderId: string): Promise<OrderView> {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) {
    throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found');
  }
  return loadOrderView(db, orderId, user.id);
}

export async function listOrders(user: PublicUser): Promise<OrderView[]> {
  const result = await query<{ id: string }>(
    'SELECT id FROM orders WHERE user_id = $1 ORDER BY placed_at DESC',
    [user.id],
  );
  const orders: OrderView[] = [];
  for (const row of result.rows) {
    orders.push(await getOrder(user, row.id));
  }
  return orders;
}

export async function cancelOrder(user: PublicUser, orderId: string): Promise<OrderView> {
  return withTransaction(async (client) => {
    const order = await loadOrderView(client, orderId, user.id);
    if (order.status === 'delivered' || order.status === 'cancelled') {
      throw new ApiError(409, 'INVALID_STATUS_TRANSITION', `Cannot cancel an order in status '${order.status}'`);
    }
    await client.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now(), updated_at = now()
       WHERE id = $1 AND user_id = $2`,
      [orderId, user.id],
    );
    return loadOrderView(client, orderId, user.id);
  });
}

export async function advanceOrder(user: PublicUser, orderId: string): Promise<OrderView> {
  return withTransaction(async (client) => {
    const order = await loadOrderView(client, orderId, user.id);
    const target = nextStatus[order.status];
    if (!target) {
      throw new ApiError(409, 'INVALID_STATUS_TRANSITION', `Cannot advance an order in status '${order.status}'`);
    }
    await client.query(
      'UPDATE orders SET status = $1, updated_at = now() WHERE id = $2 AND user_id = $3',
      [target, orderId, user.id],
    );
    return loadOrderView(client, orderId, user.id);
  });
}
