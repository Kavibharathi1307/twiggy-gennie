import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AgentError } from './errors.js';

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolCallResult {
  name: string;
  isError: boolean;
  data: unknown;
}

export interface McpToolGateway {
  listTools(): Promise<McpToolDefinition[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult>;
  close(): Promise<void>;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new AgentError('MCP_TIMEOUT', message, 504)), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export class HttpMcpToolGateway implements McpToolGateway {
  private readonly transport: StreamableHTTPClientTransport;
  private readonly client: Client;
  private connected = false;

  private constructor(
    mcpUrl: string,
    token: string,
    private readonly timeoutMs: number,
  ) {
    this.transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    this.client = new Client({ name: 'twiggy-genie-agent', version: '1.0.0' });
  }

  static async create(mcpUrl: string, token: string, timeoutMs = 15000): Promise<HttpMcpToolGateway> {
    const gateway = new HttpMcpToolGateway(mcpUrl, token, timeoutMs);
    await withTimeout(gateway.client.connect(gateway.transport), timeoutMs, 'MCP connection timed out');
    gateway.connected = true;
    return gateway;
  }

  async listTools(): Promise<McpToolDefinition[]> {
    this.assertConnected();
    const { tools } = await withTimeout(
      this.client.listTools(),
      this.timeoutMs,
      'MCP tools/list timed out',
    );
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
    }));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    this.assertConnected();
    const result = await withTimeout(
      this.client.callTool({ name, arguments: args }),
      this.timeoutMs,
      `MCP tool ${name} timed out`,
    );
    const content = (result as { content?: unknown }).content;
    const first = Array.isArray(content)
      ? (content[0] as { type?: unknown; text?: unknown } | undefined)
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
  }

  async close(): Promise<void> {
    if (this.connected) {
      await this.transport.close().catch(() => undefined);
      this.connected = false;
    }
  }

  private assertConnected(): void {
    if (!this.connected) {
      throw new AgentError('MCP_NOT_CONNECTED', 'MCP client is not connected', 500);
    }
  }
}
