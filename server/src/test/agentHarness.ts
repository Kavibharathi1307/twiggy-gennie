import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { GeminiGenerateRequest, GeminiGenerateResult, GeminiFunctionCall, GeminiModelClient } from '../agent/gemini.js';
import type { AgentDependencies } from '../agent/orchestrator.js';
import type { McpToolCallResult, McpToolDefinition, McpToolGateway } from '../agent/mcpGateway.js';
import { AgentSessionStore } from '../agent/session.js';
import type { PublicUser } from '../auth/service.js';
import { getUserById } from '../auth/service.js';
import { verifyBearerToken } from '../auth/tokens.js';
import { clearCart } from '../domain/cart.js';
import { createMcpServer } from '../mcp/tools.js';

export async function createInMemoryGateway(user: PublicUser): Promise<McpToolGateway> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(user);
  const client = new Client({ name: 'twiggy-genie-agent-test', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    async listTools(): Promise<McpToolDefinition[]> {
      const { tools } = await client.listTools();
      return tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
      }));
    },
    async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
      const result = await client.callTool({ name, arguments: args });
      const first = Array.isArray(result.content)
        ? (result.content[0] as { type?: unknown; text?: unknown } | undefined)
        : undefined;
      let data: unknown = {};
      if (first?.type === 'text' && typeof first.text === 'string') {
        try {
          data = JSON.parse(first.text);
        } catch {
          data = { message: first.text };
        }
      }
      return { name, isError: result.isError === true, data };
    },
    async close(): Promise<void> {
      await client.close();
      await server.close();
    },
  };
}

export interface ScriptedStep {
  functionCalls?: GeminiFunctionCall[];
  text?: string;
}

export class ScriptedGemini implements GeminiModelClient {
  readonly requests: GeminiGenerateRequest[] = [];
  private index = 0;

  constructor(private readonly steps: ScriptedStep[]) {}

  get callCount(): number {
    return this.index;
  }

  async generateContent(request: GeminiGenerateRequest): Promise<GeminiGenerateResult> {
    this.requests.push(request);
    const step = this.steps[Math.min(this.index++, this.steps.length - 1)] ?? {};
    const functionCalls = step.functionCalls ?? [];
    const rawParts = functionCalls.map((call) => ({
      functionCall: { name: call.name ?? '', args: call.args ?? {} },
    }));
    return { text: step.text ?? '', functionCalls, rawParts };
  }
}

export async function userFromBearerToken(token: string): Promise<PublicUser> {
  const payload = verifyBearerToken(token);
  if (!payload) throw new Error('Invalid bearer token');
  const user = await getUserById(payload.sub);
  if (!user) throw new Error('User not found');
  return user;
}

export function makeAgentDeps(
  gemini: GeminiModelClient,
  sessions = new AgentSessionStore(),
): AgentDependencies {
  return {
    gemini,
    sessions,
    gatewayFactory: async (_mcpUrl, token) => createInMemoryGateway(await userFromBearerToken(token)),
    clearCart: async (_mcpUrl, token) => {
      const user = await userFromBearerToken(token);
      try {
        return { data: await clearCart(user), isError: false };
      } catch (error) {
        return {
          data: { error: 'CART_CLEAR_FAILED', message: error instanceof Error ? error.message : 'Failed to clear cart' },
          isError: true,
        };
      }
    },
  };
}
