import React from 'react';
import { Receipt } from 'lucide-react';
import { PageHeader, PageShell } from '../common/ui';
import { ExpenseClaimsPanel } from '../expenses/ExpenseClaimsPanel';

export const ExpenseClaimsView: React.FC = () => (
  <PageShell>
    <PageHeader
      title="Expense Claims"
      subtitle="Submit, approve, and reimburse out-of-pocket staff expenses."
      icon={<Receipt className="h-5 w-5" />}
    />
    <ExpenseClaimsPanel />
  </PageShell>
);
