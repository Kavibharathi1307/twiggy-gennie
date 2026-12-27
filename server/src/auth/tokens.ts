import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

export interface TokenPayload {
  sub: string;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function sign(data: string): string {
  return createHmac('sha256', config.jwtSecret).update(data).digest('base64url');
}

export function createBearerToken(userId: string, ttlSeconds = config.tokenTtlSeconds): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({ sub: userId, iat: now, exp: now + ttlSeconds } satisfies TokenPayload),
  );
  const signature = sign(`${header}.${payload}`);
  return `${header}.${payload}.${signature}`;
}

export function verifyBearerToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  const expected = sign(`${header}.${payload}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as unknown;
    if (typeof decoded !== 'object' || decoded === null) return null;
    const obj = decoded as Record<string, unknown>;
    if (typeof obj.sub !== 'string' || typeof obj.exp !== 'number' || typeof obj.iat !== 'number') {
      return null;
    }
    if (obj.exp <= Math.floor(Date.now() / 1000)) return null;
    return { sub: obj.sub, iat: obj.iat, exp: obj.exp };
  } catch {
    return null;
  }
}

export function generateConfirmationId(): string {
  return randomBytes(32).toString('base64url');
}

export function hashConfirmationId(confirmationId: string): string {
  return createHmac('sha256', config.confirmationSecret)
    .update(confirmationId)
    .digest('hex');
}

export function fingerprintCart(items: Array<{ dish_id: string; quantity: number }>, total: number): string {
  const canonical = items
    .slice()
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((item) => `${item.dish_id}:${item.quantity}`)
    .join('|')
    .concat(`::${total}`);
  return createHmac('sha256', config.confirmationSecret).update(canonical).digest('hex');
}
