import React from 'react';
import { TenantBillingPage } from '../subscription/TenantBillingPage';

/**
 * Embedded tenant subscription & billing overview inside System Administration.
 * Reuses the single Phase 4 `TenantBillingPage` workspace (no duplicated billing UI).
 */
export const SubscriptionOverviewPanel: React.FC = () => {
  return <TenantBillingPage embedded />;
};
