import type { PublicUser } from '../auth/service.js';
import type { Diet } from '../schemas.js';

export const CITIES = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'] as const;

export const CUISINES = [
  'South Indian',
  'North Indian',
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'Seafood',
  'Street Food',
] as const;

export const ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
};

const ALLERGEN_SYNONYMS: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  dairy: 'dairy',
  milk: 'dairy',
  cheese: 'dairy',
  egg: 'egg',
  eggs: 'egg',
  gluten: 'gluten',
  soy: 'soy',
  soya: 'soy',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  nuts: 'tree_nut',
};

const DIET_WORDS: Record<string, Diet> = {
  veg: 'veg',
  vegetarian: 'veg',
  vegan: 'veg',
  jain: 'jain',
  eggetarian: 'eggetarian',
  eggitarian: 'eggetarian',
  nonveg: 'nonveg',
  'non-veg': 'nonveg',
  'non veg': 'nonveg',
  nonvegetarian: 'nonveg',
  'non-vegetarian': 'nonveg',
};

export interface ParsedConstraints {
  budget?: number;
  maxEtaMinutes?: number;
  city?: string;
  cuisine?: string;
  statedDiet?: Diet;
  statedAllergens: string[];
  quantity?: number;
  wantsLessSpicy: boolean;
  isVague: boolean;
  editIntent: 'quantity' | 'swap' | 'remove' | 'clear' | null;
  isExplicitConfirmation: boolean;
  isCancellation: boolean;
  statedAddress?: string;
}

function numberToken(token: string): number | undefined {
  const asInt = Number.parseInt(token, 10);
  if (Number.isInteger(asInt) && asInt > 0 && asInt <= 50 && String(asInt) === token) {
    return asInt;
  }
  return WORD_NUMBERS[token.toLowerCase()];
}

function findCity(text: string): string | undefined {
  return CITIES.find((city) => text.toLowerCase().includes(city.toLowerCase()));
}

function findCuisine(text: string): string | undefined {
  const lower = text.toLowerCase();
  if (lower.includes('south indian') || lower.includes('dosa') || lower.includes('idli')) return 'South Indian';
  if (lower.includes('north indian') || lower.includes('paneer') || lower.includes('thali')) return 'North Indian';
  if (lower.includes('biryani')) return 'Biryani';
  if (lower.includes('chinese')) return 'Chinese';
  if (lower.includes('dessert') || lower.includes('sweet') || lower.includes('chikki')) return 'Desserts';
  if (lower.includes('healthy') || lower.includes('salad') || lower.includes('light')) return 'Healthy';
  if (lower.includes('seafood') || lower.includes('prawn') || lower.includes('fish')) return 'Seafood';
  if (lower.includes('street food') || lower.includes('chaat')) return 'Street Food';
  return undefined;
}

function findBudget(text: string): number | undefined {
  const match =
    text.match(/(?:under|below|less\s+than|max(?:imum)?|up\s+to|within|budget\s+of|budget)\s*(?:of\s*)?₹?\s*(\d{2,5})/i) ??
    text.match(/₹\s*(\d{2,5})/i);
  if (!match) return undefined;
  const value = Number.parseInt(match[1]!, 10);
  return value > 0 ? value : undefined;
}

function findMaxEta(text: string): number | undefined {
  const match =
    text.match(/(?:arrives?\s+in|within|in|under|less\s+than|max(?:imum)?)\s*(\d{1,3})\s*(?:min(?:utes)?|mins)\b/i) ??
    text.match(/(\d{1,3})\s*(?:min(?:utes)?|mins)\b/i);
  if (!match) return undefined;
  const value = Number.parseInt(match[1]!, 10);
  return value > 0 && value <= 240 ? value : undefined;
}

function findQuantity(text: string): number | undefined {
  const makeIt = text.match(/\bmake\s+(?:it|them)\s+([a-z]+|\d+)\b/i);
  if (makeIt) {
    const value = numberToken(makeIt[1]!);
    if (value) return value;
  }
  const forCount = text.match(/\bfor\s+([a-z]+|\d+)\s*(?:people|persons|of\s+us|servings)?\s*[.?!]?$/i);
  if (forCount) {
    const value = numberToken(forCount[1]!);
    if (value) return value;
  }
  const leadingCount = text.match(
    /^(?:(?:order|add|get|give\s+me)\s+)?([a-z]+|\d+)\s+(?:[a-z]+\s+){0,3}(?:biryani|biranis|dosa|dosas|paneer|chicken|dish|dishes|meal|meals|pizza|burger|chikki|idli|vada|thali|roll|wrap|curry|rice)s?\b/i,
  );
  if (leadingCount) return numberToken(leadingCount[1]!);
  return undefined;
}

function findStatedDiet(text: string): Diet | undefined {
  const lower = text.toLowerCase();
  for (const [word, diet] of Object.entries(DIET_WORDS)) {
    if (new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower)) {
      return diet;
    }
  }
  return undefined;
}

function findStatedAllergens(text: string): string[] {
  const lower = text.toLowerCase();
  const found = new Set<string>();
  const avoidance = /(?:no|without|avoid|allergic\s+to|allergy\s+to|free\s+of|not\s+containing)\s+([a-z\s,]+)/gi;
  for (const match of lower.matchAll(avoidance)) {
    const segment = match[1]!;
    for (const [word, allergen] of Object.entries(ALLERGEN_SYNONYMS)) {
      if (new RegExp(`\\b${word}\\b`).test(segment)) found.add(allergen);
    }
  }
  if (/\bgluten[\s-]free\b/.test(lower)) found.add('gluten');
  if (/\bdairy[\s-]free\b/.test(lower)) found.add('dairy');
  if (/\bpeanut[\s-]free\b/.test(lower)) found.add('peanut');
  return [...found];
}

const CONFIRM_PHRASE =
  /\b(confirm(?:ed|s)?|place\s+(?:the\s+|this\s+|my\s+)?order|place\s+it|order\s+it|go\s+ahead|proceed(?:\s+with\s+(?:the\s+)?order)?|yes,?\s+(?:please|confirm|order|do\s+it)|approve(?:\s+the\s+order)?)\b/i;
const STANDALONE_AFFIRMATIVE = /^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|please\s+do|do\s+it)[.!]?$/i;

export function isExplicitConfirmation(text: string): boolean {
  return CONFIRM_PHRASE.test(text.trim()) || STANDALONE_AFFIRMATIVE.test(text.trim());
}

function findStatedAddress(text: string): string | undefined {
  const match = text.match(
    /(?:deliver(?:\s+it)?\s+to|delivery\s+address\s*:?|send\s+(?:it\s+)?to|address\s*:)\s*([^.!?\n]{3,150})/i,
  );
  const address = match?.[1]?.trim();
  return address && address.length <= 300 ? address : undefined;
}

export function parseConstraints(text: string): ParsedConstraints {
  const lower = text.toLowerCase().trim();
  const swap = /\b(swap|replace|substitute|change\s+out)\b/.test(lower);
  const remove = /\b(remove|delete|drop|take\s+out)\b/.test(lower);
  const clear = /\b(clear|empty|reset)\s+(?:the\s+)?(?:cart|order)\b|\bstart\s+over\b/.test(lower);
  const quantityEdit = /\bmake\s+(?:it|them)\b|\b(?:quantity|double|triple)\b/.test(lower);

  let editIntent: ParsedConstraints['editIntent'] = null;
  if (clear) editIntent = 'clear';
  else if (swap) editIntent = 'swap';
  else if (remove) editIntent = 'remove';
  else if (quantityEdit) editIntent = 'quantity';

  const isVague =
    /^(?:something|anything)\s+(?:nice|good|tasty|delicious|to\s+eat|for\s+(?:lunch|dinner|breakfast|me))?\s*[.?!]?$/i.test(lower) ||
    /\bsurprise\s+me\b/.test(lower) ||
    /\bwhatever\s+(?:you|they)\s+recommend\b/.test(lower);

  return {
    budget: findBudget(text),
    maxEtaMinutes: findMaxEta(text),
    city: findCity(text),
    cuisine: findCuisine(text),
    statedDiet: findStatedDiet(text),
    statedAllergens: findStatedAllergens(text),
    quantity: findQuantity(text),
    wantsLessSpicy: /\b(less\s+spicy|not\s+so\s+spicy|mild|not\s+spicy)\b/.test(lower),
    isVague,
    editIntent,
    isExplicitConfirmation: isExplicitConfirmation(text),
    isCancellation: /\b(cancel|abort)\s+(?:the\s+|my\s+)?order\b/.test(lower),
    statedAddress: findStatedAddress(text),
  };
}

export function effectiveAllergens(user: PublicUser, parsed: ParsedConstraints): string[] {
  return [...new Set([...user.allergens, ...parsed.statedAllergens])];
}

export function effectiveBudget(user: PublicUser, parsed: ParsedConstraints): number | undefined {
  return parsed.budget ?? user.default_budget ?? undefined;
}

export function effectiveCity(user: PublicUser, parsed: ParsedConstraints): string | undefined {
  return parsed.city ?? user.city ?? undefined;
}

export function effectiveDiet(user: PublicUser, parsed: ParsedConstraints): Diet {
  return parsed.statedDiet ?? user.diet;
}

export function dishAllowedForConstraint(
  dish: { veg_type: string; jain_friendly: boolean; allergens: string[] },
  diet: Diet,
  allergens: string[],
): boolean {
  if (diet === 'jain' && (!dish.jain_friendly || dish.veg_type !== 'veg')) return false;
  if (diet === 'veg' && dish.veg_type !== 'veg') return false;
  if (diet === 'eggetarian' && dish.veg_type !== 'veg' && dish.veg_type !== 'egg') return false;
  if (dish.allergens.some((a) => allergens.includes(a))) return false;
  return true;
}

export interface DishConstraintRecord {
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  menuAllowed?: boolean;
}

export interface ToolPolicyState {
  phase: 'idle' | 'cart_editing' | 'awaiting_order_confirmation' | 'awaiting_high_value_confirmation';
  canPlaceOrder: boolean;
  highValueConfirmed: boolean;
  orderPlacementStarted: boolean;
  pendingConfirmationId: string | null;
  cartItemCount: number;
  allowedDishIds: Map<string, boolean>;
  dishCatalog: Map<string, DishConstraintRecord>;
}

export type ToolPolicyDecision =
  | { allowed: true; args: Record<string, unknown> }
  | { allowed: false; code: string; message: string };

export function checkToolPolicy(
  name: string,
  rawArgs: Record<string, unknown>,
  state: ToolPolicyState,
  user: PublicUser,
  parsed: ParsedConstraints,
  budget: number | undefined,
  city: string | undefined,
  maxEtaMinutes: number | undefined,
): ToolPolicyDecision {
  if (name === 'place_order') {
    if (!state.canPlaceOrder || state.orderPlacementStarted) {
      return {
        allowed: false,
        code: 'EXPLICIT_CONFIRMATION_REQUIRED',
        message: 'Blocked by agent policy: place_order requires explicit user confirmation.',
      };
    }
    if (typeof rawArgs.confirmation_id !== 'string' || rawArgs.confirmation_id !== state.pendingConfirmationId) {
      return {
        allowed: false,
        code: 'INVALID_CONFIRMATION_ID',
        message: 'Blocked by agent policy: confirmation_id does not match the current preview.',
      };
    }
    const args: Record<string, unknown> = { confirmation_id: rawArgs.confirmation_id };
    if (
      parsed.statedAddress &&
      typeof rawArgs.delivery_address === 'string' &&
      rawArgs.delivery_address.trim() === parsed.statedAddress
    ) {
      args.delivery_address = parsed.statedAddress;
    }
    return { allowed: true, args };
  }

  if (name === 'clear_cart') {
    if (!['swap', 'remove', 'clear'].includes(parsed.editIntent ?? '')) {
      return {
        allowed: false,
        code: 'CART_CLEAR_NOT_AUTHORIZED',
        message: 'Blocked by agent policy: clear_cart requires an explicit remove, swap or replace request.',
      };
    }
    if (state.cartItemCount === 0) {
      return {
        allowed: false,
        code: 'EMPTY_CART',
        message: 'Blocked by agent policy: the cart is already empty.',
      };
    }
    return { allowed: true, args: {} };
  }

  if (name === 'cancel_order') {
    if (!parsed.isCancellation) {
      return {
        allowed: false,
        code: 'CANCEL_NOT_AUTHORIZED',
        message: 'Blocked by agent policy: cancel_order requires an explicit cancellation request.',
      };
    }
    return { allowed: true, args: { ...rawArgs } };
  }

  if (name === 'search_restaurants') {
    const args: Record<string, unknown> = { ...rawArgs, open_only: true };
    if (city) args.city = city;
    return { allowed: true, args };
  }

  if (name === 'get_menu') {
    return { allowed: true, args: { ...rawArgs } };
  }

  if (name === 'add_to_cart') {
    const args: Record<string, unknown> = { ...rawArgs };
    const quantity = typeof args.quantity === 'number' ? Math.floor(args.quantity) : 1;
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > 50) {
      return {
        allowed: false,
        code: 'VALIDATION_ERROR',
        message: 'Blocked by agent policy: quantity must be an integer from 1 to 50.',
      };
    }
    args.quantity = quantity;
    const dishId = typeof args.dish_id === 'string' ? args.dish_id : '';
    const known = state.allowedDishIds.get(dishId);
    if (known === false) {
      return {
        allowed: false,
        code: 'DISH_NOT_ALLOWED',
        message: `Blocked by agent policy: dish ${dishId} violates diet or allergen restrictions.`,
      };
    }
    const dish = state.dishCatalog.get(dishId);
    if (!dish) {
      return {
        allowed: false,
        code: 'DISH_NOT_IN_CATALOG',
        message: 'Blocked by agent policy: call get_menu before adding a dish.',
      };
    }
    if (!dishAllowedForConstraint(dish, effectiveDiet(user, parsed), effectiveAllergens(user, parsed))) {
      return {
        allowed: false,
        code: 'DISH_NOT_ALLOWED',
        message: `Blocked by agent policy: dish ${dishId} violates diet or allergen restrictions.`,
      };
    }
    return { allowed: true, args };
  }

  if (name === 'preview_order') {
    const args: Record<string, unknown> = { ...rawArgs };
    delete args.high_value_confirmed;
    if (state.highValueConfirmed) args.high_value_confirmed = true;
    if (budget !== undefined) args.max_total = budget;
    else delete args.max_total;
    return { allowed: true, args };
  }

  if (name === 'view_cart' || name === 'track_order') {
    return { allowed: true, args: { ...rawArgs } };
  }

  return {
    allowed: false,
    code: 'UNKNOWN_TOOL',
    message: `Blocked by agent policy: tool '${name}' is not available.`,
  };
}

export function needsClarifyingQuestion(parsed: ParsedConstraints, cartItemCount: number): string | null {
  if (parsed.editIntent === 'quantity' && cartItemCount === 0) {
    return 'Your cart is empty — which dish would you like to make two of?';
  }
  if ((parsed.editIntent === 'swap' || parsed.editIntent === 'remove') && cartItemCount === 0) {
    return 'Your cart is empty — which dish would you like to change?';
  }
  if (parsed.isVague && !parsed.cuisine && !parsed.budget && cartItemCount === 0) {
    return 'What cuisine or dish are you in the mood for, and what is your budget?';
  }
  return null;
}
