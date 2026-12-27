import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiClientError } from './api';
import { restaurantNameFromEvents } from './format';
import type { AgentPhase, ApiUser, CartView, ChatTurn } from './types';
import { AuthScreen } from './components/AuthScreen';
import { CartPanel } from './components/CartPanel';
import { ChatPanel } from './components/ChatPanel';
import { ProfilePanel } from './components/ProfilePanel';

const TOKEN_KEY = 'twiggy_genie_token';

function newTurnId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;
}

function describeError(err: unknown): string {
  if (err instanceof ApiClientError) return `${err.code}: ${err.message}`;
  return err instanceof Error ? err.message : 'Something went wrong. Please try again.';
}

export function App() {
  const [token, setToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState<ApiUser | null>(null);
  const [cart, setCart] = useState<CartView | null>(null);
  const [restaurantName, setRestaurantName] = useState<string | null>(null);
  const [cartLoading, setCartLoading] = useState(false);
  const [bootLoading, setBootLoading] = useState(Boolean(token));
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [phase, setPhase] = useState<AgentPhase>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<'chat' | 'side'>('chat');
  const composerRef = useRef<HTMLInputElement | null>(null);

  const signOut = useCallback(() => {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
    }
    setToken(null);
    setUser(null);
    setCart(null);
    setRestaurantName(null);
    setSessionId(null);
    setTurns([]);
    setPhase('idle');
    setError(null);
    setBootLoading(false);
  }, []);

  useEffect(() => {
    if (!token) {
      setBootLoading(false);
      return;
    }
    let cancelled = false;
    setBootLoading(true);
    Promise.all([api.getMe(token), api.getCart(token)])
      .then(([me, currentCart]) => {
        if (cancelled) return;
        setUser(me.user);
        setCart(currentCart);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 401) {
          signOut();
          return;
        }
        setError(describeError(err));
      })
      .finally(() => {
        if (!cancelled) setBootLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, signOut]);

  useEffect(() => {
    const restaurantId = cart?.restaurant_id;
    if (!token || !restaurantId) {
      setRestaurantName(null);
      return;
    }
    let cancelled = false;
    api.getRestaurant(token, restaurantId)
      .then((res) => {
        if (!cancelled) setRestaurantName(res.restaurant.name);
      })
      .catch(() => {
        if (!cancelled) setRestaurantName(null);
      });
    return () => {
      cancelled = true;
    };
  }, [token, cart?.restaurant_id]);

  function onAuthenticated(nextToken: string): void {
    try {
      localStorage.setItem(TOKEN_KEY, nextToken);
    } catch {
    }
    setSessionId(null);
    setTurns([]);
    setPhase('idle');
    setError(null);
    setToken(nextToken);
  }

  async function send(message: string): Promise<void> {
    const text = message.trim();
    if (!text || busy || !token) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.chat(token, text, sessionId);
      setSessionId(res.sessionId);
      setPhase(res.phase);
      if (res.cart) setCart(res.cart);
      const name = restaurantNameFromEvents(res.events);
      if (name) setRestaurantName(name);
      setTurns((prev) => [
        ...prev,
        { id: newTurnId(), user: text, reply: res.reply, events: res.events, phase: res.phase },
      ]);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        signOut();
        return;
      }
      setError(`"${text}" could not be completed: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  }

  function startNewChat(): void {
    setSessionId(null);
    setTurns([]);
    setPhase('idle');
    setError(null);
    setMobileView('chat');
    composerRef.current?.focus();
  }

  async function refreshCart(): Promise<void> {
    if (!token) return;
    setCartLoading(true);
    try {
      setCart(await api.getCart(token));
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        signOut();
        return;
      }
      setError(describeError(err));
    } finally {
      setCartLoading(false);
    }
  }

  if (!token) {
    return <AuthScreen onAuthenticated={onAuthenticated} />;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand compact">
          <span className="brand-mark" aria-hidden="true">G</span>
          <div>
            <h1>Twiggy Genie</h1>
            {user && <span className="muted small">{user.email}{user.is_eval_user ? ' · eval' : ''}</span>}
          </div>
        </div>
        <div className="topbar-actions">
          <button type="button" className="ghost-button" onClick={startNewChat}>New chat</button>
          <button type="button" className="ghost-button" onClick={() => void refreshCart()}>Refresh cart</button>
          <button type="button" className="ghost-button" onClick={signOut}>Sign out</button>
        </div>
      </header>

      <div className="mobile-tabs" role="tablist" aria-label="Workspace view">
        <button
          type="button"
          role="tab"
          aria-selected={mobileView === 'chat'}
          className={`tab ${mobileView === 'chat' ? 'active' : ''}`}
          onClick={() => setMobileView('chat')}
        >
          Chat
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileView === 'side'}
          className={`tab ${mobileView === 'side' ? 'active' : ''}`}
          onClick={() => setMobileView('side')}
        >
          Cart &amp; profile
        </button>
      </div>

      {bootLoading ? (
        <main className="boot-state" role="status">Loading your profile and cart…</main>
      ) : (
        <main className={`workspace mobile-${mobileView}`}>
          <ChatPanel
            turns={turns}
            phase={phase}
            busy={busy}
            error={error}
            onSend={(message) => void send(message)}
            onDismissError={() => setError(null)}
            composerRef={composerRef}
          />
          <aside className="sidebar">
            <CartPanel
              cart={cart}
              restaurantName={restaurantName}
              loading={cartLoading || bootLoading}
              busy={busy}
              onPrompt={(message) => void send(message)}
            />
            {user && (
              <ProfilePanel token={token} user={user} onUserUpdated={setUser} />
            )}
          </aside>
        </main>
      )}
    </div>
  );
}
