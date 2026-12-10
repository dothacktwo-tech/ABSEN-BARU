import type { AuthRole, AuthUser } from '../types';

export const AUTH_SESSION_STORAGE_KEY = 'siabsen_auth_session_v1';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days unless user clicks Sign Out

export interface PersistedAuthSession {
  v: 1;
  token: string;
  user: AuthUser;
  pv: string;
  activePage?: string;
  savedAt: number;
  expiresAt: number;
  lastActivityAt: number;
}

const VALID_ROLES = new Set<AuthRole>(['admin', 'teacher', 'piket', 'student']);

function isValidAuthUser(raw: unknown): raw is AuthUser {
  if (!raw || typeof raw !== 'object') return false;
  const u = raw as Record<string, unknown>;
  return (
    typeof u.id === 'number' &&
    Number.isFinite(u.id) &&
    u.id > 0 &&
    typeof u.name === 'string' &&
    u.name.trim().length > 0 &&
    typeof u.email === 'string' &&
    typeof u.role === 'string' &&
    VALID_ROLES.has(u.role as AuthRole)
  );
}

export function readPersistedSession(): PersistedAuthSession | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedAuthSession>;
    if (
      parsed.v !== 1 ||
      typeof parsed.token !== 'string' ||
      !parsed.token.trim() ||
      !isValidAuthUser(parsed.user) ||
      typeof parsed.expiresAt !== 'number' ||
      Date.now() >= parsed.expiresAt
    ) {
      window.localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
      return null;
    }
    const savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now();
    return {
      v: 1,
      token: parsed.token,
      user: parsed.user,
      pv: typeof parsed.pv === 'string' ? parsed.pv : '',
      activePage: typeof parsed.activePage === 'string' ? parsed.activePage : undefined,
      savedAt,
      expiresAt: parsed.expiresAt,
      lastActivityAt:
        typeof parsed.lastActivityAt === 'number' && Number.isFinite(parsed.lastActivityAt)
          ? parsed.lastActivityAt
          : savedAt,
    };
  } catch {
    return null;
  }
}

export function savePersistedSession(params: {
  token: string;
  user: AuthUser;
  pv: string;
  activePage?: string;
}): void {
  try {
    if (typeof window === 'undefined') return;
    const now = Date.now();
    const payload: PersistedAuthSession = {
      v: 1,
      token: params.token,
      user: params.user,
      pv: params.pv,
      activePage: params.activePage,
      savedAt: now,
      expiresAt: now + SESSION_TTL_MS,
      lastActivityAt: now,
    };
    window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function updatePersistedSessionUser(user: AuthUser, pv?: string): void {
  const existing = readPersistedSession();
  if (!existing) return;
  try {
    if (typeof window === 'undefined') return;
    const updated: PersistedAuthSession = {
      ...existing,
      user,
      pv: pv !== undefined ? pv : existing.pv,
    };
    window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
}

export function updatePersistedActivePage(activePage: string): void {
  const existing = readPersistedSession();
  if (!existing) return;
  try {
    if (typeof window === 'undefined') return;
    const updated: PersistedAuthSession = {
      ...existing,
      activePage,
    };
    window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
}

export function updatePersistedLastActivity(timestamp = Date.now()): void {
  const existing = readPersistedSession();
  if (!existing) return;
  try {
    if (typeof window === 'undefined') return;
    const updated: PersistedAuthSession = {
      ...existing,
      lastActivityAt: timestamp,
    };
    window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
}

export function clearPersistedSession(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
