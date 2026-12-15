import { api } from './api';
import { storage } from './storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

// Everything the scanner needs to stay enrolled, kept in the device keychain/keystore (see storage.ts).
export type Session = {
  serverUrl: string;
  token: string;
  deviceId: number;
  deviceName: string;
  school: string;
};

type Prefs = { facing: 'front' | 'back'; lastServerUrl: string; lastDeviceName: string };

const SESSION_KEY = 'smnhs.session';
const PREFS_KEY = 'smnhs.prefs';
const DEFAULT_PREFS: Prefs = { facing: 'front', lastServerUrl: '', lastDeviceName: '' };

type SessionContextValue = {
  loading: boolean;
  session: Session | null;
  prefs: Prefs;
  signIn: (session: Session) => Promise<void>;
  signOut: () => Promise<void>;
  updatePrefs: (changes: Partial<Prefs>) => Promise<void>;
};

const SessionContext = createContext<SessionContextValue | null>(null);

async function readJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await storage.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function isSession(value: any): value is Session {
  return (
    !!value &&
    typeof value.serverUrl === 'string' &&
    typeof value.token === 'string' &&
    typeof value.deviceId === 'number' &&
    typeof value.deviceName === 'string'
  );
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);

  useEffect(() => {
    (async () => {
      const [stored, storedPrefs] = await Promise.all([readJson<any>(SESSION_KEY), readJson<any>(PREFS_KEY)]);

      if (stored && !isSession(stored)) {
        // A session from the old admin email/password sign-in (it has `username`
        // instead of a device). That login no longer exists: revoke the old token
        // if the server still accepts it, and start setup again.
        if (typeof stored.serverUrl === 'string' && typeof stored.token === 'string') {
          api.logout(stored.serverUrl, stored.token).catch(() => {});
        }
        await storage.remove(SESSION_KEY).catch(() => {});
      }

      setSession(isSession(stored) ? stored : null);
      setPrefs({
        facing: storedPrefs?.facing === 'back' ? 'back' : 'front',
        lastServerUrl: typeof storedPrefs?.lastServerUrl === 'string' ? storedPrefs.lastServerUrl : '',
        lastDeviceName: typeof storedPrefs?.lastDeviceName === 'string' ? storedPrefs.lastDeviceName : '',
      });
      setLoading(false);
    })();
  }, []);

  const signIn = useCallback(async (next: Session) => {
    await storage.set(SESSION_KEY, JSON.stringify(next));
    setSession(next);
  }, []);

  const signOut = useCallback(async () => {
    await storage.remove(SESSION_KEY);
    setSession(null);
  }, []);

  const updatePrefs = useCallback(async (changes: Partial<Prefs>) => {
    setPrefs((current) => {
      const next = { ...current, ...changes };
      storage.set(PREFS_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({ loading, session, prefs, signIn, signOut, updatePrefs }),
    [loading, session, prefs, signIn, signOut, updatePrefs],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}
