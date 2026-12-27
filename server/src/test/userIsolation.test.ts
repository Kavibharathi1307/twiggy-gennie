import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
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

describe('User isolation', () => {
  it('keeps carts private between users', async () => {
    const a = await signup();
    const b = await signup();
    await addToCart(a.token, 'D0001', 2);

    const cartA = await request(app).get('/api/cart').set('Authorization', bearer(a.token));
    const cartB = await request(app).get('/api/cart').set('Authorization', bearer(b.token));
    expect(cartA.body.items).toHaveLength(1);
    expect(cartA.body.items[0].dish_id).toBe('D0001');
    expect(cartB.body.items).toHaveLength(0);

    const deleteFromB = await request(app)
      .delete('/api/cart/items/D0001')
      .set('Authorization', bearer(b.token));
    expect(deleteFromB.status).toBe(404);
  });

  it('prevents another user from using a confirmation ID', async () => {
    const a = await signup();
    const b = await signup();
    await addToCart(a.token, 'D0001', 1);
    const previewA = await preview(a.token);
    expect(previewA.status).toBe(200);

    const stolen = await placeOrder(b.token, previewA.body.confirmation_id);
    expect(stolen.status).toBe(400);
    expect(stolen.body.error).toBe('INVALID_CONFIRMATION_ID');

    const own = await placeOrder(a.token, previewA.body.confirmation_id);
    expect(own.status).toBe(201);
  });

  it('prevents viewing, cancelling and advancing another user\'s order', async () => {
    const a = await signup();
    const b = await signup();
    await addToCart(a.token, 'D0001', 1);
    const previewA = await preview(a.token);
    const orderA = await placeOrder(a.token, previewA.body.confirmation_id);
    expect(orderA.status).toBe(201);
    const orderId = orderA.body.order.id;

    const getAsB = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', bearer(b.token));
    expect(getAsB.status).toBe(404);

    const listB = await request(app).get('/api/orders').set('Authorization', bearer(b.token));
    expect(listB.body.orders).toHaveLength(0);

    const cancelAsB = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', bearer(b.token));
    expect(cancelAsB.status).toBe(404);

    const advanceAsB = await request(app)
      .post(`/api/orders/${orderId}/advance`)
      .set('Authorization', bearer(b.token));
    expect(advanceAsB.status).toBe(404);

    const getAsA = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', bearer(a.token));
    expect(getAsA.body.order.status).toBe('placed');
  });
});
