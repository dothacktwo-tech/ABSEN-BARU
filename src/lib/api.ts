import type { ClassOption } from '../types';
import { clearPersistedSession, readPersistedSession } from './sessionStore';
import { clearStudentDashboardCache } from './studentCache';

type SupabaseServiceModule = typeof import('./supabaseService');

let supabaseServicePromise: Promise<SupabaseServiceModule> | null = null;

function loadSupabaseService(): Promise<SupabaseServiceModule> {
  if (!supabaseServicePromise) {
    supabaseServicePromise = import('./supabaseService');
  }
  return supabaseServicePromise;
}

// Restores active session token across browser refreshes; cleared immediately on Sign Out
let inMemoryToken: string | null = readPersistedSession()?.token ?? null;

// Short-lived in-memory cache for lightweight class dropdown options to avoid redundant Supabase queries
let cachedClassOptions: { data: ClassOption[]; expiresAt: number } | null = null;

// Fast in-memory GET response cache + in-flight deduplication to eliminate repeated loads when switching menus
interface ApiCacheEntry {
  data: unknown;
  expiresAt: number;
}
const apiGetCache = new Map<string, ApiCacheEntry>();
const apiInFlight = new Map<string, Promise<unknown>>();
const MAX_API_CACHE_ENTRIES = 60;

function getCacheTtlMs(url: string): number {
  if (url.includes('refresh=1')) return 0;
  if (url.startsWith('/api/auth/me') || url.startsWith('/api/backup/')) return 0;
  if (
    url.startsWith('/api/supabase/') ||
    url.startsWith('/api/students/bulk-status-targets') ||
    url.startsWith('/api/students/reactivation-requests') ||
    url.startsWith('/api/students/password-requests') ||
    url.startsWith('/api/attendance/manual/checkin-bulk-targets')
  ) {
    return 0;
  }
  if (url.startsWith('/api/settings') || url.startsWith('/api/menu') || url.startsWith('/api/classes')) {
    return 120_000; // 2 min (immediately invalidated on any write)
  }
  if (url.startsWith('/api/dashboard') || url.startsWith('/api/kiosk/absent-today')) {
    return 25_000; // 25 sec (realtime & writes invalidate immediately)
  }
  if (url.startsWith('/api/students') || url.startsWith('/api/users') || url.startsWith('/api/announcements')) {
    return 45_000; // 45 sec (writes invalidate immediately)
  }
  if (url.startsWith('/api/reports') || url.startsWith('/api/analytics') || url.startsWith('/api/attendance')) {
    return 45_000;
  }
  return 15_000;
}

export function clearApiResponseCache(): void {
  apiGetCache.clear();
  apiInFlight.clear();
}

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
  if (!token) {
    clearPersistedSession();
    clearApiResponseCache();
    if (supabaseServicePromise) {
      void supabaseServicePromise.then((svc) => {
        svc.setCurrentSessionUser(null);
        svc.invalidateReferenceCaches();
      });
    }
    cachedClassOptions = null;
    clearStudentDashboardCache();
  }
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function invalidateClassOptionsCache(): void {
  cachedClassOptions = null;
  for (const key of apiGetCache.keys()) {
    if (key.startsWith('/api/classes')) apiGetCache.delete(key);
  }
}

export async function fetchClassOptions(force = false): Promise<ClassOption[]> {
  if (!force && cachedClassOptions && Date.now() < cachedClassOptions.expiresAt) {
    return cachedClassOptions.data;
  }
  const res = await apiFetch<{ classes: ClassOption[] }>('/api/classes/options');
  cachedClassOptions = {
    data: res.classes,
    expiresAt: Date.now() + 180_000,
  };
  return res.classes;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();

  // Any mutating request invalidates cached GET responses so subsequent reads reflect fresh data
  if (method !== 'GET') {
    apiGetCache.clear();
    const svc = await loadSupabaseService();
    return svc.dispatchSupabaseApi<T>(url, options);
  }

  const ttlMs = getCacheTtlMs(url);
  if (ttlMs > 0) {
    const cached = apiGetCache.get(url);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data as T;
    }
    const pending = apiInFlight.get(url);
    if (pending) {
      return pending as Promise<T>;
    }
  }

  const promise = (async () => {
    const svc = await loadSupabaseService();
    const data = await svc.dispatchSupabaseApi<T>(url, options);
    if (ttlMs > 0) {
      if (apiGetCache.size >= MAX_API_CACHE_ENTRIES && !apiGetCache.has(url)) {
        const oldestKey = apiGetCache.keys().next().value;
        if (oldestKey) apiGetCache.delete(oldestKey);
      }
      apiGetCache.set(url, { data, expiresAt: Date.now() + ttlMs });
    }
    return data;
  })();

  if (ttlMs > 0) {
    apiInFlight.set(url, promise);
    try {
      return await promise;
    } finally {
      if (apiInFlight.get(url) === promise) {
        apiInFlight.delete(url);
      }
    }
  }
  return promise;
}

export type ConditionalFetchResult<T> =
  | { notModified: true; etag: string }
  | { notModified: false; etag: string; data: T };

export async function apiFetchConditional<T>(
  url: string,
  _etag?: string
): Promise<ConditionalFetchResult<T>> {
  const svc = await loadSupabaseService();
  const data = await svc.dispatchSupabaseApi<T>(url, { method: 'GET' });
  return {
    notModified: false,
    etag: String(Date.now()),
    data,
  };
}

function triggerFileDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

function triggerCsvDownload(csvText: string, filename: string): void {
  triggerFileDownload(csvText, filename, 'text/csv;charset=utf-8;');
}

export async function downloadBackupJson(): Promise<{
  filename: string;
  counts: Record<string, number>;
}> {
  const backup = await apiFetch<{
    exported_at: string;
    counts: Record<string, number>;
    [key: string]: unknown;
  }>('/api/backup/export');
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const hhmm = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(new Date())
    .replace(':', '');
  const filename = `backup-siabsen-${today}-${hhmm}.json`;
  triggerFileDownload(JSON.stringify(backup, null, 2), filename, 'application/json;charset=utf-8;');
  return { filename, counts: backup.counts || {} };
}

export async function downloadCsvExport(params: URLSearchParams): Promise<void> {
  const svc = await loadSupabaseService();
  const csv = await svc.buildAttendanceCsvDirect(params);
  const start = params.get('startDate') || 'rekap';
  const end = params.get('endDate') || 'absensi';
  const prefix = params.get('mode') === 'summary' ? 'rekap-total-siswa' : 'rekap-absensi';
  triggerCsvDownload(csv, `${prefix}-${start}-sd-${end}.csv`);
}

export async function downloadStudentsTemplate(): Promise<void> {
  const svc = await loadSupabaseService();
  const csv = svc.buildStudentsTemplateCsvDirect();
  triggerCsvDownload(csv, 'template-upload-siswa.csv');
}

export async function downloadStudentReportCsv(params: URLSearchParams): Promise<void> {
  const svc = await loadSupabaseService();
  const csv = await svc.buildStudentReportCsvDirect(params);
  const includeCredentials = params.get('includeCredentials') !== '0';
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  triggerCsvDownload(csv, `laporan-data-siswa-${includeCredentials ? 'dan-akun-' : ''}${today}.csv`);
}

export type BulkImportProgress = import('./supabaseService').BulkImportProgress;
export type BulkImportResult = import('./supabaseService').BulkImportResult;

export async function bulkImportStudents(
  payload: {
    importMode: string;
    rows: Array<Record<string, unknown>>;
  },
  onProgress?: (progress: BulkImportProgress) => void
): Promise<BulkImportResult> {
  apiGetCache.clear();
  const svc = await loadSupabaseService();
  return svc.runBulkImportStudentsDirect(payload, onProgress);
}
