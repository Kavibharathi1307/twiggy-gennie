import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AgentError } from '../agent/errors.js';
import { SdkGeminiModelClient } from '../agent/gemini.js';
import { createApp } from '../app.js';
import { closeTestDatabase, evalToken, initTestDatabase, resetUsers } from './helpers.js';
import { makeAgentDeps, ScriptedGemini } from './agentHarness.js';

beforeAll(async () => {
  await initTestDatabase();
});

beforeEach(async () => {
  await resetUsers();
});

afterAll(async () => {
  await closeTestDatabase();
});

describe('POST /api/agent/chat', () => {
  it('requires authentication', async () => {
    const app = createApp();
    const res = await request(app).post('/api/agent/chat').send({ message: 'hello' });
    expect(res.status).toBe(401);
  });

  it('validates the request body', async () => {
    const app = createApp();
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const empty = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: '   ' });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe('VALIDATION_ERROR');

    const extra = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'hello', user_id: 'someone-else' });
    expect(extra.status).toBe(400);
  });

  it('returns the reply, tool-call events, phase and synchronized cart', async () => {
    const gemini = new ScriptedGemini([
      { functionCalls: [{ name: 'get_menu', args: { restaurant_id: 'R001' } }] },
      { functionCalls: [{ name: 'add_to_cart', args: { dish_id: 'D0005', quantity: 1 } }] },
      { text: 'Added Idli Sambar to your cart.' },
    ]);
    const app = createApp({ agentDeps: makeAgentDeps(gemini) });
    const token = await evalToken({ diet: 'jain', allergens: [], city: 'Bengaluru' });

    const res = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'Add one idli sambar' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('Idli Sambar');
    expect(res.body.sessionId).toBeTruthy();
    expect(res.body.phase).toBe('idle');
    expect(res.body.cart.total).toBe(286);
    expect(res.body.events.map((e: { tool: string }) => e.tool)).toEqual([
      'view_cart',
      'get_menu',
      'add_to_cart',
      'view_cart',
    ]);
    expect(JSON.stringify(res.body)).not.toContain(process.env.GEMINI_API_KEY || 'NO_KEY');
  });

  it('maps AgentError to the proper HTTP status and code without leaking secrets', async () => {
    const app = createApp({
      agentDeps: makeAgentDeps({
        async generateContent() {
          throw new AgentError('GEMINI_TIMEOUT', 'Gemini request timed out after 30000ms', 504);
        },
      }),
    });
    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' });

    const res = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'hello' });

    expect(res.status).toBe(504);
    expect(res.body.error).toBe('GEMINI_TIMEOUT');
  });

  it('requires GEMINI_API_KEY in the SDK client', () => {
    expect(() => new SdkGeminiModelClient('')).toThrow('GEMINI_API_KEY is not configured');
  });
});
