import request from 'supertest';
import { createApp } from '../app.js';
import { runMigrations } from '../db/migrate.js';
import { closePool, query } from '../db/pool.js';
import { seedDataset } from '../db/seed.js';

export const app = createApp();

export async function initTestDatabase(): Promise<void> {
  await runMigrations();
  await seedDataset();
}

export async function resetUsers(): Promise<void> {
  await query('TRUNCATE users RESTART IDENTITY CASCADE');
}

export async function closeTestDatabase(): Promise<void> {
  await closePool();
}

export function bearer(token: string): string {
  return `Bearer ${token}`;
}

export interface TestAccount {
  token: string;
  user: Record<string, unknown>;
  email: string;
  password: string;
}

export async function signup(overrides: Record<string, unknown> = {}): Promise<TestAccount> {
  const email = `test-${Math.random().toString(36).slice(2)}@example.com`;
  const password = 'StrongPassword123!';
  const body = {
    email,
    password,
    name: 'Test User',
    address: 'Indiranagar',
    city: 'Bengaluru',
    diet: 'nonveg',
    allergens: [],
    ...overrides,
  };
  const res = await request(app).post('/api/auth/signup').send(body);
  if (res.status !== 201) {
    throw new Error(`Signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { token: res.body.token, user: res.body.user, email, password };
}

export async function evalToken(profile: Record<string, unknown>): Promise<string> {
  const res = await request(app).post('/api/eval/token').send(profile);
  if (res.status !== 200 || !res.body.token) {
    throw new Error(`Eval token failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.token as string;
}

export async function addToCart(token: string, dishId: string, quantity = 1) {
  return request(app)
    .post('/api/cart/items')
    .set('Authorization', bearer(token))
    .send({ dish_id: dishId, quantity });
}

export async function preview(token: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/api/orders/preview')
    .set('Authorization', bearer(token))
    .send(body);
}

export async function placeOrder(token: string, confirmationId: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/api/orders')
    .set('Authorization', bearer(token))
    .send({ confirmation_id: confirmationId, ...body });
}
