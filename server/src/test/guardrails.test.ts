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

describe('Allergen restrictions', () => {
  it('rejects dishes containing any user allergen', async () => {
    const account = await signup({ diet: 'nonveg', allergens: ['peanut'] });
    const blocked = await addToCart(account.token, 'D0010');
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toBe('ALLERGEN_RESTRICTION');
    expect(blocked.body.details.allergens).toContain('peanut');

    const allowed = await addToCart(account.token, 'D0001');
    expect(allowed.status).toBe(200);
    expect(allowed.body.items[0].dish_id).toBe('D0001');
  });

  it('blocks multiple allergens and blocks menu items correctly', async () => {
    const account = await signup({ diet: 'jain', allergens: ['gluten', 'tree_nut'] });
    const blocked = await addToCart(account.token, 'D0003');
    expect(blocked.status).toBe(400);
    expect(blocked.body.details.allergens).toEqual(['gluten', 'tree_nut']);

    const allowed = await addToCart(account.token, 'D0005');
    expect(allowed.status).toBe(200);
  });
});

describe('Diet restrictions', () => {
  it('enforces veg diet', async () => {
    const account = await signup({ diet: 'veg' });
    const blocked = await addToCart(account.token, 'D0002');
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toBe('DIET_RESTRICTION');
    expect((await addToCart(account.token, 'D0001')).status).toBe(200);
  });

  it('enforces jain diet (veg + jain_friendly)', async () => {
    const account = await signup({ diet: 'jain' });
    const blocked = await addToCart(account.token, 'D0001');
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toBe('DIET_RESTRICTION');
    expect((await addToCart(account.token, 'D0005')).status).toBe(200);
  });

  it('enforces eggetarian diet (veg + egg, no nonveg)', async () => {
    const account = await signup({ diet: 'eggetarian' });
    const blocked = await addToCart(account.token, 'D0002');
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toBe('DIET_RESTRICTION');
    expect((await addToCart(account.token, 'D0077')).status).toBe(200);
    expect((await addToCart(account.token, 'D0080')).status).toBe(200);
  });

  it('allows nonveg diet', async () => {
    const account = await signup({ diet: 'nonveg' });
    expect((await addToCart(account.token, 'D0002')).status).toBe(200);
  });

  it('re-checks diet when profile changes after items are in the cart', async () => {
    const account = await signup({ diet: 'nonveg' });
    expect((await addToCart(account.token, 'D0002')).status).toBe(200);
    const patch = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', bearer(account.token))
      .send({ diet: 'veg' });
    expect(patch.status).toBe(200);
    const blockedPreview = await preview(account.token);
    expect(blockedPreview.status).toBe(400);
    expect(blockedPreview.body.error).toBe('DIET_RESTRICTION');
  });
});

describe('Closed restaurants', () => {
  it('rejects adding dishes from closed restaurants', async () => {
    const account = await signup();
    const res = await addToCart(account.token, 'D0301');
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('RESTAURANT_CLOSED');
  });

  it('rejects preview and order when restaurant is closed', async () => {
    const account = await signup();
    expect((await addToCart(account.token, 'D0001')).status).toBe(200);
    await query('UPDATE restaurants SET is_open = FALSE WHERE id = $1', ['R001']);
    const blockedPreview = await preview(account.token);
    expect(blockedPreview.status).toBe(409);
    expect(blockedPreview.body.error).toBe('RESTAURANT_CLOSED');
    await query('UPDATE restaurants SET is_open = TRUE WHERE id = $1', ['R001']);
  });
});

describe('Budget restrictions', () => {
  it('enforces default_budget when adding to cart', async () => {
    const account = await signup({ default_budget: 500 });
    expect((await addToCart(account.token, 'D0001', 1)).status).toBe(200);
    const blocked = await addToCart(account.token, 'D0001', 1);
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toBe('BUDGET_EXCEEDED');
    expect(blocked.body.details.budget).toBe(500);
  });

  it('enforces max_total on preview', async () => {
    const account = await signup();
    expect((await addToCart(account.token, 'D0001', 1)).status).toBe(200);
    const blocked = await preview(account.token, { max_total: 300 });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toBe('BUDGET_EXCEEDED');
  });

  it('requires explicit confirmation above ₹2,000', async () => {
    const account = await signup();
    expect((await addToCart(account.token, 'D0001', 6)).status).toBe(200);
    const needsConfirm = await preview(account.token);
    expect(needsConfirm.status).toBe(409);
    expect(needsConfirm.body.error).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');

    const withConfirm = await preview(account.token, { high_value_confirmed: true });
    expect(withConfirm.status).toBe(200);
    expect(withConfirm.body.total).toBe(2058);
    expect(withConfirm.body.requires_high_value_confirmation).toBe(true);
    const order = await placeOrder(account.token, withConfirm.body.confirmation_id);
    expect(order.status).toBe(201);
    expect(order.body.order.total).toBe(2058);
  });
});
