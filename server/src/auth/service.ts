import { randomUUID } from 'node:crypto';
import { query, withTransaction } from '../db/pool.js';
import type { UserRow } from '../db/types.js';
import { hashPassword, verifyPassword } from './password.js';

export type PublicUser = Omit<UserRow, 'password_hash'>;

export function toPublicUser(row: UserRow): PublicUser {
  const { password_hash: _passwordHash, ...publicFields } = row;
  return publicFields;
}

export interface NewUserData {
  email: string;
  password: string;
  name?: string;
  address?: string;
  city?: string;
  diet?: string;
  allergens?: string[];
  default_budget?: number | null;
  isEvalUser?: boolean;
}

export async function createUser(data: NewUserData): Promise<PublicUser> {
  const passwordHash = await hashPassword(data.password);
  return withTransaction(async (client) => {
    const result = await client.query<UserRow>(
      `INSERT INTO users (email, password_hash, name, address, city, diet, allergens, default_budget, is_eval_user)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        data.email,
        passwordHash,
        data.name ?? '',
        data.address ?? '',
        data.city ?? '',
        data.diet ?? 'veg',
        data.allergens ?? [],
        data.default_budget ?? null,
        data.isEvalUser ?? false,
      ],
    );
    const user = result.rows[0];
    if (!user) throw new Error('Failed to create user');
    await client.query('INSERT INTO carts (user_id) VALUES ($1)', [user.id]);
    return toPublicUser(user);
  });
}

export async function authenticate(email: string, password: string): Promise<PublicUser | null> {
  const result = await query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
  const user = result.rows[0];
  if (!user) return null;
  const valid = await verifyPassword(password, user.password_hash);
  return valid ? toPublicUser(user) : null;
}

export async function getUserById(id: string): Promise<PublicUser | null> {
  const result = await query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  return result.rows[0] ? toPublicUser(result.rows[0]) : null;
}

export async function updateProfile(
  userId: string,
  updates: {
    name?: string;
    address?: string;
    city?: string;
    diet?: string;
    allergens?: string[];
    default_budget?: number | null;
  },
): Promise<PublicUser | null> {
  const result = await query<UserRow>(
    `UPDATE users SET
       name = COALESCE($2, name),
       address = COALESCE($3, address),
       city = COALESCE($4, city),
       diet = COALESCE($5, diet),
       allergens = COALESCE($6, allergens),
       default_budget = CASE WHEN $7::boolean THEN $8 ELSE default_budget END
     WHERE id = $1
     RETURNING *`,
    [
      userId,
      updates.name ?? null,
      updates.address ?? null,
      updates.city ?? null,
      updates.diet ?? null,
      updates.allergens ?? null,
      Object.prototype.hasOwnProperty.call(updates, 'default_budget'),
      updates.default_budget ?? null,
    ],
  );
  return result.rows[0] ? toPublicUser(result.rows[0]) : null;
}

export async function createEvalUser(profile: {
  diet: string;
  allergens: string[];
  city: string;
  budget?: number;
}): Promise<PublicUser> {
  return createUser({
    email: `eval-${randomUUID()}@eval.twiggy.local`,
    password: randomUUID() + randomUUID(),
    name: 'Eval User',
    address: profile.city,
    city: profile.city,
    diet: profile.diet,
    allergens: profile.allergens,
    default_budget: profile.budget ?? null,
    isEvalUser: true,
  });
}
