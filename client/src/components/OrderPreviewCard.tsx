import { formatINR, formatLabel } from '../format';
import type { AgentPhase, OrderPreview } from '../types';

interface OrderPreviewCardProps {
  preview: OrderPreview;
  phase: AgentPhase;
  busy: boolean;
  onConfirm: (message: string) => void;
  onKeepEditing: () => void;
}

export function OrderPreviewCard({
  preview,
  phase,
  busy,
  onConfirm,
  onKeepEditing,
}: OrderPreviewCardProps) {
  const highValueTurn = phase === 'awaiting_high_value_confirmation';
  const confirmMessage = highValueTurn ? 'yes, confirm' : 'confirm order';

  return (
    <section className="preview-card" aria-label="Order preview">
      <div className="preview-head">
        <div>
          <span className="eyebrow">Order preview · awaiting confirmation</span>
          <h3>{preview.restaurant_name}</h3>
        </div>
        <span className="preview-total">{formatINR(preview.total)}</span>
      </div>

      <ul className="preview-items">
        {preview.items.map((item) => (
          <li key={item.dish_id}>
            <span>{item.quantity} × {item.name}</span>
            <span>{formatINR(item.line_total)}</span>
          </li>
        ))}
      </ul>

      <div className="preview-meta">
        <span>{preview.item_count} item{preview.item_count === 1 ? '' : 's'}</span>
        <span>·</span>
        <span>ETA {preview.eta_minutes} min</span>
        {preview.requires_high_value_confirmation && (
          <span className="badge warning">Above {formatINR(preview.high_value_threshold)}</span>
        )}
      </div>

      {highValueTurn && (
        <p className="warning-banner">
          This order is above {formatINR(preview.high_value_threshold)}. A separate explicit confirmation is required before placing it.
        </p>
      )}

      <p className="muted small">
        {formatLabel(phase)} — no order has been placed. Confirm explicitly in the chat or use the button below.
      </p>

      <div className="preview-actions">
        <button
          type="button"
          className="primary-button"
          disabled={busy}
          onClick={() => onConfirm(confirmMessage)}
        >
          {busy ? 'Confirming…' : highValueTurn ? 'Yes, confirm high-value order' : 'Confirm order'}
        </button>
        <button type="button" className="ghost-button" disabled={busy} onClick={onKeepEditing}>
          Keep editing
        </button>
      </div>
    </section>
  );
}
