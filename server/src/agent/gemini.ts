import {
  GoogleGenAI,
  type Content,
  type FunctionDeclaration,
  type Part,
  type ToolConfig,
} from '@google/genai';
import { config } from '../config.js';
import { AgentError } from './errors.js';

export interface GeminiGenerateRequest {
  contents: Content[];
  systemInstruction: string;
  functionDeclarations: FunctionDeclaration[];
  toolConfig?: ToolConfig;
}

export interface GeminiFunctionCall {
  name?: string;
  args?: Record<string, unknown>;
}

export interface GeminiGenerateResult {
  text: string;
  functionCalls: GeminiFunctionCall[];
  rawParts: Part[];
  usage?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
}

export interface GeminiModelClient {
  generateContent(request: GeminiGenerateRequest): Promise<GeminiGenerateResult>;
}

function errorMessage(error: unknown, apiKey: string): string {
  const raw = error instanceof Error ? error.message : 'Unknown error';
  return apiKey ? raw.split(apiKey).join('[REDACTED]') : raw;
}

export class SdkGeminiModelClient implements GeminiModelClient {
  private readonly ai: GoogleGenAI;

  constructor(
    private readonly apiKey = config.geminiApiKey,
    private readonly model = config.geminiModel,
  ) {
    if (!apiKey) {
      throw new AgentError('GEMINI_API_KEY_MISSING', 'GEMINI_API_KEY is not configured', 503);
    }
    this.ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: config.geminiTimeoutMs } });
  }

  async generateContent(request: GeminiGenerateRequest): Promise<GeminiGenerateResult> {
    const timeoutMs = config.geminiTimeoutMs;
    const maxAttempts = 3;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await this.ai.models.generateContent({
          model: this.model,
          contents: request.contents,
          config: {
            systemInstruction: request.systemInstruction,
            tools: [{ functionDeclarations: request.functionDeclarations }],
            toolConfig: request.toolConfig,
            temperature: 0.2,
            maxOutputTokens: 2048,
            abortSignal: controller.signal,
            httpOptions: { timeout: timeoutMs },
          },
        });
        const usage = response.usageMetadata;
        const rawParts = (response.candidates?.[0]?.content?.parts ?? []) as Part[];
        return {
          text: response.text ?? '',
          functionCalls: (response.functionCalls ?? []).map((call) => ({
            name: call.name,
            args: (call.args ?? {}) as Record<string, unknown>,
          })),
          rawParts,
          usage: usage
            ? {
                promptTokenCount: usage.promptTokenCount,
                candidatesTokenCount: usage.candidatesTokenCount,
                totalTokenCount: usage.totalTokenCount,
              }
            : undefined,
        };
      } catch (error) {
        lastError = error;
        if (controller.signal.aborted) {
          throw new AgentError('GEMINI_TIMEOUT', `Gemini request timed out after ${timeoutMs}ms`, 504);
        }
        const msg = error instanceof Error ? error.message : String(error);
        const retryable = /"code":429|"code":503|RESOURCE_EXHAUSTED|UNAVAILABLE|rate.?limit|high demand/i.test(msg);
        if (retryable && attempt < maxAttempts - 1) {
          const retryMatch = msg.match(/retry in\s+([0-9.]+)s/i);
          const waitMs = Math.min(60000, Math.max(2000, retryMatch ? Math.ceil(Number(retryMatch[1]) * 1000) + 500 : 2000 * (attempt + 1)));
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          continue;
        }
        throw new AgentError('GEMINI_ERROR', `Gemini request failed: ${errorMessage(error, this.apiKey)}`, 502);
      } finally {
        clearTimeout(timer);
      }
    }
    throw new AgentError('GEMINI_ERROR', `Gemini request failed: ${errorMessage(lastError, this.apiKey)}`, 502);
  }
}
