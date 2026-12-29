import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  DollarSign,
  FileSpreadsheet,
  FileText,
  Printer,
  Receipt,
  ShoppingCart,
  Sparkles,
  UserPlus,
  CreditCard,
  X,
  ClipboardList,
  type LucideIcon,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { canAccessView } from '../../config/viewPermissions';

interface MobileQuickCreateSheetProps {
  open: boolean;
  onClose: () => void;
}

interface QuickSheetAction {
  id: string;
  label: string;
  subtitle: string;
  icon: LucideIcon;
  accent?: 'teal' | 'gold' | 'emerald' | 'amber' | 'slate';
  visible: boolean;
  onSelect: () => void;
}

export const MobileQuickCreateSheet: React.FC<MobileQuickCreateSheetProps> = ({
  open,
  onClose,
}) => {
  const {
    setCurrentView,
    setIsNewInvoiceOpen,
    setIsReceivePaymentOpen,
    setIsEnterBillOpen,
    setIsWriteCheckOpen,
    setIsJournalEntryOpen,
    setIsOcrScannerOpen,
    setIsPosModalOpen,
    setIsNewCustomerOpen,
  } = useAccounting();
  const { permissions = [], hasPermission } = useAuth();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const actions = ([
    {
      id: 'invoice',
      label: 'New Invoice',
      subtitle: 'Bill customer & post A/R',
      icon: FileText,
      accent: 'teal',
      visible: hasPermission('invoices:write') || canAccessView('invoices', permissions),
      onSelect: () => setIsNewInvoiceOpen(true),
    },
    {
      id: 'quote',
      label: 'New Quote',
      subtitle: 'Create customer estimate',
      icon: ClipboardList,
      accent: 'gold',
      visible: canAccessView('quotes', permissions),
      onSelect: () => setCurrentView('quotes'),
    },
    {
      id: 'payment',
      label: 'Receive Payment',
      subtitle: 'Apply customer receipt',
      icon: DollarSign,
      accent: 'emerald',
      visible: hasPermission('payments:write') || canAccessView('payments', permissions),
      onSelect: () => setIsReceivePaymentOpen(true),
    },
    {
      id: 'bill',
      label: 'Enter Vendor Bill',
      subtitle: 'Record supplier payable',
      icon: Receipt,
      accent: 'amber',
      visible: hasPermission('bills:write') || canAccessView('bills', permissions),
      onSelect: () => setIsEnterBillOpen(true),
    },
    {
      id: 'pos',
      label: 'POS Checkout',
      subtitle: 'Walk-in counter sale',
      icon: ShoppingCart,
      accent: 'teal',
      visible: canAccessView('invoices', permissions),
      onSelect: () => setIsPosModalOpen(true),
    },
    {
      id: 'quick-print',
      label: 'Quick Print Job',
      subtitle: 'Press & copy desk order',
      icon: Printer,
      accent: 'slate',
      visible: canAccessView('quick-print', permissions),
      onSelect: () => setCurrentView('quick-print'),
    },
    {
      id: 'check',
      label: 'Write Check',
      subtitle: 'Direct bank payment',
      icon: CreditCard,
      accent: 'slate',
      visible: hasPermission('banking:write') || canAccessView('banking', permissions),
      onSelect: () => setIsWriteCheckOpen(true),
    },
    {
      id: 'ocr',
      label: 'Scan Receipt (AI)',
      subtitle: 'Extract vendor bill via OCR',
      icon: Sparkles,
      accent: 'gold',
      visible: hasPermission('bills:write') || canAccessView('bills', permissions),
      onSelect: () => setIsOcrScannerOpen(true),
    },
    {
      id: 'customer',
      label: 'Add Customer',
      subtitle: 'New client account',
      icon: UserPlus,
      accent: 'slate',
      visible: hasPermission('customers:write') || canAccessView('customers', permissions),
      onSelect: () => setIsNewCustomerOpen(true),
    },
    {
      id: 'journal',
      label: 'Journal Entry',
      subtitle: 'Manual double-entry GL',
      icon: FileSpreadsheet,
      accent: 'slate',
      visible: hasPermission('journals:write') || canAccessView('accounts', permissions),
      onSelect: () => setIsJournalEntryOpen(true),
    },
  ] as QuickSheetAction[]).filter(item => item.visible);

  const MOST_USED_IDS = ['invoice', 'payment', 'bill'];
  const mostUsedActions = MOST_USED_IDS
    .map(id => actions.find(a => a.id === id))
    .filter((item): item is QuickSheetAction => Boolean(item));
  const otherActions = actions.filter(a => !MOST_USED_IDS.includes(a.id));

  const accentTileClass = (accent: QuickSheetAction['accent']) => {
    switch (accent) {
      case 'teal':
        return 'bg-[#0b3e39] text-white dark:bg-[#146b60]';
      case 'gold':
        return 'bg-[#fbf0d3] text-[#92580a] dark:bg-[#d99a3f]/20 dark:text-[#f0b35c]';
      case 'emerald':
        return 'bg-[#e6f5ee] text-[#0b6b45] dark:bg-emerald-500/15 dark:text-emerald-300';
      case 'amber':
        return 'bg-[#fef2e4] text-[#b45309] dark:bg-amber-500/15 dark:text-amber-300';
      default:
        return 'bg-[var(--surface-inset)] text-[var(--text-2)]';
    }
  };

  const renderActionRow = (action: QuickSheetAction, featured = false) => {
    const Icon = action.icon;
    return (
      <button
        key={action.id}
        type="button"
        onClick={() => {
          onClose();
          action.onSelect();
        }}
        className={`flex w-full items-center gap-3 rounded-xl border px-3 text-left transition-colors active:bg-[var(--surface-inset)] ${
          featured
            ? 'min-h-[54px] border-[var(--border-strong)] bg-[var(--surface-subtle)] py-2.5'
            : 'min-h-[46px] border-[var(--border)] bg-[var(--surface)] py-2'
        }`}
      >
        <span
          className={`inline-flex shrink-0 items-center justify-center rounded-lg ${
            featured ? 'h-9 w-9' : 'h-8 w-8'
          } ${accentTileClass(action.accent)}`}
        >
          <Icon className="h-4 w-4" strokeWidth={2} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold leading-snug text-[var(--text)]">
            {action.label}
          </span>
          {featured && (
            <span className="block text-[12px] leading-snug text-[var(--text-3)]">
              {action.subtitle}
            </span>
          )}
        </span>
      </button>
    );
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#062f2b]/45 backdrop-blur-[2px] min-[600px]:hidden"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="mobile-quick-create-title"
        onClick={e => e.stopPropagation()}
        className="w-full max-w-lg rounded-t-3xl border-t border-[var(--border)] bg-[var(--surface)] px-4 pt-2.5 pb-[calc(18px+env(safe-area-inset-bottom,0px))] shadow-pop animate-modal-enter"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-strong)]" aria-hidden="true" />

        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h2
              id="mobile-quick-create-title"
              className="text-[16px] font-bold tracking-tight text-[var(--color-fg-heading)]"
            >
              Quick Create
            </h2>
            <p className="text-[12px] text-[var(--text-3)]">
              Start a common task
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick create sheet"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--text-2)] active:scale-95"
          >
            <X className="h-4.5 w-4.5" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[68dvh] space-y-4 overflow-y-auto pb-1">
          {mostUsedActions.length > 0 && (
            <div className="space-y-1.5">
              <div className="px-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-3)]">
                Most used
              </div>
              <div className="flex flex-col gap-1.5">
                {mostUsedActions.map(action => renderActionRow(action, true))}
              </div>
            </div>
          )}

          {otherActions.length > 0 && (
            <div className="space-y-1.5">
              <div className="px-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-3)]">
                More actions
              </div>
              <div className="flex flex-col gap-1.5">
                {otherActions.map(action => renderActionRow(action, false))}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>,
    document.body
  );
};
