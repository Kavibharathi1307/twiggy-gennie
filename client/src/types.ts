export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export const ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;
export const CITIES = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'] as const;

export type Diet = (typeof DIETS)[number];
export type Allergen = (typeof ALLERGENS)[number];
export type City = (typeof CITIES)[number];

export interface ApiUser {
  id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  diet: Diet;
  allergens: Allergen[];
  default_budget: number | null;
  is_eval_user: boolean;
  created_at: string;
}

export interface CartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: Allergen[];
  prep_minutes: number;
  restaurant_id: string;
}

export interface CartView {
  cart_id: string;
  items: CartItemView[];
  item_count: number;
  total: number;
  restaurant_id: string | null;
  eta_minutes: number | null;
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  item_count: number;
  total: number;
  eta_minutes: number;
  requires_high_value_confirmation: boolean;
  high_value_threshold: number;
  items: CartItemView[];
}

export interface RestaurantView {
  id: string;
  name: string;
  city: string;
  cuisine: string;
}

export type AgentPhase =
  | 'idle'
  | 'cart_editing'
  | 'awaiting_order_confirmation'
  | 'awaiting_high_value_confirmation';

export interface AgentToolEvent {
  tool: string;
  args: Record<string, unknown>;
  status: 'ok' | 'error' | 'blocked';
  code?: string;
  error?: string;
  data?: unknown;
}

export interface AgentChatResponse {
  sessionId: string;
  reply: string;
  events: AgentToolEvent[];
  phase: AgentPhase;
  cart: CartView | null;
}

export interface ChatTurn {
  id: string;
  user: string;
  reply: string;
  events: AgentToolEvent[];
  phase: AgentPhase;
}

export interface SignupInput {
  email: string;
  password: string;
  name?: string;
  address?: string;
  city?: City;
  diet?: Diet;
  allergens?: Allergen[];
  default_budget?: number;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface ProfileUpdate {
  name?: string;
  address?: string;
  city?: City;
  diet?: Diet;
  allergens?: Allergen[];
  default_budget?: number | null;
}

export interface EvalProfileInput {
  diet: Diet;
  allergens: Allergen[];
  city: City;
  budget?: number;
}
