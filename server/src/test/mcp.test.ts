import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, bearer, closeTestDatabase, evalToken, initTestDatabase, resetUsers } from './helpers.js';

const REQUIRED_TOOLS = [
  'add_to_cart',
  'cancel_order',
  'get_menu',
  'place_order',
  'preview_order',
  'search_restaurants',
  'track_order',
  'view_cart',
];

let httpServer: Server;
let mcpUrl: string;

beforeAll(async () => {
  await initTestDatabase();
  await new Promise<void>((resolve) => {
    httpServer = app.listen(0, '127.0.0.1', () => resolve());
  });
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind MCP test server');
  mcpUrl = `http://127.0.0.1:${address.port}/mcp`;
});

beforeEach(resetUsers);

afterAll(async () => {
  httpServer.closeAllConnections?.();
  await new Promise<void>((resolve, reject) => {
    httpServer.close((err) => (err ? reject(err) : resolve()));
  });
  await closeTestDatabase();
});

async function connectMcp(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: bearer(token) } },
  });
  const client = new Client({ name: 'twiggy-genie-mcp-test', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}

function parseToolResult(result: Awaited<ReturnType<Client['callTool']>>) {
  const content = (result as { content?: unknown }).content;
  const first = Array.isArray(content) ? (content[0] as { type?: unknown; text?: unknown }) : undefined;
  if (!first || first.type !== 'text' || typeof first.text !== 'string') {
    throw new Error('Expected text tool content');
  }
  return { isError: result.isError === true, data: JSON.parse(first.text) as Record<string, any> };
}

describe('Official MCP server', () => {
  it('authenticates every /mcp request and rejects unsupported methods', async () => {
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const initializeBody = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      },
    };

    const noAuthPost = await request(app).post('/mcp').send(initializeBody);
    expect(noAuthPost.status).toBe(401);

    const badAuthPost = await request(app)
      .post('/mcp')
      .set('Authorization', 'Bearer not.a.valid.token')
      .send(initializeBody);
    expect(badAuthPost.status).toBe(401);

    const noAuthGet = await request(app).get('/mcp');
    expect(noAuthGet.status).toBe(401);

    const authGet = await request(app).get('/mcp').set('Authorization', bearer(token));
    expect(authGet.status).toBe(405);
    expect(authGet.body.error.code).toBe(-32000);

    const authDelete = await request(app).delete('/mcp').set('Authorization', bearer(token));
    expect(authDelete.status).toBe(405);
  });

  it('lists exactly the 8 required tools and never exposes a user_id input', async () => {
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const { client, transport } = await connectMcp(token);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(REQUIRED_TOOLS);
      for (const tool of tools) {
        expect(tool.inputSchema.type).toBe('object');
        expect(JSON.stringify(tool.inputSchema)).not.toContain('user_id');
      }
    } finally {
      await transport.close();
    }
  });

  it('runs the full search -> menu -> cart -> preview -> place -> track -> cancel flow', async () => {
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const { client, transport } = await connectMcp(token);
    try {
      const search = parseToolResult(
        await client.callTool({
          name: 'search_restaurants',
          arguments: { city: 'Bengaluru', open_only: true, q: 'Chaat Hub', limit: 10 },
        }),
      );
      expect(search.isError).toBe(false);
      expect(search.data.restaurants.some((r: { id: string }) => r.id === 'R001')).toBe(true);

      const menu = parseToolResult(
        await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } }),
      );
      expect(menu.isError).toBe(false);
      expect(menu.data.dishes).toHaveLength(25);
      const allowed = menu.data.dishes.find((d: { id: string }) => d.id === 'D0001');
      const blocked = menu.data.dishes.find((d: { id: string }) => d.id === 'D0002');
      expect(allowed.allowed).toBe(true);
      expect(blocked.allowed).toBe(false);
      expect(blocked.blocked_reasons).toContain('diet:veg');

      const added = parseToolResult(
        await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 2 } }),
      );
      expect(added.isError).toBe(false);
      expect(added.data.total).toBe(686);
      expect(added.data.restaurant_id).toBe('R001');

      const cart = parseToolResult(await client.callTool({ name: 'view_cart', arguments: {} }));
      expect(cart.isError).toBe(false);
      expect(cart.data.total).toBe(686);

      const preview = parseToolResult(await client.callTool({ name: 'preview_order', arguments: {} }));
      expect(preview.isError).toBe(false);
      expect(preview.data.confirmation_id.length).toBeGreaterThanOrEqual(16);
      expect(preview.data.requires_high_value_confirmation).toBe(false);

      const placed = parseToolResult(
        await client.callTool({
          name: 'place_order',
          arguments: {
            confirmation_id: preview.data.confirmation_id,
            delivery_address: 'Koramangala',
          },
        }),
      );
      expect(placed.isError).toBe(false);
      expect(placed.data.order.status).toBe('placed');
      expect(placed.data.order.delivery_address).toBe('Koramangala');
      expect(placed.data.order.total).toBe(686);

      const tracked = parseToolResult(
        await client.callTool({ name: 'track_order', arguments: { order_id: placed.data.order.id } }),
      );
      expect(tracked.data.order.status).toBe('placed');

      const cancelled = parseToolResult(
        await client.callTool({ name: 'cancel_order', arguments: { order_id: placed.data.order.id } }),
      );
      expect(cancelled.isError).toBe(false);
      expect(cancelled.data.order.status).toBe('cancelled');
    } finally {
      await transport.close();
    }
  });

  it('enforces diet, allergen, closed restaurant, and high-value guardrails via tool errors', async () => {
    const jainToken = await evalToken({ diet: 'jain', allergens: ['peanut'], city: 'Bengaluru' });
    const jain = await connectMcp(jainToken);
    try {
      const dietError = parseToolResult(
        await jain.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001' } }),
      );
      expect(dietError.isError).toBe(true);
      expect(dietError.data.error).toBe('DIET_RESTRICTION');

      const allergenError = parseToolResult(
        await jain.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0010' } }),
      );
      expect(allergenError.isError).toBe(true);
      expect(allergenError.data.error).toBe('ALLERGEN_RESTRICTION');
    } finally {
      await jain.transport.close();
    }

    const nonvegToken = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const nonveg = await connectMcp(nonvegToken);
    try {
      const closedError = parseToolResult(
        await nonveg.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0302' } }),
      );
      expect(closedError.isError).toBe(true);
      expect(closedError.data.error).toBe('RESTAURANT_CLOSED');

      const bigCart = parseToolResult(
        await nonveg.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0002', quantity: 8 } }),
      );
      expect(bigCart.isError).toBe(false);
      expect(bigCart.data.total).toBeGreaterThan(2000);

      const missingConfirmation = parseToolResult(
        await nonveg.client.callTool({ name: 'preview_order', arguments: {} }),
      );
      expect(missingConfirmation.isError).toBe(true);
      expect(missingConfirmation.data.error).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');

      const preview = parseToolResult(
        await nonveg.client.callTool({
          name: 'preview_order',
          arguments: { high_value_confirmed: true },
        }),
      );
      expect(preview.isError).toBe(false);
      expect(preview.data.requires_high_value_confirmation).toBe(true);

      const placed = parseToolResult(
        await nonveg.client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: preview.data.confirmation_id },
        }),
      );
      expect(placed.isError).toBe(false);
      expect(placed.data.order.status).toBe('placed');
    } finally {
      await nonveg.transport.close();
    }
  });

  it('isolates users by bearer token', async () => {
    const tokenA = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const tokenB = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });

    const a = await connectMcp(tokenA);
    let orderId = '';
    try {
      const added = parseToolResult(
        await a.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001' } }),
      );
      expect(added.isError).toBe(false);
      const preview = parseToolResult(await a.client.callTool({ name: 'preview_order', arguments: {} }));
      const placed = parseToolResult(
        await a.client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: preview.data.confirmation_id },
        }),
      );
      orderId = placed.data.order.id;
    } finally {
      await a.transport.close();
    }

    const b = await connectMcp(tokenB);
    try {
      const cart = parseToolResult(await b.client.callTool({ name: 'view_cart', arguments: {} }));
      expect(cart.data.items).toEqual([]);
      const tracked = parseToolResult(
        await b.client.callTool({ name: 'track_order', arguments: { order_id: orderId } }),
      );
      expect(tracked.isError).toBe(true);
      expect(tracked.data.error).toBe('ORDER_NOT_FOUND');
    } finally {
      await b.transport.close();
    }
  });
});
