import React from 'react';
import type { DashboardAlerts } from '../../services/financeControlsApi';
import { formatCurrency } from '../../utils/currency';

const TONE = {
  critical: { label: 'Urgent', cls: 'is-critical' },
  warning: { label: 'Soon', cls: 'is-warning' },
  info: { label: 'Note', cls: 'is-info' },
} as const;

/** The open exceptions from the alert feed, most severe first, each with one action. */
export const DashboardAttention: React.FC<{
  alerts: DashboardAlerts['alerts'];
  currency: string;
  onOpen: (key: string) => void;
}> = ({ alerts, currency, onOpen }) => {
  if (alerts.length === 0) return null;
  const rank = { critical: 0, warning: 1, info: 2 };
  const rows = [...alerts].sort((a, b) => rank[a.severity] - rank[b.severity]).slice(0, 4);
  return (
    <section className="surface dashboard-attention" aria-label="Needs your attention">
      <h2>Needs you today</h2>
      <ul>
        {rows.map(alert => (
          <li key={alert.key}>
            <span className={`dashboard-attention-tag ${TONE[alert.severity].cls}`}>
              {TONE[alert.severity].label}
            </span>
            <div className="dashboard-attention-text">
              <strong>{alert.title}</strong>
              {alert.detail && <span>{alert.detail}</span>}
            </div>
            {alert.amount !== undefined && (
              <span className="dashboard-attention-amount">{formatCurrency(Number(alert.amount), currency)}</span>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => onOpen(alert.key)}>
              Review
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
};
