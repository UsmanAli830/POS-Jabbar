import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useAuth } from './AuthContext';

type InventoryContextType = {
  products: any[];
  refreshInventory: () => Promise<void>;
};

const InventoryContext = createContext<InventoryContextType>({
  products: [],
  refreshInventory: async () => {}
});

export const useInventory = () => useContext(InventoryContext);

/**
 * The store's product list, shared by every page (Sale, Purchase, Returns...).
 * It reloads whenever the logged-in user changes, so it is never stuck with
 * the empty result of a request made before login.
 */
export const InventoryProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token, user } = useAuth();
  const [products, setProducts] = useState<any[]>([]);

  const isSuper = user?.role === 'SUPER_ADMIN';
  const refreshInventory = useCallback(async () => {
    // The Super Admin has no store, so no products to load.
    if (!localStorage.getItem('pos_token') || isSuper) {
      setProducts([]);
      return;
    }
    try {
      const res = await fetch(`/api/products?t=${Date.now()}`);
      if (res.ok) {
        setProducts(await res.json());
      }
    } catch (error) {
      console.error('Failed to fetch global inventory', error);
    }
  }, [isSuper]);

  useEffect(() => {
    refreshInventory();
  }, [token, user?.companyId, refreshInventory]);

  return (
    <InventoryContext.Provider value={{ products, refreshInventory }}>
      {children}
    </InventoryContext.Provider>
  );
};
