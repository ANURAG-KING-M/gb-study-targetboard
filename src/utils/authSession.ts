export interface AuthUser {
  userId?: string;
  phone: string;
  email?: string;
  name: string;
}

export interface StoredAuthSession {
  token: string;
  user: AuthUser;
  savedAt: number;
  expiresAt?: number;
}

export const AUTH_STORAGE_KEY = 'l2r_study_auth_session';
const AUTH_COOKIE_NAME = 'l2r_study_auth';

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

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const prefix = `${name}=`;
    const parts = document.cookie ? document.cookie.split('; ') : [];
    for (const part of parts) {
      if (part.startsWith(prefix)) {
        return decodeURIComponent(part.slice(prefix.length));
      }
    }
  } catch {
    // ignore cookie errors
  }
  return null;
}

function writeCookie(name: string, value: string, maxAgeSeconds: number): void {
  if (typeof document === 'undefined') return;
  try {
    const encoded = encodeURIComponent(value);
    if (encoded.length > 3800) return;
    const secureFlag = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encoded}; Path=/; Max-Age=${maxAgeSeconds}; SameSite=Lax${secureFlag}`;
  } catch {
    // ignore cookie errors
  }
}

function deleteCookie(name: string): void {
  if (typeof document === 'undefined') return;
  try {
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`;
  } catch {
    // ignore
  }
}

export function clearStoredAuthSession(): void {
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // ignore
  }
  try {
    sessionStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // ignore
  }
  deleteCookie(AUTH_COOKIE_NAME);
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
      name: String(user.name || '').trim() || (cleanPhone ? `Student (${cleanPhone.slice(-4)})` : 'Student')
    },
    savedAt: Date.now(),
    ...(expiresAt ? { expiresAt } : {})
  };

  const serialized = JSON.stringify(session);
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, serialized);
  } catch {
    // ignore storage quota/privacy errors
  }
  try {
    sessionStorage.setItem(AUTH_STORAGE_KEY, serialized);
  } catch {
    // ignore
  }
  const maxAge = expiresAt
    ? Math.max(60, Math.floor((expiresAt - Date.now()) / 1000))
    : 60 * 60 * 24 * 30;
  writeCookie(AUTH_COOKIE_NAME, serialized, maxAge);

  return session;
}

export function loadStoredAuthSession(): StoredAuthSession | null {
  let raw: string | null = null;
  let restoredFromFallback = false;

  try {
    raw = localStorage.getItem(AUTH_STORAGE_KEY);
  } catch {
    // ignore
  }

  if (!raw) {
    try {
      raw = sessionStorage.getItem(AUTH_STORAGE_KEY);
      if (raw) restoredFromFallback = true;
    } catch {
      // ignore
    }
  }

  if (!raw) {
    raw = readCookie(AUTH_COOKIE_NAME);
    if (raw) restoredFromFallback = true;
  }

  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as StoredAuthSession;
    const hasContact =
      (typeof parsed?.user?.phone === 'string' && parsed.user.phone.trim()) ||
      (typeof parsed?.user?.email === 'string' && parsed.user.email.trim()) ||
      (typeof parsed?.user?.userId === 'string' && parsed.user.userId.trim());

    if (!parsed || typeof parsed.token !== 'string' || !parsed.token.trim() || !parsed.user || !hasContact) {
      clearStoredAuthSession();
      return null;
    }

    const cleanPhone = String(parsed.user.phone || '').trim();
    const cleanEmail = String(parsed.user.email || '').trim();
    const cleanUserId = String(parsed.user.userId || '').trim();

    const normalized: StoredAuthSession = {
      token: parsed.token.trim(),
      user: {
        ...(cleanUserId ? { userId: cleanUserId } : {}),
        phone: cleanPhone,
        ...(cleanEmail ? { email: cleanEmail } : {}),
        name:
          String(parsed.user.name || '').trim() ||
          (cleanPhone ? `Student (${cleanPhone.slice(-4)})` : cleanEmail || 'Student')
      },
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : decodeJwtExpiryMs(parsed.token.trim())
    };

    if (isStoredSessionExpired(normalized)) {
      clearStoredAuthSession();
      return null;
    }

    if (restoredFromFallback) {
      saveStoredAuthSession(normalized.token, normalized.user);
    }

    return normalized;
  } catch {
    clearStoredAuthSession();
    return null;
  }
}
