import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useAuth } from './AuthContext';

export type ReceiptPageSize = '58mm' | '80mm' | 'A5' | 'A4' | 'Letter';

export const RECEIPT_PAGE_SIZES: { value: ReceiptPageSize; label: string; hint: string }[] = [
  { value: '58mm', label: '58 mm Thermal', hint: 'Small roll printer (2 inch)' },
  { value: '80mm', label: '80 mm Thermal', hint: 'Standard roll printer (3 inch)' },
  { value: 'A5', label: 'A5', hint: 'Half page (148 x 210 mm)' },
  { value: 'A4', label: 'A4', hint: 'Full page (210 x 297 mm)' },
  { value: 'Letter', label: 'Letter', hint: 'US full page (8.5 x 11 in)' },
];

export type StoreSettings = {
  id: number;
  storeName: string;
  storeAddress: string;
  receiptFooter: string;
  primaryColor: string;
  logoUrl: string | null;
  allowNegativeStock: boolean;
  autoPrint: boolean;
  receiptPageSize: ReceiptPageSize;
};

type SettingsContextType = {
  settings: StoreSettings | null;
  refreshSettings: () => Promise<void>;
  /** Saves only the given fields (e.g. the Auto Print switch) and refreshes. */
  updateSettings: (patch: Partial<StoreSettings>) => Promise<boolean>;
};

const SettingsContext = createContext<SettingsContextType | undefined>(undefined);

export const SettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token, user } = useAuth();
  const [settings, setSettings] = useState<StoreSettings | null>(null);

  const applySettings = (data: StoreSettings) => {
    setSettings(data);
    if (data.primaryColor) {
      document.documentElement.style.setProperty('--accent-primary', data.primaryColor);
    }
  };

  const isSuper = user?.role === 'SUPER_ADMIN';
  const fetchSettings = useCallback(async () => {
    // Settings belong to the logged-in store; nothing to load before login
    // (or for the Super Admin, who has no store).
    if (!localStorage.getItem('pos_token') || isSuper) {
      setSettings(null);
      return;
    }
    try {
      const res = await fetch('/api/settings');
      if (res.ok) applySettings(await res.json());
    } catch (err) {
      console.error('Failed to fetch settings', err);
    }
  }, [isSuper]);

  const updateSettings = useCallback(async (patch: Partial<StoreSettings>) => {
    try {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) return false;
      applySettings(await res.json());
      return true;
    } catch (err) {
      console.error('Failed to update settings', err);
      return false;
    }
  }, []);

  // Reload whenever the logged-in user (and so the store) changes.
  useEffect(() => {
    fetchSettings();
  }, [token, user?.companyId, fetchSettings]);

  return (
    <SettingsContext.Provider value={{ settings, refreshSettings: fetchSettings, updateSettings }}>
      {children}
    </SettingsContext.Provider>
  );
};

export const useSettings = () => {
  const context = useContext(SettingsContext);
  if (context === undefined) {
    throw new Error('useSettings must be used within a SettingsProvider');
  }
  return context;
};
