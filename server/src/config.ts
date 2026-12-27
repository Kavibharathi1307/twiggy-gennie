import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const projectRoot = path.resolve(serverRoot, '..');
export const datasetDir = path.join(projectRoot, 'dataset', 'twiggy_genie_v1');

dotenv.config({ path: path.join(projectRoot, '.env'), quiet: true });

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}. See .env.example and README.md.`);
  }
  return value;
}

const port = Number(process.env.PORT ?? 4000);

export const config = {
  databaseUrl: requiredEnv('DATABASE_URL'),
  port,
  jwtSecret: requiredEnv('JWT_SECRET'),
  confirmationSecret: process.env.CONFIRMATION_SECRET ?? requiredEnv('JWT_SECRET'),
  tokenTtlSeconds: 86400,
  confirmationTtlSeconds: Number(process.env.CONFIRMATION_TTL_SECONDS ?? 600),
  highValueThreshold: Number(process.env.HIGH_VALUE_THRESHOLD ?? 2000),
  travelKmPerMinute: Number(process.env.TRAVEL_KM_PER_MINUTE ?? 0.5),
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite',
  geminiTimeoutMs: Number(process.env.GEMINI_TIMEOUT_MS ?? 30000),
  agentMaxToolTurns: Number(process.env.AGENT_MAX_TOOL_TURNS ?? 8),
  agentSessionTtlMs: Number(process.env.AGENT_SESSION_TTL_MS ?? 1800000),
  agentMcpUrl: process.env.AGENT_MCP_URL ?? `http://127.0.0.1:${port}/mcp`,
};
