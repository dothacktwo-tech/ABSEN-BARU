import type { AuthUser, StudentDashboardResponse, StudentGender, StudentPeriodType } from '../types';

const CACHE_PREFIX = 'siabsen_stu_dash_v2:';
const PROFILE_SESSION_KEY = 'siabsen_stu_profile_v1';

export interface StudentSessionProfile {
  id: number;
  name: string;
  nisn: string;
  username?: string;
  class_id?: number | null;
  class_name: string;
  gender: StudentGender;
  rfid_uid?: string | null;
}

// Save only basic non-sensitive student biodata in sessionStorage (never auth tokens or passwords)
export function saveStudentSessionProfile(profile: Pick<AuthUser, 'id' | 'name' | 'nisn' | 'username' | 'class_id' | 'class_name' | 'gender' | 'rfid_uid'>): void {
  try {
    const payload: StudentSessionProfile = {
      id: profile.id,
      name: profile.name,
      nisn: profile.nisn || '',
      username: profile.username,
      class_id: profile.class_id ?? null,
      class_name: profile.class_name || 'Belum Ada Kelas',
      gender: profile.gender === 'P' ? 'P' : 'L',
      rfid_uid: profile.rfid_uid ?? null,
    };
    window.sessionStorage.setItem(PROFILE_SESSION_KEY, JSON.stringify(payload));
  } catch {
    // Ignore if sessionStorage is unavailable
  }
}

export function readStudentSessionProfile(expectedStudentId?: number): StudentSessionProfile | null {
  try {
    const raw = window.sessionStorage.getItem(PROFILE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StudentSessionProfile;
    if (!parsed || typeof parsed.id !== 'number' || typeof parsed.name !== 'string') {
      return null;
    }
    if (typeof expectedStudentId === 'number' && parsed.id !== expectedStudentId) {
      window.sessionStorage.removeItem(PROFILE_SESSION_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearStudentSessionProfile(): void {
  try {
    window.sessionStorage.removeItem(PROFILE_SESSION_KEY);
  } catch {
    // Ignore storage errors
  }
}

// Freshness window before checking server via conditional ETag (304)
const PERIOD_TTL_MS: Record<StudentPeriodType, number> = {
  daily: 3 * 60 * 1000, // 3 menit untuk periode hari ini
  weekly: 8 * 60 * 1000, // 8 menit untuk periode mingguan
  monthly: 10 * 60 * 1000, // 10 menit untuk periode bulanan
};

export interface StudentDashboardCacheEntry {
  etag: string;
  cachedAt: number;
  serverDate: string;
  data: StudentDashboardResponse;
}

function buildKey(studentId: number, period: StudentPeriodType): string {
  return `${CACHE_PREFIX}${studentId}:${period}`;
}

export function getTodayJakartaKey(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

export function readStudentDashboardCache(
  studentId: number,
  period: StudentPeriodType
): StudentDashboardCacheEntry | null {
  try {
    const raw = window.localStorage.getItem(buildKey(studentId, period));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StudentDashboardCacheEntry;
    if (!parsed || typeof parsed.cachedAt !== 'number' || !parsed.data || !parsed.data.student) {
      return null;
    }
    // Ensure strict student ownership isolation
    if (parsed.data.student.id !== studentId) {
      window.localStorage.removeItem(buildKey(studentId, period));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isStudentCacheFresh(
  entry: StudentDashboardCacheEntry | null,
  period: StudentPeriodType
): boolean {
  if (!entry) return false;
  if (entry.serverDate !== getTodayJakartaKey()) return false;
  return Date.now() - entry.cachedAt < PERIOD_TTL_MS[period];
}

export function writeStudentDashboardCache(
  studentId: number,
  period: StudentPeriodType,
  etag: string,
  data: StudentDashboardResponse
): void {
  const entry: StudentDashboardCacheEntry = {
    etag,
    cachedAt: Date.now(),
    serverDate: data.serverDate || getTodayJakartaKey(),
    data,
  };
  const key = buildKey(studentId, period);
  try {
    // Prune any cache belonging to a different student on shared school devices
    clearStudentDashboardCacheExcept(studentId);
    window.localStorage.setItem(key, JSON.stringify(entry));
  } catch {
    // Handle storage quota full gracefully by clearing our old cache keys and retrying once
    try {
      clearStudentDashboardCache();
      window.localStorage.setItem(key, JSON.stringify(entry));
    } catch {
      // Ignore if localStorage is disabled
    }
  }
}

export function touchStudentDashboardCache(
  studentId: number,
  period: StudentPeriodType,
  etag?: string
): void {
  const existing = readStudentDashboardCache(studentId, period);
  if (!existing) return;
  writeStudentDashboardCache(studentId, period, etag || existing.etag, existing.data);
}

export function updateCachedStudentPendingPassword(studentId: number, requestedAt: string): void {
  const periods: StudentPeriodType[] = ['daily', 'weekly', 'monthly'];
  for (const period of periods) {
    const existing = readStudentDashboardCache(studentId, period);
    if (!existing) continue;
    writeStudentDashboardCache(studentId, period, '', {
      ...existing.data,
      student: {
        ...existing.data.student,
        pending_password_change: true,
        pending_password_requested_at: requestedAt,
        password_change_required: false,
      },
    });
  }
}

export function clearStudentDashboardCacheExcept(studentId: number): void {
  try {
    const allowedPrefix = `${CACHE_PREFIX}${studentId}:`;
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX) && !k.startsWith(allowedPrefix)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearStudentDashboardCache(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}
