import React, { useEffect, useRef, useState } from 'react';
import { X, Printer, Download } from 'lucide-react';
import ReceiptDocument, { PAGE_SIZES, type ReceiptType, type ReceiptData } from './ReceiptDocument';
import { useReceiptActions } from '../hooks/useReceiptActions';
import { useSettings, RECEIPT_PAGE_SIZES, type ReceiptPageSize } from '../context/SettingsContext';

type ReceiptModalProps = {
  isOpen: boolean;
  onClose: () => void;
  type: ReceiptType;
  data: ReceiptData;
  /**
   * Open the print dialog as soon as the receipt is shown (used right after a
   * sale/purchase is saved while "Auto Print" is on). The receipt window
   * closes by itself after printing.
   */
  autoPrint?: boolean;
};

const btn = (bg: string, color = '#fff', border = 'none'): React.CSSProperties => ({
  display: 'inline-flex', alignItems: 'center', gap: '6px',
  padding: '8px 16px', borderRadius: '8px', border,
  background: bg, color, cursor: 'pointer', fontWeight: 700, fontSize: '13px',
});

const ReceiptModal: React.FC<ReceiptModalProps> = ({ isOpen, onClose, type, data, autoPrint }) => {
  const receiptRef = useRef<HTMLDivElement>(null);
  const { settings } = useSettings();
  const storeSize = (settings?.receiptPageSize || '80mm') as ReceiptPageSize;
  // Paper size for THIS print only (defaults to the store setting).
  const [size, setSize] = useState<ReceiptPageSize>(storeSize);
  const closeAfterPrint = useRef(false);

  const { handlePrint, handleDownloadPDF } = useReceiptActions(receiptRef, {
    pageSize: size,
    onAfterPrint: () => {
      if (closeAfterPrint.current) {
        closeAfterPrint.current = false;
        onClose();
      }
    },
  });

  useEffect(() => {
    if (isOpen) setSize(storeSize);
  }, [isOpen, storeSize]);

  // Auto Print: open the print dialog once the receipt has rendered.
  useEffect(() => {
    if (!isOpen || !autoPrint) return;
    const t = setTimeout(() => {
      closeAfterPrint.current = true;
      handlePrint();
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, autoPrint]);

  if (!isOpen) return null;

  const invNum = data.invoiceNumber || data.purchaseInvoiceNumber || data.id || 'Receipt';
  const filename = type === 'estimate'
    ? `${invNum}-Estimate.pdf`
    : `${invNum.toString().startsWith('INV') ? invNum : `INV-${invNum}`}-Receipt.pdf`;

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)',
      }}
      onClick={onClose}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: '#fff', borderRadius: '16px', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
          width: '95%', maxWidth: '980px', maxHeight: '92vh',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          animation: 'receiptModalIn 0.2s ease-out',
        }}
      >
        {/* Header */}
        <div style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap',
          padding: '12px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc',
        }}>
          <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
            {type === 'estimate' ? 'Estimate' : 'Receipt'} — {data.invoiceNumber || data.purchaseInvoiceNumber || 'Completed'}
          </h3>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 700, color: '#334155' }}>
              Paper
              <select
                value={size}
                onChange={e => setSize(e.target.value as ReceiptPageSize)}
                title="Paper size for this print (the default is set in Store Settings > Printing)"
                style={{ height: '34px', padding: '0 8px', border: '1px solid #cbd5e1', borderRadius: '8px', fontWeight: 600, fontSize: '12px', background: '#fff' }}
              >
                {RECEIPT_PAGE_SIZES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </label>
            <button onClick={() => handlePrint()} style={btn('#16a34a')} title="Print (opens the print dialog)">
              <Printer size={15} /> Print
            </button>
            <button onClick={() => handleDownloadPDF(filename)} style={btn('#fff', '#334155', '1px solid #cbd5e1')}>
              <Download size={15} /> PDF
            </button>
            <button onClick={onClose} style={btn('#0284c7')}>
              {type === 'sale' ? 'New Sale' : 'Close'}
            </button>
            <button
              onClick={onClose}
              aria-label="Close"
              style={{ ...btn('#fff', '#64748b', '1px solid #e2e8f0'), padding: '0', width: '34px', height: '34px', justifyContent: 'center' }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Receipt preview at the chosen paper width */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px', background: '#e2e8f0' }}>
          <div style={{
            width: PAGE_SIZES[size].width, maxWidth: '100%', margin: '0 auto',
            boxShadow: '0 4px 12px rgba(0,0,0,0.15)', background: '#fff',
          }}>
            <ReceiptDocument ref={receiptRef} type={type} data={data} pageSize={size} />
          </div>
        </div>
      </div>

      <style>{`
        @keyframes receiptModalIn {
          from { opacity: 0; transform: scale(0.95) translateY(10px); }
          to { opacity: 1; transform: scale(1) translateY(0); }
        }
      `}</style>
    </div>
  );
};

export default ReceiptModal;
