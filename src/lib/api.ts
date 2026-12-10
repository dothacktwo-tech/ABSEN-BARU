import type { ClassOption } from '../types';
import { clearStudentDashboardCache } from './studentCache';

// In-memory auth token store (never persisted in localStorage/sessionStorage)
let inMemoryToken: string | null = null;

// Short-lived in-memory cache for lightweight class dropdown options to avoid redundant DB queries
let cachedClassOptions: { data: ClassOption[]; expiresAt: number } | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
  if (!token) {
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
  const headers = new Headers(options.headers);
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!response.ok) {
      throw new Error(`Permintaan gagal (${response.status})`);
    }
    return (await response.text()) as unknown as T;
  }

  const data = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    const errMsg =
      (typeof data.error === 'string' && data.error) ||
      (typeof data.message === 'string' && data.message) ||
      `Permintaan gagal (${response.status})`;
    const error = new Error(errMsg) as Error & { status?: number; payload?: unknown };
    error.status = response.status;
    error.payload = data;
    throw error;
  }

  return data as T;
}

export type ConditionalFetchResult<T> =
  | { notModified: true; etag: string }
  | { notModified: false; etag: string; data: T };

export async function apiFetchConditional<T>(
  url: string,
  etag?: string
): Promise<ConditionalFetchResult<T>> {
  const headers = new Headers();
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  if (etag) {
    headers.set('If-None-Match', etag);
  }

  const response = await fetch(url, { headers });
  const responseEtag = response.headers.get('etag') || etag || '';

  if (response.status === 304) {
    return { notModified: true, etag: responseEtag };
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!response.ok) {
      throw new Error(`Permintaan gagal (${response.status})`);
    }
    return { notModified: false, etag: responseEtag, data: (await response.text()) as unknown as T };
  }

  const data = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    const errMsg =
      (typeof data.error === 'string' && data.error) ||
      (typeof data.message === 'string' && data.message) ||
      `Permintaan gagal (${response.status})`;
    const error = new Error(errMsg) as Error & { status?: number; payload?: unknown };
    error.status = response.status;
    error.payload = data;
    throw error;
  }

  return { notModified: false, etag: responseEtag, data: data as T };
}

export async function downloadCsvExport(params: URLSearchParams): Promise<void> {
  const headers = new Headers();
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  const res = await fetch(`/api/attendance/export?${params.toString()}`, { headers });
  if (!res.ok) {
    throw new Error('Gagal mengunduh laporan CSV.');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  const start = params.get('startDate') || 'rekap';
  const end = params.get('endDate') || 'absensi';
  const prefix = params.get('mode') === 'summary' ? 'rekap-total-siswa' : 'rekap-absensi';
  link.download = `${prefix}-${start}-sd-${end}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function downloadStudentsTemplate(): Promise<void> {
  const headers = new Headers();
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  const res = await fetch('/api/students/template', { headers });
  if (!res.ok) {
    throw new Error('Gagal mengunduh template upload siswa.');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = 'template-upload-siswa.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function downloadStudentReportCsv(params: URLSearchParams): Promise<void> {
  const headers = new Headers();
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  const res = await fetch(`/api/reports/students/export?${params.toString()}`, { headers });
  if (!res.ok) {
    throw new Error('Gagal mengunduh laporan data siswa (CSV).');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  const includeCredentials = params.get('includeCredentials') !== '0';
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  link.download = `laporan-data-siswa-${includeCredentials ? 'dan-akun-' : ''}${today}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

