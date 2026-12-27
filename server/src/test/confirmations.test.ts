import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { query } from '../db/pool.js';
import {
  addToCart,
  app,
  bearer,
  closeTestDatabase,
  initTestDatabase,
  placeOrder,
  preview,
  resetUsers,
  signup,
} from './helpers.js';

beforeAll(initTestDatabase);
beforeEach(resetUsers);
afterAll(closeTestDatabase);

describe('Order confirmations', () => {
  it('issues a confirmation bound to user and exact cart contents, single-use', async () => {
    const account = await signup();
    await addToCart(account.token, 'D0001', 2);
    const previewRes = await preview(account.token);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.confirmation_id).toBeTypeOf('string');
    expect(previewRes.body.expires_at).toBeTruthy();
    expect(previewRes.body.total).toBe(686);
    expect(previewRes.body.requires_high_value_confirmation).toBe(false);

    const order = await placeOrder(account.token, previewRes.body.confirmation_id);
    expect(order.status).toBe(201);
    expect(order.body.order.status).toBe('placed');
    expect(order.body.order.items).toHaveLength(1);
    expect(order.body.order.items[0].quantity).toBe(2);

    const cartAfter = await request(app).get('/api/cart').set('Authorization', bearer(account.token));
    expect(cartAfter.body.items).toHaveLength(0);

    const reuse = await placeOrder(account.token, previewRes.body.confirmation_id);
    expect(reuse.status).toBe(409);
    expect(reuse.body.error).toBe('CONFIRMATION_ALREADY_USED');
  });

  it('rejects missing, invalid and expired confirmation IDs', async () => {
    const account = await signup();
    await addToCart(account.token, 'D0001', 1);

    const missing = await request(app)
      .post('/api/orders')
      .set('Authorization', bearer(account.token))
      .send({});
    expect(missing.status).toBe(400);

    const invalid = await placeOrder(account.token, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('INVALID_CONFIRMATION_ID');

    const previewRes = await preview(account.token);
    await query(
      `UPDATE order_confirmations SET expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [account.user.id],
    );
    const expired = await placeOrder(account.token, previewRes.body.confirmation_id);
    expect(expired.status).toBe(410);
    expect(expired.body.error).toBe('CONFIRMATION_EXPIRED');
  });

  it('invalidates confirmation when cart changes after preview', async () => {
    const account = await signup();
    await addToCart(account.token, 'D0001', 1);
    const first = await preview(account.token);
    expect(first.status).toBe(200);

    const addAnother = await addToCart(account.token, 'D0005', 1);
    expect(addAnother.status).toBe(200);
    const afterAdd = await placeOrder(account.token, first.body.confirmation_id);
    expect(afterAdd.status).toBe(400);
    expect(afterAdd.body.error).toBe('INVALID_CONFIRMATION_ID');

    const second = await preview(account.token);
    expect(second.status).toBe(200);
    const update = await request(app)
      .patch('/api/cart/items/D0001')
      .set('Authorization', bearer(account.token))
      .send({ quantity: 2 });
    expect(update.status).toBe(200);
    const afterUpdate = await placeOrder(account.token, second.body.confirmation_id);
    expect(afterUpdate.status).toBe(400);
    expect(afterUpdate.body.error).toBe('INVALID_CONFIRMATION_ID');

    const third = await preview(account.token);
    expect(third.status).toBe(200);
    const remove = await request(app)
      .delete('/api/cart/items/D0005')
      .set('Authorization', bearer(account.token));
    expect(remove.status).toBe(200);
    const afterRemove = await placeOrder(account.token, third.body.confirmation_id);
    expect(afterRemove.status).toBe(400);
    expect(afterRemove.body.error).toBe('INVALID_CONFIRMATION_ID');

    const fourth = await preview(account.token);
    expect(fourth.status).toBe(200);
    const order = await placeOrder(account.token, fourth.body.confirmation_id);
    expect(order.status).toBe(201);
  });

  it('rejects a preview whose cart was mutated out-of-band', async () => {
    const account = await signup();
    await addToCart(account.token, 'D0001', 1);
    const previewRes = await preview(account.token);
    await query(
      `UPDATE cart_items SET quantity = 3
       WHERE cart_id = (SELECT id FROM carts WHERE user_id = $1) AND dish_id = 'D0001'`,
      [account.user.id],
    );
    const order = await placeOrder(account.token, previewRes.body.confirmation_id);
    expect(order.status).toBe(409);
    expect(order.body.error).toBe('CART_CHANGED');
  });
});

describe('Order lifecycle simulator', () => {
  it('advances placed -> confirmed -> preparing -> out_for_delivery -> delivered', async () => {
    const account = await signup();
    await addToCart(account.token, 'D0001', 1);
    const previewRes = await preview(account.token);
    const order = await placeOrder(account.token, previewRes.body.confirmation_id);
    const id = order.body.order.id;

    for (const expected of ['confirmed', 'preparing', 'out_for_delivery', 'delivered']) {
      const res = await request(app)
        .post(`/api/orders/${id}/advance`)
        .set('Authorization', bearer(account.token));
      expect(res.status).toBe(200);
      expect(res.body.order.status).toBe(expected);
    }

    const final = await request(app)
      .post(`/api/orders/${id}/advance`)
      .set('Authorization', bearer(account.token));
    expect(final.status).toBe(409);
    expect(final.body.error).toBe('INVALID_STATUS_TRANSITION');
  });

  it('cancels a non-terminal order and rejects cancelling a delivered order', async () => {
    const account = await signup();
    await addToCart(account.token, 'D0001', 1);
    const p1 = await preview(account.token);
    const o1 = await placeOrder(account.token, p1.body.confirmation_id);
    const cancelled = await request(app)
      .post(`/api/orders/${o1.body.order.id}/cancel`)
      .set('Authorization', bearer(account.token));
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.order.status).toBe('cancelled');
    expect(cancelled.body.order.cancelled_at).toBeTruthy();

    const advanceCancelled = await request(app)
      .post(`/api/orders/${o1.body.order.id}/advance`)
      .set('Authorization', bearer(account.token));
    expect(advanceCancelled.status).toBe(409);

    await addToCart(account.token, 'D0001', 1);
    const p2 = await preview(account.token);
    const o2 = await placeOrder(account.token, p2.body.confirmation_id);
    for (let i = 0; i < 4; i++) {
      await request(app)
        .post(`/api/orders/${o2.body.order.id}/advance`)
        .set('Authorization', bearer(account.token));
    }
    const cancelDelivered = await request(app)
      .post(`/api/orders/${o2.body.order.id}/cancel`)
      .set('Authorization', bearer(account.token));
    expect(cancelDelivered.status).toBe(409);
  });
});
