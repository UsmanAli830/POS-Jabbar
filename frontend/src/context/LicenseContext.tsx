import React, { createContext, useContext, useState, useEffect } from 'react';
import Lockout from '../pages/Lockout';

interface LicenseContextType {
  isLocked: boolean;
  expiresAt?: string;
  checkLicenseStatus: () => Promise<void>;
  unlock: () => void;
}

const LicenseContext = createContext<LicenseContextType | undefined>(undefined);

export const LicenseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [expiresAt, setExpiresAt] = useState<string | undefined>(undefined);

  const checkLicenseStatus = async () => {
    try {
      const res = await fetch('/api/license/status');
      if (res.ok) {
        const data = await res.json();
        setExpiresAt(data.expiresAt);
        if (data.isExpired || data.isLocked) {
          setIsLocked(true);
        } else {
          setIsLocked(false);
        }
      }
    } catch (e) {
      console.error('[License Check Error]', e);
    }
  };

  // Global fetch interceptor that catches 403 LICENSE_EXPIRED.
  // All API calls use relative "/api/..." URLs, so they reach whichever PC is
  // serving the app (works on the server PC and on other counters on the LAN).
  // NOTE: The initial license check is intentionally NOT called on mount.
  // Lockout is triggered in two controlled ways only:
  //   1. At login time — LoginGate detects LICENSE_EXPIRED and renders <Lockout>
  //   2. Post-login — this interceptor catches 403 from authenticated API calls
  useEffect(() => {
    const originalFetch = window.fetch;

    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const [resource, config] = args;

      try {
        const response = await originalFetch(resource, config);

        // 2. Catch LICENSE_EXPIRED 403 Forbidden (only for authenticated API calls)
        if (response.status === 403) {
          const clone = response.clone();
          try {
            const data = await clone.json();
            if (data && data.error === 'LICENSE_EXPIRED') {
              setIsLocked(true);
              if (data.expiresAt) {
                setExpiresAt(data.expiresAt);
              }
            }
          } catch (jsonErr) {
            // Not json, ignore
          }
        }

        return response;
      } catch (fetchErr) {
        throw fetchErr;
      }
    };

    // Do NOT call checkLicenseStatus() here — it would check the global license
    // and block the login page for unauthenticated users.

    return () => {
      window.fetch = originalFetch;
    };
  }, []);

  const unlock = () => {
    setIsLocked(false);
    checkLicenseStatus();
  };

  if (isLocked) {
    return <Lockout expiresAt={expiresAt} onUnlocked={unlock} />;
  }

  return (
    <LicenseContext.Provider value={{ isLocked, expiresAt, checkLicenseStatus, unlock }}>
      {children}
    </LicenseContext.Provider>
  );
};

export const useLicense = () => {
  const context = useContext(LicenseContext);
  if (!context) {
    throw new Error('useLicense must be used within a LicenseProvider');
  }
  return context;
};
