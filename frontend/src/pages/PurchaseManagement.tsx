import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, ChevronLeft, ChevronRight, Trash2, X, CheckCircle, Barcode, RotateCcw, FileText, Plus } from 'lucide-react';
import { useSettings } from '../context/SettingsContext';
import { useAuth } from '../context/AuthContext';
import { useInventory } from '../context/InventoryContext';
import ReceiptModal from '../components/ReceiptModal';
import AutoPrintToggle from '../components/AutoPrintToggle';
import type { ReceiptType, ReceiptData } from '../components/ReceiptDocument';
import { nameWithColour } from '../utils/colour';

/**
 * Purchase screen, laid out like the Sale screen:
 *   left   - product list (search, click to add)
 *   centre - bill header (vendor, vendor invoice no., PO lookup) + item grid
 *   right  - totals, payment to vendor and the action buttons
 * Every amount is recalculated by the server when the bill is saved; the
 * receipt prints the saved figures.
 */

type Product = {
  id: number;
  productName: string;
  displayName: string;
  productCode?: string | null;
  barCode?: string | null;
  costPrice?: number | null;
  cartonCostPrice?: number | null;
  pcsPerCarton?: number | null;
  currentStock?: number | null;
};

type Line = {
  key: string;
  productId: number;
  name: string;
  code: string;
  pcsPerCarton: number;
  stock: number;
  unitType: 'PIECE' | 'CARTON';
  qty: number | '';
  rate: number | '';
  discPercent: number | '';
  cashDiscount: number | '';
};

const n = (v: number | '' | undefined | null) => (v === '' || v === undefined || v === null || !isFinite(Number(v)) ? 0 : Number(v));
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const rs = (v: number) => `Rs. ${r2(v).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** Same rule as the server: % first, then the cash discount. */
function lineAmounts(l: Line) {
  const gross = r2(n(l.qty) * n(l.rate));
  const pct = Math.min(100, Math.max(0, n(l.discPercent)));
  const cash = Math.max(0, n(l.cashDiscount));
  const afterPct = gross - gross * (pct / 100);
  const net = r2(Math.max(0, afterPct - cash));
  return { gross, net, discount: r2(gross - net) };
}

const costFor = (p: Product, unit: 'PIECE' | 'CARTON') => {
  const pcs = Math.max(1, Number(p.pcsPerCarton || 1));
  return unit === 'CARTON' ? Number(p.cartonCostPrice || 0) || Number(p.costPrice || 0) * pcs : Number(p.costPrice || 0);
};

const today = () => new Date().toISOString().split('T')[0];

const label: React.CSSProperties = { fontSize: '10px', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '1px' };
const field: React.CSSProperties = { width: '100%', height: '26px', padding: '2px 6px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '3px', outline: 'none', background: '#fff' };
const cellInput: React.CSSProperties = { width: '100%', height: '24px', padding: '1px 4px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none', textAlign: 'right' };
const th: React.CSSProperties = { padding: '6px 5px', fontSize: '10px', fontWeight: 800, color: '#e2e8f0', textAlign: 'left', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: '#1e293b', zIndex: 1 };
const thR: React.CSSProperties = { ...th, textAlign: 'right' };
const td: React.CSSProperties = { padding: '3px 5px', fontSize: '11px', borderBottom: '1px solid #e2e8f0', verticalAlign: 'middle' };

const PurchaseManagement: React.FC = () => {
  const { user, hasPermission } = useAuth();
  const { settings } = useSettings();
  const { refreshInventory } = useInventory();
  const canEditBills = Boolean(user?.isAdmin || user?.role === 'ADMIN' || hasPermission('purchase:edit') || hasPermission('allow-bill-editing'));

  const [products, setProducts] = useState<Product[]>([]);
  const [vendors, setVendors] = useState<any[]>([]);
  const [vendorLocations, setVendorLocations] = useState<any[]>([]);
  const [cashAccounts, setCashAccounts] = useState<any[]>([]);
  const [recent, setRecent] = useState<any[]>([]);

  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [productSearch, setProductSearch] = useState('');
  const [scanText, setScanText] = useState('');

  // Bill header
  const [vendorId, setVendorId] = useState<number | ''>('');
  const [vendorBalance, setVendorBalance] = useState<number | null>(null);
  const [vendorLocationId, setVendorLocationId] = useState<number | ''>('');
  const [vendorInvoiceNo, setVendorInvoiceNo] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(today());
  const [remarks, setRemarks] = useState('');
  const [poSearch, setPoSearch] = useState('');
  const [editing, setEditing] = useState<{ id: number; label: string } | null>(null);

  // Lines and totals
  const [lines, setLines] = useState<Line[]>([]);
  const [billDiscount, setBillDiscount] = useState<number | ''>('');
  const [freight, setFreight] = useState<number | ''>('');
  const [cashPaid, setCashPaid] = useState<number | ''>('');
  const [finHeadId, setFinHeadId] = useState<number | ''>('');
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);

  const [showAddVendor, setShowAddVendor] = useState(false);
  const [newVendor, setNewVendor] = useState({ companyName: '', phone: '' });

  const [receipt, setReceipt] = useState<{ isOpen: boolean; type: ReceiptType; data: ReceiptData; autoPrint?: boolean }>({ isOpen: false, type: 'purchase', data: {} });
  const scanRef = useRef<HTMLInputElement>(null);

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  /* ---------------------------------------------------------------- loading */
  const fetchProducts = async () => {
    const res = await fetch('/api/products');
    if (res.ok) setProducts((await res.json()).map((p: any) => ({ ...p, displayName: nameWithColour(p) })));
  };
  const fetchVendors = async () => {
    const res = await fetch('/api/vendors');
    if (res.ok) setVendors(await res.json());
  };
  const fetchRecent = async () => {
    const res = await fetch('/api/purchases?limit=15');
    if (res.ok) setRecent(await res.json());
  };
  const fetchCashAccounts = async () => {
    const res = await fetch('/api/finance/cash-accounts');
    if (res.ok) {
      const list = await res.json();
      setCashAccounts(list);
      setFinHeadId(prev => prev || (list.find((h: any) => h.isDefault) || list[0])?.id || '');
    }
  };

  useEffect(() => {
    fetchProducts();
    fetchVendors();
    fetchRecent();
    fetchCashAccounts();
  }, []);

  useEffect(() => {
    if (!vendorId) {
      setVendorLocations([]);
      setVendorBalance(null);
      return;
    }
    fetch(`/api/vendors/${vendorId}/locations`).then(r => (r.ok ? r.json() : [])).then(setVendorLocations).catch(() => setVendorLocations([]));
    fetch(`/api/vendors/${vendorId}/balance`).then(r => (r.ok ? r.json() : null)).then(d => setVendorBalance(d ? Number(d.balance) : null)).catch(() => setVendorBalance(null));
  }, [vendorId]);

  /* ---------------------------------------------------------------- lines */
  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(p =>
      p.displayName.toLowerCase().includes(q) ||
      (p.productCode || '').toLowerCase().includes(q) ||
      (p.barCode || '').toLowerCase().includes(q));
  }, [products, productSearch]);

  const addProduct = (p: Product) => {
    setLines(prev => {
      const i = prev.findIndex(l => l.productId === p.id && l.unitType === 'PIECE');
      if (i > -1) {
        const copy = [...prev];
        copy[i] = { ...copy[i], qty: n(copy[i].qty) + 1 };
        return copy;
      }
      return [...prev, {
        key: `${p.id}-${Date.now()}-${Math.random()}`,
        productId: p.id,
        name: p.displayName,
        code: p.productCode || p.barCode || '',
        pcsPerCarton: Math.max(1, Number(p.pcsPerCarton || 1)),
        stock: Number(p.currentStock || 0),
        unitType: 'PIECE',
        qty: 1,
        rate: costFor(p, 'PIECE'),
        discPercent: '',
        cashDiscount: '',
      }];
    });
  };

  const handleScan = () => {
    const q = scanText.trim().toLowerCase();
    if (!q) return;
    const p = products.find(x => (x.barCode || '').toLowerCase() === q || (x.productCode || '').toLowerCase() === q)
      || (filteredProducts.length === 1 ? filteredProducts[0] : undefined)
      || products.find(x => x.displayName.toLowerCase().includes(q));
    if (!p) {
      showToast(`No product found for "${scanText}"`, 'error');
      return;
    }
    addProduct(p);
    setScanText('');
  };

  const updateLine = (key: string, patch: Partial<Line>) => {
    setLines(prev => prev.map(l => {
      if (l.key !== key) return l;
      const next = { ...l, ...patch };
      if (patch.unitType && patch.unitType !== l.unitType) {
        const p = products.find(x => x.id === l.productId);
        if (p) next.rate = costFor(p, patch.unitType);
      }
      return next;
    }));
  };
  const removeLine = (key: string) => setLines(prev => prev.filter(l => l.key !== key));

  /* ---------------------------------------------------------------- totals */
  const totals = useMemo(() => {
    const per = lines.map(lineAmounts);
    const gross = r2(per.reduce((s, x) => s + x.gross, 0));
    const itemDisc = r2(per.reduce((s, x) => s + x.discount, 0));
    const net = r2(gross - itemDisc);
    const bill = Math.min(net, Math.max(0, n(billDiscount)));
    const total = r2(net - bill + Math.max(0, n(freight)));
    const paid = Math.max(0, n(cashPaid));
    return { gross, itemDisc, net, bill, total, paid, toAccount: r2(total - paid) };
  }, [lines, billDiscount, freight, cashPaid]);

  /* ---------------------------------------------------------------- actions */
  const resetForm = () => {
    setLines([]);
    setVendorId('');
    setVendorLocationId('');
    setVendorInvoiceNo('');
    setPurchaseDate(today());
    setRemarks('');
    setBillDiscount('');
    setFreight('');
    setCashPaid('');
    setEditing(null);
    setPoSearch('');
  };

  const validate = (): string | null => {
    if (!vendorId) return 'Select the vendor.';
    if (lines.length === 0) return 'Add at least one item.';
    for (const l of lines) {
      if (n(l.qty) <= 0) return `Enter a quantity for "${l.name}".`;
      if (n(l.rate) < 0) return `Cost price of "${l.name}" cannot be negative.`;
      if (n(l.discPercent) > 100) return `Discount % of "${l.name}" cannot be more than 100.`;
    }
    if (editing && !canEditBills) return 'You do not have permission to edit saved bills.';
    return null;
  };

  const handleSave = async () => {
    const problem = validate();
    if (problem) {
      alert(problem);
      return;
    }
    setSaving(true);
    try {
      const payload = {
        vendorId,
        locationId: vendorLocationId || undefined,
        vendorInvoiceNo: vendorInvoiceNo.trim() || undefined,
        date: purchaseDate || undefined,
        remarks: remarks.trim() || undefined,
        items: lines.map(l => ({
          productId: l.productId,
          unitType: l.unitType,
          quantity: n(l.qty),
          costPrice: n(l.rate),
          discPercent: n(l.discPercent),
          cashDiscount: n(l.cashDiscount),
          discountOrder: n(l.discPercent) > 0 && n(l.cashDiscount) > 0 ? 'PERCENT_FIRST' : null,
        })),
        billDiscount: totals.bill,
        expenseAmount: Math.max(0, n(freight)),
        cashPaid: totals.paid,
        finHeadId: finHeadId || undefined,
        paymentMethod: totals.paid >= totals.total ? 'Cash' : totals.paid > 0 ? 'Partial' : 'Credit',
      };
      const res = await fetch(editing ? `/api/purchases/${editing.id}` : '/api/purchases', {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const saved = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert('Could not save the purchase: ' + (saved.error || `server error ${res.status}`));
        return;
      }

      const vendor = vendors.find(v => v.id === Number(vendorId));
      setReceipt({
        isOpen: true,
        autoPrint: Boolean(settings?.autoPrint),
        type: 'purchase',
        data: {
          purchaseInvoiceNumber: saved.invoiceNumber,
          invoiceNumber: saved.invoiceNumber,
          invoiceNo: saved.vendorInvoiceNo || undefined,
          date: saved.date || new Date().toISOString(),
          vendorName: vendor?.companyName || 'Vendor',
          vendorLocation: vendorLocations.find(l => l.id === Number(vendorLocationId))?.locationName,
          paymentMethod: payload.paymentMethod,
          items: (saved.details || []).map((d: any, i: number) => ({
            sr: i + 1,
            name: d.productRec ? nameWithColour(d.productRec) : (lines[i]?.name || 'Item'),
            qty: d.qty,
            unitType: d.unitType,
            rate: d.price,
            discPercent: d.discPercent,
            netAmount: d.netAmount,
          })),
          grossAmount: saved.grossAmount,
          totalDiscount: saved.discountAmount,
          freightCharges: saved.expenseAmount,
          netPayable: saved.totalAmount,
          amountPaid: saved.paidAmount,
          balanceDue: Math.max(0, (saved.totalAmount || 0) - (saved.paidAmount || 0)),
          remainingBalance: saved.vendorBalance,
          remarks: saved.remarks || undefined,
          historyLogs: saved.historyLogs,
        },
      });
      showToast(`${editing ? 'Updated' : 'Saved'} ${saved.invoiceNumber}. Stock and vendor balance updated.`);
      resetForm();
      fetchProducts();
      fetchVendors();
      fetchRecent();
      refreshInventory();
    } catch {
      alert('Could not save the purchase: the server could not be reached.');
    } finally {
      setSaving(false);
    }
  };

  const loadPurchase = async (ref: string) => {
    const q = ref.trim();
    if (!q) return;
    try {
      const res = await fetch(`/api/purchases/${encodeURIComponent(q)}`);
      const p = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(p.error || `Purchase "${q}" not found.`);
        return;
      }
      const loaded: Line[] = (p.details || []).map((d: any) => ({
        key: `${d.id}`,
        productId: d.productRecId,
        name: d.productRec ? nameWithColour(d.productRec) : `Product #${d.productRecId}`,
        code: d.productRec?.productCode || d.productRec?.barCode || '',
        pcsPerCarton: Math.max(1, Number(d.productRec?.pcsPerCarton || 1)),
        stock: Number(d.productRec?.currentStock || 0),
        unitType: d.unitType === 'CARTON' ? 'CARTON' : 'PIECE',
        qty: d.qty,
        rate: d.price,
        discPercent: d.discPercent || '',
        cashDiscount: d.cashDiscount || '',
      }));
      const lineDisc = (p.details || []).reduce((s: number, d: any) => s + Math.max(0, (d.grossAmount || d.qty * d.price) - (d.netAmount || d.qty * d.price)), 0);
      setLines(loaded);
      setVendorId(p.sellerRecId || '');
      setVendorLocationId(p.vendorLocationId || '');
      setVendorInvoiceNo(p.vendorInvoiceNo || '');
      setPurchaseDate(p.date ? new Date(p.date).toISOString().split('T')[0] : today());
      setRemarks(p.remarks || '');
      setBillDiscount(r2(Math.max(0, (p.discountAmount || 0) - lineDisc)) || '');
      setFreight(p.expenseAmount || '');
      setCashPaid(p.paidAmount || '');
      if (p.cashFinHeadId) setFinHeadId(p.cashFinHeadId);
      setEditing({ id: p.id, label: p.invoiceNumber });
      if ((p.returnAmount || 0) > 0) {
        showToast(`${p.invoiceNumber} has returns against it, so it can be viewed but not changed.`, 'error');
      } else {
        showToast(`Loaded ${p.invoiceNumber} for editing.`);
      }
    } catch {
      alert('Could not load the purchase: the server could not be reached.');
    }
  };

  const handleCancelBill = async () => {
    if (!editing) return;
    const reason = window.prompt(`Cancel ${editing.label} completely? The stock will be taken back out and the vendor's balance corrected. Reason (optional):`, '');
    if (reason === null) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/purchases/${editing.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert('Could not cancel the bill: ' + (body.error || `server error ${res.status}`));
        return;
      }
      showToast(`${body.cancelled || editing.label} cancelled. Stock and vendor balance corrected.`);
      resetForm();
      fetchProducts();
      fetchVendors();
      fetchRecent();
      refreshInventory();
    } finally {
      setSaving(false);
    }
  };

  const handleAddVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/vendors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyName: newVendor.companyName, phone: newVendor.phone }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert('Could not add vendor: ' + (body.error || `server error ${res.status}`));
      return;
    }
    await fetchVendors();
    setVendorId(body.id);
    setShowAddVendor(false);
    setNewVendor({ companyName: '', phone: '' });
  };

  /* ---------------------------------------------------------------- view */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 42px)', background: '#f1f5f9', fontFamily: 'Inter, system-ui, sans-serif', overflow: 'hidden', padding: '4px' }}>
      {toast && (
        <div style={{
          position: 'fixed', top: '60px', right: '20px', zIndex: 10000, padding: '10px 16px', borderRadius: '6px',
          background: toast.type === 'success' ? '#16a34a' : '#dc2626', color: '#fff', fontWeight: 700, fontSize: '12px',
          boxShadow: '0 4px 12px rgba(0,0,0,0.2)',
        }}>{toast.msg}</div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: isSidebarOpen ? '230px 1fr 290px' : '32px 1fr 290px', gap: '6px', height: '100%', minHeight: 0 }}>

        {/* LEFT: PRODUCT LIST */}
        <div style={{ display: 'flex', flexDirection: 'column', background: '#fff', border: '1px solid #cbd5e1', borderRadius: '4px', overflow: 'hidden' }}>
          {isSidebarOpen ? (
            <>
              <div style={{ padding: '6px 8px', background: '#0f172a', color: '#f8fafc', fontSize: '11px', fontWeight: 700, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Products ({filteredProducts.length})</span>
                <button onClick={() => setIsSidebarOpen(false)} title="Hide product list" style={{ background: 'none', border: 'none', color: '#cbd5e1', cursor: 'pointer', display: 'flex' }}>
                  <ChevronLeft size={16} />
                </button>
              </div>
              <div style={{ padding: '4px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
                <div style={{ position: 'relative' }}>
                  <Search size={12} style={{ position: 'absolute', left: '6px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                  <input
                    type="text"
                    placeholder="Search product / code / colour..."
                    value={productSearch}
                    onChange={e => setProductSearch(e.target.value)}
                    style={{ width: '100%', padding: '4px 6px 4px 22px', fontSize: '10px', border: '1px solid #cbd5e1', borderRadius: '3px', outline: 'none' }}
                  />
                </div>
              </div>
              <div style={{ flex: 1, overflowY: 'auto', padding: '4px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                {filteredProducts.map(p => (
                  <div
                    key={p.id}
                    onClick={() => addProduct(p)}
                    title="Click to add to the purchase"
                    style={{ padding: '5px 6px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '3px', cursor: 'pointer' }}
                    onMouseEnter={e => (e.currentTarget.style.background = '#e0f2fe')}
                    onMouseLeave={e => (e.currentTarget.style.background = '#f8fafc')}
                  >
                    <div style={{ fontWeight: 700, fontSize: '11px', color: '#0f172a', lineHeight: 1.2 }}>{p.displayName}</div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: '#64748b' }}>
                      <span>Cost {rs(Number(p.costPrice || 0))}</span>
                      <span style={{ fontWeight: 700, color: Number(p.currentStock || 0) > 0 ? '#16a34a' : '#dc2626' }}>Stk: {p.currentStock || 0}</span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div onClick={() => setIsSidebarOpen(true)} title="Show product list" style={{ height: '100%', background: '#0f172a', display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: '8px', cursor: 'pointer' }}>
              <span style={{ background: '#0284c7', color: '#fff', padding: '6px 4px', borderRadius: '3px', display: 'flex' }}><ChevronRight size={18} /></span>
              <div style={{ writingMode: 'vertical-rl', textTransform: 'uppercase', fontSize: '10px', fontWeight: 800, color: '#38bdf8', marginTop: '16px', letterSpacing: '1.5px' }}>Products</div>
            </div>
          )}
        </div>

        {/* CENTRE: HEADER + ITEMS */}
        <div style={{ display: 'flex', flexDirection: 'column', background: '#fff', border: '1px solid #cbd5e1', borderRadius: '4px', overflow: 'hidden', minWidth: 0 }}>
          <div style={{ padding: '6px 8px', background: '#f8fafc', borderBottom: '1px solid #cbd5e1', display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1.2fr', gap: '6px' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1px' }}>
                  <label style={{ ...label, marginBottom: 0 }}>Vendor *</label>
                  <button onClick={() => setShowAddVendor(true)} style={{ background: 'none', border: 'none', color: '#0284c7', fontSize: '9px', fontWeight: 700, cursor: 'pointer', padding: 0 }}>+ New</button>
                </div>
                <select value={vendorId} onChange={e => { setVendorId(e.target.value === '' ? '' : Number(e.target.value)); setVendorLocationId(''); }} style={{ ...field, fontWeight: 600 }}>
                  <option value="">-- Select vendor --</option>
                  {vendors.filter(v => v.isActive !== false || v.id === vendorId).map(v => (
                    <option key={v.id} value={v.id}>{v.companyName} - Balance: Rs. {Number(v.liveBalance || 0).toLocaleString()}</option>
                  ))}
                </select>
                {vendorBalance !== null && (
                  <div style={{ fontSize: '9px', fontWeight: 700, color: vendorBalance > 0 ? '#dc2626' : '#16a34a', marginTop: '1px' }}>
                    {vendorBalance > 0 ? `We owe: ${rs(vendorBalance)}` : vendorBalance < 0 ? `Advance with vendor: ${rs(-vendorBalance)}` : 'Balance: Rs. 0'}
                  </div>
                )}
              </div>
              <div>
                <label style={label}>Supply Location</label>
                <select value={vendorLocationId} onChange={e => setVendorLocationId(e.target.value === '' ? '' : Number(e.target.value))} style={field} disabled={!vendorId}>
                  <option value="">Default</option>
                  {vendorLocations.map(l => <option key={l.id} value={l.id}>{l.locationName}</option>)}
                </select>
              </div>
              <div>
                <label style={label}>Vendor Invoice #</label>
                <input value={vendorInvoiceNo} onChange={e => setVendorInvoiceNo(e.target.value)} placeholder="e.g. MSF-2231" style={field} />
              </div>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1px' }}>
                  <label style={{ ...label, marginBottom: 0 }}>PO # (open to edit)</label>
                  {editing && <span style={{ fontSize: '9px', fontWeight: 800, color: '#0284c7', background: '#e0f2fe', padding: '1px 4px', borderRadius: '3px' }}>EDITING {editing.label}</span>}
                </div>
                <div style={{ display: 'flex', gap: '2px' }}>
                  <input
                    value={poSearch}
                    onChange={e => setPoSearch(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); loadPurchase(poSearch); } }}
                    placeholder="e.g. PO-12"
                    style={{ ...field, fontWeight: 600 }}
                  />
                  <button onClick={() => loadPurchase(poSearch)} title="Open this purchase" style={{ height: '26px', padding: '0 8px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '3px', cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                    <Search size={13} />
                  </button>
                </div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 3fr', gap: '6px' }}>
              <div>
                <label style={label}>Purchase Date</label>
                <input type="date" value={purchaseDate} onChange={e => setPurchaseDate(e.target.value)} style={field} />
              </div>
              <div>
                <label style={label}>Remarks</label>
                <input value={remarks} onChange={e => setRemarks(e.target.value)} placeholder="Notes about this purchase..." style={field} />
              </div>
            </div>
          </div>

          {/* ITEMS BAR */}
          <div style={{ background: '#0f172a', padding: '6px 10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '11px', fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Purchase Items ({lines.length})</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flex: 1, maxWidth: '380px' }}>
              <Barcode size={14} color="#38bdf8" />
              <input
                ref={scanRef}
                value={scanText}
                onChange={e => setScanText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleScan(); } }}
                placeholder="Scan barcode or type code / name, then Enter"
                style={{ flex: 1, height: '26px', padding: '2px 8px', fontSize: '11px', border: '1px solid #334155', borderRadius: '3px', background: '#1e293b', color: '#f8fafc', outline: 'none' }}
              />
              <button onClick={handleScan} style={{ height: '26px', padding: '0 10px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '3px', cursor: 'pointer', fontWeight: 700, fontSize: '11px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <Plus size={12} /> Add
              </button>
            </div>
          </div>

          <div style={{ flex: 1, overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={{ ...th, width: '32px' }}>#</th>
                  <th style={{ ...th, width: '80px' }}>Code</th>
                  <th style={{ ...th, minWidth: '200px' }}>Item</th>
                  <th style={{ ...th, width: '110px' }}>Unit</th>
                  <th style={{ ...thR, width: '66px' }}>Qty</th>
                  <th style={{ ...thR, width: '62px' }}>Pieces</th>
                  <th style={{ ...thR, width: '86px' }}>Cost Rate</th>
                  <th style={{ ...thR, width: '86px' }}>Gross</th>
                  <th style={{ ...thR, width: '58px' }}>Disc %</th>
                  <th style={{ ...thR, width: '74px' }}>Cash Disc</th>
                  <th style={{ ...thR, width: '92px' }}>Net Amt</th>
                  <th style={{ ...th, width: '34px' }} />
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 && (
                  <tr><td colSpan={12} style={{ ...td, textAlign: 'center', color: '#94a3b8', padding: '30px', fontStyle: 'italic' }}>
                    Click a product on the left or scan a barcode to add items.
                  </td></tr>
                )}
                {lines.map((l, i) => {
                  const a = lineAmounts(l);
                  const pieces = l.unitType === 'CARTON' ? n(l.qty) * l.pcsPerCarton : n(l.qty);
                  return (
                    <tr key={l.key} style={{ background: i % 2 ? '#f8fafc' : '#fff' }}>
                      <td style={td}>{i + 1}</td>
                      <td style={{ ...td, color: '#475569' }}>{l.code}</td>
                      <td style={{ ...td, fontWeight: 600 }}>{l.name}</td>
                      <td style={td}>
                        <select value={l.unitType} onChange={e => updateLine(l.key, { unitType: e.target.value as Line['unitType'] })} style={{ ...cellInput, textAlign: 'left' }} disabled={l.pcsPerCarton <= 1} title={l.pcsPerCarton > 1 ? `1 carton = ${l.pcsPerCarton} pcs` : 'Sold in pieces only'}>
                          <option value="PIECE">Piece</option>
                          {l.pcsPerCarton > 1 && <option value="CARTON">Carton ({l.pcsPerCarton})</option>}
                        </select>
                      </td>
                      <td style={td}><input type="number" min={0} value={l.qty} onChange={e => updateLine(l.key, { qty: e.target.value === '' ? '' : Number(e.target.value) })} style={cellInput} /></td>
                      <td style={{ ...td, textAlign: 'right', color: '#475569' }} title={`Stock after: ${l.stock + pieces}`}>{pieces}</td>
                      <td style={td}><input type="number" min={0} value={l.rate} onChange={e => updateLine(l.key, { rate: e.target.value === '' ? '' : Number(e.target.value) })} style={cellInput} /></td>
                      <td style={{ ...td, textAlign: 'right' }}>{a.gross.toLocaleString()}</td>
                      <td style={td}><input type="number" min={0} max={100} value={l.discPercent} placeholder="0" onChange={e => updateLine(l.key, { discPercent: e.target.value === '' ? '' : Number(e.target.value) })} style={cellInput} /></td>
                      <td style={td}><input type="number" min={0} value={l.cashDiscount} placeholder="0" onChange={e => updateLine(l.key, { cashDiscount: e.target.value === '' ? '' : Number(e.target.value) })} style={cellInput} /></td>
                      <td style={{ ...td, textAlign: 'right', fontWeight: 800, color: '#0f172a' }}>{a.net.toLocaleString()}</td>
                      <td style={{ ...td, textAlign: 'center' }}>
                        <button onClick={() => removeLine(l.key)} title="Remove this item" style={{ background: '#fee2e2', border: '1px solid #fca5a5', color: '#b91c1c', borderRadius: '3px', cursor: 'pointer', padding: '3px', display: 'flex' }}>
                          <Trash2 size={12} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* RIGHT: SUMMARY & PAYMENT */}
        <div style={{ display: 'flex', flexDirection: 'column', background: '#fff', border: '1px solid #cbd5e1', borderRadius: '4px', overflow: 'hidden', minHeight: 0 }}>
          <div style={{ padding: '6px 8px', background: '#0f172a', color: '#f8fafc', fontSize: '11px', fontWeight: 800, letterSpacing: '0.5px' }}>PURCHASE SUMMARY</div>
          <div style={{ padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: '5px', overflowY: 'auto', flex: 1 }}>
            <SummaryRow label="Gross Amount" value={rs(totals.gross)} />
            <SummaryRow label="Item Discounts" value={`- ${rs(totals.itemDisc)}`} color="#dc2626" />
            <div>
              <label style={label}>Bill Discount (Rs)</label>
              <input type="number" min={0} value={billDiscount} placeholder="0" onChange={e => setBillDiscount(e.target.value === '' ? '' : Number(e.target.value))} style={field} />
            </div>
            <div>
              <label style={label}>Freight / Loading / Other Charges (Rs)</label>
              <input type="number" min={0} value={freight} placeholder="0" onChange={e => setFreight(e.target.value === '' ? '' : Number(e.target.value))} style={field} />
            </div>

            <div style={{ background: '#0f172a', color: '#fff', borderRadius: '4px', padding: '8px', textAlign: 'center' }}>
              <div style={{ fontSize: '9px', fontWeight: 800, color: '#94a3b8', letterSpacing: '0.5px' }}>TOTAL PAYABLE TO VENDOR</div>
              <div style={{ fontSize: '20px', fontWeight: 900, color: '#38bdf8' }}>{rs(totals.total)}</div>
            </div>

            <div>
              <label style={label}>Paid From</label>
              <select value={finHeadId} onChange={e => setFinHeadId(e.target.value === '' ? '' : Number(e.target.value))} style={{ ...field, fontWeight: 600 }}>
                {cashAccounts.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
              </select>
            </div>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <label style={{ ...label, marginBottom: 0 }}>Cash Paid Now (Rs)</label>
                <button onClick={() => setCashPaid(totals.total)} style={{ background: 'none', border: 'none', color: '#0284c7', fontSize: '9px', fontWeight: 800, cursor: 'pointer' }}>Pay full</button>
              </div>
              <input type="number" min={0} value={cashPaid} placeholder="0" onChange={e => setCashPaid(e.target.value === '' ? '' : Number(e.target.value))} style={{ ...field, height: '30px', fontSize: '13px', fontWeight: 700, border: '1px solid #16a34a' }} />
            </div>
            <SummaryRow
              label={totals.toAccount >= 0 ? 'Added to vendor balance' : 'Advance paid to vendor'}
              value={rs(Math.abs(totals.toAccount))}
              color={totals.toAccount > 0 ? '#dc2626' : '#16a34a'}
            />
          </div>

          <div style={{ padding: '6px 8px', background: '#f1f5f9', borderTop: '1px solid #cbd5e1', display: 'flex', flexDirection: 'column', gap: '5px' }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}><AutoPrintToggle compact /></div>
            <button
              onClick={handleSave}
              disabled={saving || lines.length === 0 || (editing !== null && !canEditBills)}
              style={{
                background: saving || lines.length === 0 ? '#cbd5e1' : '#0088cc', color: '#fff', border: 'none', borderRadius: '6px',
                padding: '9px', fontWeight: 800, fontSize: '12px', cursor: saving || lines.length === 0 ? 'not-allowed' : 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
              }}
            >
              <CheckCircle size={14} /> {saving ? 'Saving...' : editing ? `UPDATE ${editing.label}` : 'SAVE PURCHASE'}
            </button>
            {editing ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '5px' }}>
                <button onClick={resetForm} style={secondaryBtn}><X size={13} /> Stop Editing</button>
                <button onClick={handleCancelBill} disabled={!canEditBills || saving} style={{ ...secondaryBtn, color: '#b91c1c', borderColor: '#fca5a5' }} title="Cancel this bill: stock goes back out and the vendor balance is corrected">
                  <Trash2 size={13} /> Cancel Bill
                </button>
              </div>
            ) : (
              <button onClick={() => { if (lines.length === 0 || window.confirm('Clear all items from this purchase?')) resetForm(); }} style={secondaryBtn}>
                <RotateCcw size={13} /> Clear
              </button>
            )}
          </div>

          <div style={{ borderTop: '1px solid #cbd5e1', maxHeight: '190px', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '4px 8px', background: '#1e293b', color: '#e2e8f0', fontSize: '10px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <FileText size={12} /> RECENT PURCHASES (click to open)
            </div>
            <div style={{ overflowY: 'auto' }}>
              {recent.length === 0 && <div style={{ padding: '8px', fontSize: '10px', color: '#94a3b8', textAlign: 'center' }}>No purchases yet</div>}
              {recent.map(p => (
                <div
                  key={p.id}
                  onClick={() => loadPurchase(p.displayNumber || `PO-${p.invoiceNumber || p.id}`)}
                  style={{ display: 'grid', gridTemplateColumns: '58px 1fr 80px', gap: '4px', padding: '4px 8px', fontSize: '10px', borderBottom: '1px solid #e2e8f0', cursor: 'pointer' }}
                  onMouseEnter={e => (e.currentTarget.style.background = '#e0f2fe')}
                  onMouseLeave={e => (e.currentTarget.style.background = '')}
                >
                  <span style={{ fontWeight: 800, color: '#0284c7' }}>{p.displayNumber || `PO-${p.invoiceNumber || p.id}`}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.sellerRec?.companyName || '-'}</span>
                  <span style={{ textAlign: 'right', fontWeight: 700 }}>{rs(p.totalAmount || 0)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {showAddVendor && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setShowAddVendor(false)}>
          <form onSubmit={handleAddVendor} onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '8px', padding: '16px', width: '340px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 800 }}>Add Vendor</h3>
              <button type="button" onClick={() => setShowAddVendor(false)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={16} /></button>
            </div>
            <label style={label}>Vendor / Company Name *</label>
            <input required autoFocus value={newVendor.companyName} onChange={e => setNewVendor({ ...newVendor, companyName: e.target.value })} style={field} />
            <label style={label}>Phone</label>
            <input value={newVendor.phone} onChange={e => setNewVendor({ ...newVendor, phone: e.target.value })} style={field} />
            <button type="submit" style={{ marginTop: '6px', background: '#0088cc', color: '#fff', border: 'none', borderRadius: '6px', padding: '8px', fontWeight: 800, cursor: 'pointer' }}>Save Vendor</button>
          </form>
        </div>
      )}

      <ReceiptModal
        isOpen={receipt.isOpen}
        onClose={() => setReceipt(prev => ({ ...prev, isOpen: false }))}
        type={receipt.type}
        data={receipt.data}
        autoPrint={receipt.autoPrint}
      />
    </div>
  );
};

const secondaryBtn: React.CSSProperties = {
  background: '#fff', color: '#334155', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '7px',
  fontWeight: 700, fontSize: '11px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px',
};

const SummaryRow: React.FC<{ label: string; value: string; color?: string }> = ({ label: l, value, color }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 6px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '3px' }}>
    <span style={{ fontSize: '10px', fontWeight: 700, color: '#334155' }}>{l}</span>
    <span style={{ fontSize: '12px', fontWeight: 800, color: color || '#0f172a' }}>{value}</span>
  </div>
);

export default PurchaseManagement;
