import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  Archive,
  ArrowLeftRight,
  BadgeDollarSign,
  Banknote,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  Calculator,
  Calendar,
  CircleDollarSign,
  ClipboardCheck,
  ClipboardList,
  Cog,
  CreditCard,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Gauge,
  Gift,
  Globe,
  Image as ImageIcon,
  Landmark,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Mail,
  Megaphone,
  MessageSquareQuote,
  Package,
  PackageCheck,
  Percent,
  Printer,
  Receipt,
  RefreshCw,
  Repeat,
  Route,
  Scale,
  Scissors,
  ScrollText,
  Settings,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  Target,
  TrendingUp,
  Truck,
  UserCheck,
  Users,
  Wallet,
  Wrench,
} from 'lucide-react';
import { canAccessView } from './viewPermissions';
import type { WorkspaceRouteQuery } from '../routing/workspaceRoutes';

export type NavBadgeTone = 'warning' | 'success' | 'danger' | 'neutral';

export type NavigationBadgeKey =
  | 'openInvoices'
  | 'overdueInvoices'
  | 'openBills'
  | 'lowStock'
  | 'readyExams'
  | 'activeContracts'
  | 'activeQuickJobs'
  | 'pendingApprovals'
  | 'pendingDeliveries'
  | 'pendingCommunications'
  | 'unreadNotifications';

export type NavigationBadgeCounts = Partial<Record<NavigationBadgeKey, number | null | undefined>>;

export interface GlobalWorkspaceItem {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  routeViewId: string;
  aliases?: string[];
}

export interface HubModuleDefinition {
  id: string;
  hubId: string;
  label: string;
  description: string;
  /** Optional task subgroup heading shown on the hub landing page. */
  group?: string;
  icon: LucideIcon;
  routeViewId: string;
  queryParams?: WorkspaceRouteQuery;
  /** Route aliases that also map back to this hub module for breadcrumbs/sidebar highlight. */
  routeAliases?: string[];
  /** Explicit permission override for modules that share a route view but belong to a specific permission scope. */
  requiredPermission?: string | null;
  aliases?: string[];
  badgeKey?: NavigationBadgeKey;
  fallbackBadgeKey?: NavigationBadgeKey;
  badgeTone?: NavBadgeTone;
  badgeSuffix?: string;
  fallbackBadgeSuffix?: string;
  badgeAriaSuffix?: string;
  /** Optional query parameters applied when clicking an actionable alert badge. */
  badgeRouteQuery?: WorkspaceRouteQuery;
}

export interface BusinessHubDefinition {
  id: string;
  slug: string;
  title: string;
  description: string;
  accentColor?: string;
  icon: LucideIcon;
  aliases?: string[];
  modules: HubModuleDefinition[];
}

export const GLOBAL_WORKSPACE_ITEMS: GlobalWorkspaceItem[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    description: 'Cash position, overdue tasks, print pipeline, and daily priorities.',
    icon: LayoutDashboard,
    routeViewId: 'dashboard',
    aliases: ['today', 'home', 'dashboard', 'overview', 'executive'],
  },
  {
    id: 'documents',
    label: 'All Documents',
    description: 'Search invoices, quotes, contracts, and uploaded files.',
    icon: FolderOpen,
    routeViewId: 'documents',
    aliases: ['files', 'library', 'vault', 'documents'],
  },
];

/**
 * Business-hub navigation with 11 hubs grouped by workflow and department.
 * Every module in VIEW_REQUIRED_PERMISSION is explicitly placed inside its
 * recommended hub so nothing is hidden or hard to discover (including Online Portal).
 */
export const BUSINESS_HUBS: BusinessHubDefinition[] = [
  {
    id: 'hub-customers-sales',
    slug: 'sales',
    title: 'Sales',
    description: 'Manage quotes, orders, invoices, credits, and customer payments.',
    accentColor: '#0f766e',
    icon: Receipt,
    aliases: ['sales', 'customers & sales', 'accounts receivable', 'AR', 'billing'],
    modules: [
      {
        id: 'quotes',
        hubId: 'hub-customers-sales',
        group: 'Orders & Fulfillment',
        label: 'Quotes',
        description: 'Prepare estimates and convert to jobs.',
        icon: MessageSquareQuote,
        routeViewId: 'quotes',
        routeAliases: ['estimates'],
        aliases: ['quotations', 'estimates', 'proposals', 'rfq'],
      },
      {
        id: 'sales-orders',
        hubId: 'hub-customers-sales',
        group: 'Orders & Fulfillment',
        label: 'Sales Orders',
        description: 'Track confirmed customer orders.',
        icon: ShoppingCart,
        routeViewId: 'sales-orders',
        aliases: ['orders', 'SO'],
      },
      {
        id: 'delivery-notes',
        hubId: 'hub-customers-sales',
        group: 'Orders & Fulfillment',
        label: 'Delivery Notes',
        description: 'Record dispatch and proof of delivery.',
        icon: Truck,
        routeViewId: 'delivery-notes',
        aliases: ['proof of delivery', 'POD', 'dispatch notes'],
        badgeKey: 'pendingDeliveries',
        badgeTone: 'warning',
        badgeSuffix: 'pending',
        badgeAriaSuffix: 'pending deliveries',
      },
      {
        id: 'invoices',
        hubId: 'hub-customers-sales',
        group: 'Billing & Payments',
        label: 'Invoices',
        description: 'Bill customers and track open balances.',
        icon: Receipt,
        routeViewId: 'invoices',
        queryParams: { tab: 'invoices', filter: 'all' },
        aliases: ['accounts receivable', 'bill customer', 'sales invoice', 'receivable'],
        badgeKey: 'overdueInvoices',
        badgeTone: 'danger',
        badgeSuffix: 'overdue',
        badgeAriaSuffix: 'overdue invoices',
        badgeRouteQuery: { tab: 'invoices', filter: 'overdue' },
        fallbackBadgeKey: 'openInvoices',
        fallbackBadgeSuffix: 'open',
      },
      {
        id: 'payments',
        hubId: 'hub-customers-sales',
        group: 'Billing & Payments',
        label: 'Payments',
        description: 'Record payments against open invoices.',
        icon: CreditCard,
        routeViewId: 'payments',
        aliases: ['receive payment', 'customer payments', 'receipts'],
      },
      {
        id: 'recurring',
        hubId: 'hub-customers-sales',
        group: 'Billing & Payments',
        label: 'Recurring',
        description: 'Automate scheduled billing cycles.',
        icon: Repeat,
        routeViewId: 'recurring',
        aliases: ['recurring invoices', 'schedules', 'subscriptions'],
      },
      {
        id: 'credit-memos',
        hubId: 'hub-customers-sales',
        group: 'Adjustments & Follow-up',
        label: 'Credit Memos',
        description: 'Issue credits to customer accounts.',
        icon: Scissors,
        routeViewId: 'credit-memos',
        aliases: ['credit notes', 'credit memo', 'adjustments'],
      },
      {
        id: 'sales-exchanges',
        hubId: 'hub-customers-sales',
        group: 'Adjustments & Follow-up',
        label: 'Exchanges',
        description: 'Handle defect replacements at no charge.',
        icon: ArrowLeftRight,
        routeViewId: 'sales-exchanges',
        aliases: ['sales exchanges', 'returns', 'defects', 'replacements'],
      },
      {
        id: 'reminders-log',
        hubId: 'hub-customers-sales',
        group: 'Adjustments & Follow-up',
        label: 'Reminders',
        description: 'Send reminders and view collections log.',
        icon: Mail,
        routeViewId: 'reminders-log',
        aliases: ['reminders', 'collections', 'payment reminders', 'log'],
      },
    ],
  },
  {
    id: 'hub-customers',
    slug: 'customers',
    title: 'Customers',
    description: 'Manage customer accounts, online portal, statements, pricing, and suppliers.',
    accentColor: '#0284c7',
    icon: Users,
    aliases: ['customers', 'clients', 'debtors', 'schools', 'portal', 'online portal', 'vendors', 'suppliers'],
    modules: [
      {
        id: 'customers',
        hubId: 'hub-customers',
        group: 'Accounts & Portal',
        label: 'Customers',
        description: 'View profiles, balances, and history.',
        icon: Users,
        routeViewId: 'customers',
        aliases: ['customer center', 'clients', 'debtors', 'schools'],
      },
      {
        id: 'growth-portal',
        hubId: 'hub-customers',
        group: 'Accounts & Portal',
        label: 'Online Portal',
        description: 'Run catalogue, enquiries, and claims.',
        icon: Globe,
        routeViewId: 'growth-portal',
        aliases: ['online portal', 'online catalogue', 'customer portal', 'enquiries', 'growth portal'],
      },
      {
        id: 'customer-statement',
        hubId: 'hub-customers',
        group: 'Statements & Pricing',
        label: 'Statements',
        description: 'Send account summaries and aging.',
        icon: ScrollText,
        routeViewId: 'customer-statement',
        aliases: ['customer statements', 'AR statement', 'aging'],
      },
      {
        id: 'customer-contracts',
        hubId: 'hub-customers',
        group: 'Statements & Pricing',
        label: 'Agreements',
        description: 'Manage payment agreements and signing.',
        icon: FileCheck2,
        routeViewId: 'customer-contracts',
        aliases: ['customer contracts', 'payment agreement', 'digital signing'],
      },
      {
        id: 'segments-pricing',
        hubId: 'hub-customers',
        group: 'Statements & Pricing',
        label: 'Price Lists',
        description: 'Set segments and quantity tiers.',
        icon: Layers,
        routeViewId: 'segments-pricing',
        aliases: ['segments', 'price lists', 'pricing management'],
      },
      {
        id: 'vendors',
        hubId: 'hub-customers',
        group: 'Suppliers',
        label: 'Suppliers',
        description: 'Track paper merchants and payables.',
        icon: Building2,
        routeViewId: 'vendors',
        aliases: ['vendor center', 'vendors', 'creditors', 'suppliers'],
      },
    ],
  },
  {
    id: 'hub-operations',
    slug: 'operations',
    title: 'Operations',
    description: 'Front-desk shifts, marketing campaigns, price cards, promotions, referrals, and transcription.',
    accentColor: '#7c3aed',
    icon: Megaphone,
    aliases: ['operations', 'smart operations', 'marketing', 'promotions', 'till', 'cashier'],
    modules: [
      {
        id: 'marketing-messages',
        hubId: 'hub-operations',
        label: 'Marketing',
        description: 'WhatsApp campaigns and customer outreach.',
        icon: Megaphone,
        routeViewId: 'marketing-messages',
        routeAliases: ['smart-operations'],
        aliases: ['marketing', 'whatsapp', 'campaigns', 'smart operations'],
      },
      {
        id: 'price-cards',
        hubId: 'hub-operations',
        label: 'Price Cards',
        description: 'Shareable price cards from live POS rates.',
        icon: ImageIcon,
        routeViewId: 'price-cards',
        aliases: ['price sheets', 'POS pricing'],
      },
      {
        id: 'referrals',
        hubId: 'hub-operations',
        label: 'Referrals',
        description: 'Referral rewards, codes, and payouts.',
        icon: Gift,
        routeViewId: 'referrals',
        aliases: ['referral', 'rewards'],
      },
      {
        id: 'promotions',
        hubId: 'hub-operations',
        label: 'Promotions',
        description: 'Coupons, bundles, and POS discounts.',
        icon: Percent,
        routeViewId: 'promotions',
        aliases: ['promo codes', 'coupons', 'bundles'],
      },
      {
        id: 'cashier-shift',
        hubId: 'hub-operations',
        label: 'Cashier Shift',
        description: 'Open and close the till and reconcile cash.',
        icon: Banknote,
        routeViewId: 'cashier-shift',
        aliases: ['till', 'cashier', 'shift', 'float'],
      },
      {
        id: 'transcription-redesign',
        hubId: 'hub-operations',
        label: 'Transcription',
        description: 'Transcribe uploads and prepare print-ready exam layouts.',
        icon: FileText,
        routeViewId: 'transcription-redesign',
        aliases: ['transcription', 'redesign', 'OCR', 'exam papers'],
      },
    ],
  },
  {
    id: 'hub-purchasing-suppliers',
    slug: 'procurement',
    title: 'Procurement',
    description: 'Manage supplier bills, expenses, purchasing, and payouts.',
    accentColor: '#b45309',
    icon: Wallet,
    aliases: ['procurement', 'purchasing', 'purchasing & suppliers', 'bills', 'expenses', 'AP', 'payables'],
    modules: [
      {
        id: 'bills',
        hubId: 'hub-purchasing-suppliers',
        group: 'Bills & Expenses',
        label: 'Bills',
        description: 'Enter bills and track open payables.',
        icon: Wallet,
        routeViewId: 'bills',
        queryParams: { tab: 'bills', filter: 'open' },
        aliases: ['bills & a/p', 'accounts payable', 'supplier bills', 'payables'],
        badgeKey: 'openBills',
        badgeTone: 'warning',
        badgeSuffix: 'open',
        badgeAriaSuffix: 'open bills',
        badgeRouteQuery: { tab: 'bills', filter: 'open' },
      },
      {
        id: 'expenses',
        hubId: 'hub-purchasing-suppliers',
        group: 'Bills & Expenses',
        label: 'Expenses',
        description: 'Record bank, card, and cash expenses.',
        icon: Receipt,
        routeViewId: 'expenses',
        requiredPermission: 'expenses:read',
        aliases: ['operating expenses', 'direct expenses', 'cash expenses', 'petty cash'],
      },
      {
        id: 'expense-claims',
        hubId: 'hub-purchasing-suppliers',
        group: 'Bills & Expenses',
        label: 'Expense Claims',
        description: 'Review staff claims and reimbursements.',
        icon: CreditCard,
        routeViewId: 'finance-controls',
        queryParams: { tab: 'expenses' },
        requiredPermission: 'expenses:read',
        aliases: ['reimbursements', 'staff expenses'],
      },
      {
        id: 'purchase-orders',
        hubId: 'hub-purchasing-suppliers',
        group: 'Purchasing & Receiving',
        label: 'Purchase Orders',
        description: 'Order stock and track approvals.',
        icon: ClipboardList,
        routeViewId: 'purchase-orders',
        aliases: ['PO', 'procurement orders'],
      },
      {
        id: 'goods-receipts',
        hubId: 'hub-purchasing-suppliers',
        group: 'Purchasing & Receiving',
        label: 'Goods Receipts',
        description: 'Receive deliveries against orders.',
        icon: PackageCheck,
        routeViewId: 'goods-receipts',
        aliases: ['GRN', 'goods received notes', 'receiving'],
      },
      {
        id: 'requisitions',
        hubId: 'hub-purchasing-suppliers',
        group: 'Purchasing & Receiving',
        label: 'Requisitions',
        description: 'Submit material demand requests.',
        icon: FileCheck2,
        routeViewId: 'requisitions',
        aliases: ['purchase requisitions', 'PR', 'demand requests'],
      },
      {
        id: 'auto-replenish',
        hubId: 'hub-purchasing-suppliers',
        group: 'Purchasing & Receiving',
        label: 'Auto-Replenish',
        description: 'Approve automatic stock reorders.',
        icon: RefreshCw,
        routeViewId: 'auto-replenish',
        aliases: ['replenishment', 'shortage forecast', 'reorder automation'],
      },
      {
        id: 'bill-payments',
        hubId: 'hub-purchasing-suppliers',
        group: 'Supplier Payouts',
        label: 'Bill Payments',
        description: 'Pay open supplier bills.',
        icon: Banknote,
        routeViewId: 'bill-payments',
        aliases: ['pay bills', 'supplier payments', 'disbursements'],
      },
      {
        id: 'vendor-credits',
        hubId: 'hub-purchasing-suppliers',
        group: 'Supplier Payouts',
        label: 'Vendor Credits',
        description: 'Apply supplier credits to bills.',
        icon: Scissors,
        routeViewId: 'vendor-credits',
        aliases: ['debit notes', 'supplier credits', 'returns'],
      },
    ],
  },
  {
    id: 'hub-inventory-materials',
    slug: 'inventory',
    title: 'Inventory',
    description: 'Paper, inks, SKUs, BOMs, stock movements, and FIFO cost layers.',
    accentColor: '#0d9488',
    icon: Package,
    aliases: ['inventory', 'stock', 'materials', 'warehouse', 'BOM'],
    modules: [
      {
        id: 'inventory',
        hubId: 'hub-inventory-materials',
        label: 'Stock Catalog',
        description: 'Paper stock, inks, SKUs, and bills of materials.',
        icon: Package,
        routeViewId: 'inventory',
        aliases: ['stock', 'materials', 'catalogue', 'BOM', 'inventory'],
        badgeKey: 'lowStock',
        badgeTone: 'warning',
        badgeSuffix: 'low',
        badgeAriaSuffix: 'items low on stock',
      },
      {
        id: 'inventory-operations',
        hubId: 'hub-inventory-materials',
        label: 'Movements',
        description: 'Adjustments, transfers, and goods inwards.',
        icon: ArrowLeftRight,
        routeViewId: 'inventory-operations',
        aliases: ['stock movements', 'adjustments', 'goods in'],
      },
      {
        id: 'lots',
        hubId: 'hub-inventory-materials',
        label: 'Lots & Costing',
        description: 'Material batches, FIFO cost layers, and unit costs.',
        icon: Layers,
        routeViewId: 'lots',
        aliases: ['lots', 'FIFO', 'batches', 'item cost'],
      },
    ],
  },
  {
    id: 'hub-production-printing',
    slug: 'production',
    title: 'Production',
    description: 'Run counter jobs, press schedules, exams, contracts, and dispatch.',
    accentColor: '#d97706',
    icon: Printer,
    aliases: ['production', 'jobs', 'printing', 'press', 'exams', 'fleet'],
    modules: [
      {
        id: 'quick-print',
        hubId: 'hub-production-printing',
        group: 'Press & Counter',
        label: 'Quick Print',
        description: 'Price and take walk-in print jobs.',
        icon: Calculator,
        routeViewId: 'quick-print',
        aliases: ['photocopy', 'quick print', 'counter printing', 'counter mode'],
        badgeKey: 'activeQuickJobs',
        badgeTone: 'neutral',
        badgeSuffix: 'active',
        badgeAriaSuffix: 'active print jobs',
      },
      {
        id: 'production-schedule',
        hubId: 'hub-production-printing',
        group: 'Press & Counter',
        label: 'Schedule',
        description: 'Plan press queues and due dates.',
        icon: LayoutGrid,
        routeViewId: 'production-schedule',
        aliases: ['production schedule', 'planner', 'press queue'],
      },
      {
        id: 'work-orders',
        hubId: 'hub-production-printing',
        group: 'Press & Counter',
        label: 'Work Orders',
        description: 'Track jobs, proofs, and finishing.',
        icon: Wrench,
        routeViewId: 'work-orders',
        aliases: ['jobs', 'production jobs', 'WO'],
      },
      {
        id: 'examinations',
        hubId: 'hub-production-printing',
        group: 'Schools & Dispatch',
        label: 'Examinations',
        description: 'Batch and invoice exam printing.',
        icon: Printer,
        routeViewId: 'examinations',
        aliases: ['exams', 'exam papers', 'assessments'],
        badgeKey: 'readyExams',
        badgeTone: 'success',
        badgeSuffix: 'ready',
        badgeAriaSuffix: 'exam papers ready',
      },
      {
        id: 'contracts',
        hubId: 'hub-production-printing',
        group: 'Schools & Dispatch',
        label: 'Print Contracts',
        description: 'Track prepaid school retainers.',
        icon: FileSpreadsheet,
        routeViewId: 'contracts',
        aliases: ['contracts', 'retainers'],
        badgeKey: 'activeContracts',
        badgeTone: 'neutral',
        badgeSuffix: 'active',
        badgeAriaSuffix: 'active contracts',
      },
      {
        id: 'delivery-fleet',
        hubId: 'hub-production-printing',
        group: 'Schools & Dispatch',
        label: 'Delivery & Fleet',
        description: 'Schedule drivers and vehicles.',
        icon: Route,
        routeViewId: 'delivery-fleet',
        aliases: ['vehicles', 'drivers', 'fleet', 'dispatch'],
      },
    ],
  },
  {
    id: 'hub-finance-accounting',
    slug: 'finance',
    title: 'Finance',
    description: 'Manage banking, accounts, assets, approvals, and reserves.',
    accentColor: '#0f766e',
    icon: Landmark,
    aliases: ['finance', 'accounting', 'banking', 'ledger', 'GL', 'reconciliation'],
    modules: [
      {
        id: 'banking',
        hubId: 'hub-finance-accounting',
        group: 'Cash & Banking',
        label: 'Banking',
        description: 'Post deposits, transfers, and cheques.',
        icon: Landmark,
        routeViewId: 'banking',
        aliases: ['check register', 'bank account', 'cheques', 'register'],
      },
      {
        id: 'reconciliation',
        hubId: 'hub-finance-accounting',
        group: 'Cash & Banking',
        label: 'Reconciliation',
        description: 'Match and clear bank statements.',
        icon: Scale,
        routeViewId: 'reconciliation',
        aliases: ['bank reconciliation', 'rec', 'bank rec'],
      },
      {
        id: 'accounts',
        hubId: 'hub-finance-accounting',
        group: 'Ledger & Controls',
        label: 'Accounts',
        description: 'Manage chart of accounts and journals.',
        icon: BookOpen,
        routeViewId: 'accounts',
        aliases: ['chart of accounts', 'GL', 'ledger', 'COA', 'journals'],
      },
      {
        id: 'fixed-assets',
        hubId: 'hub-finance-accounting',
        group: 'Ledger & Controls',
        label: 'Fixed Assets',
        description: 'Track presses and depreciation.',
        icon: Archive,
        routeViewId: 'fixed-assets',
        aliases: ['assets', 'equipment register', 'depreciation'],
      },
      {
        id: 'finance-controls',
        hubId: 'hub-finance-accounting',
        group: 'Ledger & Controls',
        label: 'Approvals & Close',
        description: 'Review approvals and close periods.',
        icon: ClipboardCheck,
        routeViewId: 'finance-controls',
        queryParams: { tab: 'approvals' },
        aliases: ['finance controls', 'controls', 'approvals', 'period close'],
        badgeKey: 'pendingApprovals',
        badgeTone: 'warning',
        badgeSuffix: 'pending',
        badgeAriaSuffix: 'pending approvals',
        badgeRouteQuery: { tab: 'approvals' },
      },
      {
        id: 'customer-advances',
        hubId: 'hub-finance-accounting',
        group: 'Reserves & Funds',
        label: 'Customer Advances',
        description: 'Manage pre-invoice deposits.',
        icon: Wallet,
        routeViewId: 'customer-advances',
        requiredPermission: 'customer_advances:view',
        aliases: ['advances', 'deposits', 'prepayments', 'retainers'],
      },
      {
        id: 'transport-reserve',
        hubId: 'hub-finance-accounting',
        group: 'Reserves & Funds',
        label: 'Transport Reserve',
        description: 'Allocate transport and fuel funds.',
        icon: Truck,
        routeViewId: 'transport-reserve',
        requiredPermission: 'transport_reserve:read',
        aliases: ['transport fund', 'delivery expenses', 'fuel reserve'],
      },
      {
        id: 'sig-recovery',
        hubId: 'hub-finance-accounting',
        group: 'Reserves & Funds',
        label: 'SIG & Recovery',
        description: 'Track school grants and recovery.',
        icon: Scale,
        routeViewId: 'sig-recovery',
        requiredPermission: 'contracts:read',
        aliases: ['sig', 'recovery', 'school improvement grant', 'late interest'],
      },
    ],
  },
  {
    id: 'hub-people-compliance',
    slug: 'workforce',
    title: 'Workforce',
    description: 'Manage payroll, leave, staff advances, and tax compliance.',
    accentColor: '#0369a1',
    icon: CircleDollarSign,
    aliases: ['workforce', 'staff', 'payroll', 'HR', 'leave', 'tax', 'compliance'],
    modules: [
      {
        id: 'payroll',
        hubId: 'hub-people-compliance',
        group: 'Payroll & Time',
        label: 'Payroll',
        description: 'Run payroll and issue pay stubs.',
        icon: CircleDollarSign,
        routeViewId: 'payroll',
        aliases: ['salaries', 'wages', 'payslips'],
      },
      {
        id: 'leave-management',
        hubId: 'hub-people-compliance',
        group: 'Payroll & Time',
        label: 'Leave',
        description: 'Track time-off requests and balances.',
        icon: Calendar,
        routeViewId: 'leave-management',
        aliases: ['leave', 'absence', 'holidays'],
      },
      {
        id: 'salary-advances',
        hubId: 'hub-people-compliance',
        group: 'Payroll & Time',
        label: 'Salary Advances',
        description: 'Track staff advances and recoveries.',
        icon: BadgeDollarSign,
        routeViewId: 'salary-advances',
        aliases: ['advances', 'staff loans'],
      },
      {
        id: 'deduction-rules',
        hubId: 'hub-people-compliance',
        group: 'Tax & Deductions',
        label: 'Deductions',
        description: 'Configure recurring deduction rules.',
        icon: SlidersHorizontal,
        routeViewId: 'deduction-rules',
        aliases: ['deduction rules', 'rules'],
      },
      {
        id: 'tax-forms',
        hubId: 'hub-people-compliance',
        group: 'Tax & Deductions',
        label: 'Tax Forms',
        description: 'Prepare PAYE returns and P45s.',
        icon: FileCheck2,
        routeViewId: 'tax-forms',
        aliases: ['PAYE', 'P45', 'tax forms'],
      },
      {
        id: 'tax-codes',
        hubId: 'hub-people-compliance',
        group: 'Tax & Deductions',
        label: 'Tax Codes',
        description: 'Set VAT and withholding rates.',
        icon: Percent,
        routeViewId: 'tax-codes',
        aliases: ['tax', 'VAT', 'rates'],
      },
    ],
  },
  {
    id: 'hub-communications',
    slug: 'communications',
    title: 'Communications',
    description: 'Customer message inbox, alerts, notifications, and messaging consent.',
    accentColor: '#0e7490',
    icon: Bell,
    aliases: ['communications', 'messages', 'inbox', 'notifications', 'alerts', 'consent'],
    modules: [
      {
        id: 'communications-inbox',
        hubId: 'hub-communications',
        label: 'Messages',
        description: 'SMS, WhatsApp, and email logs for customer follow-ups.',
        icon: Megaphone,
        routeViewId: 'communications-inbox',
        aliases: ['communications', 'whatsapp inbox', 'sms', 'email'],
        badgeKey: 'pendingCommunications',
        badgeTone: 'warning',
        badgeSuffix: 'pending',
        badgeAriaSuffix: 'pending or failed messages',
      },
      {
        id: 'notifications',
        hubId: 'hub-communications',
        label: 'Alerts',
        description: 'Due reminders, delivery alerts, and notification rules.',
        icon: Bell,
        routeViewId: 'notifications',
        queryParams: { tab: 'inbox' },
        aliases: ['alerts', 'notifications', 'reminders'],
        badgeKey: 'unreadNotifications',
        badgeTone: 'warning',
        badgeSuffix: 'unread',
        badgeAriaSuffix: 'unread notifications',
        badgeRouteQuery: { tab: 'inbox', filter: 'unread' },
      },
      {
        id: 'consent-management',
        hubId: 'hub-communications',
        label: 'Consent',
        description: 'Messaging opt-ins and privacy preferences.',
        icon: UserCheck,
        routeViewId: 'consent-management',
        aliases: ['consent', 'privacy', 'opt-in'],
      },
    ],
  },
  {
    id: 'hub-analytics-reports',
    slug: 'analytics',
    title: 'Analytics',
    description: 'Financial statements, cash-flow forecasts, sales trends, and KPI scorecards.',
    accentColor: '#4f46e5',
    icon: BarChart3,
    aliases: ['analytics', 'reports', 'BI', 'forecasting', 'trends', 'KPI'],
    modules: [
      {
        id: 'reports',
        hubId: 'hub-analytics-reports',
        label: 'Reports',
        description: 'Profit & loss, balance sheet, cash flow, and trial balance.',
        icon: BarChart3,
        routeViewId: 'reports',
        aliases: ['financial reports', 'financial statements', 'trial balance'],
      },
      {
        id: 'bi-dashboard',
        hubId: 'hub-analytics-reports',
        label: 'Forecasting & BI',
        description: 'Cash-flow forecasts, scoring, and pricing scenarios.',
        icon: Gauge,
        routeViewId: 'bi-dashboard',
        aliases: ['analytics', 'insights', 'business intelligence', 'forecasting'],
      },
      {
        id: 'sales-trends',
        hubId: 'hub-analytics-reports',
        label: 'Sales Trends',
        description: 'Revenue patterns, product mix, and period comparisons.',
        icon: TrendingUp,
        routeViewId: 'sales-trends',
        aliases: ['trends', 'sales analysis', 'analytics'],
      },
      {
        id: 'customer-intelligence',
        hubId: 'hub-analytics-reports',
        label: 'Customer Insights',
        description: 'Profitability, reorder predictions, and retention radar.',
        icon: Users,
        routeViewId: 'customer-intelligence',
        aliases: ['customer intelligence', 'customer 360', 'retention', 'churn risk'],
      },
      {
        id: 'kpi-scorecard',
        hubId: 'hub-analytics-reports',
        label: 'Scorecard',
        description: 'Operational and financial targets at a glance.',
        icon: Target,
        routeViewId: 'kpi-scorecard',
        aliases: ['kpi', 'scorecard', 'targets'],
      },
    ],
  },
  {
    id: 'hub-administration',
    slug: 'administration',
    title: 'Administration',
    description: 'Configure settings, access, billing, and system health.',
    accentColor: '#475569',
    icon: Settings,
    aliases: ['administration', 'admin', 'settings', 'users', 'roles', 'health', 'system'],
    modules: [
      {
        id: 'settings',
        hubId: 'hub-administration',
        group: 'Company & Access',
        label: 'Settings',
        description: 'Update company details and fiscal years.',
        icon: Settings,
        routeViewId: 'settings',
        aliases: ['settings', 'configuration', 'preferences'],
      },
      {
        id: 'access-control',
        hubId: 'hub-administration',
        group: 'Company & Access',
        label: 'Users & Access',
        description: 'Manage users, roles, and permissions.',
        icon: ShieldCheck,
        routeViewId: 'access-control',
        aliases: ['users', 'roles', 'companies', 'permissions', 'RBAC'],
      },
      {
        id: 'subscription-billing',
        hubId: 'hub-administration',
        group: 'Billing & Licensing',
        label: 'Subscription & Billing',
        description: 'View plan, usage, and renewals.',
        icon: CreditCard,
        routeViewId: 'subscription-billing',
        aliases: ['subscription', 'billing', 'plan', 'renewal'],
      },
      {
        id: 'system-admin',
        hubId: 'hub-administration',
        group: 'Billing & Licensing',
        label: 'System Admin',
        description: 'Manage tenant licensing and plans.',
        icon: Cog,
        routeViewId: 'system-admin',
        aliases: ['admin', 'system', 'subscription'],
      },
      {
        id: 'ai-agent',
        hubId: 'hub-administration',
        group: 'Tools & Diagnostics',
        label: 'Assistant',
        description: 'Scan documents and automate tasks.',
        icon: Sparkles,
        routeViewId: 'ai-agent',
        aliases: ['AI', 'assistant', 'OCR'],
      },
      {
        id: 'health',
        hubId: 'hub-administration',
        group: 'Tools & Diagnostics',
        label: 'System Health',
        description: 'Check service and database health.',
        icon: Activity,
        routeViewId: 'health',
        aliases: ['health', 'diagnostics'],
      },
    ],
  },
];

export const BUSINESS_HUB_BY_ID: Map<string, BusinessHubDefinition> = new Map(
  BUSINESS_HUBS.map(hub => [hub.id, hub] as const)
);

export const BUSINESS_HUB_BY_SLUG: Map<string, BusinessHubDefinition> = new Map(
  BUSINESS_HUBS.map(hub => [hub.slug, hub] as const)
);

export const ALL_HUB_MODULES: HubModuleDefinition[] = BUSINESS_HUBS.flatMap(hub => hub.modules);

export const GLOBAL_ITEM_BY_ID: Map<string, GlobalWorkspaceItem> = new Map(
  GLOBAL_WORKSPACE_ITEMS.map(item => [item.id, item] as const)
);

export function canAccessHubModule(module: HubModuleDefinition, permissions: string[]): boolean {
  if (permissions.length === 0) return true;
  if (module.requiredPermission !== undefined) {
    if (module.requiredPermission === null) return true;
    return permissions.includes(module.requiredPermission);
  }
  return canAccessView(module.routeViewId, permissions);
}

export function getAuthorizedGlobalItems(permissions: string[]): GlobalWorkspaceItem[] {
  return GLOBAL_WORKSPACE_ITEMS.filter(item => canAccessView(item.routeViewId, permissions));
}

export function getAuthorizedModulesForHub(
  hubId: string,
  permissions: string[]
): HubModuleDefinition[] {
  const hub = BUSINESS_HUB_BY_ID.get(hubId);
  if (!hub) return [];
  return hub.modules.filter(mod => canAccessHubModule(mod, permissions));
}

export function getAuthorizedHubs(permissions: string[]): BusinessHubDefinition[] {
  return BUSINESS_HUBS.map(hub => ({
    ...hub,
    modules: hub.modules.filter(mod => canAccessHubModule(mod, permissions)),
  })).filter(hub => hub.modules.length > 0);
}

export function isHubViewId(viewId: string): boolean {
  return BUSINESS_HUB_BY_ID.has(viewId);
}

/**
 * Resolve which Business Hub owns the currently active view (or hub ID).
 * Accounts for tab-scoped views (`finance-controls?tab=expenses`).
 */
export function resolveHubForView(
  viewId: string,
  query?: WorkspaceRouteQuery
): { hub: BusinessHubDefinition; module: HubModuleDefinition | null } | null {
  const directHub = BUSINESS_HUB_BY_ID.get(viewId);
  if (directHub) {
    return { hub: directHub, module: null };
  }

  // Exact route + tab match first
  if (query?.tab) {
    for (const hub of BUSINESS_HUBS) {
      const exact = hub.modules.find(
        m => m.routeViewId === viewId && m.queryParams?.tab === query.tab
      );
      if (exact) return { hub, module: exact };
    }
  }

  for (const hub of BUSINESS_HUBS) {
    const match = hub.modules.find(
      m => m.routeViewId === viewId || m.routeAliases?.includes(viewId)
    );
    if (match) return { hub, module: match };
  }

  return null;
}

export interface ResolvedModuleBadge {
  count: number;
  suffix?: string;
  tone: NavBadgeTone;
  ariaSuffix: string;
  isWarning: boolean;
  routeQuery?: WorkspaceRouteQuery;
}

export function resolveModuleBadge(
  module: HubModuleDefinition,
  counts: NavigationBadgeCounts
): ResolvedModuleBadge | null {
  if (module.badgeKey) {
    const primary = counts[module.badgeKey];
    if (typeof primary === 'number' && primary > 0) {
      const tone = module.badgeTone ?? 'neutral';
      return {
        count: primary,
        suffix: module.badgeSuffix,
        tone,
        ariaSuffix: module.badgeAriaSuffix ?? module.badgeSuffix ?? 'items',
        isWarning: tone === 'warning' || tone === 'danger',
        routeQuery: module.badgeRouteQuery,
      };
    }
  }

  if (module.fallbackBadgeKey) {
    const fallback = counts[module.fallbackBadgeKey];
    if (typeof fallback === 'number' && fallback > 0) {
      return {
        count: fallback,
        suffix: module.fallbackBadgeSuffix,
        tone: 'neutral',
        ariaSuffix: module.fallbackBadgeSuffix ? `${module.fallbackBadgeSuffix} items` : 'items',
        isWarning: false,
      };
    }
  }

  return null;
}

/**
 * Sum significant actionable alert counts for a hub (permission-aware).
 */
export function getHubActionableBadgeCount(
  hubId: string,
  permissions: string[],
  counts: NavigationBadgeCounts
): { count: number; tone: NavBadgeTone } {
  const modules = getAuthorizedModulesForHub(hubId, permissions);
  let total = 0;
  let hasDanger = false;
  let hasWarning = false;
  let hasSuccess = false;

  for (const mod of modules) {
    const resolved = resolveModuleBadge(mod, counts);
    if (!resolved) continue;
    total += resolved.count;
    if (resolved.tone === 'danger') hasDanger = true;
    else if (resolved.isWarning) hasWarning = true;
    else if (resolved.tone === 'success') hasSuccess = true;
  }

  return {
    count: total,
    tone: hasDanger ? 'danger' : hasWarning ? 'warning' : hasSuccess ? 'success' : 'neutral',
  };
}

export interface NavigationSearchResult {
  kind: 'global' | 'hub' | 'module';
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  routeViewId: string;
  queryParams?: WorkspaceRouteQuery;
  parentHubId?: string;
  parentHubTitle?: string;
}

export function searchNavigation(
  rawQuery: string,
  permissions: string[]
): NavigationSearchResult[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];

  const scored: Array<{ result: NavigationSearchResult; score: number; order: number }> = [];
  let order = 0;

  const scoreItem = (
    label: string,
    description: string,
    aliases: string[] | undefined,
    kind: NavigationSearchResult['kind']
  ): number | null => {
    const l = label.toLowerCase();
    const d = description.toLowerCase();
    const aliasExact = aliases?.some(a => a.toLowerCase() === q);
    const aliasStart = aliases?.some(a => a.toLowerCase().startsWith(q));
    const aliasIncludes = aliases?.some(a => a.toLowerCase().includes(q));

    let base = -1;
    if (l === q) base = 100;
    else if (l.startsWith(q)) base = 85;
    else if (aliasExact) base = 80;
    else if (l.includes(q)) base = 70;
    else if (aliasStart) base = 65;
    else if (aliasIncludes) base = 55;
    else if (d.includes(q)) base = 30;

    if (base < 0) return null;
    const kindBonus = kind === 'module' ? 4 : kind === 'global' ? 2 : 0;
    return base + kindBonus;
  };

  for (const item of getAuthorizedGlobalItems(permissions)) {
    const score = scoreItem(item.label, item.description, item.aliases, 'global');
    if (score !== null) {
      scored.push({
        score,
        order: order++,
        result: {
          kind: 'global',
          id: item.id,
          label: item.label,
          description: item.description,
          icon: item.icon,
          routeViewId: item.routeViewId,
        },
      });
    }
  }

  for (const hub of getAuthorizedHubs(permissions)) {
    const hubScore = scoreItem(hub.title, hub.description, hub.aliases, 'hub');
    if (hubScore !== null) {
      scored.push({
        score: hubScore,
        order: order++,
        result: {
          kind: 'hub',
          id: hub.id,
          label: hub.title,
          description: hub.description,
          icon: hub.icon,
          routeViewId: hub.id,
        },
      });
    }

    for (const mod of hub.modules) {
      const modScore = scoreItem(mod.label, mod.description, mod.aliases, 'module');
      if (modScore !== null) {
        scored.push({
          score: modScore,
          order: order++,
          result: {
            kind: 'module',
            id: mod.id,
            label: mod.label,
            description: mod.description,
            icon: mod.icon,
            routeViewId: mod.routeViewId,
            queryParams: mod.queryParams,
            parentHubId: hub.id,
            parentHubTitle: hub.title,
          },
        });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map(entry => entry.result);
}
