export interface AuthUser {
  userId?: string;
  phone: string;
  email?: string;
  name: string;
  accountType?: 'parmar' | 'account';
  username?: string;
}

export interface StoredAuthSession {
  token: string;
  user: AuthUser;
  savedAt: number;
  expiresAt?: number;
}

export const AUTH_STORAGE_KEY = 'l2r_study_auth_session';
const AUTH_COOKIE_NAME = 'l2r_study_auth';

// Session token is held strictly in JS/React memory (never persisted in localStorage/sessionStorage).
// Persistence across page reloads is handled securely by the server's HttpOnly session cookie.
let inMemorySession: StoredAuthSession | null = null;

/**
 * Decode the `exp` claim (in ms) from a standard JWT without external dependencies.
 */
export function decodeJwtExpiryMs(token: string): number | undefined {
  if (!token || typeof token !== 'string') return undefined;
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const json = atob(padded);
    const payload = JSON.parse(json) as { exp?: unknown };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    // Non-JWT or malformed payload
  }
  return undefined;
}

export function isStoredSessionExpired(session: StoredAuthSession | null | undefined): boolean {
  if (!session || !session.token) return true;
  const expMs = session.expiresAt ?? decodeJwtExpiryMs(session.token);
  if (typeof expMs === 'number' && Date.now() >= expMs - 10_000) {
    return true;
  }
  return false;
}

export function clearStoredAuthSession(): void {
  inMemorySession = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {
      // ignore
    }
    try {
      window.sessionStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  if (typeof document !== 'undefined') {
    try {
      document.cookie = `${AUTH_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax`;
    } catch {
      // ignore
    }
  }
}

export function saveStoredAuthSession(token: string, user: AuthUser): StoredAuthSession {
  const cleanToken = String(token || '').trim();
  const expiresAt = decodeJwtExpiryMs(cleanToken);
  const cleanPhone = String(user.phone || '').trim();
  const cleanEmail = String(user.email || '').trim();
  const cleanUserId = String(user.userId || '').trim();
  const session: StoredAuthSession = {
    token: cleanToken,
    user: {
      ...(cleanUserId ? { userId: cleanUserId } : {}),
      phone: cleanPhone,
      ...(cleanEmail ? { email: cleanEmail } : {}),
      name:
        String(user.name || '').trim() ||
        (cleanPhone ? `Student (${cleanPhone.slice(-4)})` : cleanEmail || cleanUserId || 'Student'),
      ...(user.accountType ? { accountType: user.accountType } : {}),
      ...(user.username ? { username: String(user.username).trim() } : {})
    },
    savedAt: Date.now(),
    ...(expiresAt ? { expiresAt } : {})
  };

  inMemorySession = session;
  return session;
}

export function loadStoredAuthSession(): StoredAuthSession | null {
  if (inMemorySession && !isStoredSessionExpired(inMemorySession)) {
    return inMemorySession;
  }
  inMemorySession = null;
  return null;
}
