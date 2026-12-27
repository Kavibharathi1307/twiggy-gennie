import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import type { AgentChatResponse, ApiUser, CartView } from '../types';

const user: ApiUser = {
  id: 'u1',
  email: 'asha@example.com',
  name: 'Asha',
  address: '12 MG Road',
  city: 'Bengaluru',
  diet: 'jain',
  allergens: ['dairy'],
  default_budget: 600,
  is_eval_user: false,
  created_at: '2026-01-01T00:00:00Z',
};

const emptyCart: CartView = {
  cart_id: 'c1',
  items: [],
  item_count: 0,
  total: 0,
  restaurant_id: null,
  eta_minutes: null,
};

const cartWithItem: CartView = {
  cart_id: 'c1',
  items: [
    {
      dish_id: 'D0005',
      name: 'Idli Sambar',
      quantity: 1,
      unit_price: 286,
      line_total: 286,
      veg_type: 'veg',
      jain_friendly: true,
      allergens: [],
      prep_minutes: 30,
      restaurant_id: 'R001',
    },
  ],
  item_count: 1,
  total: 286,
  restaurant_id: 'R001',
  eta_minutes: 47,
};

const preview = {
  confirmation_id: 'confirmation-id-1234567890',
  expires_at: '2026-12-25T12:00:00Z',
  restaurant_id: 'R001',
  restaurant_name: 'Chaat Hub 1',
  item_count: 1,
  total: 286,
  eta_minutes: 47,
  requires_high_value_confirmation: false,
  high_value_threshold: 2000,
  items: cartWithItem.items,
};

const chatAwaitingConfirmation: AgentChatResponse = {
  sessionId: 'sess-1',
  reply: 'Ready to place your order? Please confirm explicitly.',
  phase: 'awaiting_order_confirmation',
  cart: cartWithItem,
  events: [
    { tool: 'view_cart', args: {}, status: 'ok', data: emptyCart },
    { tool: 'get_menu', args: { restaurant_id: 'R001' }, status: 'ok', data: { restaurant: { name: 'Chaat Hub 1' }, dishes: [] } },
    { tool: 'add_to_cart', args: { dish_id: 'D0005', quantity: 1 }, status: 'ok', data: cartWithItem },
    { tool: 'preview_order', args: {}, status: 'ok', data: preview },
  ],
};

interface FetchCall {
  url: string;
  method: string;
  token: string | null;
  body: Record<string, unknown> | null;
}

type Handler = (call: FetchCall) => unknown | Promise<unknown>;

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function installFetch(handler: Handler) {
  const calls: FetchCall[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: FetchCall = {
      url,
      method,
      token: headers.Authorization?.replace(/^Bearer /, '') ?? null,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
    };
    calls.push(call);
    const result = await handler(call);
    if (result && typeof result === 'object' && 'ok' in result && 'json' in result) {
      return result as Response;
    }
    return jsonResponse(result);
  });
  vi.stubGlobal('fetch', mock);
  return calls;
}

function authedFetch(handler: Handler, token = 'test-token') {
  return installFetch((call) => {
    if (call.url === '/api/auth/me' && call.method === 'GET') return { user };
    if (call.url === '/api/cart' && call.method === 'GET') return emptyCart;
    if (call.url === '/api/restaurants/R001' && call.method === 'GET') {
      return { restaurant: { id: 'R001', name: 'Chaat Hub 1', city: 'Bengaluru', cuisine: 'South Indian' } };
    }
    const publicRoute = ['/api/auth/login', '/api/auth/signup', '/api/eval/token'].includes(call.url);
    if (!publicRoute && call.token !== token) {
      return jsonResponse({ error: 'UNAUTHORIZED', message: 'Unauthorized' }, 401);
    }
    return handler(call);
  });
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Genie frontend', () => {
  it('signs up with profile details and loads the workspace', async () => {
    const userEventInstance = userEvent.setup();
    const calls = installFetch((call) => {
      if (call.url === '/api/auth/signup') return { user, token: 'signup-token' };
      if (call.url === '/api/auth/me') return { user };
      if (call.url === '/api/cart') return emptyCart;
      return {};
    });

    render(<App />);
    await userEventInstance.click(screen.getByRole('tab', { name: 'Create account' }));
    await userEventInstance.type(screen.getByLabelText('Email'), user.email);
    await userEventInstance.type(screen.getByLabelText('Password'), 'password123');
    await userEventInstance.selectOptions(screen.getByLabelText('City'), 'Bengaluru');
    await userEventInstance.selectOptions(screen.getByLabelText('Diet'), 'jain');
    await userEventInstance.click(screen.getByLabelText('Dairy'));
    await userEventInstance.type(screen.getByLabelText('Default budget in ₹ (optional)'), '600');
    await userEventInstance.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('heading', { name: 'Genie chat' })).toBeInTheDocument();
    expect(screen.getByText('Your cart is empty.')).toBeInTheDocument();
    expect(screen.getByText('jain')).toBeInTheDocument();
    expect(screen.getByText('₹600')).toBeInTheDocument();

    const signup = calls.find((c) => c.url === '/api/auth/signup');
    expect(signup?.body).toMatchObject({
      email: user.email,
      city: 'Bengaluru',
      diet: 'jain',
      allergens: ['dairy'],
      default_budget: 600,
    });
  });

  it('logs in with a bearer token and shows tool activity, cart and order preview', async () => {
    const userEventInstance = userEvent.setup();
    const calls = authedFetch((call) => {
      if (call.url === '/api/auth/login') return { user, token: 'test-token' };
      if (call.url === '/api/agent/chat') return chatAwaitingConfirmation;
      return {};
    });

    render(<App />);
    await userEventInstance.type(screen.getByLabelText('Email'), user.email);
    await userEventInstance.type(screen.getByLabelText('Password'), 'password123');
    await userEventInstance.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'Genie chat' })).toBeInTheDocument();
    const input = screen.getByLabelText('Message Genie');
    await userEventInstance.type(input, 'Add one idli sambar');
    await userEventInstance.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('Ready to place your order? Please confirm explicitly.')).toBeInTheDocument();
    expect(screen.getByText('add_to_cart')).toBeInTheDocument();
    expect(screen.getByText('Args: dish_id: D0005 · quantity: 1')).toBeInTheDocument();
    expect(screen.getByText('1 item · ₹286')).toBeInTheDocument();

    const cart = screen.getByRole('region', { name: 'Live cart' });
    expect(within(cart).getByText('Idli Sambar')).toBeInTheDocument();
    expect(within(cart).getByText('Chaat Hub 1')).toBeInTheDocument();
    expect(within(cart).getAllByText('₹286').length).toBeGreaterThanOrEqual(2);
    expect(within(cart).getByText('47 min')).toBeInTheDocument();

    const previewCard = screen.getByRole('region', { name: 'Order preview' });
    expect(within(previewCard).getByText('Chaat Hub 1')).toBeInTheDocument();
    expect(within(previewCard).getByText('1 × Idli Sambar')).toBeInTheDocument();
    expect(screen.getByText(/no order has been placed/i)).toBeInTheDocument();

    const chatCall = calls.find((c) => c.url === '/api/agent/chat');
    expect(chatCall?.token).toBe('test-token');
    expect(chatCall?.body).toEqual({ message: 'Add one idli sambar' });
    expect(calls.some((c) => c.url.startsWith('/api/orders'))).toBe(false);
  });

  it('requires an explicit user confirmation before placing an order', async () => {
    const userEventInstance = userEvent.setup();
    const calls = authedFetch((call) => {
      if (call.url === '/api/agent/chat') return chatAwaitingConfirmation;
      if (call.url === '/api/auth/login') return { user, token: 'test-token' };
      return {};
    });

    render(<App />);
    await userEventInstance.type(screen.getByLabelText('Email'), user.email);
    await userEventInstance.type(screen.getByLabelText('Password'), 'password123');
    await userEventInstance.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEventInstance.type(screen.getByLabelText('Message Genie'), 'Add one idli sambar');
    await userEventInstance.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('button', { name: 'Confirm order' })).toBeInTheDocument();

    await userEventInstance.click(screen.getByRole('button', { name: 'Confirm order' }));
    await waitFor(() => {
      const chatCalls = calls.filter((c) => c.url === '/api/agent/chat');
      expect(chatCalls).toHaveLength(2);
      expect(chatCalls[1]?.body).toEqual({ message: 'confirm order', session_id: 'sess-1' });
    });
    expect(calls.some((c) => c.url === '/api/orders' || c.url.startsWith('/api/orders/'))).toBe(false);
  });

  it('requires a second explicit confirmation for high-value orders', async () => {
    const userEventInstance = userEvent.setup();
    const highValuePreview = { ...preview, total: 2401, requires_high_value_confirmation: true };
    const highValueCart: CartView = { ...cartWithItem, total: 2401 };
    const highValueTurn: AgentChatResponse = {
      ...chatAwaitingConfirmation,
      phase: 'awaiting_high_value_confirmation',
      cart: highValueCart,
      events: chatAwaitingConfirmation.events.map((event) =>
        event.tool === 'preview_order' ? { ...event, data: highValuePreview } : event,
      ),
    };
    const calls = authedFetch((call) => {
      if (call.url === '/api/agent/chat') return highValueTurn;
      if (call.url === '/api/auth/login') return { user, token: 'test-token' };
      return {};
    });

    render(<App />);
    await userEventInstance.type(screen.getByLabelText('Email'), user.email);
    await userEventInstance.type(screen.getByLabelText('Password'), 'password123');
    await userEventInstance.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEventInstance.type(screen.getByLabelText('Message Genie'), 'confirm order');
    await userEventInstance.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText(/separate explicit confirmation is required/i)).toBeInTheDocument();
    await userEventInstance.click(screen.getByRole('button', { name: 'Yes, confirm high-value order' }));
    await waitFor(() => {
      expect(calls.filter((c) => c.url === '/api/agent/chat')[1]?.body).toEqual({
        message: 'yes, confirm',
        session_id: 'sess-1',
      });
    });
  });

  it('shows a clear loading state while the agent is working', async () => {
    const userEventInstance = userEvent.setup();
    let resolveChat: ((value: Response) => void) | undefined;
    const chatPromise = new Promise<Response>((resolve) => { resolveChat = resolve; });
    installFetch((call) => {
      if (call.url === '/api/auth/me') return { user };
      if (call.url === '/api/cart') return emptyCart;
      if (call.url === '/api/agent/chat') return chatPromise;
      return {};
    });
    localStorage.setItem('twiggy_genie_token', 'test-token');

    render(<App />);
    await userEventInstance.type(await screen.findByLabelText('Message Genie'), 'Something nice');
    await userEventInstance.click(screen.getByRole('button', { name: 'Send' }));

    expect(screen.getByRole('status', { name: 'Genie is working' })).toBeInTheDocument();
    expect(screen.getByLabelText('Message Genie')).toBeDisabled();

    resolveChat?.(jsonResponse({ ...chatAwaitingConfirmation, phase: 'idle', reply: 'What cuisine?' }));
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: 'Genie is working' })).not.toBeInTheDocument();
    });
  });

  it('updates profile city, diet, allergens and budget', async () => {
    const userEventInstance = userEvent.setup();
    const calls = authedFetch((call) => {
      if (call.url === '/api/auth/me' && call.method === 'PATCH') {
        return { user: { ...user, city: 'Pune', diet: 'nonveg', allergens: ['dairy', 'peanut'], default_budget: 800 } };
      }
      if (call.url === '/api/auth/me') return { user };
      if (call.url === '/api/cart') return emptyCart;
      return {};
    });
    localStorage.setItem('twiggy_genie_token', 'test-token');

    render(<App />);
    await userEventInstance.click(await screen.findByRole('button', { name: 'Edit' }));
    await userEventInstance.selectOptions(screen.getByLabelText('City'), 'Pune');
    await userEventInstance.selectOptions(screen.getByLabelText('Diet'), 'nonveg');
    await userEventInstance.click(screen.getByLabelText('Peanut'));
    await userEventInstance.clear(screen.getByLabelText('Default budget in ₹'));
    await userEventInstance.type(screen.getByLabelText('Default budget in ₹'), '800');
    await userEventInstance.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(await screen.findByText('Profile updated.')).toBeInTheDocument();
    expect(screen.getByText('Pune')).toBeInTheDocument();
    expect(screen.getByText('nonveg')).toBeInTheDocument();
    expect(screen.getByText('Dairy, Peanut')).toBeInTheDocument();
    expect(screen.getByText('₹800')).toBeInTheDocument();

    const patch = calls.find((c) => c.method === 'PATCH' && c.url === '/api/auth/me');
    expect(patch?.body).toMatchObject({
      city: 'Pune',
      diet: 'nonveg',
      allergens: ['dairy', 'peanut'],
      default_budget: 800,
    });
  });

  it('shows helpful error states for failed agent requests', async () => {
    const userEventInstance = userEvent.setup();
    authedFetch((call) => {
      if (call.url === '/api/agent/chat') {
        return jsonResponse({ error: 'GEMINI_TIMEOUT', message: 'Gemini request timed out' }, 504);
      }
      return {};
    });
    localStorage.setItem('twiggy_genie_token', 'test-token');

    render(<App />);
    await userEventInstance.type(await screen.findByLabelText('Message Genie'), 'Add dosa');
    await userEventInstance.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('GEMINI_TIMEOUT: Gemini request timed out');
    expect(screen.getByLabelText('Message Genie')).toBeEnabled();
  });

  it('supports mobile view switching and empty-state prompts', async () => {
    const userEventInstance = userEvent.setup();
    authedFetch(() => ({}));
    localStorage.setItem('twiggy_genie_token', 'test-token');

    render(<App />);
    expect(await screen.findByText('Hello! I am Genie.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Jain South Indian food in Bengaluru under ₹400' })).toBeInTheDocument();

    await userEventInstance.click(screen.getByRole('tab', { name: 'Cart & profile' }));
    expect(screen.getByRole('region', { name: 'Live cart' })).toBeInTheDocument();
  });
});
