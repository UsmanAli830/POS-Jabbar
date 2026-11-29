import React, { useState } from 'react';
import { Printer } from 'lucide-react';
import { useSettings, RECEIPT_PAGE_SIZES } from '../context/SettingsContext';

/**
 * "Auto Print" on/off switch shown on the Sale and Purchase screens. When on,
 * saving a bill opens the print dialog straight away with the receipt ready.
 * The setting is saved for the store, so it stays on after a restart.
 */
const AutoPrintToggle: React.FC<{ compact?: boolean }> = ({ compact }) => {
  const { settings, updateSettings } = useSettings();
  const [saving, setSaving] = useState(false);
  const on = Boolean(settings?.autoPrint);
  const sizeLabel = RECEIPT_PAGE_SIZES.find(p => p.value === settings?.receiptPageSize)?.label || '80 mm Thermal';

  const toggle = async () => {
    setSaving(true);
    const ok = await updateSettings({ autoPrint: !on });
    setSaving(false);
    if (!ok) alert('Could not change Auto Print. Please try again.');
  };

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={saving || !settings}
      role="switch"
      aria-checked={on}
      title={on
        ? `Auto Print is ON: the receipt (${sizeLabel}) opens for printing as soon as a bill is saved. Click to turn off.`
        : 'Auto Print is OFF: the receipt preview opens after saving. Click to turn on.'}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: '8px',
        padding: compact ? '4px 10px' : '6px 12px', borderRadius: '999px',
        border: `1px solid ${on ? '#16a34a' : '#cbd5e1'}`,
        background: on ? '#dcfce7' : '#ffffff',
        color: on ? '#166534' : '#475569',
        fontWeight: 700, fontSize: compact ? '11px' : '12px', cursor: saving ? 'wait' : 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      <Printer size={compact ? 13 : 14} />
      Auto Print
      <span style={{
        position: 'relative', width: '30px', height: '16px', borderRadius: '999px',
        background: on ? '#16a34a' : '#cbd5e1', transition: 'background 0.15s', flexShrink: 0,
      }}>
        <span style={{
          position: 'absolute', top: '2px', left: on ? '16px' : '2px', width: '12px', height: '12px',
          borderRadius: '50%', background: '#fff', transition: 'left 0.15s', boxShadow: '0 1px 2px rgba(0,0,0,0.3)',
        }} />
      </span>
      <span style={{ minWidth: '22px' }}>{on ? 'ON' : 'OFF'}</span>
    </button>
  );
};

export default AutoPrintToggle;
