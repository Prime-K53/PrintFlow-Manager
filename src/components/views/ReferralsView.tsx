import React from 'react';
import { Gift } from 'lucide-react';
import { PageHeader, PageShell } from '../common/ui';
import { ReferralsTab } from './smart-ops/ReferralsTab';

/** Standalone Referrals module (Operations Hub). */
export const ReferralsView: React.FC = () => {
  return (
    <PageShell>
      <PageHeader
        title="Referrals"
        subtitle="Manage referral programs, rewards, payouts, and analytics."
        icon={<Gift className="h-4 w-4" strokeWidth={1.75} />}
      />
      <ReferralsTab />
    </PageShell>
  );
};

export default ReferralsView;
