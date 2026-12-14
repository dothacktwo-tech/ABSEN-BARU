import type { AuthUser, StudentDashboardResponse, StudentGender, StudentPeriodType } from '../types';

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

// Pure in-memory session & dashboard cache (zero localStorage/sessionStorage persistence)
let inMemoryStudentProfile: StudentSessionProfile | null = null;
const inMemoryDashboardCache = new Map<string, StudentDashboardCacheEntry>();

export function saveStudentSessionProfile(
  profile: Pick<AuthUser, 'id' | 'name' | 'nisn' | 'username' | 'class_id' | 'class_name' | 'gender' | 'rfid_uid'>
): void {
  inMemoryStudentProfile = {
    id: profile.id,
    name: profile.name,
    nisn: profile.nisn || '',
    username: profile.username,
    class_id: profile.class_id ?? null,
    class_name: profile.class_name || 'Belum Ada Kelas',
    gender: profile.gender === 'P' ? 'P' : 'L',
    rfid_uid: profile.rfid_uid ?? null,
  };
}

export function readStudentSessionProfile(expectedStudentId?: number): StudentSessionProfile | null {
  if (!inMemoryStudentProfile) return null;
  if (typeof expectedStudentId === 'number' && inMemoryStudentProfile.id !== expectedStudentId) {
    inMemoryStudentProfile = null;
    return null;
  }
  return inMemoryStudentProfile;
}

export function clearStudentSessionProfile(): void {
  inMemoryStudentProfile = null;
}

// Short in-memory freshness window to avoid redundant Supabase queries on rapid tab switches
const PERIOD_TTL_MS: Record<StudentPeriodType, number> = {
  daily: 3 * 60 * 1000,
  weekly: 8 * 60 * 1000,
  monthly: 10 * 60 * 1000,
};

export interface StudentDashboardCacheEntry {
  etag: string;
  cachedAt: number;
  serverDate: string;
  data: StudentDashboardResponse;
}

function buildKey(studentId: number, period: StudentPeriodType): string {
  return `${studentId}:${period}`;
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
  const entry = inMemoryDashboardCache.get(buildKey(studentId, period));
  if (!entry) return null;
  if (entry.data.student.id !== studentId) {
    inMemoryDashboardCache.delete(buildKey(studentId, period));
    return null;
  }
  return entry;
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
  clearStudentDashboardCacheExcept(studentId);
  inMemoryDashboardCache.set(buildKey(studentId, period), {
    etag,
    cachedAt: Date.now(),
    serverDate: data.serverDate || getTodayJakartaKey(),
    data,
  });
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

export function updateCachedStudentPendingPassword(
  studentId: number,
  requestedAt: string,
  rfidUid?: string | null,
  autoVerifyAt?: string | null
): void {
  if (inMemoryStudentProfile && inMemoryStudentProfile.id === studentId && rfidUid !== undefined) {
    inMemoryStudentProfile = {
      ...inMemoryStudentProfile,
      rfid_uid: rfidUid,
    };
  }
  const periods: StudentPeriodType[] = ['daily', 'weekly', 'monthly'];
  for (const period of periods) {
    const existing = readStudentDashboardCache(studentId, period);
    if (!existing) continue;
    writeStudentDashboardCache(studentId, period, '', {
      ...existing.data,
      student: {
        ...existing.data.student,
        ...(rfidUid !== undefined ? { rfid_uid: rfidUid } : {}),
        pending_password_change: true,
        pending_password_requested_at: requestedAt,
        ...(autoVerifyAt !== undefined ? { pending_password_auto_verify_at: autoVerifyAt } : {}),
        password_change_required: false,
      },
    });
  }
}

export function updateCachedStudentReactivation(
  studentId: number,
  requestedAt: string,
  autoVerifyAt: string | null,
  note: string
): void {
  const periods: StudentPeriodType[] = ['daily', 'weekly', 'monthly'];
  for (const period of periods) {
    const existing = readStudentDashboardCache(studentId, period);
    if (!existing) continue;
    writeStudentDashboardCache(studentId, period, '', {
      ...existing.data,
      student: {
        ...existing.data.student,
        reactivation_requested_at: requestedAt,
        reactivation_auto_verify_at: autoVerifyAt,
        reactivation_note: note,
      },
    });
  }
}

export function clearStudentDashboardCacheExcept(studentId: number): void {
  const allowedPrefix = `${studentId}:`;
  for (const key of Array.from(inMemoryDashboardCache.keys())) {
    if (!key.startsWith(allowedPrefix)) {
      inMemoryDashboardCache.delete(key);
    }
  }
}

export function clearStudentDashboardCache(): void {
  inMemoryDashboardCache.clear();
}
