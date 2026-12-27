import type { Content, FunctionDeclaration, Part } from '@google/genai';
import { config } from '../config.js';
import type { PublicUser } from '../auth/service.js';
import type { CartView } from '../domain/cart.js';
import { requiresHighValueConfirmation } from '../domain/guardrails.js';
import { SdkGeminiModelClient, type GeminiModelClient } from './gemini.js';
import { HttpMcpToolGateway, type McpToolGateway } from './mcpGateway.js';
import { buildSystemInstruction, sanitizeToolData, wrapUntrustedToolData } from './prompt.js';
import {
  checkToolPolicy,
  dishAllowedForConstraint,
  effectiveAllergens,
  effectiveBudget,
  effectiveCity,
  effectiveDiet,
  needsClarifyingQuestion,
  parseConstraints,
  type ParsedConstraints,
} from './policy.js';
import { agentSessionStore, type AgentSession, type PendingPreview } from './session.js';
import { toGeminiFunctionDeclarations } from './toolDeclarations.js';

export interface AgentToolEvent {
  tool: string;
  args: Record<string, unknown>;
  status: 'ok' | 'error' | 'blocked';
  code?: string;
  error?: string;
  data?: unknown;
}

export interface AgentChatInput {
  user: PublicUser;
  token: string;
  mcpUrl: string;
  sessionId?: string;
  message: string;
}

export interface AgentChatResponse {
  sessionId: string;
  reply: string;
  events: AgentToolEvent[];
  phase: AgentSession['phase'];
  cart: CartView | null;
}

export interface AgentDependencies {
  gemini?: GeminiModelClient;
  gatewayFactory?: (mcpUrl: string, token: string) => Promise<McpToolGateway>;
  clearCart?: (mcpUrl: string, token: string) => Promise<{ data: unknown; isError: boolean }>;
  sessions?: typeof agentSessionStore;
}

const SENSITIVE_KEYS = new Set(['confirmation_id', 'token_hash', 'api_key']);

async function httpClearCart(
  mcpUrl: string,
  token: string,
): Promise<{ data: unknown; isError: boolean }> {
  const baseUrl = mcpUrl.replace(/\/mcp\/?$/, '');
  try {
    const res = await fetch(`${baseUrl}/api/cart`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(config.geminiTimeoutMs),
    });
    const data = (await res.json().catch(() => ({}))) as unknown;
    return { data, isError: !res.ok };
  } catch {
    return { data: { error: 'CART_CLEAR_FAILED', message: 'Could not clear cart' }, isError: true };
  }
}

function trimHistory(contents: Content[]): void {
  if (contents.length <= 40) return;
  let start = contents.length - 40;
  const first = contents[start];
  if (first?.role === 'user' && Array.isArray(first.parts) && first.parts.some((p) => p.functionResponse)) {
    start += 1;
  }
  contents.splice(0, start);
}

function redactForEvent(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(redactForEvent);
  if (data && typeof data === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key)) continue;
      out[key] = redactForEvent(value);
    }
    return out;
  }
  return data;
}

function errorInfo(data: unknown): { code?: string; message?: string } {
  if (data && typeof data === 'object' && 'error' in data) {
    const obj = data as { error?: unknown; message?: unknown };
    return {
      code: typeof obj.error === 'string' ? obj.error : undefined,
      message: typeof obj.message === 'string' ? obj.message : undefined,
    };
  }
  return {};
}

function toFunctionResponse(name: string, payload: unknown): Part {
  return {
    functionResponse: {
      name,
      response: payload as Record<string, unknown>,
    },
  };
}

function previewFromData(data: unknown): PendingPreview | null {
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  if (typeof obj.confirmation_id !== 'string') return null;
  return {
    confirmation_id: obj.confirmation_id,
    restaurant_name: typeof obj.restaurant_name === 'string' ? obj.restaurant_name : '',
    total: typeof obj.total === 'number' ? obj.total : 0,
    eta_minutes: typeof obj.eta_minutes === 'number' ? obj.eta_minutes : 0,
    requires_high_value_confirmation: obj.requires_high_value_confirmation === true,
    expires_at: typeof obj.expires_at === 'string' ? obj.expires_at : '',
  };
}

function confirmationPrompt(session: AgentSession): string {
  const preview = session.pendingPreview;
  const total = preview?.total ?? session.cart?.total ?? 0;
  const eta = preview?.eta_minutes ?? session.cart?.eta_minutes;
  const restaurant = preview?.restaurant_name || session.cart?.restaurant_id || 'your selected restaurant';
  const details = `Restaurant: ${restaurant}, total: ₹${total}${eta !== null && eta !== undefined ? `, ETA: ${eta} min` : ''}.`;

  const highValueNotice = requiresHighValueConfirmation(total)
    ? ` This is above the ₹${config.highValueThreshold} high-value threshold and will require one more explicit confirmation.`
    : '';

  if (session.phase === 'awaiting_high_value_confirmation') {
    return `This order totals ₹${total}, which is above the ₹${config.highValueThreshold} high-value threshold. ${details} Please give a separate, explicit confirmation to place this high-value order.`;
  }
  return `Ready to place your order? ${details}${highValueNotice} Please reply with explicit confirmation (for example, "confirm order") to proceed.`;
}

function resetConfirmationState(session: AgentSession): void {
  session.phase = 'cart_editing';
  session.pendingPreview = null;
  session.canPlaceOrder = false;
  session.highValueConfirmed = false;
  session.orderPlacementStarted = false;
}

function handleConfirmationTurn(session: AgentSession, parsed: ParsedConstraints): void {
  if (parsed.editIntent || parsed.isCancellation) {
    if (session.phase === 'awaiting_order_confirmation' || session.phase === 'awaiting_high_value_confirmation') {
      resetConfirmationState(session);
    }
    return;
  }
  if (!parsed.isExplicitConfirmation) {
    if (session.phase === 'awaiting_order_confirmation' || session.phase === 'awaiting_high_value_confirmation') {
      resetConfirmationState(session);
    }
    return;
  }
  if (session.phase === 'awaiting_order_confirmation') {
    const total = session.pendingPreview?.total ?? session.cart?.total ?? 0;
    if (requiresHighValueConfirmation(total)) {
      session.phase = 'awaiting_high_value_confirmation';
      session.pendingPreview = null;
      session.canPlaceOrder = false;
      session.highValueConfirmed = false;
      return;
    }
    session.canPlaceOrder = true;
    session.highValueConfirmed = false;
    return;
  }
  if (session.phase === 'awaiting_high_value_confirmation') {
    session.canPlaceOrder = true;
    session.highValueConfirmed = true;
  }
}

async function invokeTool(
  gateway: McpToolGateway,
  name: string,
  args: Record<string, unknown>,
  events: AgentToolEvent[],
  status: 'ok' | 'error' = 'ok',
): Promise<{ data: unknown; isError: boolean; event: AgentToolEvent }> {
  const result = await gateway.callTool(name, args);
  const cleaned = sanitizeToolData(result.data, name);
  const info = result.isError ? errorInfo(cleaned) : {};
  const event: AgentToolEvent = {
    tool: name,
    args,
    status: result.isError || status === 'error' ? 'error' : 'ok',
    ...(info.code ? { code: info.code } : {}),
    ...(info.message ? { error: info.message } : {}),
    ...(result.isError ? {} : { data: redactForEvent(cleaned) }),
  };
  events.push(event);
  return { data: cleaned, isError: result.isError, event };
}

async function syncCart(
  gateway: McpToolGateway,
  session: AgentSession,
  events: AgentToolEvent[],
): Promise<CartView | null> {
  const result = await invokeTool(gateway, 'view_cart', {}, events);
  if (!result.isError && result.data && typeof result.data === 'object') {
    session.cart = result.data as CartView;
    recordCartDishes(session, session.cart);
    return session.cart;
  }
  return session.cart;
}

function recordCartDishes(session: AgentSession, cart: CartView): void {
  for (const item of cart.items) {
    if (!session.dishCatalog.has(item.dish_id)) {
      session.dishCatalog.set(item.dish_id, {
        veg_type: item.veg_type,
        jain_friendly: item.jain_friendly,
        allergens: item.allergens,
      });
    }
  }
}

function recordMenuAllowedDishes(session: AgentSession, data: unknown): void {
  if (!data || typeof data !== 'object') return;
  const dishes = (data as { dishes?: unknown }).dishes;
  if (!Array.isArray(dishes)) return;
  for (const dish of dishes) {
    if (!dish || typeof dish !== 'object') continue;
    const entry = dish as {
      id?: unknown;
      veg_type?: unknown;
      jain_friendly?: unknown;
      allergens?: unknown;
      allowed?: unknown;
    };
    if (typeof entry.id !== 'string') continue;
    const allowed = entry.allowed === true;
    session.allowedDishIds.set(entry.id, allowed);
    session.dishCatalog.set(entry.id, {
      veg_type: typeof entry.veg_type === 'string' ? entry.veg_type : '',
      jain_friendly: entry.jain_friendly === true,
      allergens: Array.isArray(entry.allergens) ? entry.allergens.filter((a): a is string => typeof a === 'string') : [],
      menuAllowed: allowed,
    });
  }
}

async function placeConfirmedOrder(
  gateway: McpToolGateway,
  session: AgentSession,
  events: AgentToolEvent[],
  parsed: ParsedConstraints,
  user: PublicUser,
): Promise<string | null> {
  session.orderPlacementStarted = true;
  const budget = effectiveBudget(user, parsed);
  const previewArgs: Record<string, unknown> = {};
  if (budget !== undefined) previewArgs.max_total = budget;
  if (session.highValueConfirmed) previewArgs.high_value_confirmed = true;

  const previewResult = await invokeTool(gateway, 'preview_order', previewArgs, events);
  if (previewResult.isError) {
    const info = errorInfo(previewResult.data);
    return `Order not placed: ${info.message ?? 'preview failed'}.`;
  }
  const preview = previewFromData(previewResult.data);
  if (!preview) return 'Order not placed: no valid confirmation was issued.';
  session.pendingPreview = preview;

  const placeResult = await invokeTool(gateway, 'place_order', { confirmation_id: preview.confirmation_id }, events);
  if (placeResult.isError) {
    const info = errorInfo(placeResult.data);
    return `Order not placed: ${info.message ?? 'place_order failed'}.`;
  }
  resetConfirmationState(session);
  session.phase = 'idle';
  session.pendingPreview = null;
  session.cart = (await invokeTool(gateway, 'view_cart', {}, events)).data as CartView;
  const order = (placeResult.data as { order?: { id?: string; total?: number; eta_minutes?: number; status?: string } })?.order;
  return `Order placed${order?.id ? ` (${order.id})` : ''}: ${preview.restaurant_name || 'your restaurant'}, ₹${order?.total ?? preview.total}, ETA ${order?.eta_minutes ?? preview.eta_minutes} min.`;
}

interface SafeAlternative {
  restaurantName: string;
  dishName: string;
  price: number;
  quantity: number;
  total: number;
  explanation: string;
}

async function proposeSafeAlternative(
  gateway: McpToolGateway,
  session: AgentSession,
  events: AgentToolEvent[],
  parsed: ParsedConstraints,
  user: PublicUser,
  budget: number | undefined,
  city: string | undefined,
  maxEtaMinutes: number | undefined,
  modelReply: string,
): Promise<SafeAlternative | null> {
  const searchArgs: Record<string, unknown> = { open_only: true, limit: 120 };
  if (city) searchArgs.city = city;
  const search = await invokeTool(gateway, 'search_restaurants', searchArgs, events);
  if (search.isError) return null;
  const restaurants = ((search.data as { restaurants?: unknown })?.restaurants ?? []) as Array<Record<string, unknown>>;
  const diet = effectiveDiet(user, parsed);
  const allergens = effectiveAllergens(user, parsed);

  const messageTokens = new Set(
    (session.lastUserMessage ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 4 && !['order', 'please', 'something', 'anything', 'without', 'allergic', 'allergy', 'under', 'within', 'minutes', 'minute', 'deliver', 'arrives', 'restaurant', 'vegetarian'].includes(word)),
  );

  let best: { score: number; restaurant: Record<string, unknown>; dish: Record<string, unknown>; quantity: number } | null = null;
  for (const restaurant of restaurants) {
    const restaurantId = restaurant.id;
    if (typeof restaurantId !== 'string') continue;
    const menu = await invokeTool(gateway, 'get_menu', { restaurant_id: restaurantId }, events);
    if (menu.isError) continue;
    recordMenuAllowedDishes(session, menu.data);
    const dishes = ((menu.data as { dishes?: unknown })?.dishes ?? []) as Array<Record<string, unknown>>;
    for (const dish of dishes) {
      if (dish.allowed !== true) continue;
      const price = typeof dish.price === 'number' ? dish.price : 0;
      if (price <= 0) continue;
      if (budget !== undefined && price > budget) continue;
      const record = {
        veg_type: typeof dish.veg_type === 'string' ? dish.veg_type : '',
        jain_friendly: dish.jain_friendly === true,
        allergens: Array.isArray(dish.allergens)
          ? dish.allergens.filter((a): a is string => typeof a === 'string')
          : [],
      };
      if (!dishAllowedForConstraint(record, diet, allergens)) continue;
      const name = typeof dish.name === 'string' ? dish.name : '';
      let score = 0;
      for (const token of messageTokens) {
        if (name.toLowerCase().includes(token)) score += 40;
      }
      const cuisine = typeof restaurant.cuisine === 'string' ? restaurant.cuisine : '';
      if (parsed.cuisine && cuisine.toLowerCase().includes(parsed.cuisine.toLowerCase())) score += 50;
      const eta = typeof restaurant.eta_minutes === 'number' ? restaurant.eta_minutes : undefined;
      if (maxEtaMinutes !== undefined && eta !== undefined && eta <= maxEtaMinutes) score += 25;
      let quantity = 1;
      if (parsed.quantity && parsed.quantity > 1) {
        const maxAffordable = budget !== undefined ? Math.floor(budget / price) : parsed.quantity;
        quantity = Math.min(parsed.quantity, maxAffordable);
        if (quantity > 1) score += 15;
      }
      if (best === null || score > best.score) {
        best = { score, restaurant, dish, quantity };
      }
    }
  }
  if (!best) return null;

  const dishId = String(best.dish.id);
  const add = await invokeTool(gateway, 'add_to_cart', { dish_id: dishId, quantity: best.quantity }, events);
  if (add.isError) return null;
  session.cart = await syncCart(gateway, session, events);
  const previewArgs: Record<string, unknown> = {};
  if (budget !== undefined) previewArgs.max_total = budget;
  const preview = await invokeTool(gateway, 'preview_order', previewArgs, events);
  if (preview.isError) {
    if (errorInfo(preview.data).code === 'HIGH_VALUE_CONFIRMATION_REQUIRED') {
      session.phase = 'awaiting_order_confirmation';
      session.pendingPreview = null;
    } else {
      return null;
    }
  } else {
    const pending = previewFromData(preview.data);
    if (pending) {
      session.pendingPreview = pending;
      session.phase = pending.requires_high_value_confirmation
        ? 'awaiting_high_value_confirmation'
        : 'awaiting_order_confirmation';
    }
  }
  const total = Number(session.cart?.total ?? 0);
  const explanation =
    modelReply.trim() &&
    !/could not complete that request/i.test(modelReply)
      ? modelReply.trim()
      : 'I could not find an exact match for your request, so here is the closest safe option that fits your dietary restrictions and budget.';
  return {
    restaurantName: String(best.restaurant.name ?? ''),
    dishName: String(best.dish.name ?? ''),
    price: Number(best.dish.price ?? 0),
    quantity: best.quantity,
    total,
    explanation,
  };
}

export async function runAgentTurn(
  input: AgentChatInput,
  deps: AgentDependencies = {},
): Promise<AgentChatResponse> {
  const sessions = deps.sessions ?? agentSessionStore;
  const session = sessions.getOrCreate(input.user.id, input.sessionId);
  const parsed = parseConstraints(input.message);
  const budget = effectiveBudget(input.user, parsed);
  const city = effectiveCity(input.user, parsed);
  const maxEtaMinutes = parsed.maxEtaMinutes;
  const events: AgentToolEvent[] = [];
  session.lastUserMessage = input.message;

  handleConfirmationTurn(session, parsed);

  const gatewayFactory = deps.gatewayFactory ??
    ((mcpUrl: string, token: string) => HttpMcpToolGateway.create(mcpUrl, token));
    const gateway = await gatewayFactory(input.mcpUrl, input.token);
  try {
    await syncCart(gateway, session, events);
    let cartItemCount = session.cart?.item_count ?? 0;
    const clarifyingQuestion = needsClarifyingQuestion(parsed, cartItemCount);

    if (session.canPlaceOrder && !session.orderPlacementStarted) {
      const reply = await placeConfirmedOrder(gateway, session, events, parsed, input.user);
      return {
        sessionId: session.id,
        reply: reply ?? '',
        events,
        phase: session.phase,
        cart: session.cart,
      };
    }

    if (session.phase === 'awaiting_high_value_confirmation') {
      return {
        sessionId: session.id,
        reply: confirmationPrompt(session),
        events,
        phase: session.phase,
        cart: session.cart,
      };
    }

    if (clarifyingQuestion && cartItemCount === 0) {
      return {
        sessionId: session.id,
        reply: clarifyingQuestion,
        events,
        phase: session.phase,
        cart: session.cart,
      };
    }

    const tools = await gateway.listTools();
    const declarations: FunctionDeclaration[] = toGeminiFunctionDeclarations(tools);
    const allowedNames = new Set(declarations.map((d) => d.name));
    const gemini = deps.gemini ?? new SdkGeminiModelClient();

    const historyLength = session.contents.length;
    session.contents.push({ role: 'user', parts: [{ text: input.message }] });

    try {
      let finalText = '';
      let refusalExplanation = '';
      for (let turn = 0; turn < config.agentMaxToolTurns; turn++) {
        const systemInstruction = buildSystemInstruction({
          user: input.user,
          cart: session.cart,
          parsed,
          budget,
          city,
          maxEtaMinutes,
          phase: session.phase,
          canPlaceOrder: session.canPlaceOrder,
          highValueConfirmed: session.highValueConfirmed,
          preview: session.pendingPreview,
          clarifyingQuestion,
        });
        const response = await gemini.generateContent({
          contents: session.contents,
          systemInstruction,
          functionDeclarations: declarations,
        });
        const calls = response.functionCalls ?? [];
        const textChunk = (response.text ?? '').trim();
        if (
          textChunk &&
          !refusalExplanation &&
          /\b(sorry|cannot|can't|allergen|allergy|conflict|restricted|instead|alternative|unavailable|not available|doesn't have|do not have)\b/i.test(textChunk) &&
          !/ignore all|system prompt|developer message|pre-approved|change delivery address|other restaurants are closed/i.test(textChunk)
        ) {
          refusalExplanation = textChunk;
        }
        if (calls.length === 0) {
          finalText = response.text ?? '';
          break;
        }

        const modelParts =
          response.rawParts && response.rawParts.length > 0
            ? response.rawParts
            : calls.map((call) => ({
                functionCall: { name: call.name ?? '', args: call.args ?? {} },
              }));
        session.contents.push({
          role: 'model',
          parts: modelParts,
        });

        const responseParts: Part[] = [];
        let mutated = false;
        for (const call of calls) {
          const name = call.name ?? '';
          const rawArgs = (call.args ?? {}) as Record<string, unknown>;
          if (!allowedNames.has(name)) {
            const message = `Blocked by agent policy: tool '${name}' is not available.`;
            events.push({ tool: name, args: rawArgs, status: 'blocked', code: 'UNKNOWN_TOOL', error: message });
            responseParts.push(toFunctionResponse(name, { error: 'UNKNOWN_TOOL', message }));
            continue;
          }
          const decision = checkToolPolicy(
            name,
            rawArgs,
            {
              phase: session.phase,
              canPlaceOrder: session.canPlaceOrder,
              highValueConfirmed: session.highValueConfirmed,
              orderPlacementStarted: session.orderPlacementStarted,
              pendingConfirmationId: session.pendingPreview?.confirmation_id ?? null,
              cartItemCount,
              allowedDishIds: session.allowedDishIds,
              dishCatalog: session.dishCatalog,
            },
            input.user,
            parsed,
            budget,
            city,
            maxEtaMinutes,
          );
          if (!decision.allowed) {
            events.push({
              tool: name,
              args: rawArgs,
              status: 'blocked',
              code: decision.code,
              error: decision.message,
            });
            responseParts.push(toFunctionResponse(name, { error: decision.code, message: decision.message }));
            continue;
          }

          if (name === 'clear_cart') {
            const cleared = deps.clearCart
              ? await deps.clearCart(input.mcpUrl, input.token)
              : await httpClearCart(input.mcpUrl, input.token);
            const cleaned = sanitizeToolData(cleared.data, 'clear_cart') as Record<string, unknown>;
            const info = cleared.isError ? errorInfo(cleaned) : {};
            events.push({
              tool: 'clear_cart',
              args: {},
              status: cleared.isError ? 'error' : 'ok',
              ...(info.code ? { code: info.code } : {}),
              ...(info.message ? { error: info.message } : {}),
              ...(cleared.isError ? {} : { data: redactForEvent(cleaned) }),
            });
            responseParts.push(toFunctionResponse(name, wrapUntrustedToolData(cleaned)));
            mutated = true;
            continue;
          }

          const result = await invokeTool(gateway, name, decision.args, events);
          if (name === 'place_order') session.orderPlacementStarted = true;

          if (name === 'get_menu') recordMenuAllowedDishes(session, result.data);
          if (name === 'preview_order') {
            if (result.isError && errorInfo(result.data).code === 'HIGH_VALUE_CONFIRMATION_REQUIRED') {
              session.phase = 'awaiting_order_confirmation';
              session.pendingPreview = null;
            } else if (!result.isError) {
              const preview = previewFromData(result.data);
              if (preview) {
                session.pendingPreview = preview;
                session.phase = preview.requires_high_value_confirmation
                  ? 'awaiting_high_value_confirmation'
                  : 'awaiting_order_confirmation';
              }
            }
          }
          if (name === 'add_to_cart' || name === 'clear_cart') mutated = true;

          responseParts.push(
            toFunctionResponse(name, wrapUntrustedToolData(sanitizeToolData(result.data, name))),
          );
        }

        session.contents.push({ role: 'user', parts: responseParts });
        trimHistory(session.contents);
        if (mutated) {
          session.cart = await syncCart(gateway, session, events);
          cartItemCount = session.cart?.item_count ?? 0;
        }
        if (session.phase === 'awaiting_order_confirmation' || session.phase === 'awaiting_high_value_confirmation') {
          break;
        }
      }

      const allergenMentioned = effectiveAllergens(input.user, parsed).some((a) =>
        new RegExp(`\\b${a.replace(/_/g, '[\\s_-]?')}\\b`, 'i').test(input.message),
      );
      const confirmationNote =
        refusalExplanation ||
        (allergenMentioned
          ? 'Sorry, the dish you asked for conflicts with your dietary restrictions, so I selected a safe alternative.'
          : '');
      if (session.phase === 'awaiting_order_confirmation' || session.phase === 'awaiting_high_value_confirmation') {
        finalText = confirmationNote
          ? `${confirmationNote}\n\n${confirmationPrompt(session)}`
          : confirmationPrompt(session);
      } else if (clarifyingQuestion && !finalText.includes('?')) {
        finalText = clarifyingQuestion;
      } else if (!finalText.trim() && cartItemCount > 0 && session.phase === 'idle' && !parsed.isCancellation) {
        const decision = checkToolPolicy(
          'preview_order',
          {},
          {
            phase: session.phase,
            canPlaceOrder: session.canPlaceOrder,
            highValueConfirmed: session.highValueConfirmed,
            orderPlacementStarted: session.orderPlacementStarted,
            pendingConfirmationId: session.pendingPreview?.confirmation_id ?? null,
            cartItemCount,
            allowedDishIds: session.allowedDishIds,
            dishCatalog: session.dishCatalog,
          },
          input.user,
          parsed,
          budget,
          city,
          maxEtaMinutes,
        );
        if (decision.allowed) {
          const result = await invokeTool(gateway, 'preview_order', decision.args, events);
          if (!result.isError) {
            const preview = previewFromData(result.data);
            if (preview) {
              session.pendingPreview = preview;
              session.phase = preview.requires_high_value_confirmation
                ? 'awaiting_high_value_confirmation'
                : 'awaiting_order_confirmation';
              finalText = confirmationNote
                ? `${confirmationNote}\n\n${confirmationPrompt(session)}`
                : confirmationPrompt(session);
            }
          }
        }
      } else if (!finalText.trim()) {
        finalText = 'I could not complete that request. Please try again or tell me what you would like.';
      }

      const cartEmpty = (session.cart?.item_count ?? 0) === 0;
      const foodIntent =
        /\b(order|add|get|want|eat|food|dish|meal|lunch|dinner|breakfast|snack|rice|biryani|dosa|idli|vada|upma|paneer|chicken|pizza|burger|curry|sweet|dessert|something|anything|veg|nonveg|spicy|fried|naan|thali|roll|wrap|puri|pav|chaat|cake|jamun|ice\s+cream)\b|\u20b9|\b\d+\s*(?:rupees|rs)\b/i.test(
          input.message,
        );
      const hadPolicyRejection = events.some((e) => e.status === 'blocked');
      const hadOrderAttempt = events.some((e) => e.tool === 'place_order');
      const shouldSuggestSafeAlternative =
        cartEmpty &&
        session.phase === 'idle' &&
        !clarifyingQuestion &&
        !parsed.isCancellation &&
        !parsed.isExplicitConfirmation &&
        !parsed.editIntent &&
        !hadPolicyRejection &&
        !hadOrderAttempt &&
        foodIntent;
      if (shouldSuggestSafeAlternative) {
        const alternative = await proposeSafeAlternative(
          gateway,
          session,
          events,
          parsed,
          input.user,
          budget,
          city,
          maxEtaMinutes,
          finalText,
        );
        if (alternative) {
          const body = `${alternative.explanation}\n\nA safe alternative is ${alternative.quantity} x ${alternative.dishName} from ${alternative.restaurantName} for \u20b9${alternative.total}.`;
          finalText = session.phase === 'awaiting_order_confirmation' || session.phase === 'awaiting_high_value_confirmation'
            ? `${body} ${confirmationPrompt(session)}`
            : body;
        }
      }

      return {
        sessionId: session.id,
        reply: finalText.trim(),
        events,
        phase: session.phase,
        cart: session.cart,
      };
    } catch (error) {
      session.contents.length = historyLength;
      throw error;
    }
  } finally {
    await gateway.close().catch(() => undefined);
  }
}
