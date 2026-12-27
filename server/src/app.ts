import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { AgentError } from './agent/errors.js';
import { runAgentTurn, type AgentDependencies } from './agent/orchestrator.js';
import { currentUser, requireAuth } from './auth/middleware.js';
import { config } from './config.js';
import { authenticate, createEvalUser, createUser, updateProfile } from './auth/service.js';
import { createBearerToken } from './auth/tokens.js';
import {
  addCartItem,
  clearCart,
  getCart,
  removeCartItem,
  updateCartItem,
} from './domain/cart.js';
import { ApiError } from './domain/guardrails.js';
import { mcpRouter } from './mcp/router.js';
import {
  advanceOrder,
  cancelOrder,
  createOrder,
  getOrder,
  listOrders,
  previewOrder,
} from './domain/orders.js';
import { getMenu, getRestaurantWithEta, searchRestaurants } from './domain/restaurants.js';
import {
  addCartItemSchema,
  agentChatSchema,
  createOrderSchema,
  loginSchema,
  previewSchema,
  profileSchema,
  restaurantSearchSchema,
  signupSchema,
  updateCartItemSchema,
  updateProfileSchema,
} from './schemas.js';

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  return schema.parse(data);
}

function routeParam(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', `Invalid route parameter ${name}`);
  }
  return value;
}

function asyncHandler(
  fn: (req: Request, res: Response) => Promise<void>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

export interface AppOptions {
  agentDeps?: AgentDependencies;
  agentMcpUrl?: string;
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post(
    '/api/auth/signup',
    asyncHandler(async (req, res) => {
      const input = parse(signupSchema, req.body);
      const user = await createUser(input);
      const token = createBearerToken(user.id);
      res.status(201).json({ user, token });
    }),
  );

  app.post(
    '/api/auth/login',
    asyncHandler(async (req, res) => {
      const input = parse(loginSchema, req.body);
      const user = await authenticate(input.email, input.password);
      if (!user) {
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }
      const token = createBearerToken(user.id);
      res.json({ user, token });
    }),
  );

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: currentUser(res) });
  });

  app.patch(
    '/api/auth/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      const input = parse(updateProfileSchema, req.body);
      const user = await updateProfile(currentUser(res).id, input);
      if (!user) throw new ApiError(401, 'UNAUTHORIZED', 'User not found');
      res.json({ user });
    }),
  );

  app.post(
    '/api/eval/token',
    asyncHandler(async (req, res) => {
      const profile = parse(profileSchema, req.body);
      const user = await createEvalUser(profile);
      const token = createBearerToken(user.id);
      res.json({ token });
    }),
  );

  app.get(
    '/api/restaurants',
    requireAuth,
    asyncHandler(async (req, res) => {
      const filters = parse(restaurantSearchSchema, req.query);
      const restaurants = await searchRestaurants(currentUser(res), filters);
      res.json({ restaurants, count: restaurants.length });
    }),
  );

  app.get(
    '/api/restaurants/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const restaurant = await getRestaurantWithEta(routeParam(req, 'id'), currentUser(res));
      res.json({ restaurant });
    }),
  );

  app.get(
    '/api/restaurants/:id/menu',
    requireAuth,
    asyncHandler(async (req, res) => {
      const menu = await getMenu(routeParam(req, 'id'), currentUser(res));
      res.json(menu);
    }),
  );

  app.get(
    '/api/cart',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json(await getCart(currentUser(res).id));
    }),
  );

  app.post(
    '/api/cart/items',
    requireAuth,
    asyncHandler(async (req, res) => {
      const input = parse(addCartItemSchema, req.body);
      res.json(await addCartItem(currentUser(res), input.dish_id, input.quantity));
    }),
  );

  app.patch(
    '/api/cart/items/:dishId',
    requireAuth,
    asyncHandler(async (req, res) => {
      const input = parse(updateCartItemSchema, req.body);
      res.json(await updateCartItem(currentUser(res), routeParam(req, 'dishId'), input.quantity));
    }),
  );

  app.delete(
    '/api/cart/items/:dishId',
    requireAuth,
    asyncHandler(async (req, res) => {
      res.json(await removeCartItem(currentUser(res), routeParam(req, 'dishId')));
    }),
  );

  app.delete(
    '/api/cart',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json(await clearCart(currentUser(res)));
    }),
  );

  app.post(
    '/api/orders/preview',
    requireAuth,
    asyncHandler(async (req, res) => {
      const input = parse(previewSchema, req.body ?? {});
      res.json(await previewOrder(currentUser(res), input));
    }),
  );

  app.post(
    '/api/orders',
    requireAuth,
    asyncHandler(async (req, res) => {
      const input = parse(createOrderSchema, req.body);
      const order = await createOrder(currentUser(res), input);
      res.status(201).json({ order });
    }),
  );

  app.get(
    '/api/orders',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json({ orders: await listOrders(currentUser(res)) });
    }),
  );

  app.get(
    '/api/orders/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      res.json({ order: await getOrder(currentUser(res), routeParam(req, 'id')) });
    }),
  );

  app.post(
    '/api/orders/:id/cancel',
    requireAuth,
    asyncHandler(async (req, res) => {
      res.json({ order: await cancelOrder(currentUser(res), routeParam(req, 'id')) });
    }),
  );

  app.post(
    '/api/orders/:id/advance',
    requireAuth,
    asyncHandler(async (req, res) => {
      res.json({ order: await advanceOrder(currentUser(res), routeParam(req, 'id')) });
    }),
  );

  app.post(
    '/api/agent/chat',
    requireAuth,
    asyncHandler(async (req, res) => {
      const input = parse(agentChatSchema, req.body);
      const user = currentUser(res);
      const token = createBearerToken(user.id);
      res.json(
        await runAgentTurn(
          {
            user,
            token,
            mcpUrl: options.agentMcpUrl ?? config.agentMcpUrl,
            sessionId: input.session_id,
            message: input.message,
          },
          options.agentDeps,
        ),
      );
    }),
  );

  app.use('/mcp', mcpRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Route not found' });
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AgentError) {
      res.status(error.status).json({ error: error.code, message: error.message, details: error.details });
      return;
    }
    if (error instanceof ApiError) {
      res.status(error.status).json({ error: error.code, message: error.message, details: error.details });
      return;
    }
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid input', details: error.issues });
      return;
    }
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
      res.status(409).json({ error: 'CONFLICT', message: 'Resource already exists' });
      return;
    }
    console.error(error);
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Internal server error' });
  });

  return app;
}
