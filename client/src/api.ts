import type {
  AgentChatResponse,
  ApiUser,
  CartView,
  EvalProfileInput,
  LoginInput,
  ProfileUpdate,
  RestaurantView,
  SignupInput,
} from './types';

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

async function request<T>(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiClientError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check that the API is running.');
  }

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
  };
  if (!res.ok) {
    throw new ApiClientError(
      res.status,
      payload.error ?? 'REQUEST_FAILED',
      payload.message ?? `Request failed (${res.status})`,
    );
  }
  return payload as T;
}

export const api = {
  signup: (input: SignupInput) =>
    request<{ user: ApiUser; token: string }>('/api/auth/signup', { method: 'POST', body: input }),

  login: (input: LoginInput) =>
    request<{ user: ApiUser; token: string }>('/api/auth/login', { method: 'POST', body: input }),

  evalToken: (profile: EvalProfileInput) =>
    request<{ token: string }>('/api/eval/token', { method: 'POST', body: profile }),

  getMe: (token: string) =>
    request<{ user: ApiUser }>('/api/auth/me', { token }),

  updateProfile: (token: string, input: ProfileUpdate) =>
    request<{ user: ApiUser }>('/api/auth/me', { method: 'PATCH', token, body: input }),

  getCart: (token: string) =>
    request<CartView>('/api/cart', { token }),

  getRestaurant: (token: string, id: string) =>
    request<{ restaurant: RestaurantView }>(`/api/restaurants/${encodeURIComponent(id)}`, { token }),

  chat: (token: string, message: string, sessionId: string | null) =>
    request<AgentChatResponse>('/api/agent/chat', {
      method: 'POST',
      token,
      body: { message, ...(sessionId ? { session_id: sessionId } : {}) },
    }),
};
