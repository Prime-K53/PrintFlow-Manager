import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Package } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { commercialApi } from '../../services/commercialApi';
import { formatCurrency } from '../../utils/currency';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { InlineAlert, MobileRecordCard } from '../common/ui';

export const SupplierHistoryPanel: React.FC = () => {
  const { inventoryItems, companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 600;

  const [selectedId, setSelectedId] = useState<string>(() => (inventoryItems[0] ? String(inventoryItems[0].id) : ''));
  const [vendors, setVendors] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedId && inventoryItems.length > 0) {
      setSelectedId(String(inventoryItems[0].id));
    }
  }, [inventoryItems, selectedId]);

  const backendId = useMemo(() => (selectedId ? Number(selectedId) : 0), [selectedId]);

  const loadHistory = useCallback(async () => {
    if (!backendId) {
      setVendors([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await commercialApi.getInventorySupplierHistory(backendId);
      setVendors(Array.isArray(res?.vendors) ? res.vendors : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load supplier history');
    } finally {
      setLoading(false);
    }
  }, [backendId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex w-full min-[600px]:w-auto flex-wrap items-center gap-2">
          <label htmlFor="supplier-history-item" className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Item:
          </label>
          <select
            id="supplier-history-item"
            value={selectedId}
            onChange={e => setSelectedId(e.target.value)}
            className="app-input w-full min-[600px]:w-auto min-[600px]:min-w-[260px] text-xs font-semibold"
          >
            {inventoryItems.length === 0 && <option value="">(no inventory items)</option>}
            {inventoryItems.map(i => (
              <option key={i.id} value={i.id}>
                {i.sku} — {i.name}
              </option>
            ))}
          </select>
        </div>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          Historical purchase volume and last purchase date by supplier
        </span>
      </div>

      {error && <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert>}

      <div className="surface overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 p-10 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading supplier history…
          </div>
        ) : isMobileLayout ? (
          <div className="p-3">
            {vendors.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                <Package className="mx-auto mb-1 h-6 w-6" />
                No supplier purchase records for this item.
              </div>
            ) : (
              <div className="record-card-list">
                {vendors.map((v: any, i: number) => (
                  <MobileRecordCard
                    key={i}
                    title={v.vendorName ?? v.name ?? v.vendor_name}
                    subtitle={`Last: ${String(v.lastPurchaseDate ?? v.last_purchase ?? v.lastDate ?? '').slice(0, 10) || '—'}`}
                    amount={formatCurrency(Number(v.totalValue ?? v.total ?? 0), currency)}
                    amountLabel="Purchases"
                    fields={[{ label: 'Qty', value: Number(v.totalQuantity ?? v.quantity ?? 0), mono: true }]}
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th className="text-right">Purchases</th>
                  <th className="text-right">Qty</th>
                  <th>Last Purchase</th>
                </tr>
              </thead>
              <tbody>
                {vendors.map((v: any, i: number) => (
                  <tr key={i}>
                    <td>{v.vendorName ?? v.name ?? v.vendor_name}</td>
                    <td className="text-right font-mono tabular-nums">{formatCurrency(Number(v.totalValue ?? v.total ?? 0), currency)}</td>
                    <td className="text-right font-mono tabular-nums">{Number(v.totalQuantity ?? v.quantity ?? 0)}</td>
                    <td className="font-mono">{String(v.lastPurchaseDate ?? v.last_purchase ?? v.lastDate ?? '').slice(0, 10)}</td>
                  </tr>
                ))}
                {vendors.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                      <Package className="mx-auto mb-1 h-6 w-6" />
                      No supplier purchase records for this item.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
