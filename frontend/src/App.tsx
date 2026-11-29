import React from 'react';
import Layout from './components/Layout';
import ResizableTables from './components/ResizableTables';
import { AuthProvider } from './context/AuthContext';
import { SettingsProvider } from './context/SettingsContext';
import { InventoryProvider } from './context/InventoryContext';
import { LicenseProvider } from './context/LicenseContext';
import { ModuleRegistry, AllCommunityModule, provideGlobalGridOptions } from 'ag-grid-community';

ModuleRegistry.registerModules([AllCommunityModule]);

// Every grid in the app:
//  - uses the classic theme its stylesheet (ag-theme-alpine) is written for.
//    Mixing it with the new theming system (AG Grid error #239) squashed some
//    columns, e.g. Product Name in the Product Catalog;
//  - lets the user drag column edges to widen/narrow columns, sort and filter.
provideGlobalGridOptions({
  theme: 'legacy',
  defaultColDef: { resizable: true, sortable: true, filter: true, minWidth: 70 },
});

// AuthProvider sits ABOVE the settings and inventory providers so they can
// reload as soon as someone logs in. Previously they fetched once while the
// login screen was showing (no token -> 401), and stayed empty after login:
// empty product lists on Sale/Purchase and receipts without the store name.
const App: React.FC = () => {
  return (
    <LicenseProvider>
      <AuthProvider>
        <SettingsProvider>
          <InventoryProvider>
            <Layout />
            <ResizableTables />
          </InventoryProvider>
        </SettingsProvider>
      </AuthProvider>
    </LicenseProvider>
  );
};

export default App;
