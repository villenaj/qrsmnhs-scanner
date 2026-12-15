import { storage } from './storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

// Everything the scanner needs to stay signed in, kept in the device keychain/keystore (see storage.ts).
export type Session = {
  serverUrl: string;
  token: string;
  username: string;
  school: string;
};

type Prefs = { facing: 'front' | 'back'; lastServerUrl: string; lastEmail: string };

const SESSION_KEY = 'smnhs.session';
const PREFS_KEY = 'smnhs.prefs';
const DEFAULT_PREFS: Prefs = { facing: 'front', lastServerUrl: '', lastEmail: '' };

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

export function SessionProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);

  useEffect(() => {
    (async () => {
      const [storedSession, storedPrefs] = await Promise.all([
        readJson<Session>(SESSION_KEY),
        readJson<Prefs>(PREFS_KEY),
      ]);
      setSession(storedSession);
      setPrefs({ ...DEFAULT_PREFS, ...storedPrefs });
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
