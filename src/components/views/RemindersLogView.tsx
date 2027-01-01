import React, { useState } from 'react';
import { Activity, Bell, Receipt } from 'lucide-react';
import { InvoicesView } from './InvoicesView';
import { RemindersFollowUpsPanel } from '../communications/RemindersFollowUpsPanel';
import { ActivityLogPanel } from '../communications/ActivityLogPanel';

import { PageHeader, PageShell, Tabs } from '../common/ui';

type RemindersTab = 'collections' | 'follow_ups' | 'activity_log';

/**
 * Standalone Reminders & Log module (Customers & Sales hub).
 * Preserves the existing InvoicesView collections tab as the default view
 * and connects directly to Reminders & Follow-ups and the unified Activity Log.
 */
export const RemindersLogView: React.FC = () => {
  const [tab, setTab] = useState<RemindersTab>('collections');

  return (
    <PageShell>
      <PageHeader
        title="Reminders & Log"
        subtitle="Send payment reminders, track follow-ups, and review the collections log."
        icon={<Bell className="h-5 w-5" />}
      />

      <Tabs<RemindersTab>
        ariaLabel="Reminders sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'collections', label: 'Collections & Payment Reminders', icon: <Receipt className="h-3.5 w-3.5" /> },
          { id: 'follow_ups', label: 'Reminders & Follow-ups', icon: <Bell className="h-3.5 w-3.5" /> },
          { id: 'activity_log', label: 'Activity Log', icon: <Activity className="h-3.5 w-3.5" /> },
        ]}
      />

      {tab === 'collections' && (
        <InvoicesView
          lockedTab="collections"
          hideHeader
        />
      )}
      {tab === 'follow_ups' && <RemindersFollowUpsPanel />}
      {tab === 'activity_log' && <ActivityLogPanel />}
    </PageShell>
  );
};

export default RemindersLogView;
