import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { query } from '../db/pool.js';
import {
  app,
  bearer,
  closeTestDatabase,
  initTestDatabase,
  resetUsers,
  signup,
} from './helpers.js';

beforeAll(initTestDatabase);
beforeEach(resetUsers);
afterAll(closeTestDatabase);

describe('Authentication', () => {
  it('signs up with hashed password and returns a bearer token', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({
        email: 'alice@example.com',
        password: 'MySecretPassword1!',
        name: 'Alice',
        address: 'Koramangala',
        city: 'Bengaluru',
        diet: 'eggetarian',
        allergens: ['peanut'],
        default_budget: 1000,
      });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTypeOf('string');
    expect(res.body.user.email).toBe('alice@example.com');
    expect(res.body.user.diet).toBe('eggetarian');
    expect(res.body.user.allergens).toEqual(['peanut']);
    expect(res.body.user.default_budget).toBe(1000);
    expect(res.body.user).not.toHaveProperty('password_hash');

    const row = await query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE email = $1',
      ['alice@example.com'],
    );
    expect(row.rows[0]?.password_hash).toMatch(/^scrypt:/);
    expect(row.rows[0]?.password_hash).not.toContain('MySecretPassword1!');
  });

  it('logs in with correct password and rejects wrong password', async () => {
    const account = await signup();
    const ok = await request(app)
      .post('/api/auth/login')
      .send({ email: account.email, password: account.password });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTypeOf('string');

    const bad = await request(app)
      .post('/api/auth/login')
      .send({ email: account.email, password: 'WrongPassword!' });
    expect(bad.status).toBe(401);
    expect(bad.body.error).toBe('INVALID_CREDENTIALS');
  });

  it('requires a valid bearer token for /api/auth/me', async () => {
    const account = await signup();
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', bearer(account.token));
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(account.user.id);

    const missing = await request(app).get('/api/auth/me');
    expect(missing.status).toBe(401);

    const forged = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not.a.valid.token');
    expect(forged.status).toBe(401);
  });

  it('updates profile fields including diet and allergens', async () => {
    const account = await signup();
    const res = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', bearer(account.token))
      .send({
        address: '221B Baker Street',
        city: 'Mumbai',
        diet: 'jain',
        allergens: ['dairy', 'gluten'],
        default_budget: 500,
      });
    expect(res.status).toBe(200);
    expect(res.body.user.address).toBe('221B Baker Street');
    expect(res.body.user.city).toBe('Mumbai');
    expect(res.body.user.diet).toBe('jain');
    expect(res.body.user.allergens).toEqual(['dairy', 'gluten']);
    expect(res.body.user.default_budget).toBe(500);
  });

  it('rejects invalid signup inputs via Zod', async () => {
    const badEmail = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'not-an-email', password: 'StrongPassword123!' });
    expect(badEmail.status).toBe(400);
    expect(badEmail.body.error).toBe('VALIDATION_ERROR');

    const badDiet = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'x@example.com', password: 'StrongPassword123!', diet: 'carnivore' });
    expect(badDiet.status).toBe(400);

    const unknownKey = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'x@example.com', password: 'StrongPassword123!', role: 'admin' });
    expect(unknownKey.status).toBe(400);
  });
});
