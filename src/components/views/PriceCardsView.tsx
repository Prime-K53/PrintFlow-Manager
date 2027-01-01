import React from 'react';
import { ExternalLink, Image as ImageIcon } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { Button, PageHeader, PageShell } from '../common/ui';
import { PriceCardsTab } from './smart-ops/PriceCardsTab';

/** Export-only Price Cards module (Sales → Pricing). Prices are edited in Price Lists. */
export const PriceCardsView: React.FC = () => {
  const { setCurrentView } = useAccounting();
  return (
    <PageShell>
      <PageHeader
        title="Price Cards"
        subtitle="Export WhatsApp-ready price cards from live POS pricing. Edit prices in Price Lists."
        icon={<ImageIcon className="h-4 w-4" strokeWidth={1.75} />}
        actions={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setCurrentView('segments-pricing')}
            icon={<ExternalLink className="h-3.5 w-3.5" />}
          >
            Edit prices in Price Lists
          </Button>
        }
      />
      <PriceCardsTab />
    </PageShell>
  );
};

export default PriceCardsView;
