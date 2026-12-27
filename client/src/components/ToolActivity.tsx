import { formatArgsSummary, maskArgs, summarizeToolEvent } from '../format';
import type { AgentToolEvent } from '../types';

interface ToolActivityProps {
  events: AgentToolEvent[];
}

export function ToolActivity({ events }: ToolActivityProps) {
  if (events.length === 0) return null;

  return (
    <div className="tool-activity">
      <div className="tool-activity-title">Tool activity ({events.length})</div>
      <ul className="tool-list">
        {events.map((event, index) => (
          <li key={`${event.tool}-${index}`} className={`tool-item status-${event.status}`}>
            <div className="tool-line">
              <span className={`status-badge ${event.status}`}>{event.status}</span>
              <span className="tool-name">{event.tool}</span>
              {event.code && <span className="tool-code">{event.code}</span>}
            </div>
            <div className="tool-summary">{summarizeToolEvent(event)}</div>
            <div className="tool-args">Args: {formatArgsSummary(event.args)}</div>
            <details className="tool-details">
              <summary>Raw details</summary>
              <pre>{JSON.stringify({ args: maskArgs(event.args), data: event.data, error: event.error }, null, 2)}</pre>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}
