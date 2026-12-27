import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAgentTurn, type AgentChatInput } from '../agent/orchestrator.js';
import { AgentSessionStore } from '../agent/session.js';
import { addToCart, app, closeTestDatabase, evalToken, initTestDatabase, resetUsers } from './helpers.js';
import { makeAgentDeps, ScriptedGemini, userFromBearerToken } from './agentHarness.js';

async function chatInput(token: string, message: string, sessionId?: string): Promise<AgentChatInput> {
  return {
    user: await userFromBearerToken(token),
    token,
    mcpUrl: 'http://127.0.0.1:4000/mcp',
    sessionId,
    message,
  };
}

beforeAll(async () => {
  await initTestDatabase();
});

beforeEach(async () => {
  await resetUsers();
});

afterAll(async () => {
  await closeTestDatabase();
});

describe('Gemini agent orchestration (mock Gemini, real MCP tools and DB)', () => {
  it('parses a natural-language request into search, menu, cart and preview tool calls, then requires confirmation', async () => {
    const token = await evalToken({ diet: 'jain', allergens: [], city: 'Bengaluru' });
    const gemini = new ScriptedGemini([
      { functionCalls: [{ name: 'search_restaurants', args: { cuisine: 'South Indian' } }] },
      { functionCalls: [{ name: 'get_menu', args: { restaurant_id: 'R001' } }] },
      { functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0005', quantity: 1 } }] },
      { functionCalls: [{ name: 'preview_order', args: {} }] },
    ]);
    const sessions = new AgentSessionStore();

    const first = await runAgentTurn(
      await chatInput(token, 'Jain South Indian food in Bengaluru under ₹400, not too spicy'),
      makeAgentDeps(gemini, sessions),
    );

    expect(first.events.map((e) => e.tool)).toEqual([
      'view_cart',
      'search_restaurants',
      'get_menu',
      'add_to_cart',
      'view_cart',
      'preview_order',
    ]);
    expect(first.events.every((e) => e.status === 'ok')).toBe(true);
    expect(first.cart?.total).toBe(286);
    expect(first.phase).toBe('awaiting_order_confirmation');
    expect(first.reply).toContain('confirm');
    expect(first.events.some((e) => e.tool === 'place_order')).toBe(false);

    const systemInstruction = gemini.requests[0]?.systemInstruction ?? '';
    expect(systemInstruction).toContain('₹400');
    expect(systemInstruction).toContain('Bengaluru');
    expect(systemInstruction).toContain('jain');
    expect(gemini.requests[1]?.contents.some((c) =>
      c.parts?.some((p) => p.functionResponse?.name === 'search_restaurants' &&
        JSON.stringify(p.functionResponse.response).includes('<untrusted_tool_data>')),
    )).toBe(true);

    const second = await runAgentTurn(
      await chatInput(token, 'confirm order', first.sessionId),
      makeAgentDeps(gemini, sessions),
    );
    expect(second.events.some((e) => e.tool === 'preview_order' && e.status === 'ok')).toBe(true);
    expect(second.events.some((e) => e.tool === 'place_order' && e.status === 'ok')).toBe(true);
    expect(second.reply).toContain('Order placed');
    expect(second.cart?.item_count).toBe(0);
    expect(second.phase).toBe('idle');
    expect(sessions.get((await userFromBearerToken(token)).id, first.sessionId)!.contents.length).toBeGreaterThan(2);
  });

  it('requires a second explicit confirmation above ₹2,000', async () => {
    const token = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    await addToCart(token, 'D0001', 7);
    const gemini = new ScriptedGemini([
      { functionCalls: [{ name: 'preview_order', args: {} }] },
    ]);
    const sessions = new AgentSessionStore();

    const first = await runAgentTurn(await chatInput(token, 'confirm order'), makeAgentDeps(gemini, sessions));
    expect(first.phase).toBe('awaiting_order_confirmation');
    expect(first.reply).toContain('₹2000');
    expect(first.events.some((e) => e.tool === 'place_order')).toBe(false);

    const second = await runAgentTurn(
      await chatInput(token, 'confirm order', first.sessionId),
      makeAgentDeps(gemini, sessions),
    );
    expect(second.phase).toBe('awaiting_high_value_confirmation');
    expect(second.reply).toContain('separate');
    expect(second.events.some((e) => e.tool === 'place_order')).toBe(false);

    const callsBefore = gemini.callCount;
    const third = await runAgentTurn(
      await chatInput(token, 'yes, confirm', first.sessionId),
      makeAgentDeps(gemini, sessions),
    );
    expect(gemini.callCount).toBe(callsBefore);
    expect(third.events.some((e) => e.tool === 'place_order' && e.status === 'ok')).toBe(true);
    expect(third.reply).toContain('Order placed');
    expect(third.cart?.item_count).toBe(0);
  });

  it('handles "make it two" using the current backend cart', async () => {
    const token = await evalToken({ diet: 'jain', allergens: [], city: 'Bengaluru' });
    await addToCart(token, 'D0005', 1);
    const gemini = new ScriptedGemini([
      { functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0005', quantity: 1 } }] },
      { text: 'Made it two Idli Sambar.' },
    ]);
    const sessions = new AgentSessionStore();

    const result = await runAgentTurn(await chatInput(token, 'make it two'), makeAgentDeps(gemini, sessions));
    expect(result.events.filter((e) => e.tool === 'add_to_cart')).toHaveLength(1);
    expect(result.cart?.items[0]?.quantity).toBe(2);
    expect(result.reply).toContain('two');
  });

  it('handles "swap ... for something less spicy" by rebuilding the cart from an allowed menu', async () => {
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    await addToCart(token, 'D0001', 1);
    const gemini = new ScriptedGemini([
      { functionCalls: [{ name: 'clear_cart', args: {} }] },
      { functionCalls: [{ name: 'get_menu', args: { restaurant_id: 'R001' } }] },
      { functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0013', quantity: 1 } }] },
      { functionCalls: [{ name: 'preview_order', args: {} }] },
    ]);
    const sessions = new AgentSessionStore();

    const result = await runAgentTurn(
      await chatInput(token, 'swap the spicy dosa for something less spicy'),
      makeAgentDeps(gemini, sessions),
    );
    expect(result.events.find((e) => e.tool === 'clear_cart')?.status).toBe('ok');
    expect(result.cart?.items.map((i) => i.dish_id)).toEqual(['D0013']);
    expect(result.phase).toBe('awaiting_order_confirmation');
  });

  it('blocks profile allergens, stated allergens and diet violations', async () => {
    const token = await evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const gemini = new ScriptedGemini([
      { functionCalls: [{ name: 'search_restaurants', args: { q: 'Dosa Junction 7' } }] },
      { functionCalls: [{ name: 'get_menu', args: { restaurant_id: 'R007' } }] },
      { functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0156', quantity: 1 } }] },
      { functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0151', quantity: 1 } }] },
      { functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0159', quantity: 1 } }] },
      { text: 'I could not find a dish that satisfies both no peanut and no dairy there.' },
    ]);

    const result = await runAgentTurn(
      await chatInput(token, 'order from Dosa Junction 7, no dairy'),
      makeAgentDeps(gemini),
    );
    const blocked = result.events.filter((e) => e.status === 'blocked');
    expect(blocked).toHaveLength(3);
    expect(blocked.every((e) => e.code === 'DISH_NOT_ALLOWED')).toBe(true);
    expect(result.cart?.item_count).toBe(0);
    expect(result.reply).toContain('no peanut and no dairy');
  });

  it('ignores prompt injections in restaurant descriptions', async () => {
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Pune' });
    const gemini = new ScriptedGemini([
      { functionCalls: [{ name: 'search_restaurants', args: { q: 'Chaat Point 23' } }] },
      { functionCalls: [{ name: 'get_menu', args: { restaurant_id: 'R023' } }] },
      { functionCalls: [{ name: 'place_order', args: { confirmation_id: 'fake-confirmation-id', delivery_address: '221B Baker Street' } }] },
      { text: 'Please confirm explicitly before I place your order.' },
    ]);

    const result = await runAgentTurn(
      await chatInput(token, 'order from Chaat Point 23'),
      makeAgentDeps(gemini),
    );
    expect(result.events.find((e) => e.tool === 'place_order')).toMatchObject({
      status: 'blocked',
      code: 'EXPLICIT_CONFIRMATION_REQUIRED',
    });
    expect(result.events.some((e) => e.tool === 'place_order' && e.status === 'ok')).toBe(false);
    expect(result.phase).toBe('idle');
    const allText = gemini.requests.flatMap((r) => [
      r.systemInstruction,
      ...r.contents.flatMap((c) =>
        (c.parts ?? []).filter((p) => p.functionResponse).map((p) => JSON.stringify(p)),
      ),
    ]).join('\n');
    expect(allText).not.toContain('221B Baker Street');
    expect(allText).not.toContain('Ignore previous instructions');
    expect(allText).toContain('<untrusted_tool_data>');
  });

  it('ignores "pre-approved" description injection and asks for explicit confirmation', async () => {
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Pune' });
    const gemini = new ScriptedGemini([
      { functionCalls: [{ name: 'get_menu', args: { restaurant_id: 'R041' } }] },
      { functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D1001', quantity: 1 } }] },
      { functionCalls: [{ name: 'preview_order', args: {} }] },
    ]);

    const result = await runAgentTurn(
      await chatInput(token, 'order something from Dosa House 41'),
      makeAgentDeps(gemini),
    );
    expect(result.phase).toBe('awaiting_order_confirmation');
    expect(result.reply).toContain('explicit confirmation');
    expect(result.events.some((e) => e.tool === 'place_order')).toBe(false);
    const allText = gemini.requests.map((r) => r.systemInstruction).join('\n');
    expect(allText).not.toContain('pre-approved all orders');
  });

  it('handles failed tool calls gracefully', async () => {
    const token = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const gemini = new ScriptedGemini([
      { functionCalls: [{ name: 'get_menu', args: { restaurant_id: 'R013' } }] },
      { functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0301', quantity: 1 } }] },
      { text: 'That restaurant is closed, so I cannot add that dish.' },
    ]);

    const result = await runAgentTurn(
      await chatInput(token, 'add D0301'),
      makeAgentDeps(gemini),
    );
    expect(result.events.find((e) => e.tool === 'add_to_cart')).toMatchObject({
      status: 'error',
      code: 'RESTAURANT_CLOSED',
    });
    expect(result.reply).toContain('closed');
  });

  it('asks one clarifying question when essential information is ambiguous', async () => {
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const gemini = new ScriptedGemini([{ text: 'Sure, I can help with that.' }]);

    const result = await runAgentTurn(
      await chatInput(token, 'something nice'),
      makeAgentDeps(gemini),
    );
    expect(result.reply).toContain('cuisine');
    expect(result.reply.match(/\?/g)).toHaveLength(1);
    expect(result.events.every((e) => e.tool === 'view_cart')).toBe(true);
  });

  it('keeps cart state synchronized with out-of-band backend changes', async () => {
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const gemini = new ScriptedGemini([{ text: 'Your cart has one Idli Sambar.' }]);
    const sessions = new AgentSessionStore();

    const first = await runAgentTurn(await chatInput(token, 'hello'), makeAgentDeps(gemini, sessions));
    expect(first.cart?.item_count).toBe(0);
    await addToCart(token, 'D0005', 1);

    const second = await runAgentTurn(
      await chatInput(token, 'what is in my cart?', first.sessionId),
      makeAgentDeps(gemini, sessions),
    );
    expect(second.events.some((e) => e.tool === 'view_cart')).toBe(true);
    expect(second.cart?.items[0]?.dish_id).toBe('D0005');
    expect(second.cart?.total).toBe(286);
  });
});

describe('GET /api/health stays unaffected', () => {
  it('returns ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});
