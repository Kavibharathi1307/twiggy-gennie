import { formatINR, formatLabel } from '../format';
import type { CartView } from '../types';

interface CartPanelProps {
  cart: CartView | null;
  restaurantName: string | null;
  loading: boolean;
  busy: boolean;
  onPrompt: (message: string) => void;
}

export function CartPanel({ cart, restaurantName, loading, busy, onPrompt }: CartPanelProps) {
  const items = cart?.items ?? [];

  return (
    <section className="panel cart-panel" aria-label="Live cart">
      <div className="panel-header">
        <div>
          <h2>Live cart</h2>
          <p className="muted small">Synced with the backend after every turn</p>
        </div>
        <span className="badge">{cart?.item_count ?? 0} item{(cart?.item_count ?? 0) === 1 ? '' : 's'}</span>
      </div>

      {loading && !cart && <p className="muted">Loading your cart…</p>}

      {!loading && items.length === 0 && (
        <div className="empty-state">
          <p className="empty-title">Your cart is empty.</p>
          <p className="muted small">Ask Genie for a dish, cuisine or budget to get started.</p>
        </div>
      )}

      {items.length > 0 && (
        <>
          <div className="cart-restaurant">
            <span className="eyebrow">Restaurant</span>
            <strong>{restaurantName ?? cart?.restaurant_id}</strong>
          </div>

          <ul className="cart-items">
            {items.map((item) => (
              <li key={item.dish_id} className="cart-item">
                <div className="cart-item-top">
                  <span className="item-name">{item.name}</span>
                  <span className="item-price">{formatINR(item.line_total)}</span>
                </div>
                <div className="cart-item-meta">
                  <span>{item.quantity} × {formatINR(item.unit_price)}</span>
                  <span>·</span>
                  <span>{item.dish_id}</span>
                  {item.jain_friendly && <span className="badge subtle">Jain</span>}
                  {item.allergens.map((allergen) => (
                    <span key={allergen} className="badge allergen">{formatLabel(allergen)}</span>
                  ))}
                </div>
              </li>
            ))}
          </ul>

          <div className="cart-footer">
            <div><span>Total</span><strong>{formatINR(cart?.total)}</strong></div>
            {cart?.eta_minutes !== null && cart?.eta_minutes !== undefined && (
              <div><span>Estimated arrival</span><strong>{cart.eta_minutes} min</strong></div>
            )}
          </div>

          <div className="cart-quick-actions">
            <span className="muted small">Edit via chat:</span>
            <button type="button" className="chip-button" disabled={busy} onClick={() => onPrompt('Make it two')}>
              Make it two
            </button>
            <button type="button" className="chip-button" disabled={busy} onClick={() => onPrompt('Remove one item')}>
              Remove item
            </button>
            <button type="button" className="chip-button danger" disabled={busy} onClick={() => onPrompt('Clear the cart')}>
              Clear cart
            </button>
          </div>
        </>
      )}
    </section>
  );
}
