import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { commercialApi } from '../../services/commercialApi';
import { BomComponent, InventoryItem, ItemType, ItemVariant } from '../../types/accounting';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { Info, Layers, Loader2, Package, Plus, Save, Tags, Trash2 } from 'lucide-react';
import { ModalHeader, ModalShell } from '../common/ui';
import { ItemPictureField } from '../inventory/ItemPictureField';

export interface NewItemModalProps {
  /** When set, the modal edits this item instead of creating a new one. */
  editItem?: InventoryItem | null;
  onClose?: () => void;
  onSuccess?: (message: string) => void;
}

export const NewItemModal: React.FC<NewItemModalProps> = ({ editItem = null, onClose, onSuccess }) => {
  const {
    isNewItemOpen,
    setIsNewItemOpen,
    inventoryItems,
    accounts,
    companyProfile,
    masterSettings,
    getRawUsageUnitCost,
    computeBomUnitCost,
    triggerShortcutNotice,
  } = useAccounting();
  const { hasPermission } = useAuth();
  const canWriteInventory = hasPermission('inventory:write');
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const isEdit = !!editItem;
  const open = isNewItemOpen || isEdit;

  const rawMaterials = useMemo(
    () => inventoryItems.filter(i => i.type === 'raw_material'),
    [inventoryItems]
  );

  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [type, setType] = useState<ItemType>('printed_product');
  const [description, setDescription] = useState('');
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [cost, setCost] = useState<number>(45.0);
  const [salesPrice, setSalesPrice] = useState<string>('');
  const [onHand, setOnHand] = useState<number>(25);
  const [reorderPoint, setReorderPoint] = useState<number>(10);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Stock-managed toggle (mandatory for raw_material & stationery, opt-in for manufactured printed_product)
  const [isStockManaged, setIsStockManaged] = useState(false);

  // Bulk purchase -> retail / usage unit conversion (raw_material & stationery)
  const [purchaseUnit, setPurchaseUnit] = useState('Ream');
  const [usageUnit, setUsageUnit] = useState('Sheet');
  const [conversionFactor, setConversionFactor] = useState<number>(500);
  const [costBasis, setCostBasis] = useState<'purchase' | 'usage'>('purchase');
  const [onHandUnit, setOnHandUnit] = useState<'purchase' | 'inventory'>('purchase');

  // BOM components (for printed_product AND printing_service)
  const [bomLines, setBomLines] = useState<BomComponent[]>(() =>
    rawMaterials[0] ? [{ rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 }] : []
  );

  // Variants (for stationery AND printed_product)
  const [variants, setVariants] = useState<ItemVariant[]>([]);
  const [expandedVariantIdx, setExpandedVariantIdx] = useState<number | null>(null);

  // Live preview of the next auto-generated SKU. Always re-fetched on open
  // and whenever the item category changes; SKU is never entered manually.
  const lastSkuPreview = useRef('');
  useEffect(() => {
    if (!open || isEdit) return;
    let cancelled = false;
    setSku('');
    setImageUrl(null);
    Promise.resolve(commercialApi.getNextNumber?.('sku', { itemType: type }))
      .then(n => {
        if (cancelled) return;
        const nextSku = n || '';
        lastSkuPreview.current = nextSku;
        setSku(nextSku);
      })
      .catch(() => {
        if (!cancelled) setSku('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, type, isEdit]);

  const assetAccounts = accounts.filter(a => a.type === 'Inventory' || a.type === 'OtherCurrentAsset');
  const cogsAccounts = accounts.filter(a => a.type === 'CostOfGoodsSold');
  const incomeAccounts = accounts.filter(a => a.type === 'Income');

  const [assetAccountId] = useState(assetAccounts[0]?.id || 'acc-1300');
  const [cogsAccountId, setCogsAccountId] = useState(cogsAccounts[0]?.id || 'acc-5010');
  const [incomeAccountId, setIncomeAccountId] = useState(incomeAccounts[0]?.id || 'acc-4010');

  // Edit mode: prefill every field from the item being edited.
  useEffect(() => {
    if (!editItem) return;
    setType(editItem.type as ItemType);
    setIsStockManaged(
      Boolean(
        editItem.isStockManaged ??
          (editItem.type === 'raw_material' || editItem.type === 'stationery')
      )
    );
    setSku(editItem.sku);
    setName(editItem.name);
    setDescription(editItem.description || '');
    setImageUrl(editItem.imageUrl ?? null);
    const conv = Number(editItem.conversionFactor ?? 1) || 1;
    const isRawEdit = editItem.type === 'raw_material';
    const isStationeryEdit = editItem.type === 'stationery';
    const hasPurchaseConversion =
      isStationeryEdit &&
      (conv > 1 ||
        (Boolean(editItem.purchaseUnit) &&
          Boolean(editItem.usageUnit) &&
          editItem.purchaseUnit !== editItem.usageUnit));
    const initialCost = isRawEdit
      ? editItem.purchaseUnitCost ??
        (editItem.usageUnitCost != null ? editItem.usageUnitCost * conv : Number(editItem.cost ?? 0))
      : hasPurchaseConversion && editItem.purchaseUnitCost != null && editItem.purchaseUnitCost > 0
      ? Number(editItem.purchaseUnitCost)
      : Number(editItem.usageUnitCost ?? editItem.cost ?? 0);
    setCost(initialCost);
    setCostBasis(
      isRawEdit || (hasPurchaseConversion && (editItem.purchaseUnitCost ?? 0) > 0)
        ? 'purchase'
        : 'usage'
    );
    setOnHandUnit(isRawEdit ? 'purchase' : 'inventory');
    setSalesPrice(editItem.salesPrice != null && editItem.salesPrice !== 0 ? String(editItem.salesPrice) : '');
    setOnHand(
      isRawEdit
        ? Number(editItem.onHandPurchaseEquivalent ?? (Number(editItem.onHand ?? 0) / conv))
        : Number(editItem.onHand ?? 0)
    );
    setReorderPoint(Number(editItem.reorderPoint ?? 0));
    setPurchaseUnit(editItem.purchaseUnit || (isRawEdit ? 'Ream' : isStationeryEdit ? 'Box' : 'Unit'));
    setUsageUnit(editItem.usageUnit || (isRawEdit ? 'Sheet' : isStationeryEdit ? 'Piece' : 'Unit'));
    setConversionFactor(conv);
    setBomLines(editItem.bomLines ? [...editItem.bomLines] : []);
    setVariants(editItem.variants ? editItem.variants.map(v => ({ ...v, bomLines: v.bomLines ? [...v.bomLines] : undefined })) : []);
    setExpandedVariantIdx(null);
    if (editItem.cogsAccountId) setCogsAccountId(String(editItem.cogsAccountId));
    if (editItem.incomeAccountId) setIncomeAccountId(String(editItem.incomeAccountId));
    setErrorMsg(null);
  }, [editItem]);

  if (!open) return null;

  const isStocked =
    type === 'raw_material' ||
    type === 'stationery' ||
    (type === 'printed_product' && isStockManaged);
  const supportsUnitConversion = type === 'raw_material' || type === 'stationery';
  const isInvoiceable = type !== 'raw_material';
  const supportsBom = type === 'printed_product' || type === 'printing_service';
  const supportsVariants = type === 'stationery' || type === 'printed_product';

  const safeConv = conversionFactor > 0 ? conversionFactor : 1;
  const bomUnitCost = supportsBom ? computeBomUnitCost(bomLines) : cost;
  const effectiveRetailOrUsageCost =
    type === 'raw_material'
      ? cost / safeConv
      : type === 'stationery'
      ? costBasis === 'purchase'
        ? cost / safeConv
        : cost
      : supportsBom && bomLines.length > 0
      ? bomUnitCost
      : cost;
  const effectivePurchaseCost =
    type === 'raw_material'
      ? cost
      : type === 'stationery'
      ? costBasis === 'purchase'
        ? cost
        : cost * safeConv
      : cost;
  const effectiveUnitCost =
    supportsBom && bomLines.length > 0 ? bomUnitCost : effectiveRetailOrUsageCost;
  const parsedSalesPrice = salesPrice.trim() === '' ? 0 : parseFloat(salesPrice) || 0;
  const hasSalesPrice = salesPrice.trim() !== '' && Number.isFinite(parseFloat(salesPrice));
  const unitProfit = hasSalesPrice ? parsedSalesPrice - effectiveUnitCost : 0;
  const unitMarginPct = hasSalesPrice && parsedSalesPrice > 0 ? (unitProfit / parsedSalesPrice) * 100 : 0;

  const handleCategoryChange = (nextType: ItemType) => {
    setType(nextType);
    setExpandedVariantIdx(null);
    if (!isEdit) {
      if (nextType === 'raw_material') {
        setPurchaseUnit('Ream');
        setUsageUnit('Sheet');
        setConversionFactor(500);
        setCostBasis('purchase');
        setOnHandUnit('purchase');
      } else if (nextType === 'stationery') {
        setPurchaseUnit('Box');
        setUsageUnit('Piece');
        setConversionFactor(1);
        setCostBasis('usage');
        setOnHandUnit('inventory');
      } else {
        setPurchaseUnit('Unit');
        setUsageUnit('Unit');
        setConversionFactor(1);
        setCostBasis('usage');
        setOnHandUnit('inventory');
      }
    }
  };

  const handleAddBomRow = () => {
    if (rawMaterials.length === 0) return;
    setBomLines(prev => [
      ...prev,
      { rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 },
    ]);
  };

  const handleUpdateBomRow = (index: number, field: keyof BomComponent, value: string | number) => {
    setBomLines(prev =>
      prev.map((row, idx) => (idx === index ? { ...row, [field]: value } : row))
    );
  };

  const handleRemoveBomRow = (index: number) => {
    setBomLines(prev => prev.filter((_, idx) => idx !== index));
  };

  const getVariantUnitCost = (v: ItemVariant) => {
    if (type === 'printed_product') {
      if (v.bomLines && v.bomLines.length > 0) return computeBomUnitCost(v.bomLines);
      if (bomLines.length > 0) return bomUnitCost;
      return Number(v.cost ?? 0);
    }
    return Number(v.cost ?? 0);
  };

  const handleAddVariant = () => {
    const idx = variants.length + 1;
    const starterBom =
      type === 'printed_product'
        ? bomLines.length > 0
          ? bomLines.map(b => ({ ...b }))
          : rawMaterials[0]
          ? [{ rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 }]
          : []
        : undefined;
    setVariants(prev => [
      ...prev,
      {
        id: `var-${Date.now()}-${idx}`,
        name: type === 'printed_product' ? `Edition ${idx}` : `Variant ${idx}`,
        sku: `${sku || 'SKU'}-V${idx}`,
        cost:
          type === 'printed_product'
            ? starterBom && starterBom.length > 0
              ? computeBomUnitCost(starterBom)
              : bomUnitCost
            : effectiveRetailOrUsageCost,
        salesPrice: parsedSalesPrice,
        onHand: type === 'stationery' ? 20 : 0,
        reorderPoint: type === 'stationery' ? 5 : 0,
        bomLines: starterBom,
      },
    ]);
    if (type === 'printed_product') {
      setExpandedVariantIdx(variants.length);
    }
  };

  const handleUpdateVariant = (index: number, updates: Partial<ItemVariant>) => {
    setVariants(prev =>
      prev.map((v, i) => (i === index ? { ...v, ...updates } : v))
    );
  };

  const handleAddVariantBomRow = (variantIdx: number) => {
    if (rawMaterials.length === 0) return;
    setVariants(prev =>
      prev.map((v, i) =>
        i === variantIdx
          ? {
              ...v,
              bomLines: [
                ...(v.bomLines || []),
                { rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 },
              ],
            }
          : v
      )
    );
  };

  const handleUpdateVariantBomRow = (
    variantIdx: number,
    bomIdx: number,
    field: keyof BomComponent,
    value: string | number
  ) => {
    setVariants(prev =>
      prev.map((v, i) => {
        if (i !== variantIdx) return v;
        const nextLines = (v.bomLines || []).map((row, j) =>
          j === bomIdx ? { ...row, [field]: value } : row
        );
        return {
          ...v,
          bomLines: nextLines,
          cost: computeBomUnitCost(nextLines),
        };
      })
    );
  };

  const handleRemoveVariantBomRow = (variantIdx: number, bomIdx: number) => {
    setVariants(prev =>
      prev.map((v, i) => {
        if (i !== variantIdx) return v;
        const nextLines = (v.bomLines || []).filter((_, j) => j !== bomIdx);
        return {
          ...v,
          bomLines: nextLines,
          cost: nextLines.length > 0 ? computeBomUnitCost(nextLines) : bomUnitCost,
        };
      })
    );
  };

  const handleCopyBaseBomToVariant = (variantIdx: number) => {
    const copied = bomLines.map(b => ({ ...b }));
    setVariants(prev =>
      prev.map((v, i) =>
        i === variantIdx
          ? {
              ...v,
              bomLines: copied,
              cost: copied.length > 0 ? computeBomUnitCost(copied) : 0,
            }
          : v
      )
    );
  };

  const handleRemoveVariant = (index: number) => {
    setVariants(prev => prev.filter((_, i) => i !== index));
    setExpandedVariantIdx(prev => (prev === index ? null : prev != null && prev > index ? prev - 1 : prev));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const missing: string[] = [];
    if (!name.trim()) missing.push('Item name');
    const hasAnyVariantBom = variants.some(v => (v.bomLines?.length ?? 0) > 0);
    if (type === 'printed_product' && bomLines.length === 0 && variants.length === 0) {
      missing.push('At least one raw material (BOM) line');
    }
    if (missing.length > 0) {
      setErrorMsg(`Please complete: ${missing.join(', ')}.`);
      return;
    }
    if (type === 'printed_product' && variants.length > 0 && bomLines.length === 0 && !hasAnyVariantBom) {
      setErrorMsg('Configure raw material BOM inputs on the base product or on at least one variant.');
      return;
    }
    if (!canWriteInventory) {
      setErrorMsg('Your role cannot create catalog items (inventory:write).');
      return;
    }

    if (supportsUnitConversion && !(conversionFactor > 0)) {
      setErrorMsg('Conversion factor must be greater than zero.');
      return;
    }

    const mappedVariantsPayload = (type === 'stationery' || type === 'printed_product')
      ? variants.map(v => {
          const parsedId = Number(v.id);
          return {
            ...(Number.isInteger(parsedId) && parsedId > 0 ? { id: parsedId } : {}),
            sku: v.sku,
            name: v.name,
            unitCost: type === 'printed_product' ? getVariantUnitCost(v) : (Number(v.cost) || 0),
            salesPrice: Number(v.salesPrice) || 0,
            onHand: type === 'stationery' ? (Number(v.onHand) || 0) : 0,
            reorderPoint: type === 'stationery' ? (Number(v.reorderPoint) || 0) : 0,
            bomLines:
              type === 'printed_product' && v.bomLines && v.bomLines.length > 0
                ? v.bomLines.map(l => ({
                    rawMaterialItemId: Number(l.rawMaterialId),
                    quantityPerUnit: l.quantityPerUnit,
                  }))
                : undefined,
          };
        })
      : undefined;

    if (isEdit && editItem) {
      setSubmitting(true);
      setErrorMsg(null);
      try {
        const backendId = Number(editItem.id);
        if (!Number.isInteger(backendId) || backendId <= 0) {
          throw new Error('This item is not linked to a server record yet, so it cannot be updated.');
        }
        const cid = Number(cogsAccountId);
        const iid = Number(incomeAccountId);
        await commercialApi.updateInventoryItem(backendId, {
          sku: sku.trim(),
          name: name.trim(),
          description: description.trim() || null,
          imageUrl,
          isStockManaged: isStocked,
          reorderPoint: isStocked ? reorderPoint : 0,
          unitCost: type === 'stationery' && costBasis === 'usage' ? effectiveRetailOrUsageCost : undefined,
          purchaseUnitCost:
            supportsUnitConversion && costBasis === 'purchase'
              ? effectivePurchaseCost
              : undefined,
          costBasis: supportsUnitConversion ? costBasis : undefined,
          salesPrice: isInvoiceable ? parsedSalesPrice : 0,
          purchaseUnit: supportsUnitConversion ? purchaseUnit : undefined,
          usageUnit: supportsUnitConversion ? usageUnit : undefined,
          conversionFactor: supportsUnitConversion ? conversionFactor : undefined,
          cogsAccountId: Number.isFinite(cid) && cid > 0 ? cid : undefined,
          incomeAccountId: Number.isFinite(iid) && iid > 0 ? iid : undefined,
        });
        if (supportsBom) {
          await commercialApi.setInventoryItemBom(
            backendId,
            bomLines.map(l => ({ rawMaterialItemId: Number(l.rawMaterialId), quantityPerUnit: l.quantityPerUnit }))
          );
        }
        if ((type === 'stationery' || type === 'printed_product') && mappedVariantsPayload) {
          await commercialApi.setInventoryItemVariants(backendId, mappedVariantsPayload);
        }
        const msg = `Updated ${sku.trim()} — ${name.trim()}`;
        triggerShortcutNotice(msg);
        onSuccess?.(msg);
        onClose?.();
        setIsNewItemOpen(false);
      } catch (err: any) {
        const message = err?.message || 'Failed to update the catalog item';
        setErrorMsg(message);
        triggerShortcutNotice(message, 'error');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const assetId = assetAccountId ? Number(assetAccountId) : null;
      const cogsId = cogsAccountId ? Number(cogsAccountId) : null;
      const incomeId = incomeAccountId ? Number(incomeAccountId) : null;

      const created = await commercialApi.createInventoryItem({
        name: name.trim(),
        sku: sku.trim(),
        autoGenerateSku: true,
        itemType: type,
        isStockManaged: isStocked,
        description,
        imageUrl,
        unitCost:
          type === 'raw_material'
            ? undefined
            : type === 'stationery' && costBasis === 'purchase'
            ? undefined
            : effectiveUnitCost,
        purchaseUnitCost:
          supportsUnitConversion && costBasis === 'purchase'
            ? effectivePurchaseCost
            : undefined,
        costBasis: supportsUnitConversion ? costBasis : undefined,
        salesPrice: isInvoiceable ? parsedSalesPrice : 0,
        onHand: isStocked ? onHand : 0,
        quantityUnit: type === 'raw_material' ? 'purchase' : type === 'stationery' ? onHandUnit : 'inventory',
        reorderPoint: isStocked ? reorderPoint : 0,
        reorderPointUnit: 'inventory',
        purchaseUnit: supportsUnitConversion ? purchaseUnit : 'Unit',
        usageUnit: supportsUnitConversion ? usageUnit : 'Unit',
        conversionFactor: supportsUnitConversion ? conversionFactor : 1,
        assetAccountId: assetId && assetId > 0 ? assetId : undefined,
        cogsAccountId: cogsId && cogsId > 0 ? cogsId : undefined,
        incomeAccountId: incomeId && incomeId > 0 ? incomeId : undefined,
        bomLines:
          (type === 'printed_product' || type === 'printing_service') && bomLines.length > 0
            ? bomLines.map(l => ({ rawMaterialItemId: Number(l.rawMaterialId), quantityPerUnit: l.quantityPerUnit }))
            : undefined,
        variants: mappedVariantsPayload && mappedVariantsPayload.length > 0 ? mappedVariantsPayload : undefined,
      });

      triggerShortcutNotice(`Created catalog item ${created.sku} (${created.name})`);
      setName('');
      setSku('');
      setDescription('');
      setImageUrl(null);
      setVariants([]);
      setExpandedVariantIdx(null);
      setIsNewItemOpen(false);
    } catch (err: any) {
      const message = err?.message || 'Failed to create the catalog item';
      setErrorMsg(message);
      triggerShortcutNotice(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = () => {
    setIsNewItemOpen(false);
    onClose?.();
  };

  const categoryLabel =
    type === 'raw_material'
      ? 'Raw Material'
      : type === 'stationery'
      ? 'Stationery'
      : type === 'printing_service'
      ? 'Printing Service'
      : 'Printed Product';

  const categorySummary =
    type === 'raw_material'
      ? 'Bought in bulk (reams/cartridges), converted to usage units, and tracked with FIFO lots. Internal use only.'
      : type === 'printed_product'
      ? isStockManaged
        ? 'Finished-goods FIFO lots created from production completions and issued at FIFO cost when sold.'
        : 'Made-to-order with zero stock. Advisory cost comes from the BOM; actual jobs use FIFO raw-material lots.'
      : type === 'stationery'
      ? 'Purchased in bulk (e.g. Box/Pack), stocked and sold individually in retail units with FIFO lot costing.'
      : 'Non-stock service with optional raw-material BOM estimate and a manually set selling price.';

  return (
    <ModalShell open={open} onClose={handleClose} titleId="new-item-title" size="4xl">
      <ModalHeader
        titleId="new-item-title"
        title={isEdit ? 'Edit Catalog Item' : 'New Catalog Item'}
        subtitle={
          isEdit
            ? `Update ${editItem?.sku || 'this item'} — all fields are editable except category`
            : 'Configure identity, pricing, stock rules, materials, and variants'
        }
        icon={<Package className="h-5 w-5" strokeWidth={1.8} />}
        tone="brand"
        onClose={handleClose}
      />

      <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--color-canvas)]/60 p-4 min-[600px]:p-5 text-body dark:bg-[var(--color-surface-subtle)]/60">
          <div className="grid grid-cols-1 gap-4 min-[920px]:grid-cols-[minmax(0,1fr)_272px] min-[920px]:items-start">
            {/* LEFT: Main structured configuration column */}
            <div className="min-w-0 space-y-4">
              {/* Section 1: Identity & Category */}
              <section className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)] pb-2.5">
                  <div className="flex items-center gap-2">
                    <Package className="h-4 w-4 text-brand-600 dark:text-brand-400" strokeWidth={1.8} />
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Identity &amp; category
                    </h3>
                  </div>
                  <span className="inline-flex items-center rounded-md border border-[var(--color-line)] bg-[var(--color-surface-subtle)] px-2 py-0.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                    {isStocked ? 'Stocked · FIFO' : 'Non-stock'}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3.5 min-[600px]:grid-cols-12">
                  <div className="space-y-1 min-[600px]:col-span-7">
                    <label className="app-label" htmlFor="item-category">Item category</label>
                    <select
                      id="item-category"
                      value={type}
                      onChange={e => handleCategoryChange(e.target.value as ItemType)}
                      className="app-input"
                      disabled={isEdit}
                    >
                      <option value="raw_material">Raw material (unit conversion · internal only)</option>
                      <option value="printed_product">Printed product (no stock · BOM and variants)</option>
                      <option value="stationery">Stationery item (stocked · bulk to retail units · variants)</option>
                      <option value="printing_service">Printing service (BOM costing · manual price)</option>
                    </select>
                  </div>

                  <div className="space-y-1 min-[600px]:col-span-5">
                    <label className="app-label" htmlFor="item-sku">SKU / item code</label>
                    <input
                      id="item-sku"
                      type="text"
                      value={sku}
                      readOnly
                      placeholder="Auto-generated"
                      className="app-input font-mono font-semibold text-brand-700 dark:text-brand-300 bg-slate-50 dark:bg-white/[0.04] cursor-default"
                    />
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {sku ? (
                        <>
                          Preview: <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{sku}</span>
                        </>
                      ) : (
                        'SKU is automatically generated by the numbering system.'
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-2 rounded-lg border border-brand-200/70 bg-brand-50/60 px-3 py-2 text-xs leading-relaxed text-slate-700 dark:border-brand-500/25 dark:bg-brand-500/10 dark:text-slate-300">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-600 dark:text-brand-300" />
                  <span>{categorySummary}</span>
                </div>

                <div className="grid grid-cols-1 gap-3.5 min-[600px]:grid-cols-2">
                  <div className="space-y-1">
                    <label className="app-label" htmlFor="item-name">
                      Item name <span className="text-rose-600 dark:text-rose-400">*</span>
                    </label>
                    <input
                      id="item-name"
                      type="text"
                      value={name}
                      onChange={e => setName(e.target.value)}
                      placeholder="e.g. A4 24-page booklet pack"
                      className="app-input"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="app-label" htmlFor="item-description">Description</label>
                    <input
                      id="item-description"
                      type="text"
                      value={description}
                      onChange={e => setDescription(e.target.value)}
                      placeholder="Specs or invoice line description"
                      className="app-input"
                    />
                  </div>
                </div>

                {type === 'printed_product' && (
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-subtle)] p-3 text-xs transition-colors hover:border-brand-500/40">
                    <input
                      type="checkbox"
                      checked={isStockManaged}
                      onChange={e => setIsStockManaged(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500/30"
                    />
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white">
                        Hold in stock as FIFO finished goods
                      </div>
                      <div className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                        Enable when produced into finished-goods lots before sale. Leave unchecked for made-to-order jobs.
                      </div>
                    </div>
                  </label>
                )}
              </section>

              {/* Section 2: Pricing & Cost */}
              <section className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)] pb-2.5">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Pricing &amp; cost
                  </h3>
                  {type === 'stationery' && (
                    <div className="inline-flex rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-subtle)] p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setCostBasis('usage')}
                        className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                          costBasis === 'usage'
                            ? 'bg-brand-600 text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                        }`}
                      >
                        Per {usageUnit || 'unit'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCostBasis('purchase')}
                        className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                          costBasis === 'purchase'
                            ? 'bg-brand-600 text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                        }`}
                      >
                        Per {purchaseUnit || 'box'}
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3.5 min-[600px]:grid-cols-3">
                  <div className="space-y-1">
                    <label className="app-label" htmlFor="item-unit-cost">
                      {supportsBom && bomLines.length > 0
                        ? `Driven BOM cost (${currencySymbol})`
                        : type === 'raw_material'
                        ? `Cost per ${purchaseUnit || 'unit'} (${currencySymbol})`
                        : type === 'stationery' && costBasis === 'purchase'
                        ? `Bulk cost per ${purchaseUnit || 'unit'} (${currencySymbol})`
                        : type === 'stationery'
                        ? `Retail cost per ${usageUnit || 'unit'} (${currencySymbol})`
                        : `Unit cost (${currencySymbol})`}
                    </label>
                    <input
                      id="item-unit-cost"
                      type="number"
                      step="0.01"
                      min="0"
                      value={supportsBom && bomLines.length > 0 ? bomUnitCost : cost}
                      onChange={e => setCost(parseFloat(e.target.value) || 0)}
                      readOnly={supportsBom && bomLines.length > 0}
                      className={`app-input text-right font-mono tabular-nums ${
                        supportsBom && bomLines.length > 0 ? 'cursor-not-allowed bg-slate-50 opacity-75 dark:bg-white/[0.04]' : ''
                      }`}
                      required
                    />
                  </div>

                  {isInvoiceable ? (
                    <>
                      <div className="space-y-1">
                        <label className="app-label" htmlFor="item-selling-price">
                          {type === 'stationery'
                            ? `Retail price / ${usageUnit || 'unit'} (${currencySymbol})`
                            : `Selling price (${currencySymbol})`}
                        </label>
                        <input
                          id="item-selling-price"
                          type="number"
                          step="0.01"
                          min="0"
                          value={salesPrice}
                          onChange={e => setSalesPrice(e.target.value)}
                          placeholder="0.00"
                          className="app-input text-right font-mono font-semibold tabular-nums"
                          required
                        />
                      </div>

                      <div className="space-y-1">
                        <span className="app-label">Unit profit &amp; margin</span>
                        <div
                          className={`flex h-8 items-center justify-between rounded-[9px] border px-2.5 font-mono text-caption font-semibold tabular-nums ${
                            !hasSalesPrice
                              ? 'border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-slate-500 dark:text-slate-400'
                              : unitProfit >= 0
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/15 dark:text-emerald-300'
                              : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/15 dark:text-rose-300'
                          }`}
                        >
                          <span>{hasSalesPrice ? formatCurrency(unitProfit, currency) : '—'}</span>
                          <span className="text-xs">{hasSalesPrice ? `${Math.round(unitMarginPct) || 0}%` : '—'}</span>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="space-y-1 min-[600px]:col-span-2">
                      <span className="app-label">Customer invoicing</span>
                      <div className="flex h-8 items-center rounded-[9px] border border-[var(--color-line)] bg-[var(--color-surface-subtle)] px-3 text-xs text-slate-600 dark:text-slate-400">
                        Disabled — internal raw material only
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* Section 3: Unit Conversion & Opening Stock */}
              {(supportsUnitConversion || isStocked) && (
                <section className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)] pb-2.5">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {supportsUnitConversion && isStocked
                        ? 'Units & stock tracking'
                        : supportsUnitConversion
                        ? type === 'stationery'
                          ? 'Bulk purchase → retail conversion'
                          : 'Unit conversion'
                        : 'Stock tracking'}
                    </h3>
                    {supportsUnitConversion && (
                      <span className="font-mono text-xs font-semibold text-brand-700 dark:text-brand-300">
                        1 {purchaseUnit || 'unit'} = {safeConv.toLocaleString()} {usageUnit || 'units'}
                      </span>
                    )}
                  </div>

                  {supportsUnitConversion && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                        <div className="space-y-1">
                          <label className="app-label" htmlFor="item-purchase-unit">
                            {type === 'stationery' ? 'Bulk purchase unit' : 'Purchase unit'}
                          </label>
                          <input
                            id="item-purchase-unit"
                            type="text"
                            value={purchaseUnit}
                            onChange={e => setPurchaseUnit(e.target.value)}
                            placeholder={type === 'stationery' ? 'e.g. Box, Pack' : 'e.g. Ream, Cartridge'}
                            className="app-input"
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="app-label" htmlFor="item-usage-unit">
                            {type === 'stationery' ? 'Retail selling unit' : 'Usage unit'}
                          </label>
                          <input
                            id="item-usage-unit"
                            type="text"
                            value={usageUnit}
                            onChange={e => setUsageUnit(e.target.value)}
                            placeholder={type === 'stationery' ? 'e.g. Piece, Pen' : 'e.g. Sheet, Impression'}
                            className="app-input"
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="app-label" htmlFor="item-conversion-factor">
                            {usageUnit || 'Unit'}s per {purchaseUnit || 'purchase unit'}
                          </label>
                          <input
                            id="item-conversion-factor"
                            type="number"
                            min="0.0001"
                            step="0.0001"
                            value={conversionFactor}
                            onChange={e => setConversionFactor(parseFloat(e.target.value) || 0)}
                            className="app-input text-right font-mono tabular-nums"
                            required
                          />
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--color-surface-subtle)] px-3 py-1.5 font-mono text-xs text-slate-700 dark:text-slate-300">
                        {type === 'stationery' ? 'Retail unit cost' : `Cost per ${usageUnit || 'unit'}`} ={' '}
                        <span className="font-semibold text-brand-700 dark:text-brand-300">
                          {currencySymbol}
                          {effectiveRetailOrUsageCost.toFixed(4)} / {usageUnit || 'unit'}
                        </span>
                        {type === 'stationery' && safeConv > 1
                          ? ` · Bulk = ${currencySymbol}${effectivePurchaseCost.toFixed(2)} / ${purchaseUnit || 'unit'}`
                          : ''}
                      </div>
                    </div>
                  )}

                  {isStocked && (
                    <div className="grid grid-cols-1 gap-3.5 min-[600px]:grid-cols-2">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <label className="app-label" htmlFor="item-initial-on-hand">
                            {isEdit ? 'Stock on hand' : 'Initial on hand'} (
                            {type === 'raw_material' || (type === 'stationery' && onHandUnit === 'purchase')
                              ? `${purchaseUnit || 'unit'}s`
                              : `${usageUnit || 'unit'}s`}
                            )
                          </label>
                          {!isEdit && type === 'stationery' && (safeConv > 1 || purchaseUnit !== usageUnit) && (
                            <select
                              aria-label="Opening stock unit"
                              value={onHandUnit}
                              onChange={e => setOnHandUnit(e.target.value as 'purchase' | 'inventory')}
                              className="rounded border border-[var(--color-line)] bg-[var(--color-surface-subtle)] px-1.5 py-0.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
                            >
                              <option value="inventory">{usageUnit || 'Piece'}s (retail)</option>
                              <option value="purchase">{purchaseUnit || 'Box'}s (bulk)</option>
                            </select>
                          )}
                        </div>
                        <input
                          id="item-initial-on-hand"
                          type="number"
                          min="0"
                          step="0.01"
                          value={onHand}
                          readOnly={isEdit}
                          onChange={e => setOnHand(parseFloat(e.target.value) || 0)}
                          className={`app-input text-right font-mono tabular-nums ${
                            isEdit ? 'cursor-not-allowed bg-slate-50 opacity-75 dark:bg-white/[0.04]' : ''
                          }`}
                        />
                        {(type === 'raw_material' || (type === 'stationery' && safeConv > 1)) && (
                          <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                            {type === 'raw_material' || onHandUnit === 'purchase'
                              ? `= ${(onHand * safeConv).toLocaleString()} ${usageUnit || 'unit'}s in stock`
                              : `≈ ${(onHand / safeConv).toFixed(2)} ${purchaseUnit || 'unit'}s`}
                          </div>
                        )}
                      </div>

                      <div className="space-y-1">
                        <label className="app-label" htmlFor="item-reorder-point">
                          Reorder alert point ({usageUnit || 'unit'}s)
                        </label>
                        <input
                          id="item-reorder-point"
                          type="number"
                          min="0"
                          step="1"
                          value={reorderPoint}
                          onChange={e => setReorderPoint(parseInt(e.target.value) || 0)}
                          className="app-input text-right font-mono tabular-nums"
                        />
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* Section 4: Bill of Materials */}
              {supportsBom && (
                <section className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)] pb-2.5">
                    <div className="flex items-center gap-2">
                      <Layers className="h-4 w-4 text-brand-600 dark:text-brand-400" strokeWidth={1.8} />
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Bill of materials
                      </h3>
                      <span className="rounded bg-[var(--color-surface-subtle)] px-1.5 py-0.5 font-mono text-xs font-medium text-slate-600 dark:text-slate-300">
                        {bomLines.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddBomRow}
                      disabled={rawMaterials.length === 0}
                      className="btn btn-secondary !h-7 !px-2.5 !text-xs"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add material</span>
                    </button>
                  </div>

                  {rawMaterials.length === 0 ? (
                    <div className="rounded-lg border border-rose-200/80 bg-rose-50/70 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300">
                      Create at least one raw material item first to calculate BOM material cost.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="hidden min-[600px]:grid min-[600px]:grid-cols-12 min-[600px]:gap-2 px-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                        <span className="col-span-6">Raw material</span>
                        <span className="col-span-3">Qty per unit</span>
                        <span className="col-span-2 text-right">Line cost</span>
                        <span className="col-span-1" />
                      </div>
                      {bomLines.map((row, idx) => {
                        const rm = rawMaterials.find(r => r.id === row.rawMaterialId);
                        const usageUnitPrice = rm ? getRawUsageUnitCost(rm.id) : 0;
                        const lineCost = usageUnitPrice * row.quantityPerUnit;
                        return (
                          <div
                            key={idx}
                            className="grid grid-cols-1 gap-2 items-center rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-subtle)]/50 p-2 min-[600px]:grid-cols-12 min-[600px]:border-0 min-[600px]:bg-transparent min-[600px]:p-0"
                          >
                            <div className="min-[600px]:col-span-6">
                              <select
                                value={row.rawMaterialId}
                                onChange={e => handleUpdateBomRow(idx, 'rawMaterialId', e.target.value)}
                                className="app-input"
                                aria-label="Raw material"
                              >
                                {rawMaterials.map(mat => (
                                  <option key={mat.id} value={mat.id}>
                                    {mat.sku} · {mat.name} ({currencySymbol}{getRawUsageUnitCost(mat.id).toFixed(4)}/{mat.usageUnit || 'Unit'})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="flex items-center justify-between gap-2 min-[600px]:col-span-6 min-[600px]:grid min-[600px]:grid-cols-6 min-[600px]:gap-2">
                              <div className="min-[600px]:col-span-3 flex flex-1 min-w-0 items-center gap-1">
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0.01"
                                  value={row.quantityPerUnit}
                                  onChange={e =>
                                    handleUpdateBomRow(idx, 'quantityPerUnit', parseFloat(e.target.value) || 0)
                                  }
                                  placeholder="Qty"
                                  aria-label="Quantity per unit"
                                  className="app-input min-w-0 flex-1 text-right font-mono tabular-nums"
                                  required
                                />
                                <span className="shrink-0 whitespace-nowrap text-xs text-slate-600 dark:text-slate-400">
                                  {rm?.usageUnit || 'unit'}s
                                </span>
                              </div>
                              <div className="min-[600px]:col-span-2 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-white">
                                {formatCurrency(lineCost, currency)}
                              </div>
                              <div className="min-[600px]:col-span-1 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveBomRow(idx)}
                                  className="rounded-md p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                                  aria-label="Remove component"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}

                      <div className="flex items-center justify-between border-t border-dashed border-[var(--color-line-strong)] pt-2.5 text-xs font-semibold text-slate-900 dark:text-white">
                        <span>Total material cost per unit</span>
                        <span className="font-mono tabular-nums text-brand-700 dark:text-brand-300">
                          {formatCurrency(bomUnitCost, currency)}
                        </span>
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* Section 5: Variants */}
              {supportsVariants && (
                <section className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)] pb-2.5">
                    <div className="flex items-center gap-2">
                      <Tags className="h-4 w-4 text-brand-600 dark:text-brand-400" strokeWidth={1.8} />
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Item variants
                      </h3>
                      <span className="rounded bg-[var(--color-surface-subtle)] px-1.5 py-0.5 font-mono text-xs font-medium text-slate-600 dark:text-slate-300">
                        {variants.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddVariant}
                      className="btn btn-secondary !h-7 !px-2.5 !text-xs"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add variant</span>
                    </button>
                  </div>

                  {variants.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Optional — add variants for multiple{' '}
                      {type === 'stationery'
                        ? 'colors, sizes, or packs.'
                        : 'page counts or editions (e.g. 20p / 30p / 50p), each with its own BOM.'}
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {variants.map((v, idx) => {
                        const vCost = getVariantUnitCost(v);
                        const vBomCount = v.bomLines?.length ?? 0;
                        const isBomExpanded = type === 'printed_product' && expandedVariantIdx === idx;
                        return (
                          <div
                            key={v.id}
                            className="rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-subtle)]/50 p-3"
                          >
                            <div className="grid grid-cols-2 gap-2 items-center min-[600px]:grid-cols-12">
                              <div className="col-span-2 min-w-0 min-[600px]:col-span-3">
                                <input
                                  type="text"
                                  value={v.name}
                                  onChange={e => handleUpdateVariant(idx, { name: e.target.value })}
                                  placeholder={type === 'printed_product' ? 'e.g. 20 Pages' : 'Variant name'}
                                  aria-label="Variant name"
                                  className="app-input"
                                  required
                                />
                              </div>
                              <div className="col-span-1 min-w-0 min-[600px]:col-span-2">
                                <input
                                  type="text"
                                  value={v.sku}
                                  onChange={e => handleUpdateVariant(idx, { sku: e.target.value })}
                                  placeholder="Variant SKU"
                                  aria-label="Variant SKU"
                                  className="app-input font-mono"
                                  required
                                />
                              </div>
                              <div className="col-span-1 min-w-0 min-[600px]:col-span-2">
                                <input
                                  type="number"
                                  step="0.01"
                                  value={vCost}
                                  readOnly={type === 'printed_product'}
                                  onChange={e =>
                                    handleUpdateVariant(idx, { cost: parseFloat(e.target.value) || 0 })
                                  }
                                  title="Unit cost"
                                  placeholder="Cost"
                                  aria-label="Variant unit cost"
                                  className={`app-input text-right font-mono tabular-nums ${
                                    type === 'printed_product' ? 'cursor-not-allowed opacity-75' : ''
                                  }`}
                                />
                              </div>
                              <div className="col-span-1 min-w-0 min-[600px]:col-span-2">
                                <input
                                  type="number"
                                  step="0.01"
                                  value={v.salesPrice}
                                  onChange={e =>
                                    handleUpdateVariant(idx, {
                                      salesPrice: parseFloat(e.target.value) || 0,
                                    })
                                  }
                                  title="Manual selling price"
                                  placeholder="Price"
                                  aria-label="Variant selling price"
                                  className="app-input text-right font-mono font-semibold tabular-nums"
                                />
                              </div>
                              {type === 'stationery' ? (
                                <div className="col-span-1 min-w-0 min-[600px]:col-span-2">
                                  <input
                                    type="number"
                                    min="0"
                                    value={v.onHand}
                                    onChange={e =>
                                      handleUpdateVariant(idx, { onHand: parseFloat(e.target.value) || 0 })
                                    }
                                    title="Stock on hand"
                                    aria-label="Variant stock on hand"
                                    className="app-input px-1.5 text-right font-mono tabular-nums"
                                  />
                                </div>
                              ) : (
                                <div className="col-span-1 text-right min-[600px]:col-span-2">
                                  <button
                                    type="button"
                                    onClick={() => setExpandedVariantIdx(isBomExpanded ? null : idx)}
                                    className={`w-full rounded-md border px-2 py-1 text-xs font-semibold transition-colors min-[600px]:w-auto ${
                                      isBomExpanded
                                        ? 'border-brand-600 bg-brand-600 text-white'
                                        : 'border-[var(--color-line-strong)] bg-[var(--color-surface)] text-slate-700 hover:border-brand-500 dark:text-slate-200'
                                    }`}
                                    title="Configure material quantities for this variant"
                                  >
                                    BOM ({vBomCount})
                                  </button>
                                </div>
                              )}
                              <div className="col-span-2 text-right min-[600px]:col-span-1">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveVariant(idx)}
                                  className="rounded-md p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                                  aria-label="Remove variant"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>

                            {isBomExpanded && (
                              <div className="mt-2.5 space-y-2 border-t border-dashed border-[var(--color-line-strong)] pt-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                                    Variant BOM — {v.name || v.sku} (usage units)
                                  </span>
                                  <div className="flex items-center gap-2">
                                    {bomLines.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => handleCopyBaseBomToVariant(idx)}
                                        className="btn btn-secondary !h-6 !px-2 !text-xs"
                                      >
                                        Copy base BOM
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={rawMaterials.length === 0}
                                      onClick={() => handleAddVariantBomRow(idx)}
                                      className="btn btn-secondary !h-6 !px-2 !text-xs"
                                    >
                                      <Plus className="h-3 w-3" />
                                      <span>Add material</span>
                                    </button>
                                  </div>
                                </div>
                                {(v.bomLines || []).length === 0 ? (
                                  <div className="text-xs text-slate-500 dark:text-slate-400">
                                    No variant-specific materials set — falls back to base BOM unless materials are added above.
                                  </div>
                                ) : (
                                  <div className="space-y-1.5">
                                    {(v.bomLines || []).map((row, bIdx) => {
                                      const rm = rawMaterials.find(r => r.id === row.rawMaterialId);
                                      const usagePrice = rm ? getRawUsageUnitCost(rm.id) : 0;
                                      return (
                                        <div key={bIdx} className="grid grid-cols-1 items-center gap-2 min-[600px]:grid-cols-12">
                                          <div className="min-[600px]:col-span-6">
                                            <select
                                              value={row.rawMaterialId}
                                              onChange={e =>
                                                handleUpdateVariantBomRow(idx, bIdx, 'rawMaterialId', e.target.value)
                                              }
                                              className="app-input"
                                              aria-label="Variant raw material"
                                            >
                                              {rawMaterials.map(mat => (
                                                <option key={mat.id} value={mat.id}>
                                                  {mat.sku} · {mat.name} ({currencySymbol}{getRawUsageUnitCost(mat.id).toFixed(4)}/{mat.usageUnit || 'Unit'})
                                                </option>
                                              ))}
                                            </select>
                                          </div>
                                          <div className="flex items-center justify-between gap-2 min-[600px]:col-span-6 min-[600px]:grid min-[600px]:grid-cols-6 min-[600px]:gap-2">
                                            <div className="flex min-w-0 flex-1 items-center gap-1 min-[600px]:col-span-3">
                                              <input
                                                type="number"
                                                step="0.01"
                                                min="0.01"
                                                value={row.quantityPerUnit}
                                                onChange={e =>
                                                  handleUpdateVariantBomRow(
                                                    idx,
                                                    bIdx,
                                                    'quantityPerUnit',
                                                    parseFloat(e.target.value) || 0
                                                  )
                                                }
                                                className="app-input min-w-0 flex-1 text-right font-mono tabular-nums"
                                                aria-label="Variant material quantity per unit"
                                              />
                                              <span className="shrink-0 whitespace-nowrap text-xs text-slate-500 dark:text-slate-400">
                                                {rm?.usageUnit || 'unit'}s
                                              </span>
                                            </div>
                                            <div className="text-right font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-white min-[600px]:col-span-2">
                                              {formatCurrency(usagePrice * row.quantityPerUnit, currency)}
                                            </div>
                                            <div className="text-right min-[600px]:col-span-1">
                                              <button
                                                type="button"
                                                onClick={() => handleRemoveVariantBomRow(idx, bIdx)}
                                                className="rounded-md p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/10"
                                                aria-label="Remove variant material"
                                              >
                                                <Trash2 className="h-3 w-3" />
                                              </button>
                                            </div>
                                          </div>
                                        </div>
                                      );
                                    })}
                                    <div className="flex justify-between pt-1 text-xs font-semibold text-slate-700 dark:text-slate-200">
                                      <span>Variant BOM unit cost</span>
                                      <span className="font-mono tabular-nums text-brand-700 dark:text-brand-300">
                                        {formatCurrency(vCost, currency)}
                                      </span>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}
            </div>

            {/* RIGHT: Compact media & live summary rail */}
            <aside className="min-w-0 space-y-4 min-[920px]:sticky min-[920px]:top-0">
              <section className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4">
                <ItemPictureField
                  value={imageUrl}
                  onChange={setImageUrl}
                  autoOptimize={masterSettings?.salesPos?.autoOptimizeItemPictures ?? true}
                  disabled={submitting}
                />
              </section>

              <section className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--color-line)] pb-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white">
                    Live summary
                  </span>
                  <span className="font-mono text-xs font-semibold text-brand-700 dark:text-brand-300">
                    {sku || 'AUTO'}
                  </span>
                </div>

                <div className="space-y-1">
                  <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                    {name.trim() || 'Untitled item'}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {categoryLabel} · {isInvoiceable ? 'Invoiceable' : 'Internal only'}
                  </div>
                </div>

                <dl className="space-y-2 border-t border-[var(--color-line)] pt-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">Unit cost</dt>
                    <dd className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                      {formatCurrency(effectiveUnitCost, currency)}
                    </dd>
                  </div>
                  {isInvoiceable && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Selling price</dt>
                      <dd className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {hasSalesPrice ? formatCurrency(parsedSalesPrice, currency) : '—'}
                      </dd>
                    </div>
                  )}
                  {isInvoiceable && hasSalesPrice && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Margin</dt>
                      <dd
                        className={`font-mono font-semibold tabular-nums ${
                          unitProfit >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {formatCurrency(unitProfit, currency)} ({Math.round(unitMarginPct) || 0}%)
                      </dd>
                    </div>
                  )}
                  {isStocked && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">
                        {isEdit ? 'On hand' : 'Opening stock'}
                      </dt>
                      <dd className="font-mono font-medium tabular-nums text-slate-700 dark:text-slate-200">
                        {onHand.toLocaleString()}{' '}
                        {type === 'raw_material' || (type === 'stationery' && onHandUnit === 'purchase')
                          ? `${purchaseUnit || 'unit'}s`
                          : `${usageUnit || 'unit'}s`}
                      </dd>
                    </div>
                  )}
                  {supportsBom && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">BOM inputs</dt>
                      <dd className="font-mono font-medium tabular-nums text-slate-700 dark:text-slate-200">
                        {bomLines.length}
                      </dd>
                    </div>
                  )}
                  {supportsVariants && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Variants</dt>
                      <dd className="font-mono font-medium tabular-nums text-slate-700 dark:text-slate-200">
                        {variants.length}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>
            </aside>
          </div>
        </div>

        <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-line)] bg-[var(--color-surface)] px-5 py-3">
          <span
            className={`text-xs font-medium ${
              errorMsg ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400'
            }`}
            role={errorMsg ? 'alert' : undefined}
          >
            {errorMsg ? errorMsg : `${categoryLabel} · ${currency}`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              className="btn btn-secondary modal-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !canWriteInventory}
              className="btn modal-btn-primary"
              title={
                canWriteInventory
                  ? 'Create this item in the server catalog'
                  : 'Requires inventory:write permission'
              }
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              <span>{submitting ? 'Saving…' : isEdit ? 'Save changes' : 'Save item'}</span>
            </button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
};
