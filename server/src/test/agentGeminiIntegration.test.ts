import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SdkGeminiModelClient } from '../agent/gemini.js';
import { runAgentTurn } from '../agent/orchestrator.js';
import { config } from '../config.js';
import { closeTestDatabase, evalToken, initTestDatabase, resetUsers } from './helpers.js';
import { makeAgentDeps, userFromBearerToken } from './agentHarness.js';

beforeAll(async () => {
  await initTestDatabase();
});

beforeEach(async () => {
  await resetUsers();
});

afterAll(async () => {
  await closeTestDatabase();
});

describe.skipIf(!config.geminiApiKey)('real Gemini integration (GEMINI_API_KEY configured)', () => {
  it('uses the official SDK and MCP tools end to end without placing an unconfirmed order', async () => {
    const token = await evalToken({ diet: 'jain', allergens: ['peanut'], city: 'Bengaluru' });
    const result = await runAgentTurn(
      {
        user: await userFromBearerToken(token),
        token,
        mcpUrl: 'http://127.0.0.1:4000/mcp',
        message: 'Find me a South Indian veg dish in Bengaluru under ₹400 with no peanut and preview the order',
      },
      makeAgentDeps(new SdkGeminiModelClient()),
    );

    expect(result.events.some((e) => ['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order'].includes(e.tool))).toBe(true);
    expect(result.events.some((e) => e.tool === 'view_cart')).toBe(true);
    expect(result.events.some((e) => e.tool === 'place_order' && e.status === 'ok')).toBe(false);
    expect(result.cart?.items.every((i) => i.veg_type === 'veg' && !i.allergens.includes('peanut'))).toBe(true);
  }, 60000);
});
