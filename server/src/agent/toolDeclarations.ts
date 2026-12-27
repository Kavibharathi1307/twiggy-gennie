import type { FunctionDeclaration } from '@google/genai';
import type { McpToolDefinition } from './mcpGateway.js';

function sanitizeSchema(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === '$schema' || key === 'format') continue;
    if (Array.isArray(value)) {
      out[key] = value;
      continue;
    }
    if (value && typeof value === 'object') {
      out[key] = sanitizeSchema(value as Record<string, unknown>);
      continue;
    }
    out[key] = value;
  }
  if (out.exclusiveMinimum === 0 && out.type === 'integer') {
    delete out.exclusiveMinimum;
    out.minimum = 1;
  }
  if (typeof out.maximum === 'number' && out.maximum > 1_000_000_000) {
    delete out.maximum;
  }
  return out;
}

export function toGeminiFunctionDeclarations(tools: McpToolDefinition[]): FunctionDeclaration[] {
  const declarations: FunctionDeclaration[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parametersJsonSchema: {
      ...sanitizeSchema(tool.inputSchema),
      type: 'object',
      additionalProperties: false,
    },
  }));

  declarations.push({
    name: 'clear_cart',
    description:
      'Agent helper (not an MCP tool): removes all items from the authenticated user cart so it can be rebuilt for an explicit remove/swap/replace request. Call only when the user explicitly asks to remove, swap or replace cart items. Takes no arguments.',
    parametersJsonSchema: { type: 'object', properties: {}, additionalProperties: false },
  });

  return declarations;
}
