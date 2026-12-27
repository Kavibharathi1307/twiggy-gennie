import type { Content } from '@google/genai';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import type { CartView } from '../domain/cart.js';

export interface PendingPreview {
  confirmation_id: string;
  restaurant_name: string;
  total: number;
  eta_minutes: number;
  requires_high_value_confirmation: boolean;
  expires_at: string;
}

export interface DishRecord {
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  menuAllowed?: boolean;
}

export interface AgentSession {
  id: string;
  userId: string;
  contents: Content[];
  phase: 'idle' | 'cart_editing' | 'awaiting_order_confirmation' | 'awaiting_high_value_confirmation';
  pendingPreview: PendingPreview | null;
  canPlaceOrder: boolean;
  highValueConfirmed: boolean;
  orderPlacementStarted: boolean;
  cart: CartView | null;
  allowedDishIds: Map<string, boolean>;
  dishCatalog: Map<string, DishRecord>;
  lastUserMessage: string;
  createdAt: number;
  updatedAt: number;
}

export class AgentSessionStore {
  private readonly sessions = new Map<string, AgentSession>();

  getOrCreate(userId: string, sessionId?: string): AgentSession {
    this.prune();
    const id = sessionId ?? randomUUID();
    const key = this.key(userId, id);
    const existing = this.sessions.get(key);
    if (existing) {
      existing.updatedAt = Date.now();
      return existing;
    }
    const now = Date.now();
    const created: AgentSession = {
      id,
      userId,
      contents: [],
      phase: 'idle',
      pendingPreview: null,
      canPlaceOrder: false,
      highValueConfirmed: false,
      orderPlacementStarted: false,
      cart: null,
      allowedDishIds: new Map(),
      dishCatalog: new Map(),
      lastUserMessage: '',
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(key, created);
    return created;
  }

  get(userId: string, sessionId: string): AgentSession | undefined {
    return this.sessions.get(this.key(userId, sessionId));
  }

  delete(userId: string, sessionId: string): boolean {
    return this.sessions.delete(this.key(userId, sessionId));
  }

  private key(userId: string, sessionId: string): string {
    return `${userId}:${sessionId}`;
  }

  private prune(): void {
    const cutoff = Date.now() - config.agentSessionTtlMs;
    for (const [key, session] of this.sessions.entries()) {
      if (session.updatedAt < cutoff) this.sessions.delete(key);
    }
  }
}

export const agentSessionStore = new AgentSessionStore();
