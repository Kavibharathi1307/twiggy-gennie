import { useState, type FormEvent, type RefObject } from 'react';
import { previewFromEvents } from '../format';
import type { AgentPhase, ChatTurn } from '../types';
import { OrderPreviewCard } from './OrderPreviewCard';
import { ToolActivity } from './ToolActivity';

interface ChatPanelProps {
  turns: ChatTurn[];
  phase: AgentPhase;
  busy: boolean;
  error: string | null;
  onSend: (message: string) => void;
  onDismissError: () => void;
  composerRef: RefObject<HTMLInputElement | null>;
}

const EXAMPLES = [
  'Jain South Indian food in Bengaluru under ₹400',
  'Add one idli sambar',
  'Make it two',
  'What is in my cart?',
];

export function ChatPanel({
  turns,
  phase,
  busy,
  error,
  onSend,
  onDismissError,
  composerRef,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const latest = turns[turns.length - 1];
  const preview =
    phase === 'awaiting_order_confirmation' || phase === 'awaiting_high_value_confirmation'
      ? latest
        ? previewFromEvents(latest.events)
        : null
      : null;

  function submit(event: FormEvent): void {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    onSend(text);
  }

  return (
    <section className="panel chat-panel" aria-label="Genie chat">
      <div className="panel-header">
        <div>
          <h2>Genie chat</h2>
          <p className="muted small">Every order requires your explicit confirmation</p>
        </div>
        <span className={`phase-pill phase-${phase}`}>{phase.replace(/_/g, ' ')}</span>
      </div>

      <div className="messages" aria-live="polite" aria-relevant="additions text">
        {turns.length === 0 && !busy && (
          <div className="empty-state chat-empty">
            <p className="empty-title">Hello! I am Genie.</p>
            <p className="muted">
              Tell me what you feel like eating, your budget or dietary needs, and I will use your real restaurants, menu and cart.
            </p>
            <div className="example-prompts">
              {EXAMPLES.map((example) => (
                <button key={example} type="button" className="chip-button" onClick={() => onSend(example)}>
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn) => (
          <article key={turn.id} className="turn">
            <div className="bubble user-bubble">
              <span className="bubble-label">You</span>
              <p>{turn.user}</p>
            </div>
            <div className="bubble genie-bubble">
              <span className="bubble-label">Genie</span>
              <p>{turn.reply}</p>
            </div>
            <ToolActivity events={turn.events} />
          </article>
        ))}

        {busy && (
          <div className="loading-state" role="status" aria-label="Genie is working">
            <span className="spinner" aria-hidden="true" />
            <span>Genie is checking restaurants, menus and your cart…</span>
          </div>
        )}
      </div>

      {preview && (
        <OrderPreviewCard
          preview={preview}
          phase={phase}
          busy={busy}
          onConfirm={onSend}
          onKeepEditing={() => composerRef.current?.focus()}
        />
      )}

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="dismiss-button" onClick={onDismissError} aria-label="Dismiss error">×</button>
        </div>
      )}

      <form className="composer" onSubmit={submit}>
        <input
          ref={composerRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Ask for food, edit your cart, or confirm your order…"
          disabled={busy}
          aria-label="Message Genie"
        />
        <button type="submit" className="primary-button" disabled={busy || !draft.trim()}>
          {busy ? 'Working…' : 'Send'}
        </button>
      </form>
    </section>
  );
}
