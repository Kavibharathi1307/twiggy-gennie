import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { query } from '../db/pool.js';
import { app, bearer, closeTestDatabase, initTestDatabase, resetUsers } from './helpers.js';

beforeAll(initTestDatabase);
beforeEach(resetUsers);
afterAll(closeTestDatabase);

describe('POST /api/eval/token', () => {
  it('accepts exact required profile JSON and returns only {"token":"..."}', async () => {
    const res = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['token']);
    expect(res.body.token).toBeTypeOf('string');

    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', bearer(res.body.token));
    expect(me.status).toBe(200);
    expect(me.body.user.diet).toBe('veg');
    expect(me.body.user.allergens).toEqual(['peanut']);
    expect(me.body.user.city).toBe('Bengaluru');
    expect(me.body.user.is_eval_user).toBe(true);
  });

  it('creates a fresh user for every call', async () => {
    const profile = { diet: 'jain', allergens: ['gluten'], city: 'Delhi' };
    const first = await request(app).post('/api/eval/token').send(profile);
    const second = await request(app).post('/api/eval/token').send(profile);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.token).not.toBe(second.body.token);

    const me1 = await request(app)
      .get('/api/auth/me')
      .set('Authorization', bearer(first.body.token));
    const me2 = await request(app)
      .get('/api/auth/me')
      .set('Authorization', bearer(second.body.token));
    expect(me1.body.user.id).not.toBe(me2.body.user.id);

    const count = await query<{ count: string }>('SELECT count(*)::text AS count FROM users');
    expect(Number(count.rows[0]?.count)).toBe(2);
  });

  it('accepts optional budget and rejects missing or unknown fields', async () => {
    const withBudget = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: [], city: 'Pune', budget: 400 });
    expect(withBudget.status).toBe(200);
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', bearer(withBudget.body.token));
    expect(me.body.user.default_budget).toBe(400);

    const missingCity = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: [] });
    expect(missingCity.status).toBe(400);

    const unknownField = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: [], city: 'Pune', is_admin: true });
    expect(unknownField.status).toBe(400);

    const badAllergen = await request(app)
      .post('/api/eval/token')
      .send({ diet: 'veg', allergens: ['cyanide'], city: 'Pune' });
    expect(badAllergen.status).toBe(400);
  });
});
