import type { NextFunction, Request, Response } from 'express';
import { getUserById, type PublicUser } from './service.js';
import { verifyBearerToken } from './tokens.js';

declare global {
  namespace Express {
    interface Locals {
      user?: PublicUser;
    }
  }
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.header('authorization');
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Bearer token required' });
    return;
  }
  const payload = verifyBearerToken(header.slice(7).trim());
  if (!payload) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid or expired token' });
    return;
  }
  const user = await getUserById(payload.sub);
  if (!user) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'User not found' });
    return;
  }
  res.locals.user = user;
  next();
}

export function currentUser(res: Response): PublicUser {
  const user = res.locals.user;
  if (!user) throw new Error('requireAuth middleware was not applied');
  return user;
}
