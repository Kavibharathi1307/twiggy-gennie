import { useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../api';
import { ALLERGENS, CITIES, DIETS, type Allergen, type City, type Diet } from '../types';
import { formatLabel } from '../format';

type AuthTab = 'login' | 'signup' | 'eval';

interface AuthScreenProps {
  onAuthenticated: (token: string) => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [tab, setTab] = useState<AuthTab>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState<City>('Bengaluru');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [budget, setBudget] = useState('');

  function toggleAllergen(value: Allergen): void {
    setAllergens((prev) =>
      prev.includes(value) ? prev.filter((a) => a !== value) : [...prev, value],
    );
  }

  function parseBudget(): number | undefined {
    const trimmed = budget.trim();
    if (!trimmed) return undefined;
    const value = Number(trimmed);
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error('Budget must be a positive whole number of rupees.');
    }
    return value;
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (tab === 'login') {
        const res = await api.login({ email: email.trim(), password });
        onAuthenticated(res.token);
      } else if (tab === 'signup') {
        const default_budget = parseBudget();
        const res = await api.signup({
          email: email.trim(),
          password,
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(address.trim() ? { address: address.trim() } : {}),
          city,
          diet,
          allergens,
          ...(default_budget !== undefined ? { default_budget } : {}),
        });
        onAuthenticated(res.token);
      } else {
        const profileBudget = parseBudget();
        const res = await api.evalToken({
          city,
          diet,
          allergens,
          ...(profileBudget !== undefined ? { budget: profileBudget } : {}),
        });
        onAuthenticated(res.token);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card panel">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">G</span>
          <div>
            <h1>Twiggy Genie</h1>
            <p className="muted">Your food-ordering assistant, grounded in your real cart and profile.</p>
          </div>
        </div>

        <div className="tabs" role="tablist" aria-label="Authentication mode">
          {(['login', 'signup', 'eval'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              className={`tab ${tab === value ? 'active' : ''}`}
              onClick={() => { setTab(value); setError(null); }}
            >
              {value === 'login' ? 'Sign in' : value === 'signup' ? 'Create account' : 'Eval profile'}
            </button>
          ))}
        </div>

        <form className="form-stack" onSubmit={submit}>
          {tab !== 'eval' && (
            <>
              <label className="field">
                <span>Email</span>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                />
              </label>
              <label className="field">
                <span>Password</span>
                <input
                  type="password"
                  required
                  minLength={tab === 'signup' ? 8 : 1}
                  autoComplete={tab === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={tab === 'signup' ? 'At least 8 characters' : 'Your password'}
                />
              </label>
            </>
          )}

          {tab === 'signup' && (
            <div className="form-row">
              <label className="field">
                <span>Name (optional)</span>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
              </label>
              <label className="field">
                <span>Delivery address (optional)</span>
                <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street, area" />
              </label>
            </div>
          )}

          {tab !== 'login' && (
            <>
              <div className="form-row">
                <label className="field">
                  <span>City</span>
                  <select value={city} onChange={(e) => setCity(e.target.value as City)}>
                    {CITIES.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span>Diet</span>
                  <select value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
                    {DIETS.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              </div>

              <fieldset className="field">
                <legend>Allergens to avoid</legend>
                <div className="chip-grid">
                  {ALLERGENS.map((value) => (
                    <label key={value} className={`select-chip ${allergens.includes(value) ? 'selected' : ''}`}>
                      <input
                        type="checkbox"
                        checked={allergens.includes(value)}
                        onChange={() => toggleAllergen(value)}
                      />
                      {formatLabel(value)}
                    </label>
                  ))}
                </div>
              </fieldset>

              <label className="field">
                <span>{tab === 'signup' ? 'Default budget in ₹ (optional)' : 'Budget in ₹ (optional)'}</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  placeholder="No limit"
                />
              </label>
            </>
          )}

          {error && <p className="error-banner" role="alert">{error}</p>}

          <button type="submit" className="primary-button" disabled={busy}>
            {busy ? 'Please wait…' : tab === 'login' ? 'Sign in' : tab === 'signup' ? 'Create account' : 'Start eval session'}
          </button>
        </form>

        <p className="muted small">
          {tab === 'eval'
            ? 'Creates a fresh isolated evaluation account using the real backend.'
            : 'Your credentials stay between you and the API; nothing is stored in frontend source.'}
        </p>
      </div>
    </div>
  );
}
