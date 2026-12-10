import type { ClassOption } from '../types';
import { clearStudentDashboardCache } from './studentCache';

type SupabaseServiceModule = typeof import('./supabaseService');

let supabaseServicePromise: Promise<SupabaseServiceModule> | null = null;

function loadSupabaseService(): Promise<SupabaseServiceModule> {
  if (!supabaseServicePromise) {
    supabaseServicePromise = import('./supabaseService');
  }
  return supabaseServicePromise;
}

// In-memory auth token store (never persisted in localStorage/sessionStorage)
let inMemoryToken: string | null = null;

// Short-lived in-memory cache for lightweight class dropdown options to avoid redundant Supabase queries
let cachedClassOptions: { data: ClassOption[]; expiresAt: number } | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
  if (!token) {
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
}

export async function fetchClassOptions(force = false): Promise<ClassOption[]> {
  if (!force && cachedClassOptions && Date.now() < cachedClassOptions.expiresAt) {
    return cachedClassOptions.data;
  }
  const res = await apiFetch<{ classes: ClassOption[] }>('/api/classes/options');
  cachedClassOptions = {
    data: res.classes,
    expiresAt: Date.now() + 60_000,
  };
  return res.classes;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const svc = await loadSupabaseService();
  return svc.dispatchSupabaseApi<T>(url, options);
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

function triggerCsvDownload(csvText: string, filename: string): void {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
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
