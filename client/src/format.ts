import type { AgentToolEvent, CartView, OrderPreview } from './types';

const SENSITIVE_KEYS = new Set(['confirmation_id', 'token_hash', 'api_key', 'password']);

const rupees = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

export function formatINR(amount: number | null | undefined): string {
  return amount === null || amount === undefined ? '—' : rupees.format(amount);
}

export function formatLabel(value: string): string {
  return value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function maskArgs(args: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    result[key] = SENSITIVE_KEYS.has(key) ? '••••' : value;
  }
  return result;
}

export function formatArgsSummary(args: Record<string, unknown>): string {
  const entries = Object.entries(maskArgs(args));
  if (entries.length === 0) return 'no arguments';
  return entries
    .map(([key, value]) => {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      const trimmed = text.length > 60 ? `${text.slice(0, 57)}…` : text;
      return `${key}: ${trimmed}`;
    })
    .join(' · ');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function summarizeToolEvent(event: AgentToolEvent): string {
  if (event.status === 'blocked') return event.code ?? 'Blocked by agent policy';
  if (event.status === 'error') return event.error ?? event.code ?? 'Tool call failed';

  const data = asRecord(event.data);
  if (!data) return 'Completed';

  if (event.tool === 'view_cart' || event.tool === 'add_to_cart' || event.tool === 'clear_cart') {
    const count = typeof data.item_count === 'number' ? data.item_count : 0;
    return `${count} item${count === 1 ? '' : 's'} · ${formatINR(Number(data.total ?? 0))}`;
  }
  if (event.tool === 'get_menu') {
    const restaurant = asRecord(data.restaurant);
    const dishes = Array.isArray(data.dishes) ? data.dishes.length : 0;
    return `${dishes} dishes${restaurant?.name ? ` at ${String(restaurant.name)}` : ''}`;
  }
  if (event.tool === 'search_restaurants') {
    const count = typeof data.count === 'number' ? data.count : 0;
    return `${count} restaurant${count === 1 ? '' : 's'}`;
  }
  if (event.tool === 'preview_order') {
    return `${String(data.restaurant_name ?? data.restaurant_id ?? 'Order')} · ${formatINR(
      Number(data.total ?? 0),
    )} · ETA ${data.eta_minutes ?? '—'} min`;
  }
  if (event.tool === 'place_order' || event.tool === 'track_order' || event.tool === 'cancel_order') {
    const order = asRecord(data.order);
    return order ? `Order ${String(order.id ?? '')} · ${String(order.status ?? '')}` : 'Completed';
  }
  return 'Completed';
}

export function previewFromEvents(events: AgentToolEvent[]): OrderPreview | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event.tool !== 'preview_order' || event.status !== 'ok') continue;
    const data = asRecord(event.data);
    if (
      data &&
      typeof data.confirmation_id === 'string' &&
      typeof data.total === 'number' &&
      typeof data.restaurant_name === 'string' &&
      Array.isArray(data.items)
    ) {
      return data as unknown as OrderPreview;
    }
  }
  return null;
}

export function restaurantNameFromEvents(events: AgentToolEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event.status !== 'ok') continue;
    const data = asRecord(event.data);
    const restaurant = asRecord(data?.restaurant);
    if (typeof restaurant?.name === 'string' && restaurant.name) return restaurant.name;
    if (event.tool === 'preview_order' && typeof data?.restaurant_name === 'string') {
      return data.restaurant_name;
    }
  }
  return null;
}

export function cartSubtitle(cart: CartView | null): string {
  if (!cart || cart.items.length === 0) return 'Your cart is empty';
  return `${cart.item_count} item${cart.item_count === 1 ? '' : 's'} · ${formatINR(cart.total)}`;
}
