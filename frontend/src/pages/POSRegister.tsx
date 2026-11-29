import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search, ShoppingCart, Plus, Minus, Trash2, CreditCard, Banknote, X, Save, User, Barcode, CheckCircle, RotateCcw, Pause, ChevronLeft, ChevronRight, History, ReceiptText, FileText, ClipboardList, Printer, ShoppingBag, Ban } from 'lucide-react';
import TimeclockModal from '../components/TimeclockModal';
import Receipt from '../components/Receipt';
import InvoiceDetailsModal from '../components/InvoiceDetailsModal';
import ReceiptModal from '../components/ReceiptModal';
import AutoPrintToggle from '../components/AutoPrintToggle';
import { nameWithColour } from '../utils/colour';
import type { ReceiptType, ReceiptData } from '../components/ReceiptDocument';
import { useSettings } from '../context/SettingsContext';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { useAuth } from '../context/AuthContext';

type Product = {
  id: number;
  productCode: string;
  barCode: string;
  productName: string;
  salePrice: number;
  retailPrice?: number;
  wholeSalePrice?: number;
  costPrice?: number;
  pcsPerCarton?: number;
  cartonCostPrice?: number;
  cartonRetailPrice?: number;
  cartonWsPrice?: number;
  packSize: number;
  baseUom: string;
  bulkUom: string;
  currentStock: number;
  pCatId?: number;
  categoryId?: number;
};

type CartItem = Product & {
  cartQuantity: number;
  unitType: 'PIECE' | 'CARTON';
  priceMode: 'RETAIL' | 'WHOLESALE';
  cartonQty: number;
  rate: number;
  grossAmount: number;
  discountPercent: number;
  cashDiscount: number;
  discountOrder?: 'PERCENT_FIRST' | 'CASH_FIRST' | null;
  discountAmount: number;
  netAmount: number;
  totalQty: number;
  appliedPromoName?: string;
  bonusQty?: number;
};

const POSRegister: React.FC = () => {
  const { token, user, hasPermission } = useAuth();
  const canEditBills = Boolean(user?.isAdmin || user?.role === 'ADMIN' || hasPermission('pos:edit') || hasPermission('allow-bill-editing'));
  // Master & Core State
  const [products, setProducts] = useState<Product[]>([]);
  const [productSearchQuery, setProductSearchQuery] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [activePromotions, setActivePromotions] = useState<any[]>([]);

  // Phase 29: Bi-directional Collapsible Left Sidebar State
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);

  // Phase 30: History Panel State (Right Column Placement)
  const [selectedCartRowIndex, setSelectedCartRowIndex] = useState<number | null>(null);
  const [historyMode, setHistoryMode] = useState<'CUSTOMER_PRODUCT' | 'ALL_RECORDS'>('CUSTOMER_PRODUCT');
  const [bottomHistoryList, setBottomHistoryList] = useState<any[]>([]);

  // Header State
  const [searchParams] = useSearchParams();
  const urlCustomerId = searchParams.get('customerId');
  const [customerId, setCustomerId] = useState<number | ''>(urlCustomerId ? Number(urlCustomerId) : '');
  const [customerBalance, setCustomerBalance] = useState<number | null>(null);
  const [customers, setCustomers] = useState<{ id: number; name: string; custName?: string; liveBalance?: number; CurrentBalance?: number }[]>([]);
  const [customerLocations, setCustomerLocations] = useState<any[]>([]);
  const [customerLocationId, setCustomerLocationId] = useState<number | ''>('');
  const [selectedLocationIds, setSelectedLocationIds] = useState<number[]>([]);
  
  const [salesmanId, setSalesmanId] = useState<number | ''>('');
  const [booker, setBooker] = useState<string>('');
  const [refNumber, setRefNumber] = useState<string>(`INV-${Date.now().toString().slice(-6)}`);
  const [saleDate, setSaleDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [creditTillDate, setCreditTillDate] = useState<string>('');
  const [remarks, setRemarks] = useState<string>('');

  // Feature 2 & 3: Global Price Engine & Delivery Logistics State
  const [cartPriceMode, setCartPriceMode] = useState<'RETAIL' | 'WHOLESALE'>('RETAIL');
  const [isDelivery, setIsDelivery] = useState<boolean>(false);
  const [driverName, setDriverName] = useState<string>('');
  const [driverPhone, setDriverPhone] = useState<string>('');
  const [driverCnic, setDriverCnic] = useState<string>('');
  const [driverAddress, setDriverAddress] = useState<string>('');
  const [driverLicenseNo, setDriverLicenseNo] = useState<string>('');
  const [vehicleNo, setVehicleNo] = useState<string>('');
  const [vehicleType, setVehicleType] = useState<string>('');
  const [deliveryAddress, setDeliveryAddress] = useState<string>('');
  const [deliveryCharges, setDeliveryCharges] = useState<number | ''>('');
  const [labourCharges, setLabourCharges] = useState<number | ''>('');
  const [deliveryRemarks, setDeliveryRemarks] = useState<string>('');

  // Right Pane Financial State
  const [lossPercent, setLossPercent] = useState<number | ''>(0);
  const [cashDiscount, setCashDiscount] = useState<number | ''>('');
  const [discountOrder, setDiscountOrder] = useState<'PERCENT_FIRST' | 'CASH_FIRST' | null>(null);
  const [expense, setExpense] = useState<number | ''>(0);
  const [paymentReceived, setPaymentReceived] = useState<number | ''>('');
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'Card' | 'Credit / Unpaid'>('Cash');
  const [finHeadId, setFinHeadId] = useState<number | ''>('');
  const [finHeads, setFinHeads] = useState<any[]>([]);

  // Modals & UI Toggles
  const [showAddCustomerModal, setShowAddCustomerModal] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ name: '', phone: '', initialBalance: '' });
  const [showAddFinHeadModal, setShowAddFinHeadModal] = useState(false);
  const [newFinHeadName, setNewFinHeadName] = useState('');
  const [newFinHeadType, setNewFinHeadType] = useState('Asset');
  const [selectedInvoiceIdForModal, setSelectedInvoiceIdForModal] = useState<string | number | null>(null);
  const [showInvoiceDetailsModal, setShowInvoiceDetailsModal] = useState(false);
  const [employees, setEmployees] = useState<any[]>([]);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [heldTickets, setHeldTickets] = useState<{ id: string; date: string; cart: CartItem[]; customerId: number | '' }[]>([]);
  const [isInvoiceLocked, setIsInvoiceLocked] = useState<boolean>(false);
  const [editingSaleId, setEditingSaleId] = useState<number | null>(null);
  const [historyLogs, setHistoryLogs] = useState<any[]>([]);

  // Combobox / Autocomplete state for detail grid
  const [activeAutocompleteRow, setActiveAutocompleteRow] = useState<number | 'NEW' | null>(null);
  const [autocompleteText, setAutocompleteText] = useState<string>('');
  const autocompleteRef = useRef<HTMLDivElement>(null);

  // Settings & Scan state
  const { settings } = useSettings();
  const allowNegativeStock = settings?.allowNegativeStock ?? false;
  const [printData, setPrintData] = useState<any>(null);
  const [receiptModal, setReceiptModal] = useState<{ isOpen: boolean; type: ReceiptType; data: ReceiptData; autoPrint?: boolean }>({ isOpen: false, type: 'sale', data: {} });

  // Estimates / Quotations — saved quotes that never touch stock or ledgers.
  const [loadedEstimate, setLoadedEstimate] = useState<{ id: number; label: string } | null>(null);
  const [isSavingEstimate, setIsSavingEstimate] = useState(false);
  const [showEstimatesModal, setShowEstimatesModal] = useState(false);
  const [estimatesList, setEstimatesList] = useState<any[]>([]);
  const [estimatesStatusFilter, setEstimatesStatusFilter] = useState<'OPEN' | 'CONVERTED' | 'CANCELLED' | ''>('OPEN');
  const [estimatesSearch, setEstimatesSearch] = useState('');
  const [estimatesLoading, setEstimatesLoading] = useState(false);
  const [scanToast, setScanToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const toastTimeoutRef = useRef<any>(null);

  // Scanner Hook Audio Beep
  const playBeep = () => {
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.1);
    } catch (e) {
      console.error(e);
    }
  };

  const showScanToast = (msg: string, type: 'success' | 'error') => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setScanToast({ message: msg, type });
    toastTimeoutRef.current = setTimeout(() => setScanToast(null), 3000);
  };

  // Hardware Barcode Scanner integration
  const handleBarcodeScan = async (scannedBarcode: string) => {
    try {
      const res = await fetch(`/api/products/search?barcode=${encodeURIComponent(scannedBarcode)}`);
      if (res.ok) {
        const raw = await res.json();
        const prod = { ...raw, baseName: raw.productName, productName: nameWithColour(raw) };
        addProductToCart(prod);
        playBeep();
        showScanToast(`Scanned: ${prod.productName}`, 'success');
      } else {
        showScanToast(`Barcode not found: ${scannedBarcode}`, 'error');
      }
    } catch (e) {
      console.error('Barcode error', e);
    }
  };

  useBarcodeScanner(handleBarcodeScan);

  // Initial Fetching
  useEffect(() => {
    fetchProducts();
    fetchCustomers();
    fetchMasterData();
    fetchPromotions();
    return () => {
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    };
  }, []);

  const fetchPromotions = async () => {
    try {
      const res = await fetch('/api/promotions');
      if (res.ok) {
        const data = await res.json();
        setActivePromotions(data.filter((p: any) => p.isActive && !p.isExpired));
      }
    } catch (e) {
      console.error('Failed to fetch promotions', e);
    }
  };

  const evaluatePromoForCartItem = (prod: Product, qty: number) => {
    if (activePromotions.length === 0) return { discPct: 0, cashDisc: 0, bonus: 0, promoName: undefined };

    const now = new Date();
    let bestPromo: any = null;
    let maxBenefit = -1;

    for (const offer of activePromotions) {
      if (!offer.isActive) continue;
      if (new Date(offer.endDate) < now) continue;

      let isMatch = false;
      if (offer.targetType === 'ALL_PRODUCTS') isMatch = true;
      else if (offer.targetType === 'CATEGORY' && (prod.categoryId === offer.targetId || prod.pCatId === offer.targetId)) isMatch = true;
      else if (offer.targetType === 'PRODUCT' && prod.id === offer.targetId) isMatch = true;

      if (!isMatch) continue;
      if (qty < offer.conditionValue) continue;

      let benefit = offer.rewardValue;
      if (offer.offerType === 'BUY_X_GET_Y') benefit = offer.rewardValue * 100;

      if (benefit > maxBenefit) {
        maxBenefit = benefit;
        bestPromo = offer;
      }
    }

    if (bestPromo) {
      let discPct = 0;
      let cashDisc = 0;
      let bonus = 0;

      if (bestPromo.offerType === 'PERCENTAGE_DISCOUNT') {
        discPct = bestPromo.rewardValue;
      } else if (bestPromo.offerType === 'CASH_DISCOUNT' || bestPromo.offerType === 'MIN_QTY_DISCOUNT') {
        cashDisc = bestPromo.rewardValue;
      } else if (bestPromo.offerType === 'BUY_X_GET_Y') {
        bonus = Math.floor(qty / bestPromo.conditionValue) * bestPromo.rewardValue;
      }

      return {
        discPct,
        cashDisc,
        bonus,
        promoName: bestPromo.offerName
      };
    }

    return { discPct: 0, cashDisc: 0, bonus: 0, promoName: undefined };
  };

  // Customer Balance & Locations Fetch
  useEffect(() => {
    if (customerId) {
      fetchCustomerBalance(Number(customerId));
      fetchCustomerLocations(Number(customerId));
    } else {
      setCustomerBalance(null);
      setCustomerLocations([]);
      setCustomerLocationId('');
      setSelectedLocationIds([]);
    }
  }, [customerId]);

  const fetchCustomerLocations = async (id: number) => {
    try {
      const res = await fetch(`/api/customers/${id}/locations`);
      if (res.ok) {
        const data = await res.json();
        setCustomerLocations(data);
        if (data.length > 0) {
          setCustomerLocationId(data[0].id);
          setSelectedLocationIds([data[0].id]);
        } else {
          setCustomerLocationId('');
          setSelectedLocationIds([]);
        }
      }
    } catch (e) {
      console.error('Failed to fetch customer locations', e);
    }
  };

  // Phase 30 Dynamic Bottom History Filtering Logic
  const selectedCartProduct = useMemo(() => {
    if (selectedCartRowIndex !== null && cart[selectedCartRowIndex]) {
      return cart[selectedCartRowIndex];
    }
    if (cart.length > 0) return cart[cart.length - 1];
    return null;
  }, [selectedCartRowIndex, cart]);

  const fetchBottomHistory = async () => {
    if (!customerId) {
      setBottomHistoryList([]);
      return;
    }

    try {
      let url = `/api/sales/customer-product-history?customerId=${customerId}`;
      if (historyMode === 'CUSTOMER_PRODUCT' && selectedCartProduct) {
        url += `&productId=${selectedCartProduct.id}`;
      }

      const res = await fetch(url);
      if (res.ok) {
        setBottomHistoryList(await res.json());
      }
    } catch (e) {
      console.error('Failed to fetch bottom history', e);
    }
  };

  useEffect(() => {
    fetchBottomHistory();
  }, [customerId, historyMode, selectedCartProduct?.id]);

  // Click Outside Listener for Autocomplete Dropdown
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (autocompleteRef.current && !autocompleteRef.current.contains(e.target as Node)) {
        setActiveAutocompleteRow(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const fetchProducts = async () => {
    try {
      const res = await fetch('/api/products');
      // Show each colour variant as "Name (Colour)" in the list, cart and receipt.
      if (res.ok) setProducts((await res.json()).map((p: any) => ({ ...p, baseName: p.productName, productName: nameWithColour(p) })));
    } catch (e) {
      console.error('Failed to fetch products', e);
    }
  };

  const fetchCustomers = async (autoSelectId?: number) => {
    try {
      const res = await fetch('/api/customers');
      if (res.ok) {
        const data = await res.json();
        setCustomers(data);
        if (autoSelectId) setCustomerId(autoSelectId);
      }
    } catch (e) {
      console.error('Failed to fetch customers', e);
    }
  };

  const fetchCustomerBalance = async (id: number) => {
    try {
      const res = await fetch(`/api/customers/${id}/balance`);
      if (res.ok) {
        const data = await res.json();
        setCustomerBalance(data.balance);
      }
    } catch (e) {
      setCustomerBalance(null);
    }
  };
  const fetchNextInvoiceNumber = async () => {
    try {
      const res = await fetch('/api/sales/next-invoice-number');
      if (res.ok) {
        const data = await res.json();
        if (data.nextInvoiceNumber) {
          setRefNumber(data.nextInvoiceNumber);
        }
      }
    } catch (e) {
      console.error('Failed to fetch next invoice number', e);
    }
  };

  const handleSearchInvoice = async (searchQuery?: string) => {
    const q = (searchQuery !== undefined ? searchQuery : refNumber).trim();
    if (!q) {
      alert('Please enter an Invoice Number or Ref # to search.');
      return;
    }

    try {
      const res = await fetch(`/api/sales/lookup?refNo=${encodeURIComponent(q)}`, {
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) }
      });

      if (res.ok) {
        const sale = await res.json();
        if (!sale) {
          alert(`Invoice '${q}' returned empty data.`);
          return;
        }

        setEditingSaleId(sale?.id || null);
        setLoadedEstimate(null);
        setRefNumber(sale?.invoiceNumber || (sale?.id ? `INV-${sale.id}` : q));

        // Customer Object & State Protection
        if (sale?.customerRecId !== undefined && sale?.customerRecId !== null) {
          setCustomerId(Number(sale.customerRecId));
        } else if (sale?.customerRec?.id) {
          setCustomerId(Number(sale.customerRec.id));
        } else {
          setCustomerId(''); // Walk-in customer
        }

        setIsInvoiceLocked(true);

        if (sale?.date) {
          try {
            const dateObj = new Date(sale.date);
            if (!isNaN(dateObj.getTime())) {
              setSaleDate(dateObj.toISOString().split('T')[0]);
            }
          } catch (e) {
            console.warn('Date parsing error', e);
          }
        }
        if (sale?.booker) setBooker(String(sale.booker));

        // Cart Items Mapping with Complete Null Safety & Default Fallbacks
        const mappedCart: CartItem[] = (sale?.details || []).map((d: any) => {
          const matchedProd = products.find(p => p.id === d?.productRecId);
          const qty = Number(d?.qty || d?.quantity || 1);
          const rate = Number(d?.price || d?.rate || matchedProd?.salePrice || 0);
          const packSize = Number(matchedProd?.packSize || 1);
          const totalQty = d?.totalQty !== undefined ? Number(d.totalQty) : (qty * packSize);
          const discPct = Number(d?.discPercent || d?.discountPercent || 0);
          const cashDisc = Number(d?.cashDiscount || d?.cashDisc || 0);
          const grossAmount = Number(d?.grossAmount || (qty * rate));
          let netAmount = Number(d?.netAmount || 0);
          if (netAmount <= 0) {
            netAmount = Math.max(0, grossAmount - (grossAmount * (discPct / 100)) - cashDisc);
          }
          const discountAmount = Math.max(0, grossAmount - netAmount);

          return {
            id: Number(d?.productRecId || matchedProd?.id || d?.id || 0),
            productCode: String(d?.productCode || d?.productRec?.productCode || matchedProd?.productCode || ''),
            barCode: String(d?.barCode || d?.productRec?.barCode || matchedProd?.barCode || ''),
            productName: String(matchedProd?.productName || d?.productName || d?.productRec?.productName || ("Product #" + (d?.productRecId || d?.id || ''))),
            salePrice: rate,
            costPrice: Number(d?.productRec?.costPrice || matchedProd?.costPrice || 0),
            packSize: packSize,
            baseUom: String(matchedProd?.baseUom || 'Pcs'),
            bulkUom: String(matchedProd?.bulkUom || 'Pack'),
            currentStock: Number(matchedProd?.currentStock !== undefined ? matchedProd.currentStock : 9999),
            cartQuantity: qty,
            totalQty: totalQty,
            rate: rate,
            retailPrice: rate,
            stockQuantity: Number(matchedProd?.currentStock !== undefined ? matchedProd.currentStock : 9999),
            discountPercent: discPct,
            cashDiscount: cashDisc,
            grossAmount: grossAmount,
            discountAmount: discountAmount,
            netAmount: netAmount,
            discountOrder: d?.discountOrder || null,
            // Keep the line's unit: editing must not turn cartons into pieces.
            unitType: d?.unitType === 'CARTON' ? 'CARTON' : 'PIECE',
            cartonQty: d?.unitType === 'CARTON' ? qty : 0,
            priceMode: 'RETAIL',
            pcsPerCarton: Number(d?.pcsPerCarton || matchedProd?.pcsPerCarton || 1)
          } as unknown as CartItem;
        });

        setCart(mappedCart);
        setHistoryLogs(Array.isArray(sale?.historyLogs) ? sale.historyLogs : []);
        showScanToast(`Loaded Invoice ${sale?.invoiceNumber || q} (${mappedCart.length} items)`, 'success');
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err?.error || `Invoice '${q}' not found.`);
      }
    } catch (e: any) {
      console.error('Invoice Search Error:', e);
      alert('Error searching invoice: ' + (e?.message || 'Failed to load invoice'));
    }
  };

  const handleResetForm = () => {
    setCart([]);
    setSelectedCartRowIndex(null);
    setSelectedLocationIds([]);
    setEditingSaleId(null);
    setIsInvoiceLocked(false);
    setHistoryLogs([]);
    setCustomerId('');
    setBooker('');
    setSaleDate('');
    setRemarks('');
    setLossPercent(0);
    setCashDiscount('');
    setDiscountOrder(null);
    setExpense(0);
    setPaymentReceived('');
    setLoadedEstimate(null);
    fetchNextInvoiceNumber();
  };

  const fetchMasterData = async () => {
    try {
      fetchNextInvoiceNumber();
      // Only cash/bank accounts can receive money; "Cash in Till" is the default.
      const res = await fetch('/api/finance/cash-accounts');
      if (res.ok) {
        const heads = await res.json();
        setFinHeads(heads);
        const def = heads.find((h: any) => h.isDefault) || heads[0];
        if (def && !finHeadId) setFinHeadId(def.id);
      }
      const mRes = await fetch('/api/master-data');
      if (mRes.ok) {
        const data = await mRes.json();
        setEmployees(data.employees || []);
      }
    } catch (e) {
      console.error('Failed master data fetch', e);
    }
  };

  const handleCreateFinHead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFinHeadName.trim()) return;
    try {
      const res = await fetch('/api/finance/heads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newFinHeadName.trim(),
          headType: newFinHeadType
        })
      });
      if (res.ok) {
        const created = await res.json();
        setShowAddFinHeadModal(false);
        setNewFinHeadName('');
        fetchMasterData();
        setFinHeadId(created.id);
      } else {
        const err = await res.json();
        alert('Error creating financial head: ' + (err.error || 'Failed'));
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Product List Filtering
  const filteredProducts = useMemo(() => {
    let list = products;
    if (productSearchQuery.trim()) {
      const q = productSearchQuery.toLowerCase();
      list = list.filter(p =>
        (p.productName || '').toLowerCase().includes(q) ||
        (p.productCode || '').toLowerCase().includes(q) ||
        (p.barCode || '').toLowerCase().includes(q)
      );
    }
    return list;
  }, [products, productSearchQuery]);

  const autocompleteMatchingProducts = useMemo(() => {
    if (!autocompleteText.trim()) return products.slice(0, 15);
    const q = autocompleteText.toLowerCase();
    return products.filter(p =>
      (p.productName || '').toLowerCase().includes(q) ||
      (p.productCode || '').toLowerCase().includes(q) ||
      (p.barCode || '').toLowerCase().includes(q)
    ).slice(0, 15);
  }, [products, autocompleteText]);


  const getProductRate = (prod: any, unitType: 'PIECE' | 'CARTON', mode: 'RETAIL' | 'WHOLESALE') => {
    const pcs = Math.max(1, Number(prod.pcsPerCarton || 1));
    if (unitType === 'CARTON') {
      if (mode === 'WHOLESALE') {
        return Number(prod.cartonWsPrice || (prod.wholeSalePrice ? prod.wholeSalePrice * pcs : (prod.retailPrice || prod.salePrice || 0) * pcs));
      }
      return Number(prod.cartonRetailPrice || (prod.retailPrice ? prod.retailPrice * pcs : (prod.salePrice || 0) * pcs));
    } else {
      if (mode === 'WHOLESALE') {
        return Number(prod.wholeSalePrice || prod.retailPrice || prod.salePrice || 0);
      }
      return Number(prod.retailPrice || prod.salePrice || 0);
    }
  };

  const handleToggleGlobalPriceMode = (newMode: 'RETAIL' | 'WHOLESALE') => {
    setCartPriceMode(newMode);
    setCart(prev => prev.map(item => {
      const unitType = item.unitType || 'PIECE';
      const rate = getProductRate(item, unitType, newMode);
      const gross = item.cartQuantity * rate;
      const discPct = item.discountPercent || 0;
      const cashDisc = item.cashDiscount || 0;
      let net = gross;
      if (item.discountOrder === 'CASH_FIRST') {
        const sub = Math.max(0, gross - cashDisc);
        net = Math.max(0, sub - (sub * (discPct / 100)));
      } else if (item.discountOrder === 'PERCENT_FIRST') {
        const sub = Math.max(0, gross - (gross * (discPct / 100)));
        net = Math.max(0, sub - cashDisc);
      } else {
        if (discPct > 0) net = Math.max(0, gross - (gross * (discPct / 100)));
        else if (cashDisc > 0) net = Math.max(0, gross - cashDisc);
      }
      return {
        ...item,
        priceMode: newMode,
        rate,
        grossAmount: gross,
        discountAmount: gross - net,
        netAmount: net
      };
    }));
  };

  // Cart Operations
  const addProductToCart = (prod: Product) => {
    if (!allowNegativeStock && (prod.currentStock <= 0)) {
      showScanToast(`Out of stock: ${prod.productName}`, 'error');
      return;
    }

    setCart(prev => {
      const existingIdx = prev.findIndex(item => item.id === prod.id && item.unitType === 'PIECE');
      if (existingIdx > -1) {
        const updated = [...prev];
        const item = updated[existingIdx];
        const newQty = item.cartQuantity + 1;
        const gross = newQty * item.rate;
        
        const promo = evaluatePromoForCartItem(item, newQty);
        const discPct = promo.promoName ? promo.discPct : (item.discountPercent || 0);
        const cashDisc = promo.promoName ? promo.cashDisc : (item.cashDiscount || 0);
        const order = item.discountOrder || (discPct && cashDisc ? 'PERCENT_FIRST' : (cashDisc ? 'CASH_FIRST' : (discPct ? 'PERCENT_FIRST' : null)));

        let net = gross;
        if (order === 'CASH_FIRST') {
          const subtotal = Math.max(0, gross - cashDisc);
          net = Math.max(0, subtotal - (subtotal * (discPct / 100)));
        } else if (order === 'PERCENT_FIRST') {
          const subtotal = Math.max(0, gross - (gross * (discPct / 100)));
          net = Math.max(0, subtotal - cashDisc);
        } else {
          if (discPct > 0) net = Math.max(0, gross - (gross * (discPct / 100)));
          else if (cashDisc > 0) net = Math.max(0, gross - cashDisc);
        }

        updated[existingIdx] = {
          ...item,
          cartQuantity: newQty,
          cartonQty: item.unitType === 'CARTON' ? newQty : 0,
          totalQty: (newQty + promo.bonus) * (item.packSize || 1),
          grossAmount: gross,
          discountPercent: discPct,
          cashDiscount: cashDisc,
          discountOrder: order,
          discountAmount: gross - net,
          netAmount: net,
          appliedPromoName: promo.promoName,
          bonusQty: promo.bonus
        };
        setSelectedCartRowIndex(existingIdx);
        return updated;
      }

      const unitType: 'PIECE' | 'CARTON' = 'PIECE';
      const priceMode: 'RETAIL' | 'WHOLESALE' = cartPriceMode;
      const rate = getProductRate(prod, unitType, priceMode);
      const packSize = prod.packSize || 1;
      const gross = rate * 1;
      const promo = evaluatePromoForCartItem(prod, 1);
      const discPct = promo.discPct;
      const cashDisc = promo.cashDisc;
      let net = gross;
      if (discPct > 0) net = Math.max(0, gross - (gross * (discPct / 100)));
      else if (cashDisc > 0) net = Math.max(0, gross - cashDisc);

      const newCart = [
        ...prev,
        {
          ...prod,
          cartQuantity: 1,
          unitType,
          priceMode,
          cartonQty: 0,
          totalQty: (1 + promo.bonus) * packSize,
          rate,
          grossAmount: gross,
          discountPercent: discPct,
          cashDiscount: cashDisc,
          discountOrder: null,
          discountAmount: gross - net,
          netAmount: net,
          appliedPromoName: promo.promoName,
          bonusQty: promo.bonus
        }
      ];
      setSelectedCartRowIndex(newCart.length - 1);
      return newCart;
    });
  };

  const updateCartRow = (index: number, field: keyof CartItem, value: any) => {
    setSelectedCartRowIndex(index);
    setCart(prev => prev.map((item, i) => {
      if (i !== index) return item;
      const updated = { ...item, [field]: value };

      const unitType = (field === 'unitType' ? value : (item.unitType || 'PIECE')) as 'PIECE' | 'CARTON';
      const priceMode = (field === 'priceMode' ? value : (item.priceMode || cartPriceMode)) as 'RETAIL' | 'WHOLESALE';

      let qty = Number(updated.cartQuantity);
      if (isNaN(qty) || qty <= 0) qty = 1;

      let packSize = updated.packSize || 1;

      let totalQty = Number(updated.totalQty);
      if (field === 'totalQty') {
        if (isNaN(totalQty) || totalQty <= 0) totalQty = 1;
        qty = Math.max(1, Math.round(totalQty / packSize));
      } else {
        totalQty = qty * packSize;
      }

      let rate = Number(updated.rate);
      if (field === 'unitType' || field === 'priceMode') {
        rate = getProductRate(item, unitType, priceMode);
      } else if (isNaN(rate) || rate < 0) {
        rate = 0;
      }

      let gross = Number(updated.grossAmount);
      if (field === 'grossAmount') {
        if (isNaN(gross) || gross < 0) gross = 0;
        rate = qty > 0 ? gross / qty : 0;
      } else {
        gross = qty * rate;
      }

      let discPct = Number(updated.discountPercent);
      if (isNaN(discPct) || discPct < 0) discPct = 0;
      if (discPct > 100) discPct = 100;

      let cashDisc = Number(updated.cashDiscount);
      if (isNaN(cashDisc) || cashDisc < 0) cashDisc = 0;

      if (field === 'cartQuantity' || field === 'totalQty') {
        const promo = evaluatePromoForCartItem(updated, qty);
        if (promo.promoName) {
          discPct = promo.discPct;
          cashDisc = promo.cashDisc;
          updated.appliedPromoName = promo.promoName;
          updated.bonusQty = promo.bonus;
        } else {
          updated.appliedPromoName = undefined;
          updated.bonusQty = 0;
        }
      }

      let newOrder = item.discountOrder || null;
      if (field === 'discountPercent') {
        if (discPct > 0 && !newOrder) {
          newOrder = 'PERCENT_FIRST';
        } else if (discPct === 0) {
          newOrder = cashDisc > 0 ? 'CASH_FIRST' : null;
        }
      } else if (field === 'cashDiscount') {
        if (cashDisc > 0 && !newOrder) {
          newOrder = 'CASH_FIRST';
        } else if (cashDisc === 0) {
          newOrder = discPct > 0 ? 'PERCENT_FIRST' : null;
        }
      }

      let net = gross;
      if (newOrder === 'CASH_FIRST') {
        const subtotal = Math.max(0, gross - cashDisc);
        net = Math.max(0, subtotal - (subtotal * (discPct / 100)));
      } else if (newOrder === 'PERCENT_FIRST') {
        const subtotal = Math.max(0, gross - (gross * (discPct / 100)));
        net = Math.max(0, subtotal - cashDisc);
      } else {
        if (discPct > 0) {
          net = Math.max(0, gross - (gross * (discPct / 100)));
        } else if (cashDisc > 0) {
          net = Math.max(0, gross - cashDisc);
        } else {
          net = gross;
        }
      }

      const discAmt = gross - net;

      return {
        ...updated,
        unitType,
        priceMode,
        cartQuantity: qty,
        cartonQty: unitType === 'CARTON' ? qty : 0,
        totalQty,
        rate,
        grossAmount: gross,
        discountPercent: discPct,
        cashDiscount: cashDisc,
        discountOrder: newOrder,
        discountAmount: discAmt,
        netAmount: net
      };
    }));
  };

  const removeCartRow = (index: number) => {
    setCart(prev => prev.filter((_, i) => i !== index));
    if (selectedCartRowIndex === index) setSelectedCartRowIndex(null);
  };

  const selectProductForGridRow = (prod: Product, rowIndex: number | 'NEW') => {
    if (rowIndex === 'NEW') {
      addProductToCart(prod);
    } else {
      setCart(prev => prev.map((item, i) => {
        if (i !== rowIndex) return item;
        const rate = prod.salePrice || 0;
        const qty = item.cartQuantity || 1;
        const gross = qty * rate;

        // Re-evaluate promotions for the newly selected product
        const promo = evaluatePromoForCartItem(prod, qty);
        const discPct = promo.promoName ? promo.discPct : (item.discountPercent || 0);
        const cashDisc = promo.promoName ? promo.cashDisc : (item.cashDiscount || 0);
        const order = promo.promoName
          ? (discPct && cashDisc ? 'PERCENT_FIRST' : (cashDisc ? 'CASH_FIRST' : (discPct ? 'PERCENT_FIRST' : null)))
          : (item.discountOrder || null);

        let net = gross;
        if (order === 'CASH_FIRST') {
          const subtotal = Math.max(0, gross - cashDisc);
          net = Math.max(0, subtotal - (subtotal * (discPct / 100)));
        } else if (order === 'PERCENT_FIRST') {
          const subtotal = Math.max(0, gross - (gross * (discPct / 100)));
          net = Math.max(0, subtotal - cashDisc);
        } else {
          if (discPct > 0) net = Math.max(0, gross - (gross * (discPct / 100)));
          else if (cashDisc > 0) net = Math.max(0, gross - cashDisc);
        }

        return {
          ...prod,
          unitType: item.unitType || 'PIECE',
          priceMode: item.priceMode || cartPriceMode,
          cartonQty: item.cartonQty || 0,
          cartQuantity: qty,
          totalQty: (qty + (promo.bonus || 0)) * (prod.packSize || 1),
          rate,
          grossAmount: gross,
          discountPercent: discPct,
          cashDiscount: cashDisc,
          discountOrder: order,
          discountAmount: gross - net,
          netAmount: net,
          appliedPromoName: promo.promoName,
          bonusQty: promo.bonus || 0
        };
      }));
      setSelectedCartRowIndex(rowIndex as number);
    }
    setActiveAutocompleteRow(null);
    setAutocompleteText('');
  };


  // Financial Calculations (Bi-directionally Synced Bill Discount)
  const gridNetTotal = useMemo(() => cart.reduce((sum, item) => sum + item.netAmount, 0), [cart]);
  const grossTotal = gridNetTotal;
  const itemDiscountsTotal = useMemo(() => cart.reduce((sum, item) => sum + item.discountAmount, 0), [cart]);
  const eligibleAmount = gridNetTotal;

  const handleLossPercentChange = (val: string) => {
    if (val === '') {
      setLossPercent('');
      if (cashDiscount === '' || Number(cashDiscount) === 0) {
        setDiscountOrder(null);
      } else {
        setDiscountOrder('CASH_FIRST');
      }
      return;
    }
    const pct = Math.min(100, Math.max(0, Number(val)));
    setLossPercent(pct);
    if (pct === 0) {
      if (cashDiscount === '' || Number(cashDiscount) === 0) {
        setDiscountOrder(null);
      } else {
        setDiscountOrder('CASH_FIRST');
      }
    } else {
      if (discountOrder === null) {
        setDiscountOrder('PERCENT_FIRST');
      }
    }
  };

  const handleCashDiscountChange = (val: string) => {
    if (val === '') {
      setCashDiscount('');
      if (lossPercent === '' || Number(lossPercent) === 0) {
        setDiscountOrder(null);
      } else {
        setDiscountOrder('PERCENT_FIRST');
      }
      return;
    }
    const amt = Math.max(0, Number(val));
    setCashDiscount(amt);
    if (amt === 0) {
      if (lossPercent === '' || Number(lossPercent) === 0) {
        setDiscountOrder(null);
      } else {
        setDiscountOrder('PERCENT_FIRST');
      }
    } else {
      if (discountOrder === null) {
        setDiscountOrder('CASH_FIRST');
      }
    }
  };

  const netValue = useMemo(() => {
    const gross = eligibleAmount;
    const discPct = Number(lossPercent) || 0;
    const cashDisc = Number(cashDiscount) || 0;

    if (discountOrder === 'CASH_FIRST') {
      const subtotal = Math.max(0, gross - cashDisc);
      return Math.max(0, subtotal - (subtotal * (discPct / 100)));
    } else if (discountOrder === 'PERCENT_FIRST') {
      const subtotal = Math.max(0, gross - (gross * (discPct / 100)));
      return Math.max(0, subtotal - cashDisc);
    } else {
      if (discPct > 0) {
        return Math.max(0, gross - (gross * (discPct / 100)));
      }
      if (cashDisc > 0) {
        return Math.max(0, gross - cashDisc);
      }
      return gross;
    }
  }, [eligibleAmount, lossPercent, cashDiscount, discountOrder]);
  const delChargesVal = Number(deliveryCharges) || 0;
  const labChargesVal = Number(labourCharges) || 0;
  const totalAmount = useMemo(() => netValue + (Number(expense) || 0) + delChargesVal + labChargesVal, [netValue, expense, delChargesVal, labChargesVal]);

  const isCreditSale = paymentMethod === 'Credit / Unpaid';
  const cashPaid = isCreditSale ? (Number(paymentReceived) || 0) : totalAmount;
  const changeDue = useMemo(() => {
    return (Number(paymentReceived) || 0) - totalAmount;
  }, [paymentReceived, totalAmount]);

  // Ticket Holding Operations
  const holdTicket = () => {
    if (cart.length === 0) return;
    const ticket = {
      id: `TKT-${Date.now().toString().slice(-4)}`,
      date: new Date().toLocaleTimeString(),
      cart: [...cart],
      customerId
    };
    setHeldTickets(prev => [...prev, ticket]);
    setCart([]);
    fetchNextInvoiceNumber();
    showScanToast(`Ticket ${ticket.id} Held Successfully`, 'success');
  };

  // Complete Sale / Checkout Handler
  const handleCompleteSale = async () => {
    if (cart.length === 0) {
      alert('Cannot complete sale: Sales grid is empty!');
      return;
    }
    if (isCreditSale && !customerId) {
      alert('Customer selection is required for Credit / Unpaid sales!');
      return;
    }

    if (editingSaleId && !canEditBills) {
      alert('Access Denied: You do not have permission to edit existing bills ("Allow Bill Editing / Update" permission required).');
      return;
    }

    setIsCheckingOut(true);
    try {
      const payload = {
        items: cart.map(item => ({
          productId: item.id,
          productRecId: item.id,
          productCode: item.productCode,
          productName: item.productName,
          quantity: item.cartQuantity,
          qty: item.cartQuantity,
          unitType: item.unitType || 'PIECE',
          cartonQty: item.unitType === 'CARTON' ? item.cartQuantity : 0,
          unitPrice: item.rate,
          price: item.rate,
          totalPrice: item.netAmount,
          netAmount: item.netAmount,
          discountAmount: item.discountAmount,
          discPercent: item.discountPercent || 0,
          cashDiscount: item.cashDiscount || 0,
          grossAmount: item.grossAmount,
          discountOrder: item.discountOrder
        })),
        customerId: customerId || undefined,
        customerLocationId: selectedLocationIds.length > 0 ? selectedLocationIds[0] : (customerLocationId || undefined),
        locationIds: selectedLocationIds,
        customerLocationIds: selectedLocationIds,
        subtotal: grossTotal,
        discountAmount: itemDiscountsTotal + (eligibleAmount - netValue),
        // Sent separately so the server can compute the exact same total.
        billDiscount: Math.max(0, eligibleAmount - netValue),
        expenseAmount: Number(expense) || 0,
        taxAmount: 0,
        isDelivery,
        driverName: isDelivery ? driverName : undefined,
        driverPhone: isDelivery ? driverPhone : undefined,
        driverCnic: isDelivery ? driverCnic : undefined,
        driverAddress: isDelivery ? driverAddress : undefined,
        driverLicenseNo: isDelivery ? driverLicenseNo : undefined,
        vehicleNo: isDelivery ? vehicleNo : undefined,
        vehicleType: isDelivery ? vehicleType : undefined,
        vehicleCharges: delChargesVal,
        labourCharges: labChargesVal,
        deliveryCharges: delChargesVal,
        deliveryAddress: isDelivery ? (deliveryAddress || undefined) : undefined,
        deliveryRemarks: deliveryRemarks || undefined,
        total: totalAmount,
        paymentMethod,
        paymentReceived: cashPaid,
        finHeadId: finHeadId || undefined,
        refNumber
      };

      const url = editingSaleId
        ? `/api/sales/${editingSaleId}`
        : '/api/sales';

      const method = editingSaleId ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        const saleData = await res.json();
        const finalInvNumber = saleData.invoiceNumber || (saleData.id ? `INV-${saleData.id}` : refNumber);
        
        // Construct detailed metadata for Receipt Modal
        const selectedCust = customers.find(c => c.id === Number(customerId));
        const custName = selectedCust?.name || selectedCust?.custName || 'Walk-in Customer';
        
        const salesmanName = user?.name || '';
        
        const locNames = customerLocations
          .filter(l => selectedLocationIds.includes(l.id))
          .map(l => l.locationName);

        // Auto-Popup Receipt Modal with real database ID & history logs
        setReceiptModal({
          isOpen: true,
          autoPrint: Boolean(settings?.autoPrint),
          type: 'sale',
          data: {
            invoiceNumber: finalInvNumber,
            date: new Date().toLocaleString(),
            customerName: custName,
            locations: locNames.length > 0 ? locNames : undefined,
            salesmanName: salesmanName || undefined,
            bookerName: booker || undefined,
            paymentMethod,
            refNumber: finalInvNumber,
            isDelivery,
            driverName: isDelivery ? driverName : undefined,
            driverPhone: isDelivery ? driverPhone : undefined,
            driverCnic: isDelivery ? driverCnic : undefined,
            driverAddress: isDelivery ? driverAddress : undefined,
            driverLicenseNo: isDelivery ? driverLicenseNo : undefined,
            vehicleNo: isDelivery ? vehicleNo : undefined,
            vehicleType: isDelivery ? vehicleType : undefined,
            deliveryAddress: isDelivery ? (deliveryAddress || custName) : undefined,
            items: cart.map((item, idx) => ({
              sr: idx + 1,
              name: item.productName,
              qty: item.cartQuantity,
              rate: item.rate,
              discPercent: item.discountPercent || 0,
              cashDisc: item.cashDiscount || 0,
              netAmount: item.netAmount
            })),
            // Amounts come from the SAVED bill (the server is the source of truth,
            // e.g. it applies automatic promotions), so the receipt always
            // matches the invoice, the customer's balance and the reports.
            grossAmount: saleData.grossAmount !== undefined ? Number(saleData.grossAmount) : grossTotal + itemDiscountsTotal,
            totalDiscount: saleData.discountAmount !== undefined
              ? Math.max(0, Number(saleData.grossAmount || 0) - (Number(saleData.totalAmount || 0) - delChargesVal - labChargesVal - (Number(expense) || 0)))
              : itemDiscountsTotal + (eligibleAmount - netValue),
            deliveryCharges: delChargesVal,
            labourCharges: labChargesVal,
            netPayable: saleData.totalAmount !== undefined ? Number(saleData.totalAmount) : totalAmount,
            amountReceived: isCreditSale
              ? Number(saleData.paymentReceived ?? cashPaid) || 0
              : (Number(paymentReceived) || Number(saleData.totalAmount ?? totalAmount)),
            changeReturn: !isCreditSale && changeDue > 0 ? changeDue : 0,
            balanceDue: saleData.balanceDue !== undefined ? Number(saleData.balanceDue) : (isCreditSale ? Math.max(0, totalAmount - (Number(cashPaid) || 0)) : 0),
            storeName: settings?.storeName || 'Ammad Sanitary',
            storeAddress: settings?.storeAddress || 'Main Wholesale Market, G.T. Road',
            receiptFooter: settings?.receiptFooter || 'Thank you for your business! — Ammad Sanitary',
            historyLogs: saleData.historyLogs || historyLogs
          }
        });

        showScanToast(editingSaleId ? 'Invoice updated successfully.' : 'Sale completed successfully.', 'success');

        // If this sale was made from a saved estimate, mark that estimate converted.
        // The sale itself already succeeded, so a failure here only warns.
        if (loadedEstimate && !editingSaleId) {
          try {
            const convRes = await fetch(`/api/estimates/${loadedEstimate.id}/mark-converted`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ saleId: saleData.id })
            });
            if (!convRes.ok) {
              const err = await convRes.json().catch(() => ({}));
              alert(`Sale saved, but ${loadedEstimate.label} could not be marked converted: ${err.error || convRes.status}`);
            }
          } catch {
            alert(`Sale saved, but ${loadedEstimate.label} could not be marked converted (network error).`);
          }
        }

        // Reset Cart & Form state cleanly to fresh sale mode
        handleResetForm();

        // Real-Time Customer Balance & Bottom History Refresh
        fetchCustomers();
        if (customerId) {
          fetchCustomerBalance(Number(customerId));
          fetchBottomHistory();
        }
        fetchProducts();
      } else {
        const err = await res.json();
        alert('Transaction Error: ' + (err.error || 'Failed to complete sale'));
      }
    } catch (e) {
      console.error(e);
      alert('Network error while completing transaction.');
    } finally {
      setIsCheckingOut(false);
    }
  };

  /** Cancels (deletes) the loaded bill: stock is returned and its ledger
   *  entries are removed. A copy is kept by the server. */
  const handleCancelBill = async () => {
    if (!editingSaleId) return;
    const reason = window.prompt('Cancel this bill completely? Stock will go back and its amounts will be removed from the accounts. Reason (optional):', '');
    if (reason === null) return;
    setIsCheckingOut(true);
    try {
      const res = await fetch(`/api/sales/${editingSaleId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert('Could not cancel the bill: ' + (body.error || `server error ${res.status}`));
        return;
      }
      showScanToast(`Bill ${body.cancelled || ''} cancelled. Stock and accounts updated.`, 'success');
      handleResetForm();
      fetchCustomers();
      fetchProducts();
    } catch {
      alert('Could not cancel the bill: the server could not be reached.');
    } finally {
      setIsCheckingOut(false);
    }
  };

  // ===================== ESTIMATES / QUOTATIONS =====================
  const ESTIMATE_VALID_DAYS = 7;

  const estimateToReceipt = (est: any): ReceiptData => ({
    invoiceNumber: `EST-${est.estimateNumber}`,
    date: est.date,
    validUntil: est.validUntil || undefined,
    estimateStatus: est.status,
    customerName: est.customerRec?.custName || est.customerName || 'Walk-in Customer',
    salesmanName: est.preparedByName || undefined,
    remarks: est.remarks || undefined,
    items: (est.details || []).map((d: any, idx: number) => ({
      sr: idx + 1,
      name: d.productName,
      qty: d.qty,
      unitType: d.unitType,
      rate: d.rate,
      discPercent: d.discPercent || 0,
      cashDisc: d.cashDiscount || 0,
      netAmount: d.netAmount
    })),
    grossAmount: est.grossAmount,
    totalDiscount: est.discountAmount,
    deliveryCharges: est.deliveryCharges,
    labourCharges: est.labourCharges,
    miscCharges: est.miscCharges,
    netPayable: est.totalAmount,
    storeName: settings?.storeName || 'Ammad Sanitary',
    storeAddress: settings?.storeAddress || 'Main Wholesale Market, G.T. Road',
    receiptFooter: settings?.receiptFooter || 'Thank you for your business! — Ammad Sanitary'
  });

  const handleSaveEstimate = async () => {
    if (cart.length === 0) {
      alert('Cannot save estimate: Sales grid is empty!');
      return;
    }
    setIsSavingEstimate(true);
    try {
      const validUntil = new Date();
      validUntil.setDate(validUntil.getDate() + ESTIMATE_VALID_DAYS);
      const payload = {
        items: cart.map(item => ({
          productRecId: item.id,
          productCode: item.productCode,
          productName: item.productName,
          unitType: item.unitType || 'PIECE',
          qty: item.cartQuantity,
          rate: item.rate,
          discPercent: item.discountPercent || 0,
          cashDiscount: item.cashDiscount || 0,
          discountOrder: item.discountOrder || null
        })),
        customerId: customerId || undefined,
        billDiscount: Math.max(0, eligibleAmount - netValue),
        deliveryCharges: delChargesVal,
        labourCharges: labChargesVal,
        miscCharges: Number(expense) || 0,
        remarks: remarks || undefined,
        validUntil: validUntil.toISOString()
      };
      const url = loadedEstimate
        ? `/api/estimates/${loadedEstimate.id}`
        : '/api/estimates';
      const res = await fetch(url, {
        method: loadedEstimate ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert('Estimate Error: ' + (data.error || 'Failed to save estimate'));
        return;
      }
      setReceiptModal({ isOpen: true, type: 'estimate', data: estimateToReceipt(data) });
      showScanToast(`${loadedEstimate ? 'Updated' : 'Saved'} estimate EST-${data.estimateNumber}. No stock was deducted.`, 'success');
      handleResetForm();
    } catch (e) {
      console.error(e);
      alert('Network error while saving estimate.');
    } finally {
      setIsSavingEstimate(false);
    }
  };

  const fetchEstimates = async (status = estimatesStatusFilter, q = estimatesSearch) => {
    setEstimatesLoading(true);
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (q.trim()) params.set('q', q.trim());
      const res = await fetch(`/api/estimates?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) setEstimatesList(await res.json());
    } catch (e) {
      console.error('Failed to fetch estimates', e);
    } finally {
      setEstimatesLoading(false);
    }
  };

  const openEstimatesModal = () => {
    setShowEstimatesModal(true);
    fetchEstimates();
  };

  const fetchEstimateById = async (id: number) => {
    const res = await fetch(`/api/estimates/${id}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Estimate not found');
    return data;
  };

  const handlePrintEstimate = async (id: number) => {
    try {
      const est = await fetchEstimateById(id);
      setReceiptModal({ isOpen: true, type: 'estimate', data: estimateToReceipt(est) });
    } catch (e: any) {
      alert(e.message);
    }
  };

  const handleLoadEstimate = async (id: number) => {
    if (cart.length > 0 && !window.confirm('This will replace the items currently in the grid. Continue?')) return;
    try {
      const est = await fetchEstimateById(id);
      if (est.status !== 'OPEN') {
        alert(`EST-${est.estimateNumber} is ${String(est.status).toLowerCase()} and cannot be loaded.`);
        return;
      }
      const missing: string[] = [];
      const mappedCart: CartItem[] = (est.details || []).map((d: any) => {
        const prod = products.find(p => p.id === d.productRecId);
        if (!prod) missing.push(d.productName);
        const packSize = Number(prod?.packSize || 1);
        const grossAmount = Number(d.grossAmount) || d.qty * d.rate;
        const netAmount = Number(d.netAmount);
        return {
          ...(prod || {
            id: d.productRecId,
            productCode: d.productCode || '',
            barCode: '',
            productName: d.productName,
            salePrice: d.rate,
            packSize: 1,
            baseUom: 'Pcs',
            bulkUom: 'Pack',
            currentStock: 0
          }),
          // Quoted values win over current product prices.
          cartQuantity: d.qty,
          unitType: d.unitType === 'CARTON' ? 'CARTON' : 'PIECE',
          priceMode: cartPriceMode,
          cartonQty: d.unitType === 'CARTON' ? d.qty : 0,
          totalQty: d.qty * packSize,
          rate: d.rate,
          grossAmount,
          discountPercent: d.discPercent || 0,
          cashDiscount: d.cashDiscount || 0,
          discountOrder: d.discountOrder || null,
          discountAmount: Math.max(0, grossAmount - netAmount),
          netAmount,
          bonusQty: 0
        } as CartItem;
      });

      handleResetForm();
      setCart(mappedCart);
      setCustomerId(est.customerRecId || '');
      setRemarks(est.remarks || '');
      setDeliveryCharges(est.deliveryCharges || '');
      setLabourCharges(est.labourCharges || '');
      setExpense(est.miscCharges || 0);
      // Re-apply any bill-level discount as a cash discount on the bill.
      const itemsNet = mappedCart.reduce((s, i) => s + i.netAmount, 0);
      const billDisc = Math.round((itemsNet - (est.totalAmount - (est.deliveryCharges || 0) - (est.labourCharges || 0) - (est.miscCharges || 0))) * 100) / 100;
      if (billDisc > 0) {
        setCashDiscount(billDisc);
        setDiscountOrder('CASH_FIRST');
      }
      setLoadedEstimate({ id: est.id, label: `EST-${est.estimateNumber}` });
      setShowEstimatesModal(false);
      showScanToast(`Loaded EST-${est.estimateNumber} (${mappedCart.length} items)`, 'success');
      if (missing.length > 0) {
        alert(`These products no longer exist in the product list and may fail at checkout:\n- ${missing.join('\n- ')}`);
      }
    } catch (e: any) {
      alert(e.message);
    }
  };

  const handleCancelEstimate = async (id: number, label: string) => {
    if (!window.confirm(`Cancel ${label}? It will stay in the list as Cancelled.`)) return;
    try {
      const res = await fetch(`/api/estimates/${id}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || 'Failed to cancel estimate');
        return;
      }
      if (loadedEstimate?.id === id) setLoadedEstimate(null);
      fetchEstimates();
    } catch {
      alert('Network error while cancelling estimate.');
    }
  };

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          custName: newCustomer.name,
          phone: newCustomer.phone,
          openingBalance: newCustomer.initialBalance ? Number(newCustomer.initialBalance) : 0
        })
      });
      if (res.ok) {
        const data = await res.json();
        setShowAddCustomerModal(false);
        setNewCustomer({ name: '', phone: '', initialBalance: '' });
        fetchCustomers(data.id);
      } else {
        const err = await res.json().catch(() => ({}));
        alert('Could not add customer: ' + (err.error || `server error ${res.status}`));
      }
    } catch (e) {
      console.error(e);
      alert('Could not add customer: the server could not be reached.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 42px)', background: '#f1f5f9', fontFamily: 'Inter, system-ui, sans-serif', overflow: 'hidden', padding: '4px' }}>
      
      {/* SCAN TOAST ALERT */}
      {scanToast && (
        <div style={{
          position: 'fixed', top: '12px', right: '12px', zIndex: 9999,
          background: scanToast.type === 'success' ? '#10b981' : '#ef4444',
          color: '#fff', padding: '6px 14px', borderRadius: '4px', fontSize: '11px',
          fontWeight: 700, boxShadow: '0 4px 12px rgba(0,0,0,0.15)', display: 'flex', alignItems: 'center', gap: '6px'
        }}>
          <Barcode size={14} /> {scanToast.message}
        </div>
      )}

      {/* HIDDEN PRINTABLE RECEIPT COMPONENT */}
      {printData && (
        <div style={{ display: 'none' }}>
          <Receipt data={printData} />
        </div>
      )}

      {/* ========================================================================= */}
      {/* MAIN 3-PANE POS LAYOUT (LEFT SIDEBAR | CENTER GRID | RIGHT SUMMARY & HISTORY) */}
      {/* ========================================================================= */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: isSidebarOpen ? '230px 1fr 290px' : '32px 1fr 290px',
        gap: '6px',
        height: '100%',
        minHeight: 0,
        transition: 'grid-template-columns 0.2s ease'
      }}>

        {/* LEFT PANE: PRODUCT LIST SIDEBAR WITH BI-DIRECTIONAL TOGGLE */}
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          background: '#ffffff',
          border: '1px solid #cbd5e1',
          borderRadius: '4px',
          overflow: 'hidden'
        }}>
          {isSidebarOpen ? (
            /* EXPANDED PRODUCT LIST VIEW */
            <>
              <div style={{ padding: '6px 8px', background: '#0f172a', color: '#f8fafc', fontSize: '11px', fontWeight: 700, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Products List ({filteredProducts.length})</span>
                <button
                  onClick={() => setIsSidebarOpen(false)}
                  title="Collapse Product List Sidebar"
                  style={{ background: 'none', border: 'none', color: '#cbd5e1', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center' }}
                >
                  <ChevronLeft size={16} />
                </button>
              </div>

              <div style={{ padding: '4px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
                <div style={{ position: 'relative' }}>
                  <Search size={12} style={{ position: 'absolute', left: '6px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                  <input
                    type="text"
                    placeholder="Search Product / Code / Barcode..."
                    value={productSearchQuery}
                    onChange={e => setProductSearchQuery(e.target.value)}
                    style={{ width: '100%', padding: '4px 6px 4px 22px', fontSize: '10px', border: '1px solid #cbd5e1', borderRadius: '3px', outline: 'none' }}
                  />
                </div>
              </div>

              {/* FULL HEIGHT PRODUCT CARDS LIST */}
              <div style={{ flex: 1, overflowY: 'auto', padding: '4px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                {filteredProducts.map(prod => (
                  <div
                    key={prod.id}
                    onClick={() => addProductToCart(prod)}
                    style={{
                      padding: '5px 6px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '3px',
                      cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '2px', transition: 'background 0.1s'
                    }}
                    onMouseEnter={e => e.currentTarget.style.background = '#e0f2fe'}
                    onMouseLeave={e => e.currentTarget.style.background = '#f8fafc'}
                  >
                    <div style={{ fontWeight: 700, fontSize: '11px', color: '#0f172a', lineHeight: '1.2' }}>{prod.productName}</div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '10px', color: '#64748b' }}>
                      <span>Rs. {(prod.salePrice || 0).toLocaleString()}</span>
                      <span style={{ fontWeight: 700, color: (prod.currentStock || 0) > 0 ? '#16a34a' : '#dc2626' }}>
                        Stk: {prod.currentStock || 0}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            /* COLLAPSED PINNED STRIP WITH RE-EXPAND BUTTON */
            <div
              onClick={() => setIsSidebarOpen(true)}
              title="Click to Expand Product List Sidebar"
              style={{
                height: '100%', background: '#0f172a', display: 'flex', flexDirection: 'column',
                alignItems: 'center', paddingTop: '8px', cursor: 'pointer'
              }}
            >
              <button
                onClick={(e) => { e.stopPropagation(); setIsSidebarOpen(true); }}
                title="Expand Products List"
                style={{ background: '#0284c7', border: 'none', color: '#ffffff', padding: '6px 4px', borderRadius: '3px', cursor: 'pointer' }}
              >
                <ChevronRight size={18} />
              </button>
              <div style={{ writingMode: 'vertical-rl', textTransform: 'uppercase', fontSize: '10px', fontWeight: 800, color: '#38bdf8', marginTop: '16px', letterSpacing: '1.5px' }}>
                Products Sidebar
              </div>
            </div>
          )}
        </div>

        {/* CENTER PANE: HEADER & SALES DETAIL GRID */}
        <div style={{ display: 'flex', flexDirection: 'column', background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '4px', overflow: 'hidden' }}>
          
          {/* CENTER TOP HEADER FORM (Compact 2 Rows x 4 Columns) */}
          <div style={{ padding: '6px 8px', background: '#f8fafc', borderBottom: '1px solid #cbd5e1', display: 'flex', flexDirection: 'column', gap: '4px' }}>
            
            {/* ROW 1: Customer, Salesman, Booker, Ref# */}
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: '6px' }}>
              
              {/* Customer Searchable Select */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1px' }}>
                  <label style={{ fontSize: '10px', fontWeight: 700, color: '#334155' }}>Customer *</label>
                  <button onClick={() => setShowAddCustomerModal(true)} style={{ background: 'none', border: 'none', color: '#0284c7', fontSize: '9px', fontWeight: 700, cursor: 'pointer', padding: 0 }}>
                    + New
                  </button>
                </div>
                <select
                  value={customerId}
                  onChange={e => setCustomerId(e.target.value === '' ? '' : Number(e.target.value))}
                  disabled={isInvoiceLocked}
                  style={{ 
                    width: '100%', height: '26px', padding: '2px 4px', fontSize: '11px', fontWeight: 600, 
                    border: '1px solid #cbd5e1', borderRadius: '3px', outline: 'none',
                    background: isInvoiceLocked ? '#e2e8f0' : '#ffffff',
                    color: isInvoiceLocked ? '#64748b' : '#0f172a',
                    cursor: isInvoiceLocked ? 'not-allowed' : 'default'
                  }}
                  title={isInvoiceLocked ? "Customer selector locked for loaded invoice" : "Select customer"}
                >
                  <option value="">Walk-in Customer</option>
                  {customers.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name || c.custName} - Balance: Rs. {(c.CurrentBalance !== undefined ? c.CurrentBalance : (c.liveBalance || 0)).toLocaleString()}
                    </option>
                  ))}
                </select>
                {customerBalance !== null && customerId !== '' && (
                  <div style={{ fontSize: '9px', fontWeight: 700, color: customerBalance > 0 ? '#dc2626' : '#16a34a', marginTop: '1px' }}>
                    Bal: Rs. {Math.abs(customerBalance).toLocaleString()} {customerBalance > 0 ? '(Dr)' : '(Cr)'}
                  </div>
                )}
              </div>

              {/* Salesman */}
              <div>
                <label style={{ fontSize: '10px', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '1px' }}>Salesman</label>
                <div style={{
                  width: '100%',
                  height: '26px',
                  padding: '4px 6px',
                  fontSize: '11px',
                  fontWeight: 600,
                  border: '1px solid #cbd5e1',
                  borderRadius: '3px',
                  background: '#e2e8f0',
                  color: '#475569',
                  display: 'flex',
                  alignItems: 'center'
                }}>
                  {user?.name || 'Not Logged In'}
                </div>
              </div>

              {/* Booker */}
              <div>
                <label style={{ fontSize: '10px', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '1px' }}>Booker</label>
                <input
                  type="text"
                  value={booker}
                  onChange={e => setBooker(e.target.value)}
                  placeholder="Booker Name"
                  style={{ width: '100%', height: '26px', padding: '2px 6px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '3px', outline: 'none' }}
                />
              </div>

              {/* Ref# with Search Lookup */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1px' }}>
                  <label style={{ fontSize: '10px', fontWeight: 700, color: '#334155' }}>Ref / Invoice #</label>
                  {editingSaleId && (
                    <span style={{ fontSize: '9px', fontWeight: 800, color: '#0284c7', background: '#e0f2fe', padding: '1px 4px', borderRadius: '3px' }}>
                      EDIT MODE (INV-{editingSaleId})
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '2px' }}>
                  <input
                    type="text"
                    value={refNumber}
                    onChange={e => setRefNumber(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSearchInvoice();
                      }
                    }}
                    placeholder="Search e.g. INV-346"
                    style={{
                      width: '100%', height: '26px', padding: '2px 6px', fontSize: '11px', fontWeight: 600,
                      border: '1px solid #cbd5e1', borderRadius: '3px', outline: 'none'
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => handleSearchInvoice()}
                    title="Search Invoice by Ref #"
                    style={{
                      height: '26px', padding: '0 8px', background: '#0284c7', color: '#ffffff',
                      border: 'none', borderRadius: '3px', cursor: 'pointer', display: 'flex', alignItems: 'center'
                    }}
                  >
                    <Search size={13} />
                  </button>
                </div>
              </div>
            </div>

            {/* ROW 2: Sale Date, Credit Till Date, Ship To, Remarks */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 2fr', gap: '6px' }}>
              <div>
                <label style={{ fontSize: '10px', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '1px' }}>Sale Date</label>
                <input
                  type="date"
                  value={saleDate}
                  onChange={e => setSaleDate(e.target.value)}
                  style={{ width: '100%', height: '26px', padding: '2px 4px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '3px', outline: 'none' }}
                />
              </div>

              <div>
                <label style={{ fontSize: '10px', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '1px' }}>Credit Till</label>
                <input
                  type="date"
                  value={creditTillDate}
                  onChange={e => setCreditTillDate(e.target.value)}
                  style={{ width: '100%', height: '26px', padding: '2px 4px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '3px', outline: 'none' }}
                />
              </div>

              <div style={{ minWidth: '150px' }}>
                <label style={{ fontSize: '10px', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '1px' }}>
                  Delivery Locations {selectedLocationIds.length > 0 && `(${selectedLocationIds.length})`}
                </label>
                {!customerId ? (
                  <div style={{ fontSize: '10px', color: '#94a3b8', fontStyle: 'italic', height: '26px', display: 'flex', alignItems: 'center' }}>
                    Select customer first
                  </div>
                ) : customerLocations.length === 0 ? (
                  <div style={{ fontSize: '10px', color: '#94a3b8', fontStyle: 'italic', height: '26px', display: 'flex', alignItems: 'center' }}>
                    No saved locations
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px', maxHeight: '54px', overflowY: 'auto', padding: '1px' }}>
                    {customerLocations.map(loc => {
                      const isSelected = selectedLocationIds.includes(loc.id);
                      return (
                        <button
                          key={loc.id}
                          type="button"
                          onClick={() => {
                            if (isSelected) {
                              setSelectedLocationIds(selectedLocationIds.filter(id => id !== loc.id));
                            } else {
                              setSelectedLocationIds([...selectedLocationIds, loc.id]);
                            }
                          }}
                          style={{
                            padding: '2px 6px',
                            fontSize: '10px',
                            fontWeight: 600,
                            borderRadius: '10px',
                            border: isSelected ? '1px solid #0284c7' : '1px solid #cbd5e1',
                            background: isSelected ? '#e0f2fe' : '#ffffff',
                            color: isSelected ? '#0369a1' : '#475569',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '3px',
                            height: '22px'
                          }}
                        >
                          {isSelected && <span style={{ fontWeight: 800 }}>✓</span>}
                          {loc.locationName}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <label style={{ fontSize: '10px', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '1px' }}>Remarks</label>
                <input
                  type="text"
                  value={remarks}
                  onChange={e => setRemarks(e.target.value)}
                  placeholder="Order notes / comments..."
                  style={{ width: '100%', height: '26px', padding: '2px 6px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '3px', outline: 'none' }}
                />
              </div>
            </div>
          </div>

          {/* MAIN SALES DETAIL GRID (CENTER PANE) */}
          <div style={{ flex: 1, overflow: 'auto', position: 'relative' }} ref={autocompleteRef}>
            {/* PRICE MODE TOGGLE BAR */}
            <div style={{ background: '#0f172a', padding: '6px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #334155' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '11px', fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Price Mode:</span>
                <button
                  type="button"
                  onClick={() => handleToggleGlobalPriceMode('RETAIL')}
                  style={{
                    padding: '3px 12px',
                    fontSize: '11px',
                    fontWeight: 800,
                    borderRadius: '4px',
                    border: 'none',
                    background: cartPriceMode === 'RETAIL' ? '#3b82f6' : '#1e293b',
                    color: '#ffffff',
                    cursor: 'pointer',
                    boxShadow: cartPriceMode === 'RETAIL' ? '0 2px 8px rgba(59, 130, 246, 0.4)' : 'none'
                  }}
                >
                  🔘 Retail Price
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleGlobalPriceMode('WHOLESALE')}
                  style={{
                    padding: '3px 12px',
                    fontSize: '11px',
                    fontWeight: 800,
                    borderRadius: '4px',
                    border: 'none',
                    background: cartPriceMode === 'WHOLESALE' ? '#10b981' : '#1e293b',
                    color: '#ffffff',
                    cursor: 'pointer',
                    boxShadow: cartPriceMode === 'WHOLESALE' ? '0 2px 8px rgba(16, 185, 129, 0.4)' : 'none'
                  }}
                >
                  ⚪ Wholesale Price
                </button>
              </div>
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px', textAlign: 'left' }}>
              <thead style={{ position: 'sticky', top: 0, background: '#1e293b', color: '#ffffff', zIndex: 10 }}>
                <tr>
                  <th style={{ padding: '6px 4px', width: '35px', textAlign: 'center', borderRight: '1px solid #334155' }}>Sr#</th>
                  <th style={{ padding: '6px 6px', width: '90px', borderRight: '1px solid #334155' }}>Bar Code</th>
                  <th style={{ padding: '6px 6px', borderRight: '1px solid #334155', minWidth: '220px' }}>Item Name (Search / Select)</th>
                  <th style={{ padding: '6px 4px', width: '65px', textAlign: 'center', borderRight: '1px solid #334155' }}>Unit</th>
                  <th style={{ padding: '6px 4px', width: '55px', textAlign: 'center', borderRight: '1px solid #334155' }}>Qty</th>
                  <th style={{ padding: '6px 4px', width: '55px', textAlign: 'center', borderRight: '1px solid #334155' }}>Total Qty</th>
                  <th style={{ padding: '6px 6px', width: '75px', textAlign: 'right', borderRight: '1px solid #334155' }}>Rate (Rs)</th>
                  <th style={{ padding: '6px 6px', width: '80px', textAlign: 'right', borderRight: '1px solid #334155' }}>Gross Amt</th>
                  <th style={{ padding: '6px 4px', width: '55px', textAlign: 'center', borderRight: '1px solid #334155' }}>Disc %</th>
                  <th style={{ padding: '6px 4px', width: '75px', textAlign: 'center', borderRight: '1px solid #334155' }}>Cash Disc (Rs)</th>
                  <th style={{ padding: '6px 6px', width: '85px', textAlign: 'right', borderRight: '1px solid #334155' }}>Net Amt</th>
                  <th style={{ padding: '6px 4px', width: '40px', textAlign: 'center' }}>Act</th>
                </tr>
              </thead>

              <tbody>
                {cart.map((item, idx) => (
                  <tr
                    key={idx}
                    onClick={() => setSelectedCartRowIndex(idx)}
                    style={{
                      borderBottom: '1px solid #e2e8f0',
                      background: selectedCartRowIndex === idx ? '#e0f2fe' : (idx % 2 === 0 ? '#ffffff' : '#f8fafc'),
                      cursor: 'pointer'
                    }}
                  >
                    <td style={{ padding: '4px', textAlign: 'center', fontWeight: 600, color: '#64748b' }}>{idx + 1}</td>

                    <td style={{ padding: '2px 4px' }}>
                      <input
                        type="text"
                        value={item.barCode || ''}
                        onChange={e => updateCartRow(idx, 'barCode', e.target.value)}
                        onFocus={() => setSelectedCartRowIndex(idx)}
                        style={{ width: '100%', height: '24px', padding: '2px 4px', fontSize: '11px', fontFamily: 'monospace', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                      />
                    </td>

                    <td style={{ padding: '2px 4px', position: 'relative' }}>
                      <input
                        type="text"
                        value={activeAutocompleteRow === idx ? autocompleteText : item.productName}
                        onFocus={() => { setActiveAutocompleteRow(idx); setAutocompleteText(item.productName); setSelectedCartRowIndex(idx); }}
                        onChange={e => {
                          setAutocompleteText(e.target.value);
                          updateCartRow(idx, 'productName', e.target.value);
                        }}
                        style={{ width: '100%', height: '24px', padding: '2px 4px', fontSize: '11px', fontWeight: 600, border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                      />

                      {item.appliedPromoName && (
                        <div style={{ fontSize: '9px', fontWeight: 800, color: '#15803d', background: '#dcfce7', border: '1px solid #86efac', borderRadius: '3px', padding: '1px 5px', marginTop: '2px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                          ✨ {item.appliedPromoName} Applied
                          {item.bonusQty ? ` (+${item.bonusQty} Free)` : ''}
                        </div>
                      )}

                      {activeAutocompleteRow === idx && (
                        <div style={{
                          position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 100,
                          background: '#ffffff', border: '1px solid #0284c7', borderRadius: '3px',
                          boxShadow: '0 4px 12px rgba(0,0,0,0.15)', maxHeight: '180px', overflowY: 'auto'
                        }}>
                          {autocompleteMatchingProducts.map(p => (
                            <div
                              key={p.id}
                              onClick={() => selectProductForGridRow(p, idx)}
                              style={{ padding: '4px 8px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '10px', display: 'flex', justifyContent: 'space-between' }}
                              onMouseEnter={e => e.currentTarget.style.background = '#e0f2fe'}
                              onMouseLeave={e => e.currentTarget.style.background = '#ffffff'}
                            >
                              <span style={{ fontWeight: 600 }}>{p.productName}</span>
                              <span style={{ color: '#0284c7' }}>Rs. {(p.salePrice || 0).toLocaleString()}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>

                    <td style={{ padding: '2px 4px', textAlign: 'center' }}>
                      <button
                        type="button"
                        onClick={() => updateCartRow(idx, 'unitType', item.unitType === 'CARTON' ? 'PIECE' : 'CARTON')}
                        style={{
                          padding: '2px 6px',
                          fontSize: '10px',
                          fontWeight: 800,
                          borderRadius: '3px',
                          border: item.unitType === 'CARTON' ? '1px solid #10b981' : '1px solid #94a3b8',
                          background: item.unitType === 'CARTON' ? '#d1fae5' : '#f1f5f9',
                          color: item.unitType === 'CARTON' ? '#047857' : '#475569',
                          cursor: 'pointer'
                        }}
                      >
                        {item.unitType === 'CARTON' ? 'Carton' : 'Piece'}
                      </button>
                    </td>

                    <td style={{ padding: '2px 4px' }}>
                      <input
                        type="number"
                        min="1"
                        value={item.cartQuantity}
                        onChange={e => {
                          const val = e.target.value;
                          updateCartRow(idx, 'cartQuantity', val === '' ? '' : Number(val));
                        }}
                        onFocus={e => {
                          e.target.select();
                          setSelectedCartRowIndex(idx);
                        }}
                        onBlur={e => {
                          if (e.target.value === '' || Number(e.target.value) <= 0) {
                            updateCartRow(idx, 'cartQuantity', 1);
                          }
                        }}
                        style={{ width: '100%', height: '24px', textAlign: 'center', fontSize: '11px', fontWeight: 700, border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                      />
                    </td>

                    <td style={{ padding: '2px 4px' }}>
                      <input
                        type="number"
                        min="1"
                        value={item.totalQty}
                        onChange={e => {
                          const val = e.target.value;
                          updateCartRow(idx, 'totalQty', val === '' ? '' : Number(val));
                        }}
                        onFocus={e => {
                          e.target.select();
                          setSelectedCartRowIndex(idx);
                        }}
                        onBlur={e => {
                          if (e.target.value === '' || Number(e.target.value) <= 0) {
                            updateCartRow(idx, 'totalQty', 1);
                          }
                        }}
                        style={{ width: '100%', height: '24px', textAlign: 'center', fontSize: '11px', fontWeight: 600, border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                      />
                    </td>

                    <td style={{ padding: '2px 4px' }}>
                      <input
                        type="number"
                        step="0.01"
                        value={item.rate}
                        onChange={e => {
                          const val = e.target.value;
                          updateCartRow(idx, 'rate', val === '' ? '' : Number(val));
                        }}
                        onFocus={e => {
                          e.target.select();
                          setSelectedCartRowIndex(idx);
                        }}
                        onBlur={e => {
                          if (e.target.value === '') {
                            updateCartRow(idx, 'rate', 0);
                          }
                        }}
                        style={{ width: '100%', height: '24px', textAlign: 'right', fontSize: '11px', fontWeight: 600, border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                      />
                    </td>

                    <td style={{ padding: '2px 4px' }}>
                      <input
                        type="number"
                        step="0.01"
                        value={item.grossAmount}
                        onChange={e => {
                          const val = e.target.value;
                          updateCartRow(idx, 'grossAmount', val === '' ? '' : Number(val));
                        }}
                        onFocus={e => {
                          e.target.select();
                          setSelectedCartRowIndex(idx);
                        }}
                        onBlur={e => {
                          if (e.target.value === '') {
                            updateCartRow(idx, 'grossAmount', 0);
                          }
                        }}
                        style={{ width: '100%', height: '24px', textAlign: 'right', fontSize: '11px', fontWeight: 700, border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                      />
                    </td>

                    <td style={{ padding: '2px 4px' }}>
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={item.discountPercent || ''}
                        onChange={e => {
                          const val = e.target.value;
                          updateCartRow(idx, 'discountPercent', val === '' ? 0 : Number(val));
                        }}
                        onFocus={e => {
                          e.target.select();
                          setSelectedCartRowIndex(idx);
                        }}
                        onBlur={e => {
                          if (e.target.value === '') {
                            updateCartRow(idx, 'discountPercent', 0);
                          }
                        }}
                        style={{ width: '100%', height: '24px', textAlign: 'center', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                      />
                    </td>

                    <td style={{ padding: '2px 4px' }}>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.cashDiscount || ''}
                        onChange={e => {
                          const val = e.target.value;
                          updateCartRow(idx, 'cashDiscount', val === '' ? 0 : Number(val));
                        }}
                        onFocus={e => {
                          e.target.select();
                          setSelectedCartRowIndex(idx);
                        }}
                        onBlur={e => {
                          if (e.target.value === '') {
                            updateCartRow(idx, 'cashDiscount', 0);
                          }
                        }}
                        placeholder="0"
                        style={{ width: '100%', height: '24px', textAlign: 'right', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                      />
                    </td>

                    <td style={{ padding: '2px 4px' }}>
                      <input
                        type="number"
                        step="0.01"
                        disabled
                        value={item.netAmount}
                        style={{ width: '100%', height: '24px', textAlign: 'right', fontSize: '11px', fontWeight: 800, border: '1px solid #93c5fd', borderRadius: '2px', outline: 'none', background: '#eff6ff', color: '#1e40af' }}
                      />
                    </td>

                    <td style={{ padding: '2px 4px', textAlign: 'center' }}>
                      <button onClick={() => removeCartRow(idx)} style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', padding: '2px' }}>
                        <Trash2 size={12} />
                      </button>
                    </td>
                  </tr>
                ))}

                {/* BOTTOM NEW ENTRY ROW */}
                <tr style={{ background: '#ecfdf5', borderTop: '2px solid #10b981' }}>
                  <td style={{ padding: '4px', textAlign: 'center', fontWeight: 700, color: '#10b981' }}>+</td>
                  <td style={{ padding: '2px 4px' }}>
                    <input
                      type="text"
                      placeholder="Bar Code..."
                      value={activeAutocompleteRow === 'NEW' ? autocompleteText : ''}
                      onFocus={() => { setActiveAutocompleteRow('NEW'); setAutocompleteText(''); }}
                      onChange={e => setAutocompleteText(e.target.value)}
                      style={{ width: '100%', height: '24px', padding: '2px 4px', fontSize: '11px', fontFamily: 'monospace', border: '1px solid #10b981', borderRadius: '2px', outline: 'none', background: '#ffffff' }}
                    />
                  </td>
                  <td style={{ padding: '2px 4px', position: 'relative' }}>
                    <input
                      type="text"
                      placeholder="Type Item Name to Add..."
                      value={activeAutocompleteRow === 'NEW' ? autocompleteText : ''}
                      onFocus={() => { setActiveAutocompleteRow('NEW'); setAutocompleteText(''); }}
                      onChange={e => setAutocompleteText(e.target.value)}
                      style={{ width: '100%', height: '24px', padding: '2px 4px', fontSize: '11px', fontWeight: 600, border: '1px solid #10b981', borderRadius: '2px', outline: 'none', background: '#ffffff' }}
                    />

                    {activeAutocompleteRow === 'NEW' && (
                      <div style={{
                        position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 100,
                        background: '#ffffff', border: '1px solid #10b981', borderRadius: '3px',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.15)', maxHeight: '180px', overflowY: 'auto'
                      }}>
                        {autocompleteMatchingProducts.map(p => (
                          <div
                            key={p.id}
                            onClick={() => selectProductForGridRow(p, 'NEW')}
                            style={{ padding: '4px 8px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '10px', display: 'flex', justifyContent: 'space-between' }}
                            onMouseEnter={e => e.currentTarget.style.background = '#d1fae5'}
                            onMouseLeave={e => e.currentTarget.style.background = '#ffffff'}
                          >
                            <span style={{ fontWeight: 600 }}>{p.productName} ({p.barCode || p.productCode})</span>
                            <span style={{ color: '#059669' }}>Rs. {(p.salePrice || 0).toLocaleString()}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '2px 4px' }}><input type="text" disabled placeholder="1" style={{ width: '100%', height: '24px', textAlign: 'center', fontSize: '11px', border: '1px solid #a7f3d0', borderRadius: '2px', background: '#f0fdf4' }} /></td>
                  <td style={{ padding: '2px 4px' }}><input type="text" disabled placeholder="1" style={{ width: '100%', height: '24px', textAlign: 'center', fontSize: '11px', border: '1px solid #a7f3d0', borderRadius: '2px', background: '#f0fdf4' }} /></td>
                  <td style={{ padding: '2px 4px' }}><input type="text" disabled placeholder="Rate" style={{ width: '100%', height: '24px', textAlign: 'right', fontSize: '11px', border: '1px solid #a7f3d0', borderRadius: '2px', background: '#f0fdf4' }} /></td>
                  <td style={{ padding: '2px 4px' }}><input type="text" disabled placeholder="Gross" style={{ width: '100%', height: '24px', textAlign: 'right', fontSize: '11px', border: '1px solid #a7f3d0', borderRadius: '2px', background: '#f0fdf4' }} /></td>
                  <td style={{ padding: '2px 4px' }}><input type="text" disabled placeholder="0%" style={{ width: '100%', height: '24px', textAlign: 'center', fontSize: '11px', border: '1px solid #a7f3d0', borderRadius: '2px', background: '#f0fdf4' }} /></td>
                  <td style={{ padding: '2px 4px' }}><input type="text" disabled placeholder="0" style={{ width: '100%', height: '24px', textAlign: 'right', fontSize: '11px', border: '1px solid #a7f3d0', borderRadius: '2px', background: '#f0fdf4' }} /></td>
                  <td style={{ padding: '2px 4px' }}><input type="text" disabled placeholder="Net" style={{ width: '100%', height: '24px', textAlign: 'right', fontSize: '11px', border: '1px solid #a7f3d0', borderRadius: '2px', background: '#f0fdf4' }} /></td>
                  <td style={{ padding: '2px 4px', textAlign: 'center', fontSize: '10px', color: '#059669', fontWeight: 700 }}>Auto</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* RIGHT PANE: SALES SUMMARY, FINANCIAL HEADS, AND HISTORICAL PANEL */}
        <div style={{ display: 'flex', flexDirection: 'column', background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '4px', overflow: 'hidden' }}>
          
          <div style={{ padding: '6px 8px', background: '#0f172a', color: '#ffffff', fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Sale Summary
          </div>

          <div style={{ flex: 1, padding: '6px', display: 'flex', flexDirection: 'column', gap: '4px', overflowY: 'auto', background: '#f8fafc' }}>
            
            {/* GROSS AMOUNT */}
            <div style={{ background: '#ffffff', padding: '3px 6px', border: '1px solid #e2e8f0', borderRadius: '3px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '9px', fontWeight: 700, color: '#64748b' }}>Gross Amount</span>
              <span style={{ fontSize: '11px', fontWeight: 800, color: '#0f172a' }}>Rs. {grossTotal.toLocaleString()}</span>
            </div>

            {/* LOSS % AND CASH DISCOUNT (RS) */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
              <div style={{ background: '#ffffff', padding: '3px', border: '1px solid #e2e8f0', borderRadius: '3px' }}>
                <label style={{ fontSize: '9px', fontWeight: 700, color: '#64748b', display: 'block', marginBottom: '1px' }}>Loss / Disc %</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={lossPercent}
                  onChange={e => handleLossPercentChange(e.target.value)}
                  onFocus={e => e.target.select()}
                  onBlur={e => { if (e.target.value === '') handleLossPercentChange(''); }}
                  placeholder="0%"
                  style={{ width: '100%', height: '20px', padding: '2px 4px', fontSize: '10px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                />
              </div>

              <div style={{ background: '#ffffff', padding: '3px', border: '1px solid #e2e8f0', borderRadius: '3px' }}>
                <label style={{ fontSize: '9px', fontWeight: 700, color: '#0284c7', display: 'block', marginBottom: '1px' }}>Cash Disc (Rs)</label>
                <input
                  type="number"
                  min="0"
                  value={cashDiscount}
                  onChange={e => handleCashDiscountChange(e.target.value)}
                  onFocus={e => e.target.select()}
                  onBlur={e => { if (e.target.value === '') handleCashDiscountChange(''); }}
                  placeholder="0.00"
                  style={{ width: '100%', height: '20px', padding: '2px 4px', fontSize: '10px', fontWeight: 700, border: '1px solid #0284c7', borderRadius: '2px', outline: 'none' }}
                />
              </div>
            </div>

            {discountOrder && (
              <div style={{ fontSize: '9px', color: '#64748b', fontStyle: 'italic', textAlign: 'right', marginTop: '-2px', marginBottom: '1px' }}>
                <span className="text-[10px] text-gray-400">
                  Order: {discountOrder === 'PERCENT_FIRST' ? '% applied first' : 'Cash (Rs) applied first'}
                </span>
              </div>
            )}

            {/* NET VALUE */}
            <div style={{ background: '#ffffff', padding: '3px 6px', border: '1px solid #e2e8f0', borderRadius: '3px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '9px', fontWeight: 700, color: '#64748b' }}>Net Value</span>
              <span style={{ fontSize: '11px', fontWeight: 800, color: '#0284c7' }}>Rs. {netValue.toLocaleString()}</span>
            </div>

            {/* EXPENSE */}
            <div style={{ background: '#ffffff', padding: '3px 6px', border: '1px solid #e2e8f0', borderRadius: '3px' }}>
              <label style={{ fontSize: '9px', fontWeight: 700, color: '#64748b', display: 'block', marginBottom: '1px' }}>Expense (Misc)</label>
              <input
                type="number"
                min="0"
                value={expense || ''}
                onChange={e => setExpense(e.target.value === '' ? '' : Number(e.target.value))}
                onFocus={e => e.target.select()}
                onBlur={e => { if (e.target.value === '') setExpense(0); }}
                placeholder="0.00"
                style={{ width: '100%', height: '20px', padding: '2px 4px', fontSize: '10px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
              />
            </div>

            {/* DELIVERY & DISPATCH LOGISTICS CARD */}
            <div style={{ background: '#f8fafc', padding: '6px', border: '1px solid #cbd5e1', borderRadius: '4px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <label style={{ fontSize: '10px', fontWeight: 700, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={isDelivery}
                    onChange={e => setIsDelivery(e.target.checked)}
                    style={{ width: '13px', height: '13px', accentColor: '#0284c7' }}
                  />
                  <span>🚚 Requires Customer Delivery</span>
                </label>
                {isDelivery && (
                  <span style={{ fontSize: '8px', background: '#e0f2fe', color: '#0369a1', padding: '1px 6px', borderRadius: '8px', fontWeight: 700 }}>
                    Gate Pass Active
                  </span>
                )}
              </div>

              {isDelivery && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '2px', paddingTop: '4px', borderTop: '1px dashed #cbd5e1' }}>
                  {/* Driver Info */}
                  <div style={{ fontSize: '8px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.3px' }}>Driver Identity & Contact</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
                    <input
                      type="text"
                      value={driverName}
                      onChange={e => setDriverName(e.target.value)}
                      placeholder="Driver Name (e.g. Muhammad Rashid)"
                      style={{ width: '100%', height: '22px', padding: '2px 4px', fontSize: '9px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                    />
                    <input
                      type="text"
                      value={driverPhone}
                      onChange={e => setDriverPhone(e.target.value)}
                      placeholder="Phone (0300-1234567)"
                      style={{ width: '100%', height: '22px', padding: '2px 4px', fontSize: '9px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                    />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
                    <input
                      type="text"
                      value={driverCnic}
                      onChange={e => setDriverCnic(e.target.value)}
                      placeholder="Driver CNIC (35201-7654321-1)"
                      style={{ width: '100%', height: '22px', padding: '2px 4px', fontSize: '9px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                    />
                    <input
                      type="text"
                      value={driverLicenseNo}
                      onChange={e => setDriverLicenseNo(e.target.value)}
                      placeholder="License #"
                      style={{ width: '100%', height: '22px', padding: '2px 4px', fontSize: '9px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                    />
                  </div>
                  <input
                    type="text"
                    value={driverAddress}
                    onChange={e => setDriverAddress(e.target.value)}
                    placeholder="Driver Home Address (House #, Street...)"
                    style={{ width: '100%', height: '22px', padding: '2px 4px', fontSize: '9px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                  />

                  {/* Vehicle Info */}
                  <div style={{ fontSize: '8px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.3px', marginTop: '2px' }}>Vehicle Details</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
                    <input
                      type="text"
                      value={vehicleNo}
                      onChange={e => setVehicleNo(e.target.value)}
                      placeholder="Vehicle No (LEA-1234)"
                      style={{ width: '100%', height: '22px', padding: '2px 4px', fontSize: '9px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                    />
                    <input
                      type="text"
                      value={vehicleType}
                      onChange={e => setVehicleType(e.target.value)}
                      placeholder="Type (Suzuki / Mazda Truck)"
                      style={{ width: '100%', height: '22px', padding: '2px 4px', fontSize: '9px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                    />
                  </div>

                  {/* Drop-off Destination */}
                  <div style={{ fontSize: '8px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.3px', marginTop: '2px' }}>Drop-off Destination Address</div>
                  <input
                    type="text"
                    value={deliveryAddress}
                    onChange={e => setDeliveryAddress(e.target.value)}
                    placeholder="Drop-off Address (Plot/Sector/City...)"
                    style={{ width: '100%', height: '22px', padding: '2px 4px', fontSize: '9px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
                  />
                </div>
              )}
            </div>

            {/* DELIVERY & LABOUR CHARGES */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
              <div style={{ background: '#ffffff', padding: '3px', border: '1px solid #e2e8f0', borderRadius: '3px' }}>
                <label style={{ fontSize: '9px', fontWeight: 700, color: '#0284c7', display: 'block', marginBottom: '1px' }}>Freight / Delivery (Rs)</label>
                <input
                  type="number"
                  min="0"
                  value={deliveryCharges}
                  onChange={e => setDeliveryCharges(e.target.value === '' ? '' : Number(e.target.value))}
                  onFocus={e => e.target.select()}
                  placeholder="0.00"
                  style={{ width: '100%', height: '20px', padding: '2px 4px', fontSize: '10px', fontWeight: 700, border: '1px solid #0284c7', borderRadius: '2px', outline: 'none' }}
                />
              </div>
              <div style={{ background: '#ffffff', padding: '3px', border: '1px solid #e2e8f0', borderRadius: '3px' }}>
                <label style={{ fontSize: '9px', fontWeight: 700, color: '#0284c7', display: 'block', marginBottom: '1px' }}>Labour / Handling (Rs)</label>
                <input
                  type="number"
                  min="0"
                  value={labourCharges}
                  onChange={e => setLabourCharges(e.target.value === '' ? '' : Number(e.target.value))}
                  onFocus={e => e.target.select()}
                  placeholder="0.00"
                  style={{ width: '100%', height: '20px', padding: '2px 4px', fontSize: '10px', fontWeight: 700, border: '1px solid #0284c7', borderRadius: '2px', outline: 'none' }}
                />
              </div>
            </div>

            <div style={{ background: '#ffffff', padding: '3px', border: '1px solid #e2e8f0', borderRadius: '3px' }}>
              <label style={{ fontSize: '9px', fontWeight: 700, color: '#64748b', display: 'block', marginBottom: '1px' }}>Delivery Remarks / Notes</label>
              <input
                type="text"
                value={deliveryRemarks}
                onChange={e => setDeliveryRemarks(e.target.value)}
                placeholder="Driver, vehicle #, notes..."
                style={{ width: '100%', height: '20px', padding: '2px 4px', fontSize: '10px', border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
              />
            </div>

            {/* TOTAL AMOUNT WITH LOGISTICS ITEMIZATION */}
            <div style={{ background: '#0f172a', color: '#ffffff', padding: '6px', borderRadius: '3px', textAlign: 'center' }}>
              <div style={{ fontSize: '8px', textTransform: 'uppercase', opacity: 0.8, fontWeight: 700 }}>Total Payable</div>
              <div style={{ fontSize: '16px', fontWeight: 900, color: '#38bdf8' }}>Rs. {totalAmount.toLocaleString()}</div>
              {(delChargesVal > 0 || labChargesVal > 0) && (
                <div style={{ fontSize: '8px', color: '#94a3b8', marginTop: '2px', display: 'flex', justifyContent: 'center', gap: '8px' }}>
                  {delChargesVal > 0 && <span>Freight: +Rs. {delChargesVal.toLocaleString()}</span>}
                  {labChargesVal > 0 && <span>Labour: +Rs. {labChargesVal.toLocaleString()}</span>}
                </div>
              )}
            </div>

            {/* FINANCIAL HEAD DROPDOWN */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1px' }}>
                <label style={{ fontSize: '9px', fontWeight: 700, color: '#334155' }}>Money Received Into</label>
                <button onClick={() => setShowAddFinHeadModal(true)} style={{ background: 'none', border: 'none', color: '#0284c7', fontSize: '8px', fontWeight: 700, cursor: 'pointer', padding: 0 }}>
                  + New
                </button>
              </div>
              <select
                value={finHeadId}
                onChange={e => setFinHeadId(e.target.value === '' ? '' : Number(e.target.value))}
                style={{ width: '100%', height: '22px', padding: '1px 4px', fontSize: '10px', fontWeight: 600, border: '1px solid #cbd5e1', borderRadius: '2px', outline: 'none' }}
              >
                {finHeads.map(fh => (
                  <option key={fh.id} value={fh.id}>{fh.name}</option>
                ))}
              </select>
            </div>

            {/* PAYMENT MODE SELECTOR */}
            <div>
              <label style={{ fontSize: '9px', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '1px' }}>Payment Mode</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '2px' }}>
                {(['Cash', 'Card', 'Credit / Unpaid'] as const).map(mode => (
                  <button
                    key={mode}
                    onClick={() => setPaymentMethod(mode)}
                    style={{
                      padding: '2px 1px', fontSize: '8px', fontWeight: 700,
                      background: paymentMethod === mode ? '#0284c7' : '#ffffff',
                      color: paymentMethod === mode ? '#ffffff' : '#334155',
                      border: '1px solid', borderColor: paymentMethod === mode ? '#0284c7' : '#cbd5e1',
                      borderRadius: '2px', cursor: 'pointer'
                    }}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>

            {/* CASH RECEIVED INPUT */}
            <div style={{ background: '#ffffff', padding: '3px 6px', border: '1px solid #cbd5e1', borderRadius: '3px' }}>
              <label style={{ fontSize: '9px', fontWeight: 700, color: '#334155', display: 'block', marginBottom: '1px' }}>
                {isCreditSale ? 'Cash Paid Now' : 'Cash Received'}
              </label>
              <input
                type="number"
                value={paymentReceived}
                onChange={e => setPaymentReceived(e.target.value === '' ? '' : Number(e.target.value))}
                onFocus={e => e.target.select()}
                placeholder={isCreditSale ? '0.00' : totalAmount.toString()}
                style={{ width: '100%', height: '22px', padding: '2px 6px', fontSize: '11px', fontWeight: 700, border: '1px solid #0284c7', borderRadius: '2px', outline: 'none' }}
              />
            </div>

            {/* CHANGE DUE BADGE */}
            <div style={{ background: '#ffffff', padding: '3px 6px', border: '1px solid #e2e8f0', borderRadius: '3px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '8px', fontWeight: 700, color: '#64748b' }}>
                {isCreditSale ? 'Remaining Debt' : 'Change Return'}
              </span>
              <span style={{ fontSize: '10px', fontWeight: 800, color: isCreditSale ? '#dc2626' : (changeDue >= 0 ? '#16a34a' : '#dc2626') }}>
                Rs. {isCreditSale ? Math.max(0, totalAmount - (Number(paymentReceived) || 0)).toLocaleString() : Math.max(0, changeDue).toLocaleString()}
              </span>
            </div>

          </div>

          {/* ACTION BUTTONS */}
          <div style={{ padding: '6px 8px', background: '#f1f5f9', borderTop: '1px solid #cbd5e1', display: 'flex', flexDirection: 'column', gap: '5px' }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <AutoPrintToggle compact />
            </div>
            {editingSaleId ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <button
                  onClick={handleCompleteSale}
                  disabled={cart.length === 0 || isCheckingOut || !canEditBills}
                  style={{
                    background: cart.length === 0 || isCheckingOut || !canEditBills ? '#cbd5e1' : '#0284c7',
                    color: '#ffffff',
                    fontWeight: 800,
                    fontSize: '12px',
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: 'none',
                    cursor: cart.length === 0 || isCheckingOut || !canEditBills ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.1)'
                  }}
                >
                  <Save size={16} />
                  {isCheckingOut ? 'Saving Changes...' : 'SAVE INVOICE CHANGES'}
                </button>

                <button
                  onClick={() => {
                    handleResetForm();
                    showScanToast('Cancelled bill edit mode', 'error');
                  }}
                  style={{
                    background: '#64748b',
                    color: '#ffffff',
                    fontWeight: 700,
                    fontSize: '11px',
                    padding: '6px 12px',
                    borderRadius: '6px',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  <X size={14} /> CANCEL EDIT
                </button>
                <button
                  onClick={handleCancelBill}
                  disabled={isCheckingOut || !canEditBills}
                  title="Cancel this bill completely: stock goes back and its amounts are removed from the accounts"
                  style={{
                    background: '#ffffff', color: '#b91c1c', fontWeight: 800, fontSize: '12px', padding: '7px 12px',
                    borderRadius: '6px', border: '1px solid #fca5a5', cursor: !canEditBills ? 'not-allowed' : 'pointer',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px'
                  }}
                >
                  <Trash2 size={14} /> CANCEL THIS BILL
                </button>
              </div>
            ) : (
              <>
                <button
                  onClick={handleCompleteSale}
                  disabled={isCheckingOut || cart.length === 0}
                  className="bg-[#0088cc] hover:bg-[#0077b5] text-white font-bold py-2 px-4 rounded-md shadow-sm transition-all duration-150 flex items-center justify-center gap-2 text-xs w-full"
                  style={{
                    background: cart.length === 0 || isCheckingOut ? '#cbd5e1' : '#0088cc',
                    cursor: cart.length === 0 || isCheckingOut ? 'not-allowed' : 'pointer'
                  }}
                >
                  <CheckCircle size={14} className="text-white" /> {isCheckingOut ? 'Processing...' : (loadedEstimate ? `COMPLETE SALE FROM ${loadedEstimate.label}` : 'COMPLETE SALE')}
                </button>

                {loadedEstimate && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', background: '#fff7ed', border: '1px solid #fdba74', color: '#9a3412', borderRadius: '4px', padding: '3px 6px', fontSize: '10px', fontWeight: 700 }}>
                    <span>Editing estimate {loadedEstimate.label}. Completing the sale marks it converted.</span>
                    <button
                      onClick={() => { handleResetForm(); showScanToast('Estimate closed without changes', 'success'); }}
                      title="Close estimate"
                      style={{ background: 'none', border: 'none', color: '#9a3412', cursor: 'pointer', padding: 0, display: 'flex' }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
                  <button
                    onClick={handleSaveEstimate}
                    disabled={cart.length === 0 || isSavingEstimate}
                    title="Save and print a priced quote. Does not deduct stock or post to any ledger."
                    style={{
                      background: cart.length === 0 || isSavingEstimate ? '#cbd5e1' : '#c2410c',
                      color: '#ffffff', fontWeight: 700, fontSize: '11px', padding: '6px 8px', borderRadius: '6px', border: 'none',
                      cursor: cart.length === 0 || isSavingEstimate ? 'not-allowed' : 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px'
                    }}
                  >
                    <FileText size={12} /> {isSavingEstimate ? 'Saving...' : (loadedEstimate ? 'Update Estimate' : 'Save as Estimate')}
                  </button>

                  <button
                    onClick={openEstimatesModal}
                    title="View, print, load or cancel saved estimates"
                    style={{
                      background: '#ffffff', color: '#c2410c', fontWeight: 700, fontSize: '11px', padding: '6px 8px', borderRadius: '6px',
                      border: '1px solid #c2410c', cursor: 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px'
                    }}
                  >
                    <ClipboardList size={12} /> Estimates
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
                  <button
                    onClick={holdTicket}
                    disabled={cart.length === 0}
                    className="bg-[#1e293b] hover:bg-[#334155] text-slate-200 font-semibold py-1.5 px-2 rounded-md transition-all duration-150 flex items-center justify-center gap-1.5 text-[11px]"
                    style={{ cursor: cart.length === 0 ? 'not-allowed' : 'pointer' }}
                  >
                    <Pause size={12} className="text-amber-400" /> Hold Invoice
                  </button>

                  <button
                    onClick={handleResetForm}
                    disabled={cart.length === 0 && !editingSaleId}
                    className="bg-[#1e293b] hover:bg-[#334155] text-slate-200 font-semibold py-1.5 px-2 rounded-md transition-all duration-150 flex items-center justify-center gap-1.5 text-[11px]"
                    style={{ cursor: cart.length === 0 && !editingSaleId ? 'not-allowed' : 'pointer' }}
                  >
                    <RotateCcw size={12} className="text-rose-400" /> Clear Grid
                  </button>
                </div>
              </>
            )}
          </div>


          {/* ========================================================================= */}
          {/* PHASE 30: EXACT HISTORY PANEL RECREATION (PLACED IN RIGHT COLUMN AT BOTTOM) */}
          {/* ========================================================================= */}
          <div style={{
            height: '210px',
            borderTop: '2px solid #0f172a',
            background: '#ffffff',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden'
          }}>
            {/* HEADER WITH EXACT CHECKBOX CONTROLS */}
            <div style={{ padding: '4px 6px', background: '#0f172a', color: '#ffffff', display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '9px', fontWeight: 700 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={historyMode === 'CUSTOMER_PRODUCT'}
                    onChange={() => setHistoryMode(prev => prev === 'CUSTOMER_PRODUCT' ? 'ALL_RECORDS' : 'CUSTOMER_PRODUCT')}
                    style={{ cursor: 'pointer', accentColor: '#0284c7' }}
                  />
                  Customer wise Product History
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={historyMode === 'ALL_RECORDS'}
                    onChange={() => setHistoryMode(prev => prev === 'ALL_RECORDS' ? 'CUSTOMER_PRODUCT' : 'ALL_RECORDS')}
                    style={{ cursor: 'pointer', accentColor: '#0284c7' }}
                  />
                  All Record
                </label>
              </div>

              {historyMode === 'CUSTOMER_PRODUCT' && selectedCartProduct && (
                <div style={{ fontSize: '8px', color: '#38bdf8', fontWeight: 600, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
                  Item: "{selectedCartProduct.productName}"
                </div>
              )}
            </div>

            {/* HISTORICAL DENSE DATA GRID (4 COLUMNS: Dt Date, Inv #, Qty, Rate) */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '0', background: '#ffffff' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '9px', textAlign: 'left' }}>
                <thead style={{ position: 'sticky', top: 0, background: '#1e293b', color: '#ffffff', zIndex: 5 }}>
                  <tr>
                    <th style={{ padding: '3px 4px', borderRight: '1px solid #334155' }}>Dt Date</th>
                    <th style={{ padding: '3px 4px', borderRight: '1px solid #334155' }}>Inv #</th>
                    <th style={{ padding: '3px 2px', width: '30px', textAlign: 'center', borderRight: '1px solid #334155' }}>Qty</th>
                    <th style={{ padding: '3px 4px', width: '55px', textAlign: 'right' }}>Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {bottomHistoryList.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ padding: '12px 4px', textAlign: 'center', color: '#64748b', fontStyle: 'italic', fontSize: '8px' }}>
                        {!customerId ? 'Select customer' : (historyMode === 'CUSTOMER_PRODUCT' && selectedCartProduct ? 'No past purchase for this item' : 'No history found')}
                      </td>
                    </tr>
                  ) : (
                    bottomHistoryList.map((h, idx) => (
                      <tr
                        key={idx}
                        onClick={() => {
                          if (h.invoiceNumber) {
                            setSelectedInvoiceIdForModal(h.invoiceNumber);
                            setShowInvoiceDetailsModal(true);
                          }
                        }}
                        style={{ borderBottom: '1px solid #e2e8f0', background: idx % 2 === 0 ? '#ffffff' : '#f8fafc', cursor: 'pointer' }}
                        title="Click to view full Invoice Details & Returns"
                      >
                        <td style={{ padding: '2px 4px', whiteSpace: 'nowrap' }}>{new Date(h.date).toLocaleDateString()}</td>
                        <td style={{ padding: '2px 4px', fontWeight: 700, color: '#0284c7', textDecoration: 'underline', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '60px' }}>{h.invoiceNumber}</td>
                        <td style={{ padding: '2px 2px', textAlign: 'center', fontWeight: 700 }}>{h.quantity}</td>
                        <td style={{ padding: '2px 4px', textAlign: 'right', fontWeight: 800, color: '#0284c7', whiteSpace: 'nowrap' }}>
                          Rs. {(h.rate || 0).toLocaleString()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

        </div>

      </div>

      {/* ADD FINANCIAL HEAD MODAL WITH CHART OF ACCOUNTS TYPE SELECTOR */}
      {showAddFinHeadModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: '#ffffff', width: '360px', padding: '16px', borderRadius: '6px', boxShadow: '0 10px 25px rgba(0,0,0,0.2)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 700 }}>Add New Financial Head</h3>
              <button onClick={() => setShowAddFinHeadModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={16} /></button>
            </div>
            <form onSubmit={handleCreateFinHead}>
              <div style={{ marginBottom: '10px' }}>
                <label style={{ fontSize: '10px', fontWeight: 700, display: 'block', marginBottom: '2px' }}>Financial Head Name *</label>
                <input required type="text" placeholder="e.g. COUNTER 2, BANK HBL, EXPENSE CASH" value={newFinHeadName} onChange={e => setNewFinHeadName(e.target.value)} style={{ width: '100%', padding: '6px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '3px' }} />
              </div>

              <div style={{ marginBottom: '12px' }}>
                <label style={{ fontSize: '10px', fontWeight: 700, display: 'block', marginBottom: '2px' }}>Chart of Accounts Type *</label>
                <select
                  value={newFinHeadType}
                  onChange={e => setNewFinHeadType(e.target.value)}
                  style={{ width: '100%', padding: '6px', fontSize: '11px', fontWeight: 600, border: '1px solid #cbd5e1', borderRadius: '3px' }}
                >
                  <option value="Asset">Asset (Cash, Bank, Receivables)</option>
                  <option value="Liability">Liability (Payables, Loans)</option>
                  <option value="Equity">Equity (Capital, Retained Earnings)</option>
                  <option value="Income">Income (Revenue, Sales)</option>
                  <option value="Expense">Expense (COGS, Salaries, Rent)</option>
                </select>
              </div>

              <button type="submit" style={{ width: '100%', padding: '6px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '3px', fontWeight: 700, fontSize: '12px', cursor: 'pointer' }}>
                Save & Select Head
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ADD CUSTOMER MODAL */}
      {showAddCustomerModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: '#ffffff', width: '350px', padding: '16px', borderRadius: '6px', boxShadow: '0 10px 25px rgba(0,0,0,0.2)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 700 }}>Add New Customer</h3>
              <button onClick={() => setShowAddCustomerModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={16} /></button>
            </div>
            <form onSubmit={handleCreateCustomer}>
              <div style={{ marginBottom: '8px' }}>
                <label style={{ fontSize: '10px', fontWeight: 700, display: 'block', marginBottom: '2px' }}>Customer Name *</label>
                <input required type="text" value={newCustomer.name} onChange={e => setNewCustomer({ ...newCustomer, name: e.target.value })} style={{ width: '100%', padding: '4px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '3px' }} />
              </div>
              <div style={{ marginBottom: '8px' }}>
                <label style={{ fontSize: '10px', fontWeight: 700, display: 'block', marginBottom: '2px' }}>Phone Number</label>
                <input type="text" value={newCustomer.phone} onChange={e => setNewCustomer({ ...newCustomer, phone: e.target.value })} style={{ width: '100%', padding: '4px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '3px' }} />
              </div>
              <button type="submit" style={{ width: '100%', padding: '6px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '3px', fontWeight: 700, fontSize: '12px', cursor: 'pointer' }}>
                Save Customer
              </button>
            </form>
          </div>
        </div>
      )}

      {/* PHASE 35: INVOICE DETAILS & INLINE RETURNS MODAL */}
      <InvoiceDetailsModal
        isOpen={showInvoiceDetailsModal}
        onClose={() => setShowInvoiceDetailsModal(false)}
        invoiceId={selectedInvoiceIdForModal}
        onReturnSuccess={() => {
          if (customerId) fetchBottomHistory();
        }}
      />

      {/* ESTIMATES / QUOTATIONS LIST MODAL */}
      {showEstimatesModal && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setShowEstimatesModal(false)}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: '#ffffff', width: '820px', maxWidth: '95vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column', borderRadius: '8px', boxShadow: '0 10px 25px rgba(0,0,0,0.2)', overflow: 'hidden' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderBottom: '1px solid #e2e8f0', background: '#fff7ed' }}>
              <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 800, color: '#7c2d12', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <ClipboardList size={16} /> Estimates / Quotations
              </h3>
              <button onClick={() => setShowEstimatesModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={16} /></button>
            </div>

            <div style={{ display: 'flex', gap: '6px', padding: '8px 14px', borderBottom: '1px solid #e2e8f0', alignItems: 'center' }}>
              {(['OPEN', 'CONVERTED', 'CANCELLED', ''] as const).map(st => (
                <button
                  key={st || 'ALL'}
                  onClick={() => { setEstimatesStatusFilter(st); fetchEstimates(st, estimatesSearch); }}
                  style={{
                    padding: '4px 10px', fontSize: '11px', fontWeight: 700, borderRadius: '4px', cursor: 'pointer',
                    border: '1px solid #c2410c',
                    background: estimatesStatusFilter === st ? '#c2410c' : '#ffffff',
                    color: estimatesStatusFilter === st ? '#ffffff' : '#c2410c'
                  }}
                >
                  {st ? st.charAt(0) + st.slice(1).toLowerCase() : 'All'}
                </button>
              ))}
              <form
                onSubmit={e => { e.preventDefault(); fetchEstimates(estimatesStatusFilter, estimatesSearch); }}
                style={{ marginLeft: 'auto', display: 'flex', gap: '4px' }}
              >
                <input
                  type="text"
                  value={estimatesSearch}
                  onChange={e => setEstimatesSearch(e.target.value)}
                  placeholder="EST-# or customer name"
                  style={{ padding: '4px 6px', fontSize: '11px', border: '1px solid #cbd5e1', borderRadius: '4px', width: '180px' }}
                />
                <button type="submit" style={{ padding: '4px 8px', border: '1px solid #cbd5e1', background: '#f8fafc', borderRadius: '4px', cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                  <Search size={12} />
                </button>
              </form>
            </div>

            <div style={{ flex: 1, overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
                <thead style={{ position: 'sticky', top: 0, background: '#1e293b', color: '#ffffff' }}>
                  <tr>
                    <th style={{ padding: '6px 8px', textAlign: 'left' }}>Estimate #</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left' }}>Date</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left' }}>Customer</th>
                    <th style={{ padding: '6px 8px', textAlign: 'center' }}>Items</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Total</th>
                    <th style={{ padding: '6px 8px', textAlign: 'center' }}>Status</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {estimatesLoading ? (
                    <tr><td colSpan={7} style={{ padding: '20px', textAlign: 'center', color: '#64748b' }}>Loading...</td></tr>
                  ) : estimatesList.length === 0 ? (
                    <tr><td colSpan={7} style={{ padding: '20px', textAlign: 'center', color: '#64748b', fontStyle: 'italic' }}>
                      No estimates found. Add items to the grid and click "Save as Estimate".
                    </td></tr>
                  ) : estimatesList.map((est, idx) => {
                    const label = `EST-${est.estimateNumber}`;
                    const isOpen = est.status === 'OPEN';
                    const expired = isOpen && est.validUntil && new Date(est.validUntil) < new Date();
                    const statusColor = est.status === 'OPEN' ? '#c2410c' : est.status === 'CONVERTED' ? '#16a34a' : '#64748b';
                    const actionBtn: React.CSSProperties = { background: 'none', border: '1px solid #cbd5e1', borderRadius: '4px', padding: '3px 6px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '10px', fontWeight: 700 };
                    return (
                      <tr key={est.id} style={{ borderBottom: '1px solid #e2e8f0', background: idx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                        <td style={{ padding: '5px 8px', fontWeight: 800, color: '#0f172a' }}>{label}</td>
                        <td style={{ padding: '5px 8px' }}>
                          {new Date(est.date).toLocaleDateString()}
                          {expired && <span style={{ marginLeft: '4px', color: '#dc2626', fontSize: '9px', fontWeight: 700 }}>(expired)</span>}
                        </td>
                        <td style={{ padding: '5px 8px' }}>{est.customerName || 'Walk-in Customer'}</td>
                        <td style={{ padding: '5px 8px', textAlign: 'center' }}>{est._count?.details ?? '-'}</td>
                        <td style={{ padding: '5px 8px', textAlign: 'right', fontWeight: 700 }}>Rs. {Number(est.totalAmount || 0).toLocaleString()}</td>
                        <td style={{ padding: '5px 8px', textAlign: 'center' }}>
                          <span style={{ color: statusColor, fontWeight: 800, fontSize: '10px' }}>{est.status}</span>
                        </td>
                        <td style={{ padding: '5px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: '4px' }}>
                            <button onClick={() => handlePrintEstimate(est.id)} style={{ ...actionBtn, color: '#0f172a' }} title="View / print">
                              <Printer size={11} /> Print
                            </button>
                            {isOpen && (
                              <button onClick={() => handleLoadEstimate(est.id)} style={{ ...actionBtn, color: '#0284c7', borderColor: '#0284c7' }} title="Load into the grid to edit or complete as a sale">
                                <ShoppingBag size={11} /> Load
                              </button>
                            )}
                            {isOpen && (
                              <button onClick={() => handleCancelEstimate(est.id, label)} style={{ ...actionBtn, color: '#dc2626', borderColor: '#fca5a5' }} title="Cancel this estimate">
                                <Ban size={11} /> Cancel
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* PHASE 49: AUTO-POPUP POST-SALE RECEIPT MODAL */}
      <ReceiptModal
        isOpen={receiptModal.isOpen}
        onClose={() => setReceiptModal(prev => ({ ...prev, isOpen: false }))}
        type={receiptModal.type}
        data={receiptModal.data}
        autoPrint={receiptModal.autoPrint}
      />

    </div>
  );
};

export default POSRegister;
