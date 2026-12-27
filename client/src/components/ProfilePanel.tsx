import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../api';
import { formatLabel } from '../format';
import { ALLERGENS, CITIES, DIETS, type Allergen, type ApiUser, type City, type Diet } from '../types';

interface ProfilePanelProps {
  token: string;
  user: ApiUser;
  onUserUpdated: (user: ApiUser) => void;
}

export function ProfilePanel({ token, user, onUserUpdated }: ProfilePanelProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [name, setName] = useState(user.name);
  const [address, setAddress] = useState(user.address);
  const [city, setCity] = useState<City>((CITIES as readonly string[]).includes(user.city) ? user.city as City : 'Bengaluru');
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState<Allergen[]>(user.allergens);
  const [budget, setBudget] = useState(user.default_budget === null ? '' : String(user.default_budget));

  useEffect(() => {
    setName(user.name);
    setAddress(user.address);
    setCity((CITIES as readonly string[]).includes(user.city) ? user.city as City : 'Bengaluru');
    setDiet(user.diet);
    setAllergens(user.allergens);
    setBudget(user.default_budget === null ? '' : String(user.default_budget));
  }, [user]);

  function toggleAllergen(value: Allergen): void {
    setAllergens((prev) =>
      prev.includes(value) ? prev.filter((a) => a !== value) : [...prev, value],
    );
  }

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const trimmedBudget = budget.trim();
      let default_budget: number | null | undefined;
      if (trimmedBudget === '') {
        default_budget = null;
      } else {
        const parsed = Number(trimmedBudget);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new Error('Budget must be a positive whole number of rupees, or empty for no limit.');
        }
        default_budget = parsed;
      }
      const res = await api.updateProfile(token, {
        name: name.trim(),
        address: address.trim(),
        city,
        diet,
        allergens,
        default_budget,
      });
      onUserUpdated(res.user);
      setSaved(true);
      setOpen(false);
    } catch (err) {
      setError(err instanceof ApiClientError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : 'Could not save profile');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel profile-panel" aria-label="Profile">
      <div className="panel-header">
        <div>
          <h2>Profile</h2>
          <p className="muted small">{user.name || user.email}</p>
        </div>
        <button type="button" className="ghost-button" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? 'Close' : 'Edit'}
        </button>
      </div>

      <dl className="profile-summary">
        <div><dt>City</dt><dd>{user.city || '—'}</dd></div>
        <div><dt>Diet</dt><dd><span className="badge">{user.diet}</span></dd></div>
        <div><dt>Allergens</dt><dd>{user.allergens.length ? user.allergens.map(formatLabel).join(', ') : 'None'}</dd></div>
        <div><dt>Budget</dt><dd>{user.default_budget === null ? 'No limit' : `₹${user.default_budget}`}</dd></div>
        {user.address && <div className="full"><dt>Address</dt><dd>{user.address}</dd></div>}
      </dl>

      {saved && <p className="success-banner" role="status">Profile updated.</p>}

      {open && (
        <form className="form-stack" onSubmit={save}>
          <div className="form-row">
            <label className="field">
              <span>Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>City</span>
              <select value={city} onChange={(e) => setCity(e.target.value as City)}>
                {CITIES.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
          </div>

          <label className="field">
            <span>Delivery address</span>
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street, area" />
          </label>

          <div className="form-row">
            <label className="field">
              <span>Diet</span>
              <select value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
                {DIETS.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Default budget in ₹</span>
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

          {error && <p className="error-banner" role="alert">{error}</p>}
          <button type="submit" className="primary-button" disabled={busy}>
            {busy ? 'Saving…' : 'Save profile'}
          </button>
        </form>
      )}
    </section>
  );
}
