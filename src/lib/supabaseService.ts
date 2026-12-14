import {
  getSupabasePublicConfig,
  requireSupabase,
  supabase,
  supabaseConfigError,
} from '../supabaseClient';
import type {
  AnnouncementCategory,
  AnnouncementItem,
  AppSettings,
  AttendanceRecord,
  AttendanceStatus,
  AuthRole,
  AuthUser,
  CardIssueReason,
  ClassItem,
  ClassOption,
  DashboardKpis,
  DayScheduleStatus,
  HolidayItem,
  KioskAbsentStudent,
  KioskHomeroomAbsentGroup,
  ManualRosterItem,
  MenuItemConfig,
  PaginationMeta,
  StudentAttendanceSummary,
  StudentDashboardResponse,
  StudentItem,
  StudentLeaderboardItem,
  StudentLogItem,
  StudentPasswordRequest,
  StudentPeriodType,
  StudentReactivationRequest,
  StudentReportRow,
  StudentReportStats,
  StudentTimelineDay,
  TapEvent,
  UserItem,
  UserRole,
} from '../types';
import { hashPasswordBrowser, verifyPasswordBrowser } from './cryptoBrowser';
import {
  APP_RELEASE_DATE,
  APP_UPDATES,
  APP_VERSION,
  buildIncrementalMigrationSql,
  formatPasswordDeadlineLabel,
  MANAGED_SUPABASE_TABLE_SPECS,
  SUPABASE_FULL_SCHEMA_SQL,
} from './appVersion';
import {
  computeTwoPhaseSwapPlan,
  resolveBulkImportMode,
  validateBulkStudentBatch,
  type ExistingStudentRecord,
} from './bulkStudentEngine';
import {
  clearPersistedSession,
  readPersistedSession,
  savePersistedSession,
  updatePersistedSessionUser,
} from './sessionStore';

// ============================================================================
// Column Projections (NEVER use select('*') — minimal columns for low egress)
// ============================================================================
const COLS = {
  usersPublic: 'id, name, email, role, phone, created_at',
  usersAuth: 'id, name, email, role, password_hash',
  usersTeacher: 'id, name, email, role, phone',
  kelas: 'id, nama_kelas, wali_kelas_email',
  kelasOption: 'id, nama_kelas',
  siswaList:
    'id, nisn, username, nama, jenis_kelamin, kelas, rfid_uid, no_hp_ortu, aktif, kartu_ketinggalan_count, alasan_nonaktif, password_hash, pending_password_requested_at, password_verified_at',
  siswaAuth:
    'id, nisn, username, nama, jenis_kelamin, kelas, rfid_uid, aktif, password_hash, pending_password_hash, pending_password_requested_at, password_verified_at, first_login_at, alasan_nonaktif, kartu_ketinggalan_count',
  siswaAuthWithReactivation:
    'id, nisn, username, nama, jenis_kelamin, kelas, rfid_uid, aktif, password_hash, pending_password_hash, pending_password_requested_at, password_verified_at, first_login_at, alasan_nonaktif, kartu_ketinggalan_count, reactivation_requested_at, reactivation_note',
  siswaLite:
    'id, nisn, nama, jenis_kelamin, kelas, rfid_uid, aktif, kartu_ketinggalan_count, alasan_nonaktif',
  siswaRfid: 'id, nisn, nama, kelas, rfid_uid, aktif, alasan_nonaktif',
  siswaRanking: 'id, nama, kelas, jenis_kelamin',
  absensi: 'id, siswa_id, tanggal, jam_masuk, jam_pulang, status, keterangan_kartu, keterangan',
  absensiLite: 'id, siswa_id, tanggal, jam_masuk, jam_pulang, status',
  pengumuman: 'id, judul, isi, kategori, aktif, dibuat_oleh, created_at, updated_at',
  hariLibur: 'id, tanggal, nama, kategori',
  pengaturan:
    'id, nama_sekolah, alamat_sekolah, created_by, batas_jam_masuk, mulai_jam_pulang, hari_sekolah, student_idle_timeout_minutes, password_change_deadline_hours',
  pengaturanWithIdle:
    'id, nama_sekolah, alamat_sekolah, created_by, batas_jam_masuk, mulai_jam_pulang, hari_sekolah, student_idle_timeout_minutes',
  pengaturanBase:
    'id, nama_sekolah, alamat_sekolah, created_by, batas_jam_masuk, mulai_jam_pulang, hari_sekolah',
} as const;

const IDLE_TIMEOUT_LOCAL_FALLBACK_KEY = 'siabsen_student_idle_timeout_minutes_v1';
const DEFAULT_STUDENT_IDLE_TIMEOUT_MINUTES = 15;
const PW_DEADLINE_LOCAL_FALLBACK_KEY = 'siabsen_password_deadline_hours_v1';
const DEFAULT_PASSWORD_CHANGE_DEADLINE_HOURS = 48;

function clampIdleTimeoutMinutes(raw: unknown, fallback = DEFAULT_STUDENT_IDLE_TIMEOUT_MINUTES): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (rounded <= 0) return 0;
  return Math.min(180, Math.max(1, rounded));
}

function clampPasswordDeadlineHours(raw: unknown, fallback = DEFAULT_PASSWORD_CHANGE_DEADLINE_HOURS): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (rounded <= 0) return 0;
  return Math.min(720, Math.max(1, rounded));
}

function readLocalIdleTimeoutFallback(): number {
  try {
    if (typeof window === 'undefined') return DEFAULT_STUDENT_IDLE_TIMEOUT_MINUTES;
    const raw = window.localStorage.getItem(IDLE_TIMEOUT_LOCAL_FALLBACK_KEY);
    if (raw === null) return DEFAULT_STUDENT_IDLE_TIMEOUT_MINUTES;
    return clampIdleTimeoutMinutes(raw, DEFAULT_STUDENT_IDLE_TIMEOUT_MINUTES);
  } catch {
    return DEFAULT_STUDENT_IDLE_TIMEOUT_MINUTES;
  }
}

function saveLocalIdleTimeoutFallback(minutes: number): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(IDLE_TIMEOUT_LOCAL_FALLBACK_KEY, String(minutes));
    }
  } catch {
    // Ignore storage errors
  }
}

function readLocalPasswordDeadlineFallback(): number {
  try {
    if (typeof window === 'undefined') return DEFAULT_PASSWORD_CHANGE_DEADLINE_HOURS;
    const raw = window.localStorage.getItem(PW_DEADLINE_LOCAL_FALLBACK_KEY);
    if (raw === null) return DEFAULT_PASSWORD_CHANGE_DEADLINE_HOURS;
    return clampPasswordDeadlineHours(raw, DEFAULT_PASSWORD_CHANGE_DEADLINE_HOURS);
  } catch {
    return DEFAULT_PASSWORD_CHANGE_DEADLINE_HOURS;
  }
}

function saveLocalPasswordDeadlineFallback(hours: number): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(PW_DEADLINE_LOCAL_FALLBACK_KEY, String(hours));
    }
  } catch {
    // Ignore storage errors
  }
}

const AUTO_VERIFY_WINDOW_MS = 24 * 60 * 60 * 1000; // 1x24 jam
const REACTIVATION_LOCAL_FALLBACK_KEY = 'siabsen_reactivation_requests_v1';

interface LocalReactivationRecord {
  requested_at: string;
  note: string;
}

function parseFlexibleTimestampMs(raw: unknown): number {
  const clean = String(raw || '').trim();
  if (!clean) return NaN;
  // Support Jakarta space-separated timestamp "YYYY-MM-DD HH:mm:ss" as WIB (+07:00)
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(:\d{2})?$/.test(clean)) {
    const isoWib = `${clean.replace(/\s+/, 'T')}+07:00`;
    return Date.parse(isoWib);
  }
  return Date.parse(clean);
}

function computeAutoVerifyIso(requestedAt: unknown): string | null {
  const startMs = parseFlexibleTimestampMs(requestedAt);
  if (!Number.isFinite(startMs)) return null;
  return new Date(startMs + AUTO_VERIFY_WINDOW_MS).toISOString();
}

function isMissingReactivationColError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const msg = String(err.message || '');
  return (
    err.code === '42703' ||
    err.code === 'PGRST204' ||
    msg.includes('reactivation_requested_at') ||
    msg.includes('reactivation_note')
  );
}

function readLocalReactivationMap(): Record<string, LocalReactivationRecord> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(REACTIVATION_LOCAL_FALLBACK_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, LocalReactivationRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveLocalReactivationEntry(studentId: number, requestedAt: string, note: string): void {
  try {
    if (typeof window === 'undefined') return;
    const map = readLocalReactivationMap();
    map[String(studentId)] = { requested_at: requestedAt, note };
    window.localStorage.setItem(REACTIVATION_LOCAL_FALLBACK_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

function deleteLocalReactivationEntry(studentId: number): void {
  try {
    if (typeof window === 'undefined') return;
    const map = readLocalReactivationMap();
    if (String(studentId) in map) {
      delete map[String(studentId)];
      window.localStorage.setItem(REACTIVATION_LOCAL_FALLBACK_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors
  }
}

function formatDeactivatedReasonLabel(reason: string, deadlineHours: number): string {
  const clean = String(reason || '').trim();
  if (clean === 'auto_password_expired') {
    const label = deadlineHours > 0 ? formatPasswordDeadlineLabel(deadlineHours) : 'yang ditentukan Admin';
    return `Melewati batas waktu penggantian password awal (${label})`;
  }
  if (clean === 'auto_missed_card') {
    return 'Dinonaktifkan otomatis (3x kartu RFID ketinggalan)';
  }
  if (clean === 'manual_admin' || !clean) {
    return 'Dinonaktifkan oleh Administrator sekolah';
  }
  return clean;
}

import { DEFAULT_MENU_ITEMS } from './defaultMenu';
export { DEFAULT_MENU_ITEMS };

// ============================================================================
// Session, Caches & Live Tap Feed (auto-hydrated from verified persisted session)
// ============================================================================
let currentSessionUser: AuthUser | null = readPersistedSession()?.user ?? null;
let inMemoryMenuConfig: MenuItemConfig[] = DEFAULT_MENU_ITEMS.map((m) => ({ ...m }));
const manualUnlockedKeys = new Set<string>();
const recentTapFeed: TapEvent[] = [];
let tapSeq = 1;
const tapListeners = new Set<(tap: TapEvent) => void>();

interface SettingsRow {
  id: number;
  nama_sekolah: string;
  alamat_sekolah: string;
  created_by: string;
  batas_jam_masuk: string;
  mulai_jam_pulang: string;
  hari_sekolah: string;
  student_idle_timeout_minutes: number;
  password_change_deadline_hours: number;
}

interface KelasRow {
  id: number;
  nama_kelas: string;
  wali_kelas_email: string | null;
}

interface StudentLiteRow {
  id: number;
  nisn: string;
  nama: string;
  jenis_kelamin: 'L' | 'P';
  kelas: string;
  rfid_uid: string | null;
  aktif: boolean;
  kartu_ketinggalan_count: number;
  alasan_nonaktif: string;
}

interface AbsensiRow {
  id: number;
  siswa_id: number;
  tanggal: string;
  jam_masuk: string | null;
  jam_pulang: string | null;
  status: string;
  keterangan_kartu: string;
  keterangan: string;
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const REFERENCE_TTL_MS = 10 * 60_000; // 10 minutes for settings, holidays, kelas, teachers (writes invalidate immediately)
const STUDENTS_LITE_TTL_MS = 5 * 60_000; // 5 minutes for lightweight student directory (writes invalidate immediately)
const ABSENSI_DAY_TTL_MS = 60_000; // 60 seconds for single-day attendance (auto-invalidated on write/realtime)
const ABSENSI_RANGE_TTL_MS = 2 * 60_000; // 2 minutes for report/analytics date ranges
const ANNOUNCEMENTS_TTL_MS = 5 * 60_000; // 5 minutes for active announcements

let settingsCache: CacheEntry<SettingsRow> | null = null;
let settingsInFlight: Promise<SettingsRow> | null = null;

let holidaysCache: CacheEntry<HolidayItem[]> | null = null;
let holidaysInFlight: Promise<HolidayItem[]> | null = null;

let kelasCache: CacheEntry<KelasRow[]> | null = null;
let kelasInFlight: Promise<KelasRow[]> | null = null;

let teachersCache: CacheEntry<UserItem[]> | null = null;
let teachersInFlight: Promise<UserItem[]> | null = null;

let studentsLiteCache: CacheEntry<StudentLiteRow[]> | null = null;
let studentsLiteInFlight: Promise<StudentLiteRow[]> | null = null;

interface StudentSummaryCounts {
  totalRegisteredCards: number;
  totalActiveStudents: number;
}
let studentSummaryCountsCache: CacheEntry<StudentSummaryCounts> | null = null;
let studentSummaryCountsInFlight: Promise<StudentSummaryCounts> | null = null;

let activeAnnouncementsCache: CacheEntry<AnnouncementItem[]> | null = null;
let activeAnnouncementsInFlight: Promise<AnnouncementItem[]> | null = null;

const absensiByDateCache = new Map<string, CacheEntry<AbsensiRow[]>>();
const absensiByDateInFlight = new Map<string, Promise<AbsensiRow[]>>();

const absensiRangeCache = new Map<string, CacheEntry<AbsensiRow[]>>();
const absensiRangeInFlight = new Map<string, Promise<AbsensiRow[]>>();

let firstAttendanceDateCache: CacheEntry<string | null> | null = null;
let firstAttendanceDateInFlight: Promise<string | null> | null = null;

export function setCurrentSessionUser(user: AuthUser | null): void {
  currentSessionUser = user;
  if (!user) {
    clearPersistedSession();
    manualUnlockedKeys.clear();
  }
}

async function computePasswordFingerprintBrowser(
  passwordHash: string | null | undefined
): Promise<string> {
  const clean = String(passwordHash || '').trim();
  if (!clean) return 'default';
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const bytes = new TextEncoder().encode(`siabsen-pv:${clean}`);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .slice(0, 8)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback below if subtle crypto is unavailable in non-secure context
  }
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv-${(hash >>> 0).toString(16)}`;
}

export function getCurrentSessionUser(): AuthUser | null {
  return currentSessionUser;
}

export function invalidateStudentsCache(): void {
  studentsLiteCache = null;
  studentsLiteInFlight = null;
  studentSummaryCountsCache = null;
  studentSummaryCountsInFlight = null;
}

export function invalidateAttendanceCaches(date?: string): void {
  if (date) {
    absensiByDateCache.delete(date);
    absensiByDateInFlight.delete(date);
  } else {
    absensiByDateCache.clear();
    absensiByDateInFlight.clear();
  }
  absensiRangeCache.clear();
  absensiRangeInFlight.clear();
  firstAttendanceDateCache = null;
  firstAttendanceDateInFlight = null;
}

export function invalidateReferenceCaches(): void {
  settingsCache = null;
  settingsInFlight = null;
  holidaysCache = null;
  holidaysInFlight = null;
  kelasCache = null;
  kelasInFlight = null;
  teachersCache = null;
  teachersInFlight = null;
  activeAnnouncementsCache = null;
  activeAnnouncementsInFlight = null;
  invalidateStudentsCache();
  invalidateAttendanceCaches();
}

function createHttpError(message: string, status = 400, payload?: unknown): Error {
  const err = new Error(message) as Error & { status?: number; payload?: unknown };
  err.status = status;
  err.payload = payload;
  return err;
}

function requireStaff(allowedRoles?: UserRole[]): AuthUser {
  if (!currentSessionUser) {
    throw createHttpError('Sesi tidak ditemukan. Silakan login terlebih dahulu.', 401);
  }
  if (currentSessionUser.role === 'student') {
    throw createHttpError('Akses ditolak. Fitur ini hanya untuk petugas dan guru.', 403);
  }
  if (allowedRoles && !allowedRoles.includes(currentSessionUser.role)) {
    throw createHttpError('Akses ditolak. Hanya Administrator yang memiliki izin untuk tindakan ini.', 403);
  }
  return currentSessionUser;
}

function requireStudentSession(): AuthUser {
  if (!currentSessionUser || currentSessionUser.role !== 'student') {
    throw createHttpError('Sesi siswa tidak ditemukan. Silakan login kembali.', 401);
  }
  return currentSessionUser;
}

// Memory-bounded sliding-window rate limiter for auth & credential mutations
interface ClientRateBucket {
  count: number;
  resetAt: number;
}
const clientRateBuckets = new Map<string, ClientRateBucket>();
const MAX_CLIENT_RATE_BUCKETS = 500;

function checkClientRateLimit(
  namespace: string,
  key: string,
  maxAttempts: number,
  windowMs: number
): void {
  const now = Date.now();
  if (clientRateBuckets.size >= MAX_CLIENT_RATE_BUCKETS) {
    for (const [k, b] of clientRateBuckets.entries()) {
      if (b.resetAt <= now) clientRateBuckets.delete(k);
    }
  }
  const bucketKey = `${namespace}:${key}`;
  const existing = clientRateBuckets.get(bucketKey);
  if (!existing || existing.resetAt <= now) {
    clientRateBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return;
  }
  if (existing.count >= maxAttempts) {
    const waitSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    throw createHttpError(
      `Terlalu banyak percobaan. Silakan tunggu ${waitSec} detik sebelum mencoba lagi.`,
      429
    );
  }
  existing.count += 1;
}

function resetClientRateLimit(namespace: string, key: string): void {
  clientRateBuckets.delete(`${namespace}:${key}`);
}

function isStrongStudentPassword(pw: string): boolean {
  return (
    pw.length >= 8 &&
    /[A-Z]/.test(pw) &&
    /[0-9]/.test(pw) &&
    /[^A-Za-z0-9\s]/.test(pw)
  );
}

// Sanitize user input before placing inside PostgREST `.or(...)` filter expressions
function sanitizeSearchTerm(raw: string): string {
  return raw.replace(/[,()\\*%'":;{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function sanitizeLoginIdentifier(raw: string): string {
  return raw.replace(/[,()\\*%'":;{}\s]/g, '').trim().slice(0, 120);
}

function normalizePagination(pageRaw: unknown, limitRaw: unknown, defaultLimit = 10, maxLimit = 50) {
  const page = Math.max(1, Number.parseInt(String(pageRaw ?? '1'), 10) || 1);
  const limit = Math.min(maxLimit, Math.max(5, Number.parseInt(String(limitRaw ?? String(defaultLimit)), 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

function buildPaginationMeta(page: number, limit: number, total: number): PaginationMeta {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return { page: Math.min(page, totalPages), limit, total, totalPages };
}

// ============================================================================
// Jakarta Timezone & Schedule Helpers
// ============================================================================
export function getJakartaNow(): { date: string; time: string; hhmm: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    time: `${hour}:${map.minute}:${map.second}`,
    hhmm: `${hour}:${map.minute}`,
  };
}

function parseTimeToMinutes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = String(raw).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

function computeLateMeta(
  status: string,
  checkInTime: string | null | undefined,
  checkInLimit: string
): { late_minutes: number | null; late_detail: string | null } {
  if (status !== 'terlambat') return { late_minutes: null, late_detail: null };
  const inMin = parseTimeToMinutes(checkInTime);
  const limitMin = parseTimeToMinutes(checkInLimit);
  if (inMin === null || limitMin === null || inMin <= limitMin) {
    return { late_minutes: null, late_detail: null };
  }
  const diff = inMin - limitMin;
  const hours = Math.floor(diff / 60);
  const mins = diff % 60;
  const detail =
    hours > 0 && mins > 0
      ? `Terlambat ${hours} jam ${mins} menit`
      : hours > 0
        ? `Terlambat ${hours} jam`
        : `Terlambat ${mins} menit`;
  return { late_minutes: diff, late_detail: detail };
}

function parseSchoolDays(raw: string | null | undefined): number[] {
  try {
    const parsed = JSON.parse(raw || '[1,2,3,4,5]');
    if (Array.isArray(parsed)) {
      return parsed.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
    }
  } catch {
    // ignore
  }
  return [1, 2, 3, 4, 5];
}

function getDayOfWeekUtc(dateStr: string): number {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? 1 : d.getUTCDay();
}

function evaluateDayStatus(
  dateStr: string,
  schoolDays: number[],
  holidays: HolidayItem[]
): DayScheduleStatus {
  const match = holidays.find((h) => h.date === dateStr);
  if (match) {
    return { isHoliday: true, reason: match.name, category: 'holiday' };
  }
  const dow = getDayOfWeekUtc(dateStr);
  if (!schoolDays.includes(dow)) {
    const dayNames = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    return { isHoliday: true, reason: `Hari Libur Rutin (${dayNames[dow]})`, category: 'off_day' };
  }
  return { isHoliday: false, reason: 'Hari Sekolah Efektif', category: 'school_day' };
}

function enumerateDates(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const start = new Date(`${startDate}T12:00:00Z`);
  const end = new Date(`${endDate}T12:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return dates;
  const cur = new Date(start);
  let guard = 0;
  while (cur <= end && guard < 366) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
    guard += 1;
  }
  return dates;
}

function offsetDateStr(baseDate: string, offsetDays: number): string {
  const d = new Date(`${baseDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

// ============================================================================
// Deduplicated & Cached Reference / Entity Loaders (Zero Duplicate Round-Trips)
// ============================================================================
async function loadSettingsRow(force = false): Promise<SettingsRow> {
  if (!force && settingsCache && Date.now() < settingsCache.expiresAt) {
    return settingsCache.data;
  }
  if (!force && settingsInFlight) {
    return settingsInFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    let rawRow: Record<string, unknown> | null = null;
    const primaryRes = await sb
      .from('pengaturan')
      .select(COLS.pengaturan)
      .order('id', { ascending: true })
      .limit(1);

    if (primaryRes.error) {
      const msg = String(primaryRes.error.message || '');
      const isMissingCol =
        primaryRes.error.code === '42703' ||
        primaryRes.error.code === 'PGRST204' ||
        msg.includes('student_idle_timeout_minutes') ||
        msg.includes('password_change_deadline_hours');
      if (isMissingCol) {
        const midRes = await sb
          .from('pengaturan')
          .select(COLS.pengaturanWithIdle)
          .order('id', { ascending: true })
          .limit(1);
        if (!midRes.error) {
          rawRow = (midRes.data?.[0] as Record<string, unknown> | undefined) ?? null;
        } else {
          const fallbackRes = await sb
            .from('pengaturan')
            .select(COLS.pengaturanBase)
            .order('id', { ascending: true })
            .limit(1);
          if (fallbackRes.error) {
            throw createHttpError(`Gagal memuat pengaturan sekolah: ${fallbackRes.error.message}`, 500);
          }
          rawRow = (fallbackRes.data?.[0] as Record<string, unknown> | undefined) ?? null;
        }
      } else {
        throw createHttpError(`Gagal memuat pengaturan sekolah: ${primaryRes.error.message}`, 500);
      }
    } else {
      rawRow = (primaryRes.data?.[0] as Record<string, unknown> | undefined) ?? null;
    }

    const fallbackIdle = readLocalIdleTimeoutFallback();
    const resolvedIdle =
      rawRow && rawRow.student_idle_timeout_minutes !== undefined && rawRow.student_idle_timeout_minutes !== null
        ? clampIdleTimeoutMinutes(rawRow.student_idle_timeout_minutes, fallbackIdle)
        : fallbackIdle;

    const fallbackPwDeadline = readLocalPasswordDeadlineFallback();
    const resolvedPwDeadline =
      rawRow &&
      rawRow.password_change_deadline_hours !== undefined &&
      rawRow.password_change_deadline_hours !== null
        ? clampPasswordDeadlineHours(rawRow.password_change_deadline_hours, fallbackPwDeadline)
        : fallbackPwDeadline;

    const row: SettingsRow = rawRow
      ? {
          id: Number(rawRow.id),
          nama_sekolah: String(rawRow.nama_sekolah || 'SMAN 1 Lumbung'),
          alamat_sekolah: String(
            rawRow.alamat_sekolah || 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258'
          ),
          created_by: String(rawRow.created_by || 'Tim IT Sekolah'),
          batas_jam_masuk: String(rawRow.batas_jam_masuk || '07:15'),
          mulai_jam_pulang: String(rawRow.mulai_jam_pulang || '14:00'),
          hari_sekolah: String(rawRow.hari_sekolah || '[1,2,3,4,5]'),
          student_idle_timeout_minutes: resolvedIdle,
          password_change_deadline_hours: resolvedPwDeadline,
        }
      : {
          id: 1,
          nama_sekolah: 'SMAN 1 Lumbung',
          alamat_sekolah: 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258',
          created_by: 'Tim IT Sekolah',
          batas_jam_masuk: '07:15',
          mulai_jam_pulang: '14:00',
          hari_sekolah: '[1,2,3,4,5]',
          student_idle_timeout_minutes: fallbackIdle,
          password_change_deadline_hours: fallbackPwDeadline,
        };

    settingsCache = { data: row, expiresAt: Date.now() + REFERENCE_TTL_MS };
    return row;
  })();

  settingsInFlight = promise;
  try {
    return await promise;
  } finally {
    if (settingsInFlight === promise) settingsInFlight = null;
  }
}

async function loadHolidays(force = false): Promise<HolidayItem[]> {
  if (!force && holidaysCache && Date.now() < holidaysCache.expiresAt) {
    return holidaysCache.data;
  }
  if (!force && holidaysInFlight) {
    return holidaysInFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    const { data, error } = await sb
      .from('hari_libur')
      .select(COLS.hariLibur)
      .order('tanggal', { ascending: true })
      .limit(200);

    if (error) {
      throw createHttpError(`Gagal memuat daftar hari libur: ${error.message}`, 500);
    }
    const list: HolidayItem[] = (data || []).map((h) => ({
      id: Number(h.id),
      date: String(h.tanggal),
      name: String(h.nama),
      category: (h.kategori === 'sekolah' || h.kategori === 'dapodik' ? h.kategori : 'nasional') as HolidayItem['category'],
    }));
    holidaysCache = { data: list, expiresAt: Date.now() + REFERENCE_TTL_MS };
    return list;
  })();

  holidaysInFlight = promise;
  try {
    return await promise;
  } finally {
    if (holidaysInFlight === promise) holidaysInFlight = null;
  }
}

async function loadAllKelas(force = false): Promise<KelasRow[]> {
  if (!force && kelasCache && Date.now() < kelasCache.expiresAt) {
    return kelasCache.data;
  }
  if (!force && kelasInFlight) {
    return kelasInFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    const { data, error } = await sb
      .from('kelas')
      .select(COLS.kelas)
      .order('nama_kelas', { ascending: true })
      .limit(200);

    if (error) {
      throw createHttpError(`Gagal memuat daftar kelas: ${error.message}`, 500);
    }
    const list: KelasRow[] = (data || []).map((k) => ({
      id: Number(k.id),
      nama_kelas: String(k.nama_kelas),
      wali_kelas_email: k.wali_kelas_email ? String(k.wali_kelas_email) : null,
    }));
    kelasCache = { data: list, expiresAt: Date.now() + REFERENCE_TTL_MS };
    return list;
  })();

  kelasInFlight = promise;
  try {
    return await promise;
  } finally {
    if (kelasInFlight === promise) kelasInFlight = null;
  }
}

async function loadAllTeachers(force = false): Promise<UserItem[]> {
  if (!force && teachersCache && Date.now() < teachersCache.expiresAt) {
    return teachersCache.data;
  }
  if (!force && teachersInFlight) {
    return teachersInFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    const { data, error } = await sb
      .from('users')
      .select(COLS.usersTeacher)
      .order('name', { ascending: true })
      .limit(200);

    if (error) {
      throw createHttpError(`Gagal memuat daftar guru/staf: ${error.message}`, 500);
    }
    const list: UserItem[] = (data || []).map((t) => ({
      id: Number(t.id),
      name: String(t.name),
      email: String(t.email),
      role: (t.role === 'admin' || t.role === 'piket' ? t.role : 'teacher') as UserRole,
      phone: String(t.phone || ''),
    }));
    teachersCache = { data: list, expiresAt: Date.now() + REFERENCE_TTL_MS };
    return list;
  })();

  teachersInFlight = promise;
  try {
    return await promise;
  } finally {
    if (teachersInFlight === promise) teachersInFlight = null;
  }
}

async function loadStudentsLite(force = false): Promise<StudentLiteRow[]> {
  if (!force && studentsLiteCache && Date.now() < studentsLiteCache.expiresAt) {
    return studentsLiteCache.data;
  }
  if (!force && studentsLiteInFlight) {
    return studentsLiteInFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    const { data, error } = await sb
      .from('siswa')
      .select(COLS.siswaLite)
      .order('kelas', { ascending: true })
      .order('nama', { ascending: true })
      .limit(2500);

    if (error) {
      throw createHttpError(`Gagal memuat direktori siswa: ${error.message}`, 500);
    }
    const list: StudentLiteRow[] = (data || []).map((s) => ({
      id: Number(s.id),
      nisn: String(s.nisn),
      nama: String(s.nama),
      jenis_kelamin: s.jenis_kelamin === 'P' ? 'P' : 'L',
      kelas: String(s.kelas || 'Belum Ada Kelas'),
      rfid_uid: s.rfid_uid ? String(s.rfid_uid) : null,
      aktif: s.aktif !== false,
      kartu_ketinggalan_count: Number(s.kartu_ketinggalan_count || 0),
      alasan_nonaktif: String(s.alasan_nonaktif || ''),
    }));
    studentsLiteCache = { data: list, expiresAt: Date.now() + STUDENTS_LITE_TTL_MS };
    let totalRegisteredCards = 0;
    let totalActiveStudents = 0;
    for (const s of list) {
      if (s.rfid_uid) totalRegisteredCards++;
      if (s.aktif) totalActiveStudents++;
    }
    studentSummaryCountsCache = {
      data: { totalRegisteredCards, totalActiveStudents },
      expiresAt: Date.now() + STUDENTS_LITE_TTL_MS,
    };
    return list;
  })();

  studentsLiteInFlight = promise;
  try {
    return await promise;
  } finally {
    if (studentsLiteInFlight === promise) studentsLiteInFlight = null;
  }
}

// Ultra-lightweight HEAD count queries so paginated Data Siswa avoids downloading all 2,500 student rows
async function loadStudentSummaryCounts(): Promise<StudentSummaryCounts> {
  if (studentSummaryCountsCache && Date.now() < studentSummaryCountsCache.expiresAt) {
    return studentSummaryCountsCache.data;
  }
  if (studentsLiteCache && Date.now() < studentsLiteCache.expiresAt) {
    let totalRegisteredCards = 0;
    let totalActiveStudents = 0;
    for (const s of studentsLiteCache.data) {
      if (s.rfid_uid) totalRegisteredCards++;
      if (s.aktif) totalActiveStudents++;
    }
    const counts = { totalRegisteredCards, totalActiveStudents };
    studentSummaryCountsCache = { data: counts, expiresAt: Date.now() + STUDENTS_LITE_TTL_MS };
    return counts;
  }
  if (studentSummaryCountsInFlight) {
    return studentSummaryCountsInFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    const [rfidRes, activeRes] = await Promise.all([
      sb.from('siswa').select('id', { count: 'exact', head: true }).not('rfid_uid', 'is', null),
      sb.from('siswa').select('id', { count: 'exact', head: true }).eq('aktif', true),
    ]);
    const counts: StudentSummaryCounts = {
      totalRegisteredCards: rfidRes.count ?? 0,
      totalActiveStudents: activeRes.count ?? 0,
    };
    studentSummaryCountsCache = { data: counts, expiresAt: Date.now() + STUDENTS_LITE_TTL_MS };
    return counts;
  })();
  studentSummaryCountsInFlight = promise;
  try {
    return await promise;
  } finally {
    if (studentSummaryCountsInFlight === promise) studentSummaryCountsInFlight = null;
  }
}

function mapAbsensiRaw(r: Record<string, unknown>): AbsensiRow {
  return {
    id: Number(r.id),
    siswa_id: Number(r.siswa_id),
    tanggal: String(r.tanggal),
    jam_masuk: r.jam_masuk ? String(r.jam_masuk) : null,
    jam_pulang: r.jam_pulang ? String(r.jam_pulang) : null,
    status: String(r.status),
    keterangan_kartu: String(r.keterangan_kartu || ''),
    keterangan: String(r.keterangan || ''),
  };
}

async function loadAbsensiByDate(date: string, force = false): Promise<AbsensiRow[]> {
  const cached = absensiByDateCache.get(date);
  if (!force && cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }
  const existingFlight = absensiByDateInFlight.get(date);
  if (!force && existingFlight) {
    return existingFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    const { data, error } = await sb
      .from('absensi')
      .select(COLS.absensi)
      .eq('tanggal', date)
      .order('id', { ascending: false })
      .limit(2000);

    if (error) {
      throw createHttpError(`Gagal memuat data absensi tanggal ${date}: ${error.message}`, 500);
    }
    const list = (data || []).map((r) => mapAbsensiRaw(r as Record<string, unknown>));
    // Keep cache bounded to max 7 distinct dates
    if (absensiByDateCache.size >= 7 && !absensiByDateCache.has(date)) {
      const oldestKey = absensiByDateCache.keys().next().value;
      if (oldestKey) absensiByDateCache.delete(oldestKey);
    }
    absensiByDateCache.set(date, { data: list, expiresAt: Date.now() + ABSENSI_DAY_TTL_MS });
    return list;
  })();

  absensiByDateInFlight.set(date, promise);
  try {
    return await promise;
  } finally {
    if (absensiByDateInFlight.get(date) === promise) {
      absensiByDateInFlight.delete(date);
    }
  }
}

async function loadAbsensiRange(startDate: string, endDate: string, force = false): Promise<AbsensiRow[]> {
  if (startDate === endDate) {
    return loadAbsensiByDate(startDate, force);
  }
  const key = `${startDate}:${endDate}`;
  const cached = absensiRangeCache.get(key);
  if (!force && cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }
  const existingFlight = absensiRangeInFlight.get(key);
  if (!force && existingFlight) {
    return existingFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    const { data, error } = await sb
      .from('absensi')
      .select(COLS.absensi)
      .gte('tanggal', startDate)
      .lte('tanggal', endDate)
      .order('tanggal', { ascending: false })
      .order('id', { ascending: false })
      .limit(10000);

    if (error) {
      throw createHttpError(`Gagal memuat riwayat absensi: ${error.message}`, 500);
    }
    const list = (data || []).map((r) => mapAbsensiRaw(r as Record<string, unknown>));
    if (absensiRangeCache.size >= 5 && !absensiRangeCache.has(key)) {
      const oldestKey = absensiRangeCache.keys().next().value;
      if (oldestKey) absensiRangeCache.delete(oldestKey);
    }
    absensiRangeCache.set(key, { data: list, expiresAt: Date.now() + ABSENSI_RANGE_TTL_MS });
    return list;
  })();

  absensiRangeInFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    if (absensiRangeInFlight.get(key) === promise) {
      absensiRangeInFlight.delete(key);
    }
  }
}

const RANKING_MIN_DAYS = 7;

function diffCalendarDays(startDate: string, endDate: string): number {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return 0;
  return Math.max(0, Math.floor((endMs - startMs) / 86_400_000));
}

function evaluateRankingAvailability(firstAttendanceDate: string | null, today: string) {
  if (!firstAttendanceDate) {
    return {
      available: false,
      minDays: RANKING_MIN_DAYS,
      elapsedDays: 0,
      remainingDays: RANKING_MIN_DAYS,
      firstAttendanceDate: null as string | null,
      unlockDate: null as string | null,
    };
  }
  const elapsedDays = diffCalendarDays(firstAttendanceDate, today);
  const unlockDate = offsetDateStr(firstAttendanceDate, RANKING_MIN_DAYS);
  const available = elapsedDays >= RANKING_MIN_DAYS;
  const remainingDays = Math.max(0, RANKING_MIN_DAYS - elapsedDays);
  return {
    available,
    minDays: RANKING_MIN_DAYS,
    elapsedDays,
    remainingDays,
    firstAttendanceDate,
    unlockDate,
  };
}

async function loadFirstAttendanceDate(force = false): Promise<string | null> {
  if (!force && firstAttendanceDateCache && Date.now() < firstAttendanceDateCache.expiresAt) {
    return firstAttendanceDateCache.data;
  }
  if (!force && firstAttendanceDateInFlight) {
    return firstAttendanceDateInFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    const { data, error } = await sb
      .from('absensi')
      .select('tanggal')
      .order('tanggal', { ascending: true })
      .limit(1);

    if (error) {
      return null;
    }
    const earliest = data?.[0]?.tanggal ? String(data[0].tanggal).slice(0, 10) : null;
    firstAttendanceDateCache = { data: earliest, expiresAt: Date.now() + REFERENCE_TTL_MS };
    return earliest;
  })();

  firstAttendanceDateInFlight = promise;
  try {
    return await promise;
  } finally {
    if (firstAttendanceDateInFlight === promise) {
      firstAttendanceDateInFlight = null;
    }
  }
}

async function loadActiveAnnouncements(force = false): Promise<AnnouncementItem[]> {
  if (!force && activeAnnouncementsCache && Date.now() < activeAnnouncementsCache.expiresAt) {
    return activeAnnouncementsCache.data;
  }
  if (!force && activeAnnouncementsInFlight) {
    return activeAnnouncementsInFlight;
  }
  const sb = requireSupabase();
  const promise = (async () => {
    const { data, error } = await sb
      .from('pengumuman')
      .select(COLS.pengumuman)
      .eq('aktif', true)
      .order('id', { ascending: false })
      .limit(10);

    if (error) {
      throw createHttpError(`Gagal memuat pengumuman aktif: ${error.message}`, 500);
    }
    const list = (data || []).map((r) => mapPengumumanRow(r as Record<string, unknown>));
    activeAnnouncementsCache = { data: list, expiresAt: Date.now() + ANNOUNCEMENTS_TTL_MS };
    return list;
  })();

  activeAnnouncementsInFlight = promise;
  try {
    return await promise;
  } finally {
    if (activeAnnouncementsInFlight === promise) activeAnnouncementsInFlight = null;
  }
}

async function resolveClassNameById(classIdParam: string | null): Promise<string | null> {
  if (!classIdParam) return null;
  const numId = Number(classIdParam);
  if (!Number.isFinite(numId)) return null;
  const kelasList = await loadAllKelas();
  return kelasList.find((k) => k.id === numId)?.nama_kelas ?? null;
}

function pushTapEvent(tap: TapEvent): void {
  recentTapFeed.unshift(tap);
  if (recentTapFeed.length > 15) {
    recentTapFeed.length = 15;
  }
  for (const listener of tapListeners) {
    try {
      listener(tap);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeLiveTaps(listener: (tap: TapEvent) => void): () => void {
  tapListeners.add(listener);
  return () => {
    tapListeners.delete(listener);
  };
}

// Singleton shared Realtime channel so multiple views don't open duplicate WebSocket subscriptions
const attendanceRealtimeListeners = new Set<() => void>();
let sharedAttendanceChannel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;

export function subscribeAttendanceRealtime(onChange: () => void): () => void {
  if (!supabase) return () => {};
  attendanceRealtimeListeners.add(onChange);

  if (!sharedAttendanceChannel) {
    sharedAttendanceChannel = supabase
      .channel('siabsen-absensi-shared')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'absensi' },
        () => {
          invalidateAttendanceCaches();
          for (const listener of attendanceRealtimeListeners) {
            try {
              listener();
            } catch {
              // ignore listener errors
            }
          }
        }
      )
      .subscribe();
  }

  return () => {
    attendanceRealtimeListeners.delete(onChange);
    if (attendanceRealtimeListeners.size === 0 && sharedAttendanceChannel) {
      const ch = sharedAttendanceChannel;
      sharedAttendanceChannel = null;
      void supabase?.removeChannel(ch);
    }
  };
}

// ============================================================================
// Authentication Handlers (Compatible with Existing Supabase Password Hashes)
// ============================================================================
async function handleAuthStatus() {
  if (!supabase) {
    return {
      schoolName: 'SMAN 1 Lumbung',
      schoolAddress: 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258',
      createdBy: 'Tim IT Sekolah',
      supabaseConfigured: false,
      supabaseError: supabaseConfigError,
    };
  }
  const s = await loadSettingsRow();
  return {
    schoolName: s.nama_sekolah,
    schoolAddress: s.alamat_sekolah,
    createdBy: s.created_by,
    studentIdleTimeoutMinutes: s.student_idle_timeout_minutes,
    supabaseConfigured: true,
  };
}

async function handleStaffLogin(body: { username?: string; email?: string; password?: string }) {
  const sb = requireSupabase();
  const rawLogin = String(body.username || body.email || '').trim().toLowerCase();
  const password = String(body.password || '');

  if (!rawLogin || !password) {
    throw createHttpError('Username dan password wajib diisi.', 400);
  }

  checkClientRateLimit('staff-login', rawLogin, 10, 5 * 60_000);

  const safeLogin = sanitizeLoginIdentifier(rawLogin);
  if (!safeLogin) {
    throw createHttpError('Format username tidak valid.', 400);
  }

  const { data, error } = await sb
    .from('users')
    .select(COLS.usersAuth)
    .or(`email.ilike."${safeLogin}",email.ilike."${safeLogin}@%"`)
    .limit(10);

  if (error) {
    throw createHttpError(`Gagal memeriksa akun di Supabase: ${error.message}`, 500);
  }

  const matched = (data || []).find((u) => {
    const dbEmail = String(u.email || '').trim().toLowerCase();
    const localPart = dbEmail.includes('@') ? dbEmail.slice(0, dbEmail.indexOf('@')) : dbEmail;
    return dbEmail === rawLogin || localPart === rawLogin;
  });

  if (!matched) {
    throw createHttpError('Username atau password salah.', 401);
  }

  const valid = await verifyPasswordBrowser(password, String(matched.password_hash || ''));
  if (!valid) {
    throw createHttpError('Username atau password salah.', 401);
  }

  resetClientRateLimit('staff-login', rawLogin);

  const user: AuthUser = {
    id: Number(matched.id),
    name: String(matched.name),
    email: String(matched.email),
    role: (matched.role === 'admin' || matched.role === 'piket' ? matched.role : 'teacher') as AuthRole,
  };

  currentSessionUser = user;
  const token = `sb-session-${user.role}-${user.id}`;
  const pv = await computePasswordFingerprintBrowser(String(matched.password_hash || ''));
  savePersistedSession({ token, user, pv });
  // Non-blocking background warm-up of school reference data for instant workspace transitions
  void Promise.allSettled([loadSettingsRow(), loadAllKelas(), loadHolidays()]);
  return { token, user };
}

async function checkAndEnforceStudentPasswordExpiry(
  sb: ReturnType<typeof requireSupabase>,
  stu: Record<string, unknown>,
  deadlineHours: number
): Promise<boolean> {
  if (deadlineHours <= 0) return false;
  if (stu.aktif === false) return false;
  if (stu.password_hash || stu.pending_password_requested_at) return false;
  const firstLoginRaw = stu.first_login_at ? String(stu.first_login_at) : '';
  if (!firstLoginRaw) return false;
  const startMs = Date.parse(firstLoginRaw);
  const deadlineMs = deadlineHours * 60 * 60 * 1000;
  if (!Number.isFinite(startMs) || Date.now() < startMs + deadlineMs) return false;

  await sb
    .from('siswa')
    .update({
      aktif: false,
      alasan_nonaktif: 'auto_password_expired',
      updated_at: new Date().toISOString(),
    })
    .eq('id', Number(stu.id));
  stu.aktif = false;
  stu.alasan_nonaktif = 'auto_password_expired';
  invalidateStudentsCache();
  return true;
}

async function fetchSiswaAuthById(
  sb: ReturnType<typeof requireSupabase>,
  studentId: number
): Promise<Record<string, unknown> | null> {
  const primary = await sb
    .from('siswa')
    .select(COLS.siswaAuthWithReactivation)
    .eq('id', studentId)
    .limit(1);

  let row: Record<string, unknown> | null = null;
  if (primary.error) {
    if (isMissingReactivationColError(primary.error)) {
      const fb = await sb.from('siswa').select(COLS.siswaAuth).eq('id', studentId).limit(1);
      if (fb.error) {
        throw createHttpError(`Gagal memuat data siswa: ${fb.error.message}`, 500);
      }
      row = (fb.data?.[0] as Record<string, unknown> | undefined) ?? null;
    } else {
      throw createHttpError(`Gagal memuat data siswa: ${primary.error.message}`, 500);
    }
  } else {
    row = (primary.data?.[0] as Record<string, unknown> | undefined) ?? null;
  }

  if (row && !row.reactivation_requested_at) {
    const localRec = readLocalReactivationMap()[String(row.id)];
    if (localRec?.requested_at) {
      row.reactivation_requested_at = localRec.requested_at;
      row.reactivation_note = localRec.note || '';
    }
  }
  return row;
}

async function fetchSiswaAuthByLogin(
  sb: ReturnType<typeof requireSupabase>,
  safeLogin: string,
  rlKey: string
): Promise<Record<string, unknown> | null> {
  const primary = await sb
    .from('siswa')
    .select(COLS.siswaAuthWithReactivation)
    .or(`nisn.eq."${safeLogin}",username.ilike."${safeLogin}"`)
    .limit(5);

  let rows: Array<Record<string, unknown>> = [];
  if (primary.error) {
    if (isMissingReactivationColError(primary.error)) {
      const fb = await sb
        .from('siswa')
        .select(COLS.siswaAuth)
        .or(`nisn.eq."${safeLogin}",username.ilike."${safeLogin}"`)
        .limit(5);
      if (fb.error) {
        throw createHttpError(`Gagal memeriksa akun siswa di Supabase: ${fb.error.message}`, 500);
      }
      rows = (fb.data || []) as Array<Record<string, unknown>>;
    } else {
      throw createHttpError(`Gagal memeriksa akun siswa di Supabase: ${primary.error.message}`, 500);
    }
  } else {
    rows = (primary.data || []) as Array<Record<string, unknown>>;
  }

  const matched =
    rows.find((row) => {
      const rowNisn = String(row.nisn || '').trim().toLowerCase();
      const rowUsername = String(row.username || '').trim().toLowerCase();
      return rowNisn === rlKey || rowUsername === rlKey;
    }) ?? null;

  if (matched && !matched.reactivation_requested_at) {
    const localRec = readLocalReactivationMap()[String(matched.id)];
    if (localRec?.requested_at) {
      matched.reactivation_requested_at = localRec.requested_at;
      matched.reactivation_note = localRec.note || '';
    }
  }
  return matched;
}

async function clearStudentReactivationCols(
  sb: ReturnType<typeof requireSupabase>,
  studentIds: number[]
): Promise<void> {
  for (const sid of studentIds) {
    deleteLocalReactivationEntry(sid);
  }
  if (studentIds.length === 0) return;
  const res = await sb
    .from('siswa')
    .update({ reactivation_requested_at: null, reactivation_note: '' })
    .in('id', studentIds);
  if (res.error && !isMissingReactivationColError(res.error)) {
    // non-fatal cleanup error
    console.warn('clearStudentReactivationCols warning:', res.error.message);
  }
}

async function reconcileStudentPendingAndExpiry(
  sb: ReturnType<typeof requireSupabase>,
  stu: Record<string, unknown>,
  deadlineHours: number
): Promise<void> {
  const sid = Number(stu.id);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // 1. Auto-verify pending password change after 1x24 hours
  if (stu.pending_password_hash && stu.pending_password_requested_at) {
    const reqMs = parseFlexibleTimestampMs(stu.pending_password_requested_at);
    if (Number.isFinite(reqMs) && nowMs >= reqMs + AUTO_VERIFY_WINDOW_MS) {
      const promotedHash = String(stu.pending_password_hash);
      const { error } = await sb
        .from('siswa')
        .update({
          password_hash: promotedHash,
          pending_password_hash: null,
          pending_password_requested_at: null,
          password_verified_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', sid);
      if (!error) {
        stu.password_hash = promotedHash;
        stu.pending_password_hash = null;
        stu.pending_password_requested_at = null;
        stu.password_verified_at = nowIso;
        invalidateStudentsCache();
      }
    }
  }

  // 2. Auto-verify pending account reactivation after 1x24 hours
  if (stu.aktif === false && stu.reactivation_requested_at) {
    const reqMs = parseFlexibleTimestampMs(stu.reactivation_requested_at);
    if (Number.isFinite(reqMs) && nowMs >= reqMs + AUTO_VERIFY_WINDOW_MS) {
      const basePatch = {
        aktif: true,
        alasan_nonaktif: '',
        kartu_ketinggalan_count: 0,
        first_login_at: null,
        updated_at: nowIso,
      };
      const fullRes = await sb
        .from('siswa')
        .update({
          ...basePatch,
          reactivation_requested_at: null,
          reactivation_note: '',
        })
        .eq('id', sid);
      let ok = !fullRes.error;
      if (fullRes.error && isMissingReactivationColError(fullRes.error)) {
        const fbRes = await sb.from('siswa').update(basePatch).eq('id', sid);
        ok = !fbRes.error;
      }
      if (ok) {
        deleteLocalReactivationEntry(sid);
        stu.aktif = true;
        stu.alasan_nonaktif = '';
        stu.kartu_ketinggalan_count = 0;
        stu.first_login_at = null;
        stu.reactivation_requested_at = null;
        stu.reactivation_note = '';
        invalidateStudentsCache();
      }
    }
  }

  // 3. Enforce password-change deadline auto-deactivation if still active on default password
  if (stu.aktif !== false) {
    await checkAndEnforceStudentPasswordExpiry(sb, stu, deadlineHours);
  }
}

let lastAutoVerifySweepAt = 0;

async function autoVerifyExpiredPendingQueues(
  sb: ReturnType<typeof requireSupabase>,
  force = false
): Promise<void> {
  const nowMs = Date.now();
  if (!force && nowMs - lastAutoVerifySweepAt < 20_000) return;
  lastAutoVerifySweepAt = nowMs;
  const nowIso = new Date(nowMs).toISOString();

  // Sweep expired pending password changes (>24h)
  const pwRes = await sb
    .from('siswa')
    .select('id, pending_password_hash, pending_password_requested_at')
    .not('pending_password_requested_at', 'is', null)
    .limit(500);
  if (!pwRes.error && pwRes.data) {
    let anyChanged = false;
    for (const row of pwRes.data) {
      const reqMs = parseFlexibleTimestampMs(row.pending_password_requested_at);
      if (row.pending_password_hash && Number.isFinite(reqMs) && nowMs >= reqMs + AUTO_VERIFY_WINDOW_MS) {
        const upd = await sb
          .from('siswa')
          .update({
            password_hash: row.pending_password_hash,
            pending_password_hash: null,
            pending_password_requested_at: null,
            password_verified_at: nowIso,
            updated_at: nowIso,
          })
          .eq('id', Number(row.id));
        if (!upd.error) anyChanged = true;
      }
    }
    if (anyChanged) invalidateStudentsCache();
  }

  // Sweep expired pending reactivations (>24h)
  const reactRes = await sb
    .from('siswa')
    .select('id, aktif, reactivation_requested_at')
    .eq('aktif', false)
    .not('reactivation_requested_at', 'is', null)
    .limit(500);

  if (!reactRes.error && reactRes.data) {
    const expiredIds: number[] = [];
    for (const row of reactRes.data) {
      const reqMs = parseFlexibleTimestampMs(row.reactivation_requested_at);
      if (Number.isFinite(reqMs) && nowMs >= reqMs + AUTO_VERIFY_WINDOW_MS) {
        expiredIds.push(Number(row.id));
      }
    }
    if (expiredIds.length > 0) {
      await sb
        .from('siswa')
        .update({
          aktif: true,
          alasan_nonaktif: '',
          kartu_ketinggalan_count: 0,
          first_login_at: null,
          reactivation_requested_at: null,
          reactivation_note: '',
          updated_at: nowIso,
        })
        .in('id', expiredIds);
      for (const sid of expiredIds) deleteLocalReactivationEntry(sid);
      invalidateStudentsCache();
    }
  } else if (reactRes.error && isMissingReactivationColError(reactRes.error)) {
    const localMap = readLocalReactivationMap();
    const expiredLocalIds: number[] = [];
    for (const [idStr, rec] of Object.entries(localMap)) {
      const reqMs = parseFlexibleTimestampMs(rec.requested_at);
      if (Number.isFinite(reqMs) && nowMs >= reqMs + AUTO_VERIFY_WINDOW_MS) {
        const sid = Number(idStr);
        if (Number.isInteger(sid) && sid > 0) expiredLocalIds.push(sid);
      }
    }
    if (expiredLocalIds.length > 0) {
      await sb
        .from('siswa')
        .update({
          aktif: true,
          alasan_nonaktif: '',
          kartu_ketinggalan_count: 0,
          first_login_at: null,
          updated_at: nowIso,
        })
        .in('id', expiredLocalIds);
      for (const sid of expiredLocalIds) deleteLocalReactivationEntry(sid);
      invalidateStudentsCache();
    }
  }
}

async function handleStudentLogin(body: { username?: string; nisn?: string; password?: string }) {
  const sb = requireSupabase();
  const rawLogin = String(body.username || body.nisn || '').trim();
  const password = String(body.password || '');

  if (!rawLogin || !password) {
    throw createHttpError('Username/NISN dan password wajib diisi.', 400);
  }

  const rlKey = rawLogin.toLowerCase();
  checkClientRateLimit('student-login', rlKey, 12, 5 * 60_000);

  const safeLogin = sanitizeLoginIdentifier(rawLogin);
  if (!safeLogin) {
    throw createHttpError('Format username/NISN tidak valid.', 400);
  }

  const [stu, settings] = await Promise.all([
    fetchSiswaAuthByLogin(sb, safeLogin, rlKey),
    loadSettingsRow(),
  ]);

  if (!stu) {
    throw createHttpError('Username/NISN atau password salah.', 401);
  }

  // Reconcile 24h auto-verifications (password & reactivation) and password deadline
  // Inactive students are STILL permitted to log in to view dashboard & request reactivation
  await reconcileStudentPendingAndExpiry(sb, stu, settings.password_change_deadline_hours);

  // Verify custom hashed password OR default NISN password
  const storedHash = stu.password_hash ? String(stu.password_hash) : '';
  let valid = false;
  if (storedHash) {
    valid = await verifyPasswordBrowser(password, storedHash);
  } else {
    valid = password === String(stu.nisn || '').trim();
  }

  if (!valid) {
    const pendingHash = stu.pending_password_hash ? String(stu.pending_password_hash) : '';
    if (pendingHash && (await verifyPasswordBrowser(password, pendingHash))) {
      throw createHttpError(
        'Password baru Anda masih menunggu verifikasi Admin (otomatis terverifikasi dalam 1x24 jam). Silakan login menggunakan password lama terlebih dahulu.',
        403
      );
    }
    throw createHttpError('Username/NISN atau password salah.', 401);
  }

  resetClientRateLimit('student-login', rlKey);

  // Record first_login_at if unset and still active on default password
  if (stu.aktif !== false && !stu.first_login_at && !storedHash && !stu.pending_password_requested_at) {
    const nowIso = new Date().toISOString();
    await sb.from('siswa').update({ first_login_at: nowIso }).eq('id', Number(stu.id));
  }

  const kelasList = await loadAllKelas();
  const matchedClass = kelasList.find((k) => k.nama_kelas === String(stu.kelas || ''));

  const user: AuthUser = {
    id: Number(stu.id),
    name: String(stu.nama),
    email: String(stu.nisn),
    role: 'student',
    nisn: String(stu.nisn),
    username: String(stu.username || stu.nisn),
    class_id: matchedClass?.id ?? null,
    class_name: String(stu.kelas || 'Belum Ada Kelas'),
    gender: stu.jenis_kelamin === 'P' ? 'P' : 'L',
    rfid_uid: stu.rfid_uid ? String(stu.rfid_uid) : null,
  };

  currentSessionUser = user;
  const token = `sb-session-student-${user.id}`;
  const pv = await computePasswordFingerprintBrowser(storedHash);
  savePersistedSession({ token, user, pv });
  return { token, user };
}

async function handleAuthMe() {
  const persisted = readPersistedSession();
  const activeUser = currentSessionUser ?? persisted?.user ?? null;
  if (!activeUser) {
    throw createHttpError('Sesi belum aktif. Silakan login terlebih dahulu.', 401);
  }

  const sb = requireSupabase();
  if (activeUser.role === 'student') {
    const [stu, settings] = await Promise.all([
      fetchSiswaAuthById(sb, activeUser.id),
      loadSettingsRow(),
    ]);
    if (!stu) {
      currentSessionUser = null;
      clearPersistedSession();
      throw createHttpError('Akun siswa tidak ditemukan. Silakan login kembali.', 401);
    }
    await reconcileStudentPendingAndExpiry(sb, stu, settings.password_change_deadline_hours);

    const livePv = await computePasswordFingerprintBrowser(
      stu.password_hash ? String(stu.password_hash) : ''
    );
    if (persisted?.pv && persisted.pv !== livePv) {
      currentSessionUser = null;
      clearPersistedSession();
      throw createHttpError('Password akun telah diubah. Silakan login kembali.', 401);
    }

    const kelasList = await loadAllKelas();
    const matchedClass = kelasList.find((k) => k.nama_kelas === String(stu.kelas || ''));
    const freshUser: AuthUser = {
      id: Number(stu.id),
      name: String(stu.nama),
      email: String(stu.nisn),
      role: 'student',
      nisn: String(stu.nisn),
      username: String(stu.username || stu.nisn),
      class_id: matchedClass?.id ?? null,
      class_name: String(stu.kelas || 'Belum Ada Kelas'),
      gender: stu.jenis_kelamin === 'P' ? 'P' : 'L',
      rfid_uid: stu.rfid_uid ? String(stu.rfid_uid) : null,
    };
    currentSessionUser = freshUser;
    updatePersistedSessionUser(freshUser, livePv);
    return { user: freshUser };
  }

  const { data, error } = await sb
    .from('users')
    .select(COLS.usersAuth)
    .eq('id', activeUser.id)
    .limit(1);
  if (error) {
    throw createHttpError(`Gagal memverifikasi sesi pengguna: ${error.message}`, 500);
  }
  const staff = data?.[0];
  if (!staff) {
    currentSessionUser = null;
    clearPersistedSession();
    throw createHttpError('Akun tidak ditemukan. Silakan login kembali.', 401);
  }
  const livePv = await computePasswordFingerprintBrowser(String(staff.password_hash || ''));
  if (persisted?.pv && persisted.pv !== livePv) {
    currentSessionUser = null;
    clearPersistedSession();
    throw createHttpError('Password akun telah diubah. Silakan login kembali.', 401);
  }
  const freshUser: AuthUser = {
    id: Number(staff.id),
    name: String(staff.name),
    email: String(staff.email),
    role: (staff.role === 'admin' || staff.role === 'piket' ? staff.role : 'teacher') as AuthRole,
  };
  currentSessionUser = freshUser;
  updatePersistedSessionUser(freshUser, livePv);
  return { user: freshUser };
}

// ============================================================================
// Dashboard, Kiosk & RFID Tap Handlers
// ============================================================================
async function handleDashboard(params: URLSearchParams) {
  requireStaff();
  const { date: today, time: serverTime } = getJakartaNow();
  const forceRefresh = params.get('refresh') === '1';
  if (forceRefresh) {
    invalidateAttendanceCaches(today);
    invalidateStudentsCache();
  }
  const { page: logsPage, limit: logsLimit, offset } = normalizePagination(
    params.get('logsPage'),
    params.get('logsLimit'),
    10,
    30
  );

  // Single parallel burst sharing in-flight caches across DashboardView, AbsentStudentsPanel, and App
  const [settings, holidays, kelasList, allStudents, allTodayRows] = await Promise.all([
    loadSettingsRow(forceRefresh),
    loadHolidays(forceRefresh),
    loadAllKelas(forceRefresh),
    loadStudentsLite(forceRefresh),
    loadAbsensiByDate(today, forceRefresh),
  ]);

  const schoolDays = parseSchoolDays(settings.hari_sekolah);
  const dayStatus = evaluateDayStatus(today, schoolDays, holidays);
  const studentMap = new Map<number, StudentLiteRow>();
  const quickTestCards: Array<{ id: number; full_name: string; rfid_uid: string }> = [];
  let totalStudents = 0;

  for (const s of allStudents) {
    studentMap.set(s.id, s);
    if (s.aktif) {
      totalStudents++;
      if (s.rfid_uid && quickTestCards.length < 6) {
        quickTestCards.push({ id: s.id, full_name: s.nama, rfid_uid: s.rfid_uid });
      }
    }
  }
  const totalClasses = kelasList.length;

  let tepatWaktu = 0;
  let terlambat = 0;
  let izinSakit = 0;
  let alpa = 0;
  let sudahPulang = 0;
  for (const r of allTodayRows) {
    if (r.status === 'hadir') {
      tepatWaktu++;
      if (r.jam_pulang) sudahPulang++;
    } else if (r.status === 'terlambat') {
      terlambat++;
      if (r.jam_pulang) sudahPulang++;
    } else if (r.status === 'izin' || r.status === 'sakit') {
      izinSakit++;
    } else if (r.status === 'alpa') {
      alpa++;
    }
  }
  const hadirHariIni = tepatWaktu + terlambat;
  const belumPulang = Math.max(0, hadirHariIni - sudahPulang);
  const belumAbsen = Math.max(0, totalStudents - allTodayRows.length);

  // Paginate today's logs using already-loaded student directory (zero 2nd round-trip!)
  const paginatedRows = allTodayRows.slice(offset, offset + logsLimit);
  const todayLogs: AttendanceRecord[] = paginatedRows.map((r) => {
    const stu = studentMap.get(r.siswa_id);
    const lateMeta = computeLateMeta(r.status, r.jam_masuk, settings.batas_jam_masuk);
    return {
      id: r.id,
      student_id: r.siswa_id,
      nisn: stu?.nisn || '-',
      full_name: stu?.nama || 'Siswa',
      rfid_uid: stu?.rfid_uid ?? null,
      class_name: stu?.kelas || '-',
      date: r.tanggal,
      check_in_time: r.jam_masuk ? r.jam_masuk.slice(0, 8) : null,
      check_out_time: r.jam_pulang ? r.jam_pulang.slice(0, 8) : null,
      status: r.status as AttendanceRecord['status'],
      notes: r.keterangan,
      ...lateMeta,
    };
  });

  const kpis: DashboardKpis = {
    totalStudents,
    totalClasses,
    hadirHariIni,
    tepatWaktu,
    terlambat,
    izinSakit,
    alpa,
    belumAbsen,
    sudahPulang,
    belumPulang,
  };

  return {
    today,
    serverTime,
    dayStatus,
    kpis,
    liveFeed: recentTapFeed,
    todayLogs,
    todayLogsPagination: buildPaginationMeta(logsPage, logsLimit, allTodayRows.length),
    quickTestCards,
    settings: {
      school_name: settings.nama_sekolah,
      check_in_limit: settings.batas_jam_masuk,
      check_out_start: settings.mulai_jam_pulang,
    },
  };
}

export async function processRfidTapDirect(
  rawUid: string,
  options: { simulated?: boolean } = {}
): Promise<{
  ok: boolean;
  status: 'success' | 'rejected' | 'error';
  action?: string;
  student_name?: string;
  class_name?: string;
  time?: string;
  attendance_status?: string;
  message: string;
  late_detail?: string | null;
  simulated?: boolean;
}> {
  requireStaff(['admin', 'piket']);
  const sb = requireSupabase();
  const uid = rawUid.trim().toUpperCase();
  const isSimulated = Boolean(options.simulated);
  const { date: today, time, hhmm } = getJakartaNow();

  if (!uid) {
    return {
      ok: false,
      status: 'error',
      message: 'UID Kartu RFID tidak boleh kosong.',
      simulated: isSimulated,
    };
  }

  // Fast-path: check warm in-memory student directory first; fallback to index-friendly exact query
  const cachedStudent =
    studentsLiteCache && Date.now() < studentsLiteCache.expiresAt
      ? studentsLiteCache.data.find((s) => s.rfid_uid && s.rfid_uid.toUpperCase() === uid)
      : undefined;

  const [settings, holidays, queriedStudent] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    cachedStudent
      ? Promise.resolve(cachedStudent)
      : (async () => {
          const exactRes = await sb.from('siswa').select(COLS.siswaRfid).eq('rfid_uid', uid).limit(1);
          if (exactRes.error) {
            throw createHttpError(`Gagal membaca kartu dari Supabase: ${exactRes.error.message}`, 500);
          }
          if (exactRes.data && exactRes.data.length > 0) {
            return exactRes.data[0];
          }
          const ilikeRes = await sb.from('siswa').select(COLS.siswaRfid).ilike('rfid_uid', uid).limit(1);
          if (ilikeRes.error) {
            throw createHttpError(`Gagal membaca kartu dari Supabase: ${ilikeRes.error.message}`, 500);
          }
          return ilikeRes.data?.[0];
        })(),
  ]);

  const student = queriedStudent;
  if (!student) {
    const msg = `Kartu RFID ${uid} belum terdaftar di sistem.`;
    if (!isSimulated) {
      pushTapEvent({
        id: tapSeq++,
        rfid_uid: uid,
        student_id: null,
        student_name: 'Kartu Tidak Terdaftar',
        class_name: '-',
        action: 'unknown',
        status: 'error',
        attendance_status: 'error',
        message: msg,
        tap_time: time,
        tap_date: today,
      });
    }
    return { ok: false, status: 'error', action: 'unknown', message: msg, time, simulated: isSimulated };
  }

  const studentId = Number(student.id);
  const studentName = String(student.nama);
  const className = String(student.kelas || 'Belum Ada Kelas');

  let isStudentActive = student.aktif !== false;
  if (!isStudentActive) {
    // Check if student's reactivation request has already passed 1x24h auto-verification
    const authStu = await fetchSiswaAuthById(sb, studentId);
    if (authStu) {
      await reconcileStudentPendingAndExpiry(sb, authStu, settings.password_change_deadline_hours);
      isStudentActive = authStu.aktif !== false;
    }
  }

  if (!isStudentActive) {
    const reasonLabel = formatDeactivatedReasonLabel(
      String(student.alasan_nonaktif || ''),
      settings.password_change_deadline_hours
    );
    const msg = `Akun ${studentName} sedang nonaktif (${reasonLabel}). Absensi RFID tidak dapat dilakukan — hubungi Admin atau ajukan pengaktifan akun di portal siswa.`;
    if (!isSimulated) {
      pushTapEvent({
        id: tapSeq++,
        rfid_uid: uid,
        student_id: studentId,
        student_name: studentName,
        class_name: className,
        action: 'rejected',
        status: 'rejected',
        attendance_status: 'rejected',
        message: msg,
        tap_time: time,
        tap_date: today,
      });
    }
    return {
      ok: false,
      status: 'rejected',
      student_name: studentName,
      class_name: className,
      time,
      message: msg,
      simulated: isSimulated,
    };
  }

  const dayStatus = evaluateDayStatus(today, parseSchoolDays(settings.hari_sekolah), holidays);
  if (dayStatus.isHoliday) {
    const msg = `Hari ini libur: ${dayStatus.reason}.`;
    return {
      ok: false,
      status: 'rejected',
      student_name: studentName,
      class_name: className,
      time,
      message: msg,
      simulated: isSimulated,
    };
  }

  const { data: existingRows } = await sb
    .from('absensi')
    .select(COLS.absensiLite)
    .eq('siswa_id', studentId)
    .eq('tanggal', today)
    .limit(1);

  const existing = existingRows?.[0];
  const checkInLimit = settings.batas_jam_masuk || '07:15';
  const checkOutStart = settings.mulai_jam_pulang || '14:00';

  if (!existing) {
    const isLate = hhmm > checkInLimit;
    const attStatus: 'hadir' | 'terlambat' = isLate ? 'terlambat' : 'hadir';
    const lateMeta = computeLateMeta(attStatus, time, checkInLimit);

    if (!isSimulated) {
      const { error: insErr } = await sb.from('absensi').insert({
        siswa_id: studentId,
        tanggal: today,
        jam_masuk: time,
        status: attStatus,
        keterangan_kartu: '',
        keterangan: '',
      });
      if (insErr) {
        throw createHttpError(`Gagal menyimpan absensi masuk: ${insErr.message}`, 500);
      }
      invalidateAttendanceCaches(today);
    }

    const msg = isLate
      ? `Absen masuk tercatat (${lateMeta.late_detail || 'Terlambat'}).`
      : 'Absen masuk tepat waktu berhasil dicatat.';

    if (!isSimulated) {
      pushTapEvent({
        id: tapSeq++,
        rfid_uid: uid,
        student_id: studentId,
        student_name: studentName,
        class_name: className,
        action: 'check_in',
        status: 'success',
        attendance_status: attStatus,
        message: msg,
        tap_time: time,
        tap_date: today,
        ...lateMeta,
      });
    }

    return {
      ok: true,
      status: 'success',
      action: 'check_in',
      student_name: studentName,
      class_name: className,
      time,
      attendance_status: attStatus,
      message: msg,
      late_detail: lateMeta.late_detail,
      simulated: isSimulated,
    };
  }

  // Already recorded as non-present (izin/sakit/alpa): inform only, do NOT log or write
  if (existing.status !== 'hadir' && existing.status !== 'terlambat') {
    const statusText = String(existing.status || '').toUpperCase();
    const msg = `${studentName} sudah tercatat ${statusText} hari ini, tidak perlu tap ulang.`;
    return {
      ok: false,
      status: 'rejected',
      action: 'non_present_status',
      student_name: studentName,
      class_name: className,
      time,
      attendance_status: String(existing.status),
      message: msg,
      simulated: isSimulated,
    };
  }

  // Already checked in AND checked out: inform only, do NOT log or write
  if (existing.jam_pulang) {
    const msg = `${studentName} sudah melakukan absensi masuk & pulang hari ini.`;
    return {
      ok: false,
      status: 'rejected',
      action: 'duplicate',
      student_name: studentName,
      class_name: className,
      time,
      attendance_status: String(existing.status),
      message: msg,
      simulated: isSimulated,
    };
  }

  // Already checked in, tapping again before check-out window: inform only, do NOT log or write
  if (hhmm < checkOutStart) {
    const inLabel = existing.jam_masuk ? ` pukul ${String(existing.jam_masuk).slice(0, 5)} WIB` : '';
    const msg = `${studentName} sudah melakukan absen masuk${inLabel}. Absen pulang dibuka mulai pukul ${checkOutStart} WIB.`;
    return {
      ok: false,
      status: 'rejected',
      action: 'early_checkout',
      student_name: studentName,
      class_name: className,
      time,
      attendance_status: String(existing.status),
      message: msg,
      simulated: isSimulated,
    };
  }

  if (!isSimulated) {
    const { error: updErr } = await sb
      .from('absensi')
      .update({ jam_pulang: time, updated_at: new Date().toISOString() })
      .eq('id', Number(existing.id));
    if (updErr) {
      throw createHttpError(`Gagal menyimpan absen pulang: ${updErr.message}`, 500);
    }
    invalidateAttendanceCaches(today);
  }

  const msg = 'Absen pulang berhasil dicatat. Hati-hati di jalan!';
  if (!isSimulated) {
    pushTapEvent({
      id: tapSeq++,
      rfid_uid: uid,
      student_id: studentId,
      student_name: studentName,
      class_name: className,
      action: 'check_out',
      status: 'success',
      attendance_status: String(existing.status),
      message: msg,
      tap_time: time,
      tap_date: today,
    });
  }

  return {
    ok: true,
    status: 'success',
    action: 'check_out',
    student_name: studentName,
    class_name: className,
    time,
    attendance_status: String(existing.status),
    message: msg,
    simulated: isSimulated,
  };
}

async function handleKioskStatus() {
  requireStaff(['admin', 'piket']);
  const { date: today, time: serverTime } = getJakartaNow();

  const [settings, holidays, allStudents, rows] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    loadStudentsLite(),
    loadAbsensiByDate(today),
  ]);

  let totalStudents = 0;
  for (const s of allStudents) {
    if (s.aktif) totalStudents++;
  }

  let checkedInCount = 0;
  let checkedOutCount = 0;
  let lateCount = 0;
  for (const r of rows) {
    if (r.status === 'hadir' || r.status === 'terlambat') checkedInCount++;
    if (r.status === 'terlambat') lateCount++;
    if (r.jam_pulang) checkedOutCount++;
  }

  return {
    schoolName: settings.nama_sekolah,
    checkInLimit: settings.batas_jam_masuk,
    checkOutStart: settings.mulai_jam_pulang,
    serverDate: today,
    serverTime,
    dayStatus: evaluateDayStatus(today, parseSchoolDays(settings.hari_sekolah), holidays),
    checkedOutCount,
    summary: {
      totalStudents,
      checkedInCount,
      checkedOutCount,
      lateCount,
      belumAbsen: Math.max(0, totalStudents - rows.length),
    },
    recentTaps: recentTapFeed,
  };
}

async function handleKioskAbsent(params: URLSearchParams) {
  requireStaff(['admin', 'piket']);
  const { date: today } = getJakartaNow();
  const forceRefresh = params.get('refresh') === '1';
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 30);
  const classIdFilter = params.get('class_id');
  const search = (params.get('search') || '').trim().toLowerCase();

  const [kelasList, teachersList, todayRows, allStudents] = await Promise.all([
    loadAllKelas(forceRefresh),
    loadAllTeachers(forceRefresh),
    loadAbsensiByDate(today, forceRefresh),
    loadStudentsLite(forceRefresh),
  ]);

  const loggedIds = new Set(todayRows.map((r) => r.siswa_id));
  const teacherByEmail = new Map<string, { id: number; name: string; phone: string }>();
  for (const t of teachersList) {
    teacherByEmail.set(t.email.toLowerCase(), {
      id: t.id,
      name: t.name,
      phone: t.phone || '',
    });
  }
  const kelasByName = new Map(kelasList.map((k) => [k.nama_kelas, k]));
  const numClassId = classIdFilter ? Number(classIdFilter) : NaN;
  const filterClassName = Number.isFinite(numClassId)
    ? kelasList.find((k) => k.id === numClassId)?.nama_kelas ?? null
    : null;

  const absentAll: KioskAbsentStudent[] = [];
  for (const s of allStudents) {
    if (!s.aktif) continue;
    if (loggedIds.has(s.id)) continue;
    const className = s.kelas || 'Belum Ada Kelas';
    if (filterClassName && className !== filterClassName) continue;
    if (
      search &&
      !s.nama.toLowerCase().includes(search) &&
      !s.nisn.toLowerCase().includes(search) &&
      !className.toLowerCase().includes(search)
    ) {
      continue;
    }
    const kInfo = kelasByName.get(className);
    const teacher = kInfo?.wali_kelas_email ? teacherByEmail.get(kInfo.wali_kelas_email.toLowerCase()) : undefined;
    absentAll.push({
      id: s.id,
      nisn: s.nisn,
      full_name: s.nama,
      class_id: kInfo?.id ?? null,
      class_name: className,
      rfid_uid: s.rfid_uid,
      homeroom_teacher_id: teacher?.id ?? null,
      homeroom_teacher_name: teacher?.name ?? null,
      homeroom_teacher_phone: teacher?.phone ?? '',
    });
  }

  const groupMap = new Map<string, KioskHomeroomAbsentGroup>();
  for (const st of absentAll) {
    const existing = groupMap.get(st.class_name);
    if (existing) {
      existing.absent_count++;
      existing.students.push({ id: st.id, nisn: st.nisn, full_name: st.full_name });
    } else {
      groupMap.set(st.class_name, {
        class_id: st.class_id,
        class_name: st.class_name,
        homeroom_teacher_id: st.homeroom_teacher_id,
        homeroom_teacher_name: st.homeroom_teacher_name,
        homeroom_teacher_phone: st.homeroom_teacher_phone,
        absent_count: 1,
        students: [{ id: st.id, nisn: st.nisn, full_name: st.full_name }],
      });
    }
  }

  return {
    students: absentAll.slice(offset, offset + limit),
    pagination: buildPaginationMeta(page, limit, absentAll.length),
    homeroomGroups: Array.from(groupMap.values()),
    classes: kelasList.map((k) => ({ id: k.id, class_name: k.nama_kelas })),
  };
}

// ============================================================================
// Classes CRUD
// ============================================================================
async function handleClassesOptions(): Promise<{ classes: ClassOption[] }> {
  requireStaff();
  const kelasList = await loadAllKelas();
  return { classes: kelasList.map((k) => ({ id: k.id, class_name: k.nama_kelas })) };
}

async function handleClassesList(params: URLSearchParams) {
  requireStaff();
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 10, 30);
  const search = (params.get('search') || '').trim().toLowerCase();

  const [kelasList, teachers, allStudents] = await Promise.all([
    loadAllKelas(),
    loadAllTeachers(),
    loadStudentsLite(),
  ]);

  const countByClass = new Map<string, number>();
  for (const s of allStudents) {
    if (!s.aktif) continue;
    const cname = s.kelas || '';
    countByClass.set(cname, (countByClass.get(cname) || 0) + 1);
  }

  const teacherByEmail = new Map(teachers.map((t) => [t.email.toLowerCase(), t]));

  const mapped: ClassItem[] = kelasList
    .map((k) => {
      const teacher = k.wali_kelas_email ? teacherByEmail.get(k.wali_kelas_email.toLowerCase()) : undefined;
      return {
        id: k.id,
        class_name: k.nama_kelas,
        homeroom_teacher_id: teacher?.id ?? null,
        homeroom_teacher_name: teacher?.name ?? null,
        homeroom_teacher_phone: teacher?.phone ?? '',
        student_count: countByClass.get(k.nama_kelas) || 0,
      };
    })
    .filter((c) => {
      if (!search) return true;
      return (
        c.class_name.toLowerCase().includes(search) ||
        (c.homeroom_teacher_name || '').toLowerCase().includes(search)
      );
    });

  return {
    classes: mapped.slice(offset, offset + limit),
    teachers,
    pagination: buildPaginationMeta(page, limit, mapped.length),
  };
}

async function handleCreateClass(body: { class_name?: string; homeroom_teacher_id?: number | null }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const className = String(body.class_name || '').trim();
  if (!className) throw createHttpError('Nama kelas wajib diisi.', 400);

  let waliEmail: string | null = null;
  let teacherName: string | null = null;
  let teacherPhone = '';
  if (body.homeroom_teacher_id) {
    const { data: tRow } = await sb
      .from('users')
      .select('id, name, email, phone')
      .eq('id', Number(body.homeroom_teacher_id))
      .limit(1);
    if (tRow?.[0]) {
      waliEmail = String(tRow[0].email);
      teacherName = String(tRow[0].name);
      teacherPhone = String(tRow[0].phone || '');
    }
  }

  const { data, error } = await sb
    .from('kelas')
    .insert({ nama_kelas: className, wali_kelas_email: waliEmail })
    .select(COLS.kelas)
    .single();

  if (error) {
    if (error.code === '23505') throw createHttpError('Nama kelas sudah terdaftar.', 409);
    throw createHttpError(`Gagal menambah kelas: ${error.message}`, 500);
  }

  kelasCache = null;
  const created: ClassItem = {
    id: Number(data.id),
    class_name: String(data.nama_kelas),
    homeroom_teacher_id: body.homeroom_teacher_id ? Number(body.homeroom_teacher_id) : null,
    homeroom_teacher_name: teacherName,
    homeroom_teacher_phone: teacherPhone,
    student_count: 0,
  };
  return created;
}

async function handleUpdateClass(id: number, body: { class_name?: string; homeroom_teacher_id?: number | null }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const className = String(body.class_name || '').trim();
  if (!className) throw createHttpError('Nama kelas wajib diisi.', 400);

  const { data: prev } = await sb.from('kelas').select('nama_kelas').eq('id', id).limit(1);
  const oldName = prev?.[0]?.nama_kelas ? String(prev[0].nama_kelas) : null;

  let waliEmail: string | null = null;
  let teacherName: string | null = null;
  let teacherPhone = '';
  if (body.homeroom_teacher_id) {
    const { data: tRow } = await sb
      .from('users')
      .select('id, name, email, phone')
      .eq('id', Number(body.homeroom_teacher_id))
      .limit(1);
    if (tRow?.[0]) {
      waliEmail = String(tRow[0].email);
      teacherName = String(tRow[0].name);
      teacherPhone = String(tRow[0].phone || '');
    }
  }

  const { data, error } = await sb
    .from('kelas')
    .update({ nama_kelas: className, wali_kelas_email: waliEmail })
    .eq('id', id)
    .select(COLS.kelas)
    .single();

  if (error) {
    if (error.code === '23505') throw createHttpError('Nama kelas sudah digunakan.', 409);
    throw createHttpError(`Gagal memperbarui kelas: ${error.message}`, 500);
  }

  if (oldName && oldName !== className) {
    await sb.from('siswa').update({ kelas: className }).eq('kelas', oldName);
  }

  kelasCache = null;
  kelasInFlight = null;
  if (oldName && oldName !== className) {
    invalidateStudentsCache();
  }
  const updated: ClassItem = {
    id: Number(data.id),
    class_name: String(data.nama_kelas),
    homeroom_teacher_id: body.homeroom_teacher_id ? Number(body.homeroom_teacher_id) : null,
    homeroom_teacher_name: teacherName,
    homeroom_teacher_phone: teacherPhone,
    student_count: 0,
  };
  return updated;
}

async function handleDeleteClass(id: number) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const { data: prev } = await sb.from('kelas').select('nama_kelas').eq('id', id).limit(1);
  const oldName = prev?.[0]?.nama_kelas ? String(prev[0].nama_kelas) : null;

  const { error } = await sb.from('kelas').delete().eq('id', id);
  if (error) throw createHttpError(`Gagal menghapus kelas: ${error.message}`, 500);

  if (oldName) {
    await sb.from('siswa').update({ kelas: 'Belum Ada Kelas' }).eq('kelas', oldName);
  }
  kelasCache = null;
  kelasInFlight = null;
  invalidateStudentsCache();
  return { deleted: true, id };
}

// ============================================================================
// Students CRUD + Bulk Import + Password Approvals (Admin-only writes)
// ============================================================================
function mapSiswaToStudentItem(
  row: Record<string, unknown>,
  kelasIdByName: Map<string, number>
): StudentItem {
  const className = String(row.kelas || 'Belum Ada Kelas');
  return {
    id: Number(row.id),
    nisn: String(row.nisn),
    username: row.username ? String(row.username) : String(row.nisn),
    full_name: String(row.nama),
    gender: row.jenis_kelamin === 'P' ? 'P' : 'L',
    class_id: kelasIdByName.get(className) ?? null,
    class_name: className,
    rfid_uid: row.rfid_uid ? String(row.rfid_uid) : null,
    parent_phone: String(row.no_hp_ortu || ''),
    is_active: row.aktif !== false,
    missed_card_count: Number(row.kartu_ketinggalan_count || 0),
    deactivated_reason: String(row.alasan_nonaktif || ''),
    has_custom_password: Boolean(row.password_hash),
    password_verified_at: row.password_verified_at ? String(row.password_verified_at) : null,
    has_pending_password: Boolean(row.pending_password_requested_at),
    pending_password_requested_at: row.pending_password_requested_at
      ? String(row.pending_password_requested_at)
      : null,
  };
}

async function handleStudentsList(params: URLSearchParams) {
  requireStaff();
  const sb = requireSupabase();
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 30);
  const search = sanitizeSearchTerm(params.get('search') || '');
  const classIdParam = params.get('classId');
  const statusFilter = params.get('status') || '';
  const numClassId = classIdParam ? Number(classIdParam) : NaN;
  const needsClassBeforeQuery = Number.isFinite(numClassId);

  const buildPageQuery = (className: string | null) => {
    let query = sb
      .from('siswa')
      .select(COLS.siswaList, { count: 'exact' })
      .order('kelas', { ascending: true })
      .order('nama', { ascending: true });

    if (className) query = query.eq('kelas', className);
    if (statusFilter === 'active') query = query.eq('aktif', true);
    else if (statusFilter === 'inactive') query = query.eq('aktif', false);
    if (search) {
      query = query.or(
        `nama.ilike.%${search}%,nisn.ilike.%${search}%,username.ilike.%${search}%,rfid_uid.ilike.%${search}%`
      );
    }
    return query.range(offset, offset + limit - 1);
  };

  let kelasList: KelasRow[];
  let summaryCounts: StudentSummaryCounts;
  let pageRes: Awaited<ReturnType<typeof buildPageQuery>>;

  if (needsClassBeforeQuery) {
    [kelasList, summaryCounts] = await Promise.all([loadAllKelas(), loadStudentSummaryCounts()]);
    const className = kelasList.find((k) => k.id === numClassId)?.nama_kelas ?? null;
    pageRes = await buildPageQuery(className);
  } else {
    // Run all 3 lightweight requests in ONE parallel burst (eliminates 2-step waterfall + full-table scan!)
    [kelasList, summaryCounts, pageRes] = await Promise.all([
      loadAllKelas(),
      loadStudentSummaryCounts(),
      buildPageQuery(null),
    ]);
  }

  if (pageRes.error) {
    throw createHttpError(`Gagal memuat data siswa: ${pageRes.error.message}`, 500);
  }

  const kelasIdByName = new Map(kelasList.map((k) => [k.nama_kelas, k.id]));
  const total = pageRes.count ?? 0;
  return {
    students: (pageRes.data || []).map((r) => mapSiswaToStudentItem(r, kelasIdByName)),
    totalRegisteredCards: summaryCounts.totalRegisteredCards,
    totalActiveStudents: summaryCounts.totalActiveStudents,
    pagination: buildPaginationMeta(page, limit, total),
  };
}

async function handleCreateStudent(body: Record<string, unknown>) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const nisn = String(body.nisn || '').trim();
  const fullName = String(body.full_name || '').trim();
  if (!nisn || !fullName) {
    throw createHttpError('NISN dan nama lengkap siswa wajib diisi.', 400);
  }

  const kelasList = await loadAllKelas();
  const kelasIdByName = new Map(kelasList.map((k) => [k.nama_kelas, k.id]));
  const matchedClass = body.class_id
    ? kelasList.find((k) => k.id === Number(body.class_id))?.nama_kelas || 'Belum Ada Kelas'
    : 'Belum Ada Kelas';

  const rfidUid = String(body.rfid_uid || '').trim().toUpperCase() || null;
  const username = String(body.username || '').trim() || nisn;
  const rawPassword = String(body.password || '').trim();
  const passwordHash = rawPassword.length >= 4 ? await hashPasswordBrowser(rawPassword) : null;

  const { data, error } = await sb
    .from('siswa')
    .insert({
      nisn,
      username,
      nama: fullName,
      jenis_kelamin: body.gender === 'P' ? 'P' : 'L',
      kelas: matchedClass,
      rfid_uid: rfidUid,
      no_hp_ortu: String(body.parent_phone || '').trim(),
      password_hash: passwordHash,
      aktif: body.is_active !== false,
    })
    .select(COLS.siswaList)
    .single();

  if (error) {
    if (error.code === '23505') {
      throw createHttpError('NISN, Username, atau Kartu RFID sudah terdaftar pada siswa lain.', 409);
    }
    throw createHttpError(`Gagal menambah siswa: ${error.message}`, 500);
  }

  invalidateStudentsCache();
  return mapSiswaToStudentItem(data, kelasIdByName);
}

async function handleUpdateStudent(id: number, body: Record<string, unknown>) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const nisn = String(body.nisn || '').trim();
  const fullName = String(body.full_name || '').trim();
  if (!nisn || !fullName) {
    throw createHttpError('NISN dan nama lengkap siswa wajib diisi.', 400);
  }

  const kelasList = await loadAllKelas();
  const kelasIdByName = new Map(kelasList.map((k) => [k.nama_kelas, k.id]));
  const matchedClass = body.class_id
    ? kelasList.find((k) => k.id === Number(body.class_id))?.nama_kelas || 'Belum Ada Kelas'
    : 'Belum Ada Kelas';

  const rfidUid = String(body.rfid_uid || '').trim().toUpperCase() || null;
  const username = String(body.username || '').trim() || nisn;

  const updates: Record<string, unknown> = {
    nisn,
    username,
    nama: fullName,
    jenis_kelamin: body.gender === 'P' ? 'P' : 'L',
    kelas: matchedClass,
    rfid_uid: rfidUid,
    no_hp_ortu: String(body.parent_phone || '').trim(),
    updated_at: new Date().toISOString(),
  };

  if (typeof body.is_active === 'boolean') {
    updates.aktif = body.is_active;
    if (body.is_active) {
      updates.alasan_nonaktif = '';
      updates.kartu_ketinggalan_count = 0;
      updates.first_login_at = null;
    }
  }
  if (body.reset_password) {
    updates.password_hash = null;
    updates.pending_password_hash = null;
    updates.pending_password_requested_at = null;
    updates.password_verified_at = null;
    updates.first_login_at = null;
  } else if (typeof body.password === 'string' && body.password.trim().length >= 4) {
    updates.password_hash = await hashPasswordBrowser(body.password.trim());
    updates.pending_password_hash = null;
    updates.pending_password_requested_at = null;
    updates.password_verified_at = new Date().toISOString();
  }

  const { data, error } = await sb
    .from('siswa')
    .update(updates)
    .eq('id', id)
    .select(COLS.siswaList)
    .single();

  if (error) {
    if (error.code === '23505') {
      throw createHttpError('NISN, Username, atau Kartu RFID sudah digunakan siswa lain.', 409);
    }
    throw createHttpError(`Gagal memperbarui data siswa: ${error.message}`, 500);
  }

  if (body.is_active === true) {
    await clearStudentReactivationCols(sb, [id]);
  }

  invalidateStudentsCache();
  return mapSiswaToStudentItem(data, kelasIdByName);
}

async function handleToggleStudentStatus(id: number, body: { is_active?: boolean }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const nextActive = Boolean(body.is_active);
  const updates: Record<string, unknown> = {
    aktif: nextActive,
    updated_at: new Date().toISOString(),
  };
  if (nextActive) {
    updates.alasan_nonaktif = '';
    updates.kartu_ketinggalan_count = 0;
    updates.first_login_at = null;
  } else {
    updates.alasan_nonaktif = 'Dinonaktifkan oleh Administrator';
  }
  const { error } = await sb.from('siswa').update(updates).eq('id', id);
  if (error) throw createHttpError(`Gagal mengubah status siswa: ${error.message}`, 500);
  if (nextActive) {
    await clearStudentReactivationCols(sb, [id]);
  }
  invalidateStudentsCache();
  return {
    id,
    is_active: nextActive,
    message: nextActive ? 'Siswa berhasil diaktifkan kembali.' : 'Siswa berhasil dinonaktifkan.',
  };
}

async function handleBulkStudentStatusTargets(params: URLSearchParams) {
  requireStaff(['admin']);
  const scope = params.get('scope') === 'class' ? 'class' : 'all';
  const classIdParam = params.get('class_id');
  const targetActive = params.get('target_active') !== 'false';

  const [students, kelasList] = await Promise.all([loadStudentsLite(true), loadAllKelas()]);
  let scoped = students;
  let scopeLabel = 'Semua Siswa';

  if (scope === 'class' && classIdParam) {
    const classId = Number(classIdParam);
    const matchedClass = kelasList.find((k) => k.id === classId);
    if (!matchedClass) {
      throw createHttpError('Kelas yang dipilih tidak ditemukan.', 404);
    }
    scoped = students.filter((s) => s.kelas === matchedClass.nama_kelas);
    scopeLabel = `Kelas ${matchedClass.nama_kelas}`;
  }

  const matching = scoped.filter((s) => s.aktif !== targetActive);
  return {
    scope,
    scopeLabel,
    totalInScope: scoped.length,
    matchingCount: matching.length,
    alreadyTargetCount: scoped.length - matching.length,
    ids: matching.map((s) => s.id),
    sampleNames: matching.slice(0, 5).map((s) => `${s.nama} (${s.kelas})`),
  };
}

async function handleBulkUpdateStudentStatus(body: {
  ids?: number[];
  is_active?: boolean;
  reason?: string;
}) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  if (typeof body.is_active !== 'boolean') {
    throw createHttpError('Status aktif/nonaktif (boolean) wajib dipilih.', 400);
  }
  const rawIds = Array.isArray(body.ids) ? body.ids : [];
  const ids = Array.from(
    new Set(rawIds.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0))
  ).slice(0, 200);

  if (ids.length === 0) {
    throw createHttpError('Pilih minimal 1 data siswa untuk diperbarui.', 400);
  }

  const nextActive = body.is_active;
  const cleanReason =
    typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 200)
      : 'Dinonaktifkan secara masal oleh Administrator';

  const updates: Record<string, unknown> = nextActive
    ? {
        aktif: true,
        alasan_nonaktif: '',
        kartu_ketinggalan_count: 0,
        first_login_at: null,
        updated_at: new Date().toISOString(),
      }
    : {
        aktif: false,
        alasan_nonaktif: cleanReason,
        updated_at: new Date().toISOString(),
      };

  const { data, error } = await sb
    .from('siswa')
    .update(updates)
    .in('id', ids)
    .select('id');

  if (error) {
    throw createHttpError(`Gagal memperbarui status siswa masal: ${error.message}`, 500);
  }

  if (nextActive) {
    await clearStudentReactivationCols(sb, ids);
  }

  invalidateStudentsCache();
  const updatedCount = Array.isArray(data) ? data.length : ids.length;
  return {
    updated: updatedCount,
    is_active: nextActive,
    message: nextActive
      ? `${updatedCount} siswa berhasil diaktifkan.`
      : `${updatedCount} siswa berhasil dinonaktifkan.`,
  };
}

async function handleDeleteStudent(id: number) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const { error } = await sb.from('siswa').delete().eq('id', id);
  if (error) throw createHttpError(`Gagal menghapus siswa: ${error.message}`, 500);
  deleteLocalReactivationEntry(id);
  invalidateStudentsCache();
  return { deleted: true, id };
}

async function handleBulkDeleteStudents(body: { ids?: number[] }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Number.isFinite) : [];
  if (ids.length === 0) throw createHttpError('Pilih minimal satu siswa untuk dihapus.', 400);
  const { error } = await sb.from('siswa').delete().in('id', ids);
  if (error) throw createHttpError(`Gagal menghapus siswa terpilih: ${error.message}`, 500);
  for (const sid of ids) deleteLocalReactivationEntry(sid);
  invalidateStudentsCache();
  return { deletedCount: ids.length, message: `${ids.length} data siswa berhasil dihapus.` };
}

async function handleStudentPasswordRequests(params: URLSearchParams) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  await autoVerifyExpiredPendingQueues(sb);
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 10, 30);
  const search = sanitizeSearchTerm(params.get('search') || '');

  let query = sb
    .from('siswa')
    .select('id, nisn, username, nama, kelas, pending_password_requested_at', { count: 'exact' })
    .not('pending_password_requested_at', 'is', null)
    .order('pending_password_requested_at', { ascending: false });

  if (search) {
    query = query.or(`nama.ilike.%${search}%,nisn.ilike.%${search}%,kelas.ilike.%${search}%`);
  }

  const { data, count, error } = await query.range(offset, offset + limit - 1);
  if (error) throw createHttpError(`Gagal memuat permintaan password: ${error.message}`, 500);

  const requests: StudentPasswordRequest[] = (data || []).map((r) => ({
    id: Number(r.id),
    nisn: String(r.nisn),
    username: r.username ? String(r.username) : String(r.nisn),
    full_name: String(r.nama),
    class_name: String(r.kelas || 'Belum Ada Kelas'),
    pending_password_requested_at: String(r.pending_password_requested_at || ''),
    auto_verify_at: computeAutoVerifyIso(r.pending_password_requested_at),
  }));

  const total = count ?? requests.length;
  return {
    requests,
    totalPending: total,
    pagination: buildPaginationMeta(page, limit, total),
  };
}

async function handleStudentReactivationRequests(params: URLSearchParams) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  await autoVerifyExpiredPendingQueues(sb);
  const settings = await loadSettingsRow();
  const deadlineHours = settings.password_change_deadline_hours;
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 10, 30);
  const search = sanitizeSearchTerm(params.get('search') || '');

  let query = sb
    .from('siswa')
    .select(
      'id, nisn, username, nama, kelas, alasan_nonaktif, reactivation_requested_at, reactivation_note',
      { count: 'exact' }
    )
    .eq('aktif', false)
    .not('reactivation_requested_at', 'is', null)
    .order('reactivation_requested_at', { ascending: false });

  if (search) {
    query = query.or(`nama.ilike.%${search}%,nisn.ilike.%${search}%,kelas.ilike.%${search}%`);
  }

  const { data, count, error } = await query.range(offset, offset + limit - 1);
  if (error) {
    if (isMissingReactivationColError(error)) {
      const localMap = readLocalReactivationMap();
      const localIds = Object.keys(localMap)
        .map((k) => Number(k))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (localIds.length === 0) {
        return {
          requests: [] as StudentReactivationRequest[],
          totalPending: 0,
          pagination: buildPaginationMeta(page, limit, 0),
        };
      }
      const fbRes = await sb
        .from('siswa')
        .select('id, nisn, username, nama, kelas, alasan_nonaktif, aktif')
        .eq('aktif', false)
        .in('id', localIds);
      const list: StudentReactivationRequest[] = (fbRes.data || [])
        .map((r) => {
          const rec = localMap[String(r.id)];
          return {
            id: Number(r.id),
            nisn: String(r.nisn),
            username: r.username ? String(r.username) : String(r.nisn),
            full_name: String(r.nama),
            class_name: String(r.kelas || 'Belum Ada Kelas'),
            deactivated_reason: String(r.alasan_nonaktif || ''),
            deactivated_reason_label: formatDeactivatedReasonLabel(String(r.alasan_nonaktif || ''), deadlineHours),
            reactivation_note: rec?.note || '',
            reactivation_requested_at: rec?.requested_at || '',
            auto_verify_at: computeAutoVerifyIso(rec?.requested_at),
          };
        })
        .filter((r) => {
          if (!search) return true;
          const q = search.toLowerCase();
          return (
            r.full_name.toLowerCase().includes(q) ||
            r.nisn.toLowerCase().includes(q) ||
            r.class_name.toLowerCase().includes(q)
          );
        });
      return {
        requests: list.slice(offset, offset + limit),
        totalPending: list.length,
        pagination: buildPaginationMeta(page, limit, list.length),
      };
    }
    throw createHttpError(`Gagal memuat permintaan pengaktifan akun: ${error.message}`, 500);
  }

  const requests: StudentReactivationRequest[] = (data || []).map((r) => ({
    id: Number(r.id),
    nisn: String(r.nisn),
    username: r.username ? String(r.username) : String(r.nisn),
    full_name: String(r.nama),
    class_name: String(r.kelas || 'Belum Ada Kelas'),
    deactivated_reason: String(r.alasan_nonaktif || ''),
    deactivated_reason_label: formatDeactivatedReasonLabel(String(r.alasan_nonaktif || ''), deadlineHours),
    reactivation_note: String(r.reactivation_note || ''),
    reactivation_requested_at: String(r.reactivation_requested_at || ''),
    auto_verify_at: computeAutoVerifyIso(r.reactivation_requested_at),
  }));

  const total = count ?? requests.length;
  return {
    requests,
    totalPending: total,
    pagination: buildPaginationMeta(page, limit, total),
  };
}

async function handleVerifyStudentReactivation(studentId: number, action: 'approve' | 'reject') {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const stu = await fetchSiswaAuthById(sb, studentId);
  if (!stu) throw createHttpError('Siswa tidak ditemukan.', 404);

  const nowIso = new Date().toISOString();
  if (action === 'approve') {
    const basePatch = {
      aktif: true,
      alasan_nonaktif: '',
      kartu_ketinggalan_count: 0,
      first_login_at: null,
      updated_at: nowIso,
    };
    const res = await sb
      .from('siswa')
      .update({ ...basePatch, reactivation_requested_at: null, reactivation_note: '' })
      .eq('id', studentId);
    if (res.error) {
      if (isMissingReactivationColError(res.error)) {
        const fb = await sb.from('siswa').update(basePatch).eq('id', studentId);
        if (fb.error) throw createHttpError(`Gagal mengaktifkan akun siswa: ${fb.error.message}`, 500);
      } else {
        throw createHttpError(`Gagal mengaktifkan akun siswa: ${res.error.message}`, 500);
      }
    }
    deleteLocalReactivationEntry(studentId);
    invalidateStudentsCache();
    return { verified: true, message: `Akun siswa ${String(stu.nama)} berhasil diverifikasi dan diaktifkan kembali.` };
  }

  await clearStudentReactivationCols(sb, [studentId]);
  invalidateStudentsCache();
  return { verified: false, message: `Pengajuan pengaktifan akun ${String(stu.nama)} ditolak.` };
}

async function handleVerifyStudentReactivationBulk(body: {
  action?: 'approve' | 'reject';
  studentIds?: number[];
  allPending?: boolean;
}) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const action = body.action === 'reject' ? 'reject' : 'approve';
  const nowIso = new Date().toISOString();

  let targetIds: number[] = [];
  if (body.allPending) {
    const q = await sb
      .from('siswa')
      .select('id')
      .eq('aktif', false)
      .not('reactivation_requested_at', 'is', null)
      .limit(500);
    if (!q.error && q.data) {
      targetIds = q.data.map((r) => Number(r.id));
    } else if (q.error && isMissingReactivationColError(q.error)) {
      targetIds = Object.keys(readLocalReactivationMap())
        .map((k) => Number(k))
        .filter((n) => Number.isInteger(n) && n > 0);
    }
  } else {
    targetIds = Array.isArray(body.studentIds)
      ? body.studentIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];
  }

  if (targetIds.length === 0) {
    throw createHttpError('Tidak ada pengajuan pengaktifan akun yang dipilih.', 400);
  }

  if (action === 'approve') {
    const basePatch = {
      aktif: true,
      alasan_nonaktif: '',
      kartu_ketinggalan_count: 0,
      first_login_at: null,
      updated_at: nowIso,
    };
    const res = await sb
      .from('siswa')
      .update({ ...basePatch, reactivation_requested_at: null, reactivation_note: '' })
      .in('id', targetIds);
    if (res.error) {
      if (isMissingReactivationColError(res.error)) {
        const fb = await sb.from('siswa').update(basePatch).in('id', targetIds);
        if (fb.error) throw createHttpError(`Gagal mengaktifkan akun masal: ${fb.error.message}`, 500);
      } else {
        throw createHttpError(`Gagal mengaktifkan akun masal: ${res.error.message}`, 500);
      }
    }
    for (const sid of targetIds) deleteLocalReactivationEntry(sid);
    invalidateStudentsCache();
    return {
      processed: targetIds.length,
      message: `${targetIds.length} akun siswa berhasil diverifikasi dan diaktifkan.`,
    };
  }

  await clearStudentReactivationCols(sb, targetIds);
  invalidateStudentsCache();
  return {
    processed: targetIds.length,
    message: `${targetIds.length} pengajuan pengaktifan akun ditolak.`,
  };
}

async function handleVerifyStudentPassword(studentId: number, action: 'approve' | 'reject') {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const { data: stu } = await sb
    .from('siswa')
    .select('id, nama, pending_password_hash')
    .eq('id', studentId)
    .limit(1);
  if (!stu?.[0]) throw createHttpError('Siswa tidak ditemukan.', 404);

  if (action === 'approve') {
    if (!stu[0].pending_password_hash) {
      throw createHttpError('Tidak ada permintaan ganti password tertunda untuk siswa ini.', 400);
    }
    const { error } = await sb
      .from('siswa')
      .update({
        password_hash: stu[0].pending_password_hash,
        pending_password_hash: null,
        pending_password_requested_at: null,
        password_verified_at: new Date().toISOString(),
      })
      .eq('id', studentId);
    if (error) throw createHttpError(`Gagal menyetujui password: ${error.message}`, 500);
    return { message: `Password baru untuk ${stu[0].nama} disetujui.` };
  }

  const { error } = await sb
    .from('siswa')
    .update({
      pending_password_hash: null,
      pending_password_requested_at: null,
    })
    .eq('id', studentId);
  if (error) throw createHttpError(`Gagal menolak permintaan password: ${error.message}`, 500);
  return { message: `Permintaan ganti password ${stu[0].nama} ditolak.` };
}

async function handleVerifyStudentPasswordBulk(body: { action?: 'approve' | 'reject'; studentIds?: number[]; allPending?: boolean }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const action = body.action === 'reject' ? 'reject' : 'approve';

  let query = sb
    .from('siswa')
    .select('id, pending_password_hash')
    .not('pending_password_requested_at', 'is', null);
  if (!body.allPending && Array.isArray(body.studentIds) && body.studentIds.length > 0) {
    query = query.in('id', body.studentIds.map(Number));
  }
  const { data: rows, error } = await query.limit(500);
  if (error) throw createHttpError(`Gagal memuat daftar permintaan: ${error.message}`, 500);

  let processed = 0;
  const nowIso = new Date().toISOString();
  for (const row of rows || []) {
    if (action === 'approve' && row.pending_password_hash) {
      await sb
        .from('siswa')
        .update({
          password_hash: row.pending_password_hash,
          pending_password_hash: null,
          pending_password_requested_at: null,
          password_verified_at: nowIso,
        })
        .eq('id', Number(row.id));
      processed++;
    } else if (action === 'reject') {
      await sb
        .from('siswa')
        .update({ pending_password_hash: null, pending_password_requested_at: null })
        .eq('id', Number(row.id));
      processed++;
    }
  }
  return {
    processed,
    message:
      action === 'approve'
        ? `${processed} permintaan ganti password berhasil disetujui.`
        : `${processed} permintaan ganti password telah ditolak.`,
  };
}

interface BulkStudentRequestBody {
  rows?: Array<Record<string, unknown>>;
  importMode?: string;
  mode?: string;
  updateExisting?: boolean;
  resetBlankPassword?: boolean;
}

async function loadExistingStudentsForBulk(): Promise<ExistingStudentRecord[]> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('siswa')
    .select('id, nisn, username, nama, jenis_kelamin, kelas, rfid_uid, password_hash')
    .limit(5000);
  if (error) {
    throw createHttpError(`Gagal memuat data siswa untuk pengecekan: ${error.message}`, 500);
  }
  return (data || []).map((s) => ({
    id: Number(s.id),
    nisn: String(s.nisn || '').trim(),
    username: String(s.username || s.nisn || '').trim(),
    full_name: String(s.nama || '').trim(),
    gender: String(s.jenis_kelamin || 'L').trim().toUpperCase() === 'P' ? 'P' : 'L',
    class_name: String(s.kelas || '').trim(),
    rfid_uid: s.rfid_uid ? String(s.rfid_uid).trim().toUpperCase() : null,
    password_hash: s.password_hash ? String(s.password_hash) : null,
  }));
}

async function handleBulkValidateStudents(body: BulkStudentRequestBody) {
  requireStaff(['admin']);
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length === 0) {
    throw createHttpError('Data siswa untuk diperiksa masih kosong.', 400);
  }
  if (rows.length > 1000) {
    throw createHttpError('Maksimal 1000 baris siswa per satu kali unggah.', 400);
  }

  const importMode = resolveBulkImportMode(body);
  const resetBlankPassword = Boolean(body.resetBlankPassword);

  const [kelasList, existingStudents] = await Promise.all([
    loadAllKelas(),
    loadExistingStudentsForBulk(),
  ]);

  const report = validateBulkStudentBatch({
    rows,
    existingStudents,
    existingClassNames: kelasList.map((k) => k.nama_kelas),
    importMode,
    resetBlankPassword,
  });

  return {
    mode: report.mode,
    summary: report.summary,
    items: report.items.map(({ rawPassword: _strip, patch: _patch, ...safeItem }) => safeItem),
  };
}

export interface BulkImportProgress {
  phase: 'preparing' | 'classes' | 'swapping' | 'processing' | 'finishing' | 'done';
  label: string;
  processed: number;
  total: number;
  percent: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  currentNisn?: string;
  currentName?: string;
}

export interface BulkImportResult {
  created: number;
  updated: number;
  skipped: number;
  errors: Array<{ row: number; nisn: string; reason: string }>;
}

async function handleBulkImportStudents(
  body: BulkStudentRequestBody,
  onProgress?: (progress: BulkImportProgress) => void
): Promise<BulkImportResult> {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length === 0) {
    throw createHttpError('Data siswa untuk diimport masih kosong.', 400);
  }
  if (rows.length > 1000) {
    throw createHttpError('Maksimal 1000 baris siswa per satu kali unggah.', 400);
  }

  const totalRows = rows.length;
  let processed = 0;
  let created = 0;
  let updated = 0;
  let skipped = 0;
  const errors: Array<{ row: number; nisn: string; reason: string }> = [];

  const emitProgress = (
    phase: BulkImportProgress['phase'],
    label: string,
    percent: number,
    currentNisn?: string,
    currentName?: string
  ) => {
    onProgress?.({
      phase,
      label,
      processed,
      total: totalRows,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      created,
      updated,
      skipped,
      failed: errors.length,
      currentNisn,
      currentName,
    });
  };

  emitProgress('preparing', `Memvalidasi ${totalRows} baris data siswa...`, 4);

  const importMode = resolveBulkImportMode(body);

  const [kelasList, existingStudents] = await Promise.all([
    loadAllKelas(),
    loadExistingStudentsForBulk(),
  ]);

  const report = validateBulkStudentBatch({
    rows,
    existingStudents,
    existingClassNames: kelasList.map((k) => k.nama_kelas),
    importMode,
    resetBlankPassword: false,
  });

  // Ensure any new classes referenced by valid create/update items exist first
  if (report.summary.newClasses.length > 0) {
    emitProgress(
      'classes',
      `Menyiapkan ${report.summary.newClasses.length} kelas baru...`,
      9
    );
    const newClassesToInsert = report.summary.newClasses.map((nama_kelas) => ({ nama_kelas }));
    await sb.from('kelas').upsert(newClassesToInsert, { onConflict: 'nama_kelas' });
    kelasCache = null;
  }

  // Phase 1: Temporarily park colliding unique fields (NISN / username / RFID) so swaps like
  // Siswa A (000122 -> 000123) and Siswa B (000123 -> 000122) succeed cleanly on the SAME student IDs
  // without altering or swapping any historical attendance records in `absensi`.
  const swapPlan = computeTwoPhaseSwapPlan(report.items, existingStudents);
  const swapSuffix = Date.now().toString(36);
  const parkedIds = new Map<number, (typeof swapPlan)[number]>();

  if (swapPlan.length > 0) {
    emitProgress(
      'swapping',
      `Menyiapkan pertukaran NIS/data unik (${swapPlan.length} siswa) tanpa mengubah riwayat absensi...`,
      13
    );
  }

  for (const park of swapPlan) {
    const parkPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (park.parkNisn) parkPatch.nisn = `__swap_${park.studentId}_${swapSuffix}`;
    if (park.parkUsername) parkPatch.username = `__swapu_${park.studentId}_${swapSuffix}`;
    if (park.parkRfid) parkPatch.rfid_uid = null;

    const { error: parkErr } = await sb
      .from('siswa')
      .update(parkPatch)
      .eq('id', park.studentId);

    if (parkErr) {
      // Roll back any already-parked rows before failing cleanly
      for (const prev of parkedIds.values()) {
        await sb
          .from('siswa')
          .update({
            ...(prev.parkNisn ? { nisn: prev.originalNisn } : {}),
            ...(prev.parkUsername ? { username: prev.originalUsername } : {}),
            ...(prev.parkRfid ? { rfid_uid: prev.originalRfid } : {}),
          })
          .eq('id', prev.studentId);
      }
      throw createHttpError(
        `Gagal menyiapkan pertukaran data unik siswa: ${parkErr.message}`,
        500
      );
    }
    parkedIds.set(park.studentId, park);
  }

  const nowIso = new Date().toISOString();
  emitProgress('processing', `Memproses data siswa (0 / ${totalRows})...`, 15);

  // Separate skipped/error items from actionable DB writes so counters update immediately
  const actionableItems: typeof report.items = [];
  for (const item of report.items) {
    if (item.action === 'error' || item.action === 'skip') {
      skipped++;
      processed++;
      if (item.action === 'error') {
        errors.push({
          row: item.row,
          nisn: item.nisn || '-',
          reason: item.reason || 'Data tidak valid.',
        });
      }
    } else {
      actionableItems.push(item);
    }
  }

  if (processed > 0) {
    const pct = 15 + (processed / totalRows) * 80;
    emitProgress('processing', `Memproses data siswa (${processed} / ${totalRows})...`, pct);
  }

  // Phase 2: Process actionable updates/inserts in small safe parallel batches (5 at a time)
  // while streaming real-time row progress. Because Phase 1 already resolved all unique swaps
  // and validation eliminated intra-file duplicates, concurrent writes are collision-free.
  const CONCURRENCY = 5;
  let cursor = 0;

  const processOneItem = async (item: (typeof report.items)[number]) => {
    if (item.action === 'update' && item.existing_student_id) {
      const updatePatch: Record<string, unknown> = {
        updated_at: nowIso,
      };
      if (item.patch.nisn !== undefined) updatePatch.nisn = item.patch.nisn;
      if (item.patch.full_name !== undefined) updatePatch.nama = item.patch.full_name;
      if (item.patch.gender !== undefined) updatePatch.jenis_kelamin = item.patch.gender;
      if (item.patch.class_name !== undefined) updatePatch.kelas = item.patch.class_name;
      if (item.patch.username !== undefined) updatePatch.username = item.patch.username;
      if (item.patch.rfid_uid !== undefined) updatePatch.rfid_uid = item.patch.rfid_uid;

      // Strict guard: NEVER reset a student's already-changed custom password back to default
      if (
        !item.password_protected &&
        item.password_mode === 'custom' &&
        item.rawPassword.length >= 4
      ) {
        updatePatch.password_hash = await hashPasswordBrowser(item.rawPassword);
        updatePatch.pending_password_hash = null;
        updatePatch.pending_password_requested_at = null;
        updatePatch.password_verified_at = nowIso;
      }

      const { error } = await sb
        .from('siswa')
        .update(updatePatch)
        .eq('id', item.existing_student_id);

      if (error) {
        const parked = parkedIds.get(item.existing_student_id);
        if (parked) {
          await sb
            .from('siswa')
            .update({
              ...(parked.parkNisn ? { nisn: parked.originalNisn } : {}),
              ...(parked.parkUsername ? { username: parked.originalUsername } : {}),
              ...(parked.parkRfid ? { rfid_uid: parked.originalRfid } : {}),
            })
            .eq('id', parked.studentId);
        }
        skipped++;
        errors.push({ row: item.row, nisn: item.nisn, reason: error.message });
      } else {
        parkedIds.delete(item.existing_student_id);
        updated++;
      }
    } else {
      const pwHash =
        item.password_mode === 'custom' && item.rawPassword.length >= 4
          ? await hashPasswordBrowser(item.rawPassword)
          : null;

      const { error } = await sb.from('siswa').insert({
        nisn: item.nisn,
        username: item.username,
        nama: item.full_name,
        jenis_kelamin: item.gender,
        kelas: item.class_name,
        rfid_uid: item.rfid_uid,
        password_hash: pwHash,
        password_verified_at: pwHash ? nowIso : null,
        aktif: true,
      });

      if (error) {
        skipped++;
        errors.push({ row: item.row, nisn: item.nisn, reason: error.message });
      } else {
        created++;
      }
    }

    processed++;
    const pct = 15 + (processed / totalRows) * 80;
    const verb = item.action === 'update' ? 'Memperbarui' : 'Menambahkan';
    emitProgress(
      'processing',
      `${verb} data siswa (${processed} / ${totalRows})...`,
      pct,
      item.nisn,
      item.full_name
    );
  };

  const workers = Array.from(
    { length: Math.min(CONCURRENCY, Math.max(1, actionableItems.length)) },
    async () => {
      while (cursor < actionableItems.length) {
        const currentIndex = cursor++;
        await processOneItem(actionableItems[currentIndex]);
      }
    }
  );
  await Promise.all(workers);

  emitProgress('finishing', 'Menyegarkan data siswa terbaru...', 98);
  invalidateStudentsCache();
  emitProgress('done', 'Proses upload & update data siswa selesai.', 100);
  return { created, updated, skipped, errors };
}

export async function runBulkImportStudentsDirect(
  body: BulkStudentRequestBody,
  onProgress?: (progress: BulkImportProgress) => void
): Promise<BulkImportResult> {
  return handleBulkImportStudents(body, onProgress);
}

// ============================================================================
// Users CRUD (Admin only)
// ============================================================================
async function handleUsersList(params: URLSearchParams) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 10, 30);
  const search = sanitizeSearchTerm(params.get('search') || '');

  let query = sb
    .from('users')
    .select(COLS.usersPublic, { count: 'exact' })
    .order('name', { ascending: true });

  if (search) {
    query = query.or(`name.ilike.%${search}%,email.ilike.%${search}%`);
  }

  const { data, count, error } = await query.range(offset, offset + limit - 1);
  if (error) throw createHttpError(`Gagal memuat daftar user: ${error.message}`, 500);

  const users: UserItem[] = (data || []).map((u) => ({
    id: Number(u.id),
    name: String(u.name),
    email: String(u.email),
    role: (u.role === 'admin' || u.role === 'piket' ? u.role : 'teacher') as UserRole,
    phone: String(u.phone || ''),
    created_at: u.created_at ? String(u.created_at) : undefined,
  }));

  return {
    users,
    pagination: buildPaginationMeta(page, limit, count ?? users.length),
  };
}

async function handleCreateUser(body: {
  name?: string;
  email?: string;
  phone?: string;
  role?: UserRole;
  password?: string;
}) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const role: UserRole = body.role === 'admin' || body.role === 'piket' ? body.role : 'teacher';

  if (!name || !email) throw createHttpError('Nama dan username wajib diisi.', 400);
  if (password.length < 6) throw createHttpError('Password minimal 6 karakter.', 400);

  const passwordHash = await hashPasswordBrowser(password);
  const { data, error } = await sb
    .from('users')
    .insert({
      name,
      email,
      phone: String(body.phone || '').trim(),
      role,
      password_hash: passwordHash,
    })
    .select(COLS.usersPublic)
    .single();

  if (error) {
    if (error.code === '23505') throw createHttpError('Username sudah digunakan oleh akun lain.', 409);
    throw createHttpError(`Gagal menambah user: ${error.message}`, 500);
  }

  const created: UserItem = {
    id: Number(data.id),
    name: String(data.name),
    email: String(data.email),
    role: data.role as UserRole,
    phone: String(data.phone || ''),
    created_at: data.created_at ? String(data.created_at) : undefined,
  };
  teachersCache = null;
  teachersInFlight = null;
  return created;
}

async function handleUpdateUser(
  id: number,
  body: { name?: string; email?: string; phone?: string; role?: UserRole; password?: string }
) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const role: UserRole = body.role === 'admin' || body.role === 'piket' ? body.role : 'teacher';
  if (!name || !email) throw createHttpError('Nama dan username wajib diisi.', 400);

  // Prevent demoting the last remaining Administrator account
  if (role !== 'admin') {
    const { data: targetRows } = await sb.from('users').select('id, role').eq('id', id).limit(1);
    if (targetRows?.[0]?.role === 'admin') {
      const { count: otherAdmins } = await sb
        .from('users')
        .select('id', { count: 'exact', head: true })
        .eq('role', 'admin')
        .neq('id', id);
      if (!otherAdmins || otherAdmins < 1) {
        throw createHttpError('Tidak dapat mengubah peran akun Administrator terakhir.', 400);
      }
    }
  }

  const updates: Record<string, unknown> = {
    name,
    email,
    phone: String(body.phone || '').trim(),
    role,
  };
  if (body.password && body.password.trim().length > 0) {
    if (body.password.trim().length < 6) {
      throw createHttpError('Password baru minimal 6 karakter.', 400);
    }
    updates.password_hash = await hashPasswordBrowser(body.password.trim());
  }

  const { data, error } = await sb
    .from('users')
    .update(updates)
    .eq('id', id)
    .select(COLS.usersPublic)
    .single();

  if (error) {
    if (error.code === '23505') throw createHttpError('Username sudah digunakan.', 409);
    throw createHttpError(`Gagal memperbarui user: ${error.message}`, 500);
  }

  const updated: UserItem = {
    id: Number(data.id),
    name: String(data.name),
    email: String(data.email),
    role: data.role as UserRole,
    phone: String(data.phone || ''),
    created_at: data.created_at ? String(data.created_at) : undefined,
  };
  if (currentSessionUser && currentSessionUser.role !== 'student' && currentSessionUser.id === id) {
    const nextSelf: AuthUser = {
      id: updated.id,
      name: updated.name,
      email: updated.email,
      role: updated.role,
    };
    currentSessionUser = nextSelf;
    const nextPv =
      typeof updates.password_hash === 'string'
        ? await computePasswordFingerprintBrowser(updates.password_hash)
        : undefined;
    updatePersistedSessionUser(nextSelf, nextPv);
  }
  teachersCache = null;
  teachersInFlight = null;
  return updated;
}

async function handleDeleteUser(id: number) {
  const actor = requireStaff(['admin']);
  if (actor.id === id) {
    throw createHttpError('Anda tidak dapat menghapus akun Anda sendiri.', 400);
  }
  const sb = requireSupabase();
  // Prevent deleting the last remaining Administrator account
  const { data: targetRows } = await sb.from('users').select('id, role').eq('id', id).limit(1);
  if (targetRows?.[0]?.role === 'admin') {
    const { count: otherAdmins } = await sb
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin')
      .neq('id', id);
    if (!otherAdmins || otherAdmins < 1) {
      throw createHttpError('Tidak dapat menghapus akun Administrator terakhir.', 400);
    }
  }
  const { error } = await sb.from('users').delete().eq('id', id);
  if (error) throw createHttpError(`Gagal menghapus user: ${error.message}`, 500);
  teachersCache = null;
  teachersInFlight = null;
  return { deleted: true, id };
}

// ============================================================================
// Announcements CRUD
// ============================================================================
function mapPengumumanRow(r: Record<string, unknown>): AnnouncementItem {
  const cat = String(r.kategori || 'umum');
  return {
    id: Number(r.id),
    title: String(r.judul || ''),
    content: String(r.isi || ''),
    category: (cat === 'penting' || cat === 'akademik' || cat === 'kegiatan' ? cat : 'umum') as AnnouncementCategory,
    is_active: r.aktif !== false,
    created_by_name: String(r.dibuat_oleh || 'Administrator'),
    created_at: String(r.created_at || ''),
    updated_at: String(r.updated_at || r.created_at || ''),
  };
}

async function handleAnnouncementsList(params: URLSearchParams) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const statusFilter = params.get('status') || '';
  const search = sanitizeSearchTerm(params.get('search') || '');

  let query = sb
    .from('pengumuman')
    .select(COLS.pengumuman)
    .order('id', { ascending: false })
    .limit(50);

  if (statusFilter === 'active') query = query.eq('aktif', true);
  else if (statusFilter === 'inactive') query = query.eq('aktif', false);
  if (search) query = query.or(`judul.ilike.%${search}%,isi.ilike.%${search}%`);

  const { data, error } = await query;
  if (error) throw createHttpError(`Gagal memuat pengumuman: ${error.message}`, 500);

  const items = (data || []).map(mapPengumumanRow);
  const active = items.filter((i) => i.is_active !== false).length;
  const important = items.filter((i) => i.is_active !== false && i.category === 'penting').length;
  return {
    items,
    summary: { total: items.length, active, important, hidden: items.length - active },
  };
}

async function handleCreateAnnouncement(body: {
  title?: string;
  content?: string;
  category?: AnnouncementCategory;
  is_active?: boolean;
}) {
  const actor = requireStaff(['admin']);
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('pengumuman')
    .insert({
      judul: String(body.title || '').trim(),
      isi: String(body.content || '').trim(),
      kategori: body.category || 'umum',
      aktif: body.is_active !== false,
      dibuat_oleh: actor.name || 'Administrator',
    })
    .select(COLS.pengumuman)
    .single();
  if (error) throw createHttpError(`Gagal membuat pengumuman: ${error.message}`, 500);
  activeAnnouncementsCache = null;
  activeAnnouncementsInFlight = null;
  return { item: mapPengumumanRow(data) };
}

async function handleUpdateAnnouncement(
  id: number,
  body: { title?: string; content?: string; category?: AnnouncementCategory; is_active?: boolean }
) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('pengumuman')
    .update({
      judul: String(body.title || '').trim(),
      isi: String(body.content || '').trim(),
      kategori: body.category || 'umum',
      aktif: body.is_active !== false,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select(COLS.pengumuman)
    .single();
  if (error) throw createHttpError(`Gagal memperbarui pengumuman: ${error.message}`, 500);
  activeAnnouncementsCache = null;
  activeAnnouncementsInFlight = null;
  return { item: mapPengumumanRow(data) };
}

async function handleDeleteAnnouncement(id: number) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const { error } = await sb.from('pengumuman').delete().eq('id', id);
  if (error) throw createHttpError(`Gagal menghapus pengumuman: ${error.message}`, 500);
  activeAnnouncementsCache = null;
  activeAnnouncementsInFlight = null;
  return { deleted: true, id };
}

// ============================================================================
// Manual Attendance Roster & Save
// ============================================================================
async function handleAttendanceRoster(params: URLSearchParams) {
  requireStaff(['admin', 'piket']);
  const date = params.get('date') || getJakartaNow().date;
  const classIdParam = params.get('classId');
  const statusFilter = params.get('status') || '';
  const search = (params.get('search') || '').trim().toLowerCase();
  const forceRefresh = params.get('refresh') === '1';
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 30);

  // Single parallel burst using cached student directory & daily attendance
  const [settings, holidays, kelasList, dateLogs, allStudents] = await Promise.all([
    loadSettingsRow(forceRefresh),
    loadHolidays(forceRefresh),
    loadAllKelas(forceRefresh),
    loadAbsensiByDate(date, forceRefresh),
    loadStudentsLite(forceRefresh),
  ]);

  const numClassId = classIdParam ? Number(classIdParam) : NaN;
  const className = Number.isFinite(numClassId)
    ? kelasList.find((k) => k.id === numClassId)?.nama_kelas ?? null
    : null;

  const kelasIdByName = new Map(kelasList.map((k) => [k.nama_kelas, k.id]));
  const logByStudent = new Map(dateLogs.map((l) => [l.siswa_id, l]));

  const summary = {
    total: 0,
    hadirCount: 0,
    izinSakitCount: 0,
    belumCount: 0,
    sudahCount: 0,
    sudahPulangCount: 0,
    belumPulangCount: 0,
    byStatus: { hadir: 0, terlambat: 0, sakit: 0, izin: 0, alpa: 0 },
  };

  const fullRoster: ManualRosterItem[] = [];
  for (const s of allStudents) {
    if (className && s.kelas !== className) continue;
    const sid = s.id;
    const log = logByStudent.get(sid);
    const st = (log?.status as ManualRosterItem['status']) ?? null;
    const hasCheckOut = Boolean(log?.jam_pulang);
    const isPresent = st === 'hadir' || st === 'terlambat';

    summary.total++;
    if (st) {
      summary.sudahCount++;
      if (st === 'hadir') {
        summary.hadirCount++;
        summary.byStatus.hadir++;
      } else if (st === 'terlambat') {
        summary.hadirCount++;
        summary.byStatus.terlambat++;
      } else if (st === 'sakit') {
        summary.izinSakitCount++;
        summary.byStatus.sakit++;
      } else if (st === 'izin') {
        summary.izinSakitCount++;
        summary.byStatus.izin++;
      } else if (st === 'alpa') {
        summary.byStatus.alpa++;
      }
      if (isPresent) {
        if (hasCheckOut) summary.sudahPulangCount++;
        else summary.belumPulangCount++;
      }
    } else {
      summary.belumCount++;
    }

    if (search) {
      const matchSearch =
        s.nama.toLowerCase().includes(search) ||
        s.nisn.toLowerCase().includes(search) ||
        s.kelas.toLowerCase().includes(search);
      if (!matchSearch) continue;
    }

    if (statusFilter === 'belum' && st !== null) continue;
    if (statusFilter === 'sudah' && st === null) continue;
    if (statusFilter === 'belum_pulang' && (!isPresent || hasCheckOut)) continue;
    if (statusFilter === 'sudah_pulang' && (!isPresent || !hasCheckOut)) continue;
    if (
      statusFilter &&
      statusFilter !== 'belum' &&
      statusFilter !== 'sudah' &&
      statusFilter !== 'belum_pulang' &&
      statusFilter !== 'sudah_pulang' &&
      st !== statusFilter
    ) {
      continue;
    }

    const lateMeta = st
      ? computeLateMeta(st, log?.jam_masuk ?? null, settings.batas_jam_masuk)
      : { late_minutes: null, late_detail: null };
    const lockKey = `${sid}:${date}`;
    const cardReason = (log?.keterangan_kartu === 'kartu_hilang' || log?.keterangan_kartu === 'kartu_ketinggalan'
      ? log.keterangan_kartu
      : '') as CardIssueReason;

    fullRoster.push({
      student_id: sid,
      nisn: s.nisn,
      full_name: s.nama,
      rfid_uid: s.rfid_uid,
      class_id: kelasIdByName.get(s.kelas) ?? null,
      class_name: s.kelas || 'Belum Ada Kelas',
      is_active: s.aktif,
      missed_card_count: s.kartu_ketinggalan_count,
      deactivated_reason: s.alasan_nonaktif,
      log_id: log ? log.id : null,
      check_in_time: log?.jam_masuk ? log.jam_masuk.slice(0, 8) : null,
      check_out_time: log?.jam_pulang ? log.jam_pulang.slice(0, 8) : null,
      status: st,
      card_issue_reason: cardReason,
      notes: log?.keterangan || '',
      is_locked: Boolean(log) && !manualUnlockedKeys.has(lockKey),
      ...lateMeta,
    });
  }

  const now = getJakartaNow();
  const checkOutStart = settings.mulai_jam_pulang || '14:00';
  const isCheckOutOpen =
    date < now.date || (date === now.date && now.hhmm >= checkOutStart);

  return {
    date,
    serverTime: now.time,
    checkOutStart,
    isCheckOutOpen,
    dayStatus: evaluateDayStatus(date, parseSchoolDays(settings.hari_sekolah), holidays),
    summary,
    roster: fullRoster.slice(offset, offset + limit),
    pagination: buildPaginationMeta(page, limit, fullRoster.length),
  };
}

async function handleSaveManualAttendance(body: {
  student_id: number;
  date: string;
  status: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa';
  card_issue_reason?: CardIssueReason;
  check_in_time?: string | null;
  check_out_time?: string | null;
  notes?: string;
}) {
  requireStaff(['admin', 'piket']);
  const sb = requireSupabase();
  const studentId = Number(body.student_id);
  const date = body.date || getJakartaNow().date;
  const status = body.status;
  const cardReason: CardIssueReason =
    body.card_issue_reason === 'kartu_hilang' || body.card_issue_reason === 'kartu_ketinggalan'
      ? body.card_issue_reason
      : '';
  const notes = String(body.notes || '').trim();
  const settings = await loadSettingsRow();
  const nowTime = getJakartaNow().time;

  const checkInTime =
    status === 'hadir' || status === 'terlambat'
      ? body.check_in_time || nowTime
      : null;
  const checkOutTime =
    status === 'hadir' || status === 'terlambat' ? body.check_out_time || null : null;

  const { data: existingLog } = await sb
    .from('absensi')
    .select('id, keterangan_kartu')
    .eq('siswa_id', studentId)
    .eq('tanggal', date)
    .limit(1);

  const prevReason = existingLog?.[0]?.keterangan_kartu || '';

  const { data: savedRow, error: upsertErr } = await sb
    .from('absensi')
    .upsert(
      {
        siswa_id: studentId,
        tanggal: date,
        jam_masuk: checkInTime,
        jam_pulang: checkOutTime,
        status,
        keterangan_kartu: cardReason,
        keterangan: notes,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'siswa_id,tanggal' }
    )
    .select('id')
    .single();

  if (upsertErr) {
    throw createHttpError(`Gagal menyimpan absensi manual: ${upsertErr.message}`, 500);
  }

  manualUnlockedKeys.delete(`${studentId}:${date}`);
  invalidateAttendanceCaches(date);

  const { data: stuRow } = await sb
    .from('siswa')
    .select('id, aktif, kartu_ketinggalan_count, alasan_nonaktif')
    .eq('id', studentId)
    .limit(1);

  let missedCount = Number(stuRow?.[0]?.kartu_ketinggalan_count || 0);
  let isActive = stuRow?.[0]?.aktif !== false;
  let deactivatedReason = String(stuRow?.[0]?.alasan_nonaktif || '');
  let autoDeactivated = false;

  if (cardReason === 'kartu_ketinggalan' && prevReason !== 'kartu_ketinggalan') {
    missedCount += 1;
    const stuPatch: Record<string, unknown> = { kartu_ketinggalan_count: missedCount };
    if (missedCount >= 3) {
      isActive = false;
      autoDeactivated = true;
      deactivatedReason = 'Dinonaktifkan otomatis: 3x kartu RFID ketinggalan.';
      stuPatch.aktif = false;
      stuPatch.alasan_nonaktif = deactivatedReason;
    }
    await sb.from('siswa').update(stuPatch).eq('id', studentId);
    invalidateStudentsCache();
  }

  const lateMeta = computeLateMeta(status, checkInTime, settings.batas_jam_masuk);

  return {
    saved: true,
    log_id: savedRow ? Number(savedRow.id) : null,
    student_id: studentId,
    date,
    status,
    check_in_time: checkInTime,
    check_out_time: checkOutTime,
    card_issue_reason: cardReason,
    notes,
    is_locked: true,
    missed_card_count: missedCount,
    is_active: isActive,
    auto_deactivated: autoDeactivated,
    deactivated_reason: deactivatedReason,
    ...lateMeta,
  };
}

async function handleManualCheckOut(body: {
  student_id: number;
  date?: string;
  check_out_time?: string;
}) {
  requireStaff(['admin', 'piket']);
  const sb = requireSupabase();
  const studentId = Number(body.student_id);
  const now = getJakartaNow();
  const date = body.date || now.date;
  const settings = await loadSettingsRow();
  const checkOutStart = settings.mulai_jam_pulang || '14:00';

  if (date > now.date) {
    throw createHttpError('Tidak dapat mencatat absen pulang untuk tanggal yang akan datang.', 400);
  }
  if (date === now.date && now.hhmm < checkOutStart) {
    throw createHttpError(
      `Absen pulang baru dibuka mulai pukul ${checkOutStart} WIB.`,
      400
    );
  }

  const { data: logRows, error: logErr } = await sb
    .from('absensi')
    .select('id, status, jam_masuk, jam_pulang')
    .eq('siswa_id', studentId)
    .eq('tanggal', date)
    .limit(1);

  if (logErr) {
    throw createHttpError(`Gagal memeriksa data absensi siswa: ${logErr.message}`, 500);
  }

  const existing = logRows?.[0];
  if (!existing || (existing.status !== 'hadir' && existing.status !== 'terlambat')) {
    throw createHttpError(
      'Siswa harus berstatus Hadir atau Terlambat (sudah absen masuk) sebelum mencatat absen pulang.',
      400
    );
  }

  if (existing.jam_pulang) {
    throw createHttpError(
      `Siswa sudah tercatat absen pulang pada pukul ${String(existing.jam_pulang).slice(0, 8)} WIB.`,
      400
    );
  }

  const rawProvided = typeof body.check_out_time === 'string' ? body.check_out_time.trim() : '';
  const checkOutTime =
    rawProvided && /^\d{2}:\d{2}(:\d{2})?$/.test(rawProvided)
      ? rawProvided.length === 5
        ? `${rawProvided}:00`
        : rawProvided
      : date === now.date
        ? now.time
        : `${checkOutStart}:00`;

  if (checkOutTime.slice(0, 5) < checkOutStart) {
    throw createHttpError(
      `Jam pulang tidak boleh lebih awal dari jam mulai pulang (${checkOutStart} WIB).`,
      400
    );
  }

  const { error: updErr } = await sb
    .from('absensi')
    .update({
      jam_pulang: checkOutTime,
      updated_at: new Date().toISOString(),
    })
    .eq('id', Number(existing.id));

  if (updErr) {
    throw createHttpError(`Gagal menyimpan absen pulang: ${updErr.message}`, 500);
  }
  invalidateAttendanceCaches(date);

  if (date === now.date) {
    const { data: stuRows } = await sb
      .from('siswa')
      .select('nama, kelas, rfid_uid')
      .eq('id', studentId)
      .limit(1);
    const stu = stuRows?.[0];
    if (stu) {
      pushTapEvent({
        id: tapSeq++,
        rfid_uid: stu.rfid_uid ? String(stu.rfid_uid) : undefined,
        student_id: studentId,
        student_name: String(stu.nama),
        class_name: String(stu.kelas || '-'),
        action: 'check_out',
        status: 'success',
        attendance_status: String(existing.status),
        message: 'Absen pulang manual berhasil dicatat.',
        tap_time: checkOutTime,
        tap_date: date,
      });
    }
  }

  return {
    saved: true,
    student_id: studentId,
    date,
    check_out_time: checkOutTime,
    check_out_start: checkOutStart,
  };
}

async function handleBulkManualCheckOut(body: {
  date?: string;
  classId?: string | number;
}) {
  requireStaff(['admin', 'piket']);
  const sb = requireSupabase();
  const now = getJakartaNow();
  const date = body.date || now.date;
  const settings = await loadSettingsRow();
  const checkOutStart = settings.mulai_jam_pulang || '14:00';

  if (date > now.date) {
    throw createHttpError('Tidak dapat mencatat absen pulang untuk tanggal yang akan datang.', 400);
  }
  if (date === now.date && now.hhmm < checkOutStart) {
    throw createHttpError(
      `Absen pulang massal baru dibuka mulai pukul ${checkOutStart} WIB.`,
      400
    );
  }

  const checkOutTime = date === now.date ? now.time : `${checkOutStart}:00`;

  let allowedStudentIds: Set<number> | null = null;
  if (body.classId) {
    const kelasList = await loadAllKelas();
    const targetClass = kelasList.find((k) => String(k.id) === String(body.classId));
    if (targetClass) {
      const { data: stus } = await sb
        .from('siswa')
        .select('id')
        .eq('kelas', targetClass.nama_kelas)
        .limit(1500);
      allowedStudentIds = new Set((stus || []).map((s) => Number(s.id)));
    }
  }

  const { data: pendingRows, error: fetchErr } = await sb
    .from('absensi')
    .select('id, siswa_id')
    .eq('tanggal', date)
    .in('status', ['hadir', 'terlambat'])
    .is('jam_pulang', null)
    .limit(1500);

  if (fetchErr) {
    throw createHttpError(`Gagal memuat daftar siswa belum pulang: ${fetchErr.message}`, 500);
  }

  const targetIds = (pendingRows || [])
    .filter((r) => !allowedStudentIds || allowedStudentIds.has(Number(r.siswa_id)))
    .map((r) => Number(r.id));

  if (targetIds.length === 0) {
    return {
      updated: 0,
      date,
      check_out_time: checkOutTime,
      message: 'Semua siswa yang hadir sudah tercatat absen pulang.',
    };
  }

  const { error: updErr } = await sb
    .from('absensi')
    .update({
      jam_pulang: checkOutTime,
      updated_at: new Date().toISOString(),
    })
    .in('id', targetIds);

  if (updErr) {
    throw createHttpError(`Gagal mencatat absen pulang massal: ${updErr.message}`, 500);
  }
  invalidateAttendanceCaches(date);

  return {
    updated: targetIds.length,
    date,
    check_out_time: checkOutTime,
    message: `Berhasil mencatat absen pulang untuk ${targetIds.length} siswa pada pukul ${checkOutTime} WIB.`,
  };
}

async function handleBulkManualCheckInTargets(params: URLSearchParams) {
  requireStaff(['admin', 'piket']);
  const now = getJakartaNow();
  const rawDate = (params.get('date') || now.date).trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : now.date;
  const scope = params.get('scope') === 'class' ? 'class' : 'all';
  const classIdParam = params.get('class_id');
  const includeInactive = params.get('include_inactive') === 'true';

  const [settings, students, kelasList, dateLogs] = await Promise.all([
    loadSettingsRow(),
    loadStudentsLite(true),
    loadAllKelas(),
    loadAbsensiByDate(date),
  ]);

  let scoped = students;
  let scopeLabel = 'Semua Siswa';
  if (scope === 'class' && classIdParam) {
    const classId = Number(classIdParam);
    const matchedClass = kelasList.find((k) => k.id === classId);
    if (!matchedClass) {
      throw createHttpError('Kelas yang dipilih tidak ditemukan.', 404);
    }
    scopeLabel = `Kelas ${matchedClass.nama_kelas}`;
    scoped = students.filter((s) => s.kelas === matchedClass.nama_kelas);
  }

  const checkedInSet = new Set(dateLogs.map((l) => l.siswa_id));
  let alreadyCheckedInCount = 0;
  let inactiveSkippedCount = 0;
  const eligible: StudentLiteRow[] = [];

  for (const stu of scoped) {
    if (checkedInSet.has(stu.id)) {
      alreadyCheckedInCount += 1;
      continue;
    }
    if (!includeInactive && stu.aktif === false) {
      inactiveSkippedCount += 1;
      continue;
    }
    eligible.push(stu);
  }

  return {
    date,
    scope,
    scopeLabel,
    checkInLimit: settings.batas_jam_masuk || '07:15',
    defaultCheckInTime: date === now.date ? now.time.slice(0, 5) : (settings.batas_jam_masuk || '07:00'),
    totalInScope: scoped.length,
    matchingCount: eligible.length,
    alreadyCheckedInCount,
    inactiveSkippedCount,
    ids: eligible.map((s) => s.id),
    sampleNames: eligible.slice(0, 5).map((s) => `${s.nama} (${s.kelas})`),
  };
}

async function handleBulkManualCheckIn(body: {
  date?: string;
  ids?: unknown[];
  status?: AttendanceStatus;
  check_in_time?: string | null;
  card_issue_reason?: CardIssueReason;
  notes?: string;
}) {
  requireStaff(['admin', 'piket']);
  const sb = requireSupabase();
  const now = getJakartaNow();
  const rawDate = typeof body.date === 'string' && body.date.trim() ? body.date.trim() : now.date;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : now.date;

  if (date > now.date) {
    throw createHttpError('Tidak dapat mencatat absen masuk untuk tanggal yang akan datang.', 400);
  }

  const allowedStatuses: AttendanceStatus[] = ['hadir', 'terlambat', 'izin', 'sakit', 'alpa'];
  const status: AttendanceStatus = allowedStatuses.includes(body.status as AttendanceStatus)
    ? (body.status as AttendanceStatus)
    : 'hadir';

  const rawIds = Array.isArray(body.ids) ? body.ids : [];
  const ids = Array.from(
    new Set(
      rawIds
        .map((v) => Number(v))
        .filter((v): v is number => Number.isInteger(v) && v > 0)
    )
  ).slice(0, 200);

  if (ids.length === 0) {
    throw createHttpError('Pilih minimal 1 siswa untuk dicatat absen masuk masal.', 400);
  }

  const cardReason: CardIssueReason =
    body.card_issue_reason === 'kartu_hilang' || body.card_issue_reason === 'kartu_ketinggalan'
      ? body.card_issue_reason
      : '';
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 200) : '';
  const settings = await loadSettingsRow();

  const rawProvidedTime = typeof body.check_in_time === 'string' ? body.check_in_time.trim() : '';
  const normalizedTime =
    rawProvidedTime && /^\d{2}:\d{2}(:\d{2})?$/.test(rawProvidedTime)
      ? rawProvidedTime.length === 5
        ? `${rawProvidedTime}:00`
        : rawProvidedTime
      : date === now.date
        ? now.time
        : `${settings.batas_jam_masuk || '07:00'}:00`;

  const checkInTime = status === 'hadir' || status === 'terlambat' ? normalizedTime : null;

  // Never overwrite students who already have an attendance record on this date
  const { data: existingLogs, error: existErr } = await sb
    .from('absensi')
    .select('siswa_id')
    .eq('tanggal', date)
    .in('siswa_id', ids);

  if (existErr) {
    throw createHttpError(`Gagal memeriksa riwayat absensi siswa: ${existErr.message}`, 500);
  }

  const existingSet = new Set((existingLogs || []).map((r) => Number(r.siswa_id)));
  const eligibleIds = ids.filter((id) => !existingSet.has(id));
  const skipped = ids.length - eligibleIds.length;

  if (eligibleIds.length === 0) {
    return {
      saved: 0,
      skipped,
      autoDeactivated: 0,
      date,
      status,
      check_in_time: checkInTime,
      message: 'Semua siswa pada batch ini sudah memiliki catatan absensi.',
    };
  }

  const nowIso = new Date().toISOString();
  const payload = eligibleIds.map((studentId) => ({
    siswa_id: studentId,
    tanggal: date,
    jam_masuk: checkInTime,
    jam_pulang: null,
    status,
    keterangan_kartu: cardReason,
    keterangan: notes,
    updated_at: nowIso,
  }));

  const { error: upsertErr } = await sb
    .from('absensi')
    .upsert(payload, { onConflict: 'siswa_id,tanggal' });

  if (upsertErr) {
    throw createHttpError(`Gagal menyimpan bulk absen masuk: ${upsertErr.message}`, 500);
  }

  for (const id of eligibleIds) {
    manualUnlockedKeys.delete(`${id}:${date}`);
  }
  invalidateAttendanceCaches(date);

  let autoDeactivated = 0;
  if (cardReason === 'kartu_ketinggalan') {
    const { data: stuRows } = await sb
      .from('siswa')
      .select('id, kartu_ketinggalan_count')
      .in('id', eligibleIds);
    for (const row of stuRows || []) {
      const nextCount = Number(row.kartu_ketinggalan_count || 0) + 1;
      const patch: Record<string, unknown> = {
        kartu_ketinggalan_count: nextCount,
        updated_at: nowIso,
      };
      if (nextCount >= 3) {
        patch.aktif = false;
        patch.alasan_nonaktif = 'auto_missed_card';
        autoDeactivated += 1;
      }
      await sb.from('siswa').update(patch).eq('id', Number(row.id));
    }
    invalidateStudentsCache();
  }

  return {
    saved: eligibleIds.length,
    skipped,
    autoDeactivated,
    date,
    status,
    check_in_time: checkInTime,
    message: `Berhasil mencatat absen masuk masal (${status.toUpperCase()}) untuk ${eligibleIds.length} siswa.`,
  };
}

// ============================================================================
// Reports (Attendance Summary & Logs + Student Report + Analytics)
// ============================================================================
async function handleAttendanceSummary(params: URLSearchParams) {
  requireStaff();
  const today = getJakartaNow().date;
  const startDate = params.get('startDate') || today;
  const endDate = params.get('endDate') || today;
  const classIdParam = params.get('classId');
  const search = (params.get('search') || '').trim().toLowerCase();
  const printAll = params.get('printAll') === '1';
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 50);

  // Single parallel burst instead of 3 sequential round-trips
  const [settings, holidays, kelasList, allStudents, periodLogs] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    loadAllKelas(),
    loadStudentsLite(),
    loadAbsensiRange(startDate, endDate),
  ]);

  const numClassId = classIdParam ? Number(classIdParam) : NaN;
  const className = Number.isFinite(numClassId)
    ? kelasList.find((k) => k.id === numClassId)?.nama_kelas ?? null
    : null;

  const schoolDays = parseSchoolDays(settings.hari_sekolah);
  const allDates = enumerateDates(startDate, endDate);
  let effectiveDays = 0;
  let holidayDays = 0;
  for (const d of allDates) {
    if (evaluateDayStatus(d, schoolDays, holidays).isHoliday) holidayDays++;
    else effectiveDays++;
  }

  const countsByStudent = new Map<number, { hadir: number; terlambat: number; izin: number; sakit: number; alpa: number }>();
  for (const l of periodLogs) {
    const cur = countsByStudent.get(l.siswa_id) || { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 };
    if (l.status === 'hadir') cur.hadir++;
    else if (l.status === 'terlambat') cur.terlambat++;
    else if (l.status === 'izin') cur.izin++;
    else if (l.status === 'sakit') cur.sakit++;
    else if (l.status === 'alpa') cur.alpa++;
    countsByStudent.set(l.siswa_id, cur);
  }

  const summaries: StudentAttendanceSummary[] = [];
  for (const s of allStudents) {
    if (!s.aktif) continue;
    if (className && s.kelas !== className) continue;
    if (
      search &&
      !s.nama.toLowerCase().includes(search) &&
      !s.nisn.toLowerCase().includes(search) &&
      !s.kelas.toLowerCase().includes(search)
    ) {
      continue;
    }
    const c = countsByStudent.get(s.id) || { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 };
    const totalMasuk = c.hadir + c.terlambat;
    const totalLogged = totalMasuk + c.izin + c.sakit + c.alpa;
    const belumAbsen = Math.max(0, effectiveDays - totalLogged);
    const percentage = effectiveDays > 0 ? Math.min(100, Math.round((totalMasuk / effectiveDays) * 100)) : 0;

    summaries.push({
      student_id: s.id,
      nisn: s.nisn,
      full_name: s.nama,
      rfid_uid: s.rfid_uid,
      class_name: s.kelas || 'Belum Ada Kelas',
      effective_days: effectiveDays,
      hadir: c.hadir,
      terlambat: c.terlambat,
      izin: c.izin,
      sakit: c.sakit,
      alpa: c.alpa,
      belum_absen: belumAbsen,
      total_masuk: totalMasuk,
      percentage,
    });
  }

  const sliced = printAll ? summaries : summaries.slice(offset, offset + limit);
  return {
    startDate,
    endDate,
    effectiveDays,
    holidayDays,
    totalCalendarDays: allDates.length,
    summary: sliced,
    pagination: buildPaginationMeta(printAll ? 1 : page, printAll ? Math.max(1, summaries.length) : limit, summaries.length),
  };
}

async function handleAttendanceReports(params: URLSearchParams) {
  requireStaff();
  const today = getJakartaNow().date;
  const startDate = params.get('startDate') || today;
  const endDate = params.get('endDate') || today;
  const classIdParam = params.get('classId');
  const statusFilter = params.get('status') || '';
  const search = (params.get('search') || '').trim().toLowerCase();
  const printAll = params.get('printAll') === '1';
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 50);

  // Single parallel burst instead of 4 sequential round-trips
  const [settings, kelasList, allStudents, logData] = await Promise.all([
    loadSettingsRow(),
    loadAllKelas(),
    loadStudentsLite(),
    loadAbsensiRange(startDate, endDate),
  ]);

  const numClassId = classIdParam ? Number(classIdParam) : NaN;
  const className = Number.isFinite(numClassId)
    ? kelasList.find((k) => k.id === numClassId)?.nama_kelas ?? null
    : null;

  const studentMap = new Map<number, StudentLiteRow>();
  for (const s of allStudents) {
    if (className && s.kelas !== className) continue;
    if (
      search &&
      !s.nama.toLowerCase().includes(search) &&
      !s.nisn.toLowerCase().includes(search) &&
      !s.kelas.toLowerCase().includes(search)
    ) {
      continue;
    }
    studentMap.set(s.id, s);
  }

  const stats = { total: 0, hadir: 0, terlambat: 0, izinSakit: 0, alpa: 0 };
  const matchedLogs: AttendanceRecord[] = [];

  for (const r of logData) {
    if (statusFilter && r.status !== statusFilter) continue;
    const stu = studentMap.get(r.siswa_id);
    if (!stu) continue;
    stats.total++;
    if (r.status === 'hadir') stats.hadir++;
    else if (r.status === 'terlambat') stats.terlambat++;
    else if (r.status === 'izin' || r.status === 'sakit') stats.izinSakit++;
    else if (r.status === 'alpa') stats.alpa++;

    const lateMeta = computeLateMeta(r.status, r.jam_masuk, settings.batas_jam_masuk);
    matchedLogs.push({
      id: r.id,
      student_id: r.siswa_id,
      nisn: stu.nisn,
      full_name: stu.nama,
      rfid_uid: stu.rfid_uid,
      class_name: stu.kelas,
      date: r.tanggal,
      check_in_time: r.jam_masuk ? r.jam_masuk.slice(0, 8) : null,
      check_out_time: r.jam_pulang ? r.jam_pulang.slice(0, 8) : null,
      status: r.status as AttendanceRecord['status'],
      notes: r.keterangan,
      ...lateMeta,
    });
  }

  const sliced = printAll ? matchedLogs : matchedLogs.slice(offset, offset + limit);
  return {
    startDate,
    endDate,
    stats,
    records: sliced,
    pagination: buildPaginationMeta(printAll ? 1 : page, printAll ? Math.max(1, matchedLogs.length) : limit, matchedLogs.length),
  };
}

async function handleStudentReports(params: URLSearchParams) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const className = await resolveClassNameById(params.get('classId'));
  const statusFilter = params.get('status') || '';
  const passwordFilter = params.get('passwordStatus') || '';
  const search = sanitizeSearchTerm(params.get('search') || '');
  const printAll = params.get('printAll') === '1';
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 50);

  const kelasList = await loadAllKelas();
  const kelasIdByName = new Map(kelasList.map((k) => [k.nama_kelas, k.id]));

  let query = sb
    .from('siswa')
    .select(COLS.siswaList)
    .order('kelas')
    .order('nama')
    .limit(2000);

  if (className) query = query.eq('kelas', className);
  if (statusFilter === 'active') query = query.eq('aktif', true);
  else if (statusFilter === 'inactive') query = query.eq('aktif', false);
  if (search) {
    query = query.or(`nama.ilike.%${search}%,nisn.ilike.%${search}%,username.ilike.%${search}%`);
  }

  const { data, error } = await query;
  if (error) throw createHttpError(`Gagal memuat laporan data siswa: ${error.message}`, 500);

  const stats: StudentReportStats = {
    total: 0,
    activeCount: 0,
    inactiveCount: 0,
    defaultPasswordCount: 0,
    customPasswordCount: 0,
    registeredRfidCount: 0,
  };

  const rows: StudentReportRow[] = [];
  for (const r of data || []) {
    const hasCustom = Boolean(r.password_hash);
    if (passwordFilter === 'default' && hasCustom) continue;
    if (passwordFilter === 'custom' && !hasCustom) continue;

    stats.total++;
    if (r.aktif !== false) stats.activeCount++;
    else stats.inactiveCount++;
    if (hasCustom) stats.customPasswordCount++;
    else stats.defaultPasswordCount++;
    if (r.rfid_uid) stats.registeredRfidCount++;

    const cname = String(r.kelas || 'Belum Ada Kelas');
    rows.push({
      id: Number(r.id),
      nisn: String(r.nisn),
      username: r.username ? String(r.username) : String(r.nisn),
      full_name: String(r.nama),
      gender: r.jenis_kelamin === 'P' ? 'P' : 'L',
      class_id: kelasIdByName.get(cname) ?? null,
      class_name: cname,
      rfid_uid: r.rfid_uid ? String(r.rfid_uid) : null,
      parent_phone: String(r.no_hp_ortu || ''),
      is_active: r.aktif !== false,
      has_custom_password: hasCustom,
      has_pending_password: Boolean(r.pending_password_requested_at),
      password_verified_at: r.password_verified_at ? String(r.password_verified_at) : null,
      password_type: hasCustom ? 'custom_encrypted' : 'default_nisn',
      account_password: hasCustom ? null : String(r.nisn),
    });
  }

  const sliced = printAll ? rows : rows.slice(offset, offset + limit);
  return {
    stats,
    students: sliced,
    pagination: buildPaginationMeta(printAll ? 1 : page, printAll ? Math.max(1, rows.length) : limit, rows.length),
  };
}

async function handleResetStudentPasswords(body: {
  studentIds?: number[];
  classId?: number;
  status?: string;
}) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  let query = sb.from('siswa').update({
    password_hash: null,
    pending_password_hash: null,
    pending_password_requested_at: null,
    password_verified_at: null,
    updated_at: new Date().toISOString(),
  });

  if (Array.isArray(body.studentIds) && body.studentIds.length > 0) {
    query = query.in('id', body.studentIds.map(Number));
  } else {
    if (body.classId) {
      const cname = await resolveClassNameById(String(body.classId));
      if (cname) query = query.eq('kelas', cname);
    }
    if (body.status === 'active') query = query.eq('aktif', true);
    else if (body.status === 'inactive') query = query.eq('aktif', false);
    else query = query.gte('id', 0);
  }

  const { data, error } = await query.select('id');
  if (error) throw createHttpError(`Gagal mereset password siswa: ${error.message}`, 500);
  const resetCount = (data || []).length;
  return {
    resetCount,
    message: `${resetCount} password akun siswa berhasil direset ke default (NISN).`,
  };
}

async function handleAnalytics() {
  requireStaff();
  const today = getJakartaNow().date;
  const startDate = offsetDateStr(today, -6);
  const dates = enumerateDates(startDate, today);

  const [kelasList, allStudents, logsData] = await Promise.all([
    loadAllKelas(),
    loadStudentsLite(),
    loadAbsensiRange(startDate, today),
  ]);

  const trendMap = new Map(
    dates.map((d) => [d, { date: d, hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 }])
  );
  const studentClassMap = new Map<number, string>();
  const classCounts = new Map<
    string,
    { id: number; class_name: string; total_students: number; hadir_count: number; terlambat_count: number; izin_sakit_count: number; alpa_count: number }
  >();

  for (const k of kelasList) {
    classCounts.set(k.nama_kelas, {
      id: k.id,
      class_name: k.nama_kelas,
      total_students: 0,
      hadir_count: 0,
      terlambat_count: 0,
      izin_sakit_count: 0,
      alpa_count: 0,
    });
  }
  for (const s of allStudents) {
    if (!s.aktif) continue;
    const cname = s.kelas || 'Belum Ada Kelas';
    studentClassMap.set(s.id, cname);
    const bucket = classCounts.get(cname);
    if (bucket) bucket.total_students++;
  }

  for (const l of logsData) {
    const dayBucket = trendMap.get(l.tanggal);
    if (dayBucket) {
      if (l.status === 'hadir') dayBucket.hadir++;
      else if (l.status === 'terlambat') dayBucket.terlambat++;
      else if (l.status === 'izin') dayBucket.izin++;
      else if (l.status === 'sakit') dayBucket.sakit++;
      else if (l.status === 'alpa') dayBucket.alpa++;
    }
    const cname = studentClassMap.get(l.siswa_id);
    const clsBucket = cname ? classCounts.get(cname) : undefined;
    if (clsBucket) {
      if (l.status === 'hadir') clsBucket.hadir_count++;
      else if (l.status === 'terlambat') clsBucket.terlambat_count++;
      else if (l.status === 'izin' || l.status === 'sakit') clsBucket.izin_sakit_count++;
      else if (l.status === 'alpa') clsBucket.alpa_count++;
    }
  }

  return {
    dailyTrend: Array.from(trendMap.values()),
    classBreakdown: Array.from(classCounts.values()),
  };
}

// ============================================================================
// Settings & Holidays
// ============================================================================
async function handleGetSettings(): Promise<AppSettings> {
  requireStaff();
  const [s, holidays] = await Promise.all([loadSettingsRow(), loadHolidays()]);
  return {
    school_name: s.nama_sekolah,
    school_address: s.alamat_sekolah,
    created_by: s.created_by,
    check_in_limit: s.batas_jam_masuk,
    check_out_start: s.mulai_jam_pulang,
    school_days: parseSchoolDays(s.hari_sekolah),
    holidays,
    device_token: 'STATIC-SUPABASE-MODE',
    token_from_env: true,
    student_idle_timeout_minutes: s.student_idle_timeout_minutes,
    password_change_deadline_hours: s.password_change_deadline_hours,
  };
}

async function handleUpdateSettings(body: {
  school_name?: string;
  school_address?: string;
  created_by?: string;
  check_in_limit?: string;
  check_out_start?: string;
  school_days?: number[];
  student_idle_timeout_minutes?: number;
  password_change_deadline_hours?: number;
}): Promise<AppSettings> {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const current = await loadSettingsRow();
  const idleMinutes =
    body.student_idle_timeout_minutes !== undefined
      ? clampIdleTimeoutMinutes(body.student_idle_timeout_minutes, current.student_idle_timeout_minutes)
      : current.student_idle_timeout_minutes;
  const pwDeadlineHours =
    body.password_change_deadline_hours !== undefined
      ? clampPasswordDeadlineHours(
          body.password_change_deadline_hours,
          current.password_change_deadline_hours
        )
      : current.password_change_deadline_hours;

  saveLocalIdleTimeoutFallback(idleMinutes);
  saveLocalPasswordDeadlineFallback(pwDeadlineHours);

  const basePatch = {
    nama_sekolah: String(body.school_name || current.nama_sekolah).trim(),
    alamat_sekolah: String(body.school_address ?? current.alamat_sekolah).trim(),
    created_by: String(body.created_by ?? current.created_by).trim(),
    batas_jam_masuk: String(body.check_in_limit || current.batas_jam_masuk).trim(),
    mulai_jam_pulang: String(body.check_out_start || current.mulai_jam_pulang).trim(),
    hari_sekolah: JSON.stringify(
      Array.isArray(body.school_days) ? body.school_days : parseSchoolDays(current.hari_sekolah)
    ),
    updated_at: new Date().toISOString(),
  };

  const fullPatch = {
    ...basePatch,
    student_idle_timeout_minutes: idleMinutes,
    password_change_deadline_hours: pwDeadlineHours,
  };

  const primaryUpdate = await sb.from('pengaturan').update(fullPatch).eq('id', current.id);
  if (primaryUpdate.error) {
    const msg = String(primaryUpdate.error.message || '');
    const isMissingCol =
      primaryUpdate.error.code === '42703' ||
      primaryUpdate.error.code === 'PGRST204' ||
      msg.includes('student_idle_timeout_minutes') ||
      msg.includes('password_change_deadline_hours');
    if (isMissingCol) {
      const midUpdate = await sb
        .from('pengaturan')
        .update({ ...basePatch, student_idle_timeout_minutes: idleMinutes })
        .eq('id', current.id);
      if (midUpdate.error) {
        const fallbackUpdate = await sb.from('pengaturan').update(basePatch).eq('id', current.id);
        if (fallbackUpdate.error) {
          throw createHttpError(`Gagal menyimpan pengaturan: ${fallbackUpdate.error.message}`, 500);
        }
      }
    } else {
      throw createHttpError(`Gagal menyimpan pengaturan: ${primaryUpdate.error.message}`, 500);
    }
  }

  settingsCache = null;
  return handleGetSettings();
}

async function handleAddHoliday(body: { date?: string; name?: string; category?: HolidayItem['category'] }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const date = String(body.date || '').trim();
  const name = String(body.name || '').trim();
  if (!date || !name) throw createHttpError('Tanggal dan nama hari libur wajib diisi.', 400);

  const { data, error } = await sb
    .from('hari_libur')
    .insert({ tanggal: date, nama: name, kategori: body.category || 'dapodik' })
    .select(COLS.hariLibur)
    .single();

  if (error) {
    if (error.code === '23505') throw createHttpError('Tanggal hari libur tersebut sudah terdaftar.', 409);
    throw createHttpError(`Gagal menambah hari libur: ${error.message}`, 500);
  }
  holidaysCache = null;
  return {
    id: Number(data.id),
    date: String(data.tanggal),
    name: String(data.nama),
    category: data.kategori as HolidayItem['category'],
  };
}

async function handleDeleteHoliday(id: number) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const { error } = await sb.from('hari_libur').delete().eq('id', id);
  if (error) throw createHttpError(`Gagal menghapus hari libur: ${error.message}`, 500);
  holidaysCache = null;
  return { deleted: true, id };
}

// ============================================================================
// Student Portal Dashboard & Self Password Change Request
// ============================================================================
async function handleStudentDashboard(params: URLSearchParams): Promise<StudentDashboardResponse> {
  const session = requireStudentSession();
  const sb = requireSupabase();
  const period = (params.get('period') || 'daily') as StudentPeriodType;
  const { date: today, time: serverTime } = getJakartaNow();

  const startDate =
    period === 'daily'
      ? today
      : period === 'weekly'
        ? offsetDateStr(today, -6)
        : `${today.slice(0, 7)}-01`;
  const endDate = today;

  const [
    settings,
    holidays,
    stu,
    myLogsRes,
    activeAnnouncements,
    firstAttendanceDate,
  ] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    fetchSiswaAuthById(sb, session.id),
    sb
      .from('absensi')
      .select(COLS.absensi)
      .eq('siswa_id', session.id)
      .gte('tanggal', startDate)
      .lte('tanggal', endDate)
      .order('tanggal', { ascending: false })
      .limit(100),
    loadActiveAnnouncements(),
    loadFirstAttendanceDate(),
  ]);

  if (!stu) throw createHttpError('Data siswa tidak ditemukan.', 404);
  // Reconcile 24h auto-verifications & password deadline WITHOUT blocking inactive student dashboard access
  await reconcileStudentPendingAndExpiry(sb, stu, settings.password_change_deadline_hours);

  const rankingAvailability = evaluateRankingAvailability(firstAttendanceDate, today);

  // Performance optimization: skip school-wide attendance range & student directory queries before 1-week ranking unlocks
  const [allPeriodLogs, allStudents] = rankingAvailability.available
    ? await Promise.all([loadAbsensiRange(startDate, endDate), loadStudentsLite()])
    : [[], []];

  const schoolDays = parseSchoolDays(settings.hari_sekolah);
  const dates = enumerateDates(startDate, endDate);
  let effectiveDays = 0;
  let holidayDays = 0;
  const myLogByDate = new Map((myLogsRes.data || []).map((l) => [String(l.tanggal), l]));

  const timeline: StudentTimelineDay[] = dates.map((d) => {
    const ds = evaluateDayStatus(d, schoolDays, holidays);
    if (ds.isHoliday) holidayDays++;
    else effectiveDays++;
    const l = myLogByDate.get(d);
    return {
      date: d,
      isHoliday: ds.isHoliday,
      holidayReason: ds.reason,
      status: (l?.status as StudentTimelineDay['status']) ?? null,
      check_in_time: l?.jam_masuk ? String(l.jam_masuk).slice(0, 8) : null,
      check_out_time: l?.jam_pulang ? String(l.jam_pulang).slice(0, 8) : null,
    };
  });

  let hadir = 0;
  let terlambat = 0;
  let izin = 0;
  let sakit = 0;
  let alpa = 0;
  let myMinSum = 0;
  let myMinCount = 0;

  const logs: StudentLogItem[] = (myLogsRes.data || []).map((l) => {
    if (l.status === 'hadir') hadir++;
    else if (l.status === 'terlambat') terlambat++;
    else if (l.status === 'izin') izin++;
    else if (l.status === 'sakit') sakit++;
    else if (l.status === 'alpa') alpa++;
    const mins = parseTimeToMinutes(l.jam_masuk ? String(l.jam_masuk) : null);
    if (mins !== null) {
      myMinSum += mins;
      myMinCount++;
    }
    const lateMeta = computeLateMeta(String(l.status), l.jam_masuk ? String(l.jam_masuk) : null, settings.batas_jam_masuk);
    return {
      id: Number(l.id),
      date: String(l.tanggal),
      check_in_time: l.jam_masuk ? String(l.jam_masuk).slice(0, 8) : null,
      check_out_time: l.jam_pulang ? String(l.jam_pulang).slice(0, 8) : null,
      status: l.status as StudentLogItem['status'],
      notes: String(l.keterangan || ''),
      ...lateMeta,
    };
  });

  const totalMasuk = hadir + terlambat;
  const totalLogged = totalMasuk + izin + sakit + alpa;
  const belumAbsen = Math.max(0, effectiveDays - totalLogged);
  const percentage = effectiveDays > 0 ? Math.min(100, Math.round((totalMasuk / effectiveDays) * 100)) : 0;
  const myAvgMin = myMinCount > 0 ? Math.round(myMinSum / myMinCount) : null;
  const myAvgCheckIn =
    myAvgMin !== null
      ? `${String(Math.floor(myAvgMin / 60)).padStart(2, '0')}:${String(myAvgMin % 60).padStart(2, '0')}`
      : null;

  // Build compact leaderboard only when 1-week ranking window has unlocked
  let rankedCount = 0;
  let myRankNumber = 0;
  let myInTopTen = false;
  let myEntryAvgCheckIn = myAvgCheckIn;
  let myEntryHadir = hadir;
  let myEntryTerlambat = terlambat;
  let myEntryTotalMasuk = totalMasuk;
  let myEntryPercentage = percentage;
  let topTen: StudentLeaderboardItem[] = [];

  if (rankingAvailability.available) {
    const scoreMap = new Map<number, { hadir: number; terlambat: number; minSum: number; minCount: number }>();
    for (const r of allPeriodLogs) {
      const sid = r.siswa_id;
      const cur = scoreMap.get(sid) || { hadir: 0, terlambat: 0, minSum: 0, minCount: 0 };
      if (r.status === 'hadir') cur.hadir++;
      else if (r.status === 'terlambat') cur.terlambat++;
      const mins = parseTimeToMinutes(r.jam_masuk);
      if (mins !== null) {
        cur.minSum += mins;
        cur.minCount++;
      }
      scoreMap.set(sid, cur);
    }

    const ranked = allStudents
      .filter((s) => s.aktif)
      .map((s) => {
        const sid = s.id;
        const sc = scoreMap.get(sid) || { hadir: 0, terlambat: 0, minSum: 0, minCount: 0 };
        const tot = sc.hadir + sc.terlambat;
        const pct = effectiveDays > 0 ? Math.min(100, Math.round((tot / effectiveDays) * 100)) : 0;
        const avgMin = sc.minCount > 0 ? Math.round(sc.minSum / sc.minCount) : null;
        const avgCheckIn =
          avgMin !== null
            ? `${String(Math.floor(avgMin / 60)).padStart(2, '0')}:${String(avgMin % 60).padStart(2, '0')}`
            : null;
        return {
          id: sid,
          full_name: s.nama,
          class_name: s.kelas || 'Belum Ada Kelas',
          gender: s.jenis_kelamin,
          hadir: sc.hadir,
          terlambat: sc.terlambat,
          total_masuk: tot,
          effective_days: effectiveDays,
          percentage: pct,
          avgMin: avgMin ?? 9999,
          avg_check_in: avgCheckIn,
        };
      })
      .sort((a, b) => b.hadir - a.hadir || b.total_masuk - a.total_masuk || a.avgMin - b.avgMin);

    rankedCount = ranked.length;
    const myIndex = ranked.findIndex((r) => r.id === session.id);
    const myEntry = myIndex >= 0 ? ranked[myIndex] : null;
    myRankNumber = myIndex >= 0 ? myIndex + 1 : ranked.length;
    myInTopTen = myIndex >= 0 && myIndex < 10;
    if (myEntry) {
      myEntryAvgCheckIn = myEntry.avg_check_in;
      myEntryHadir = myEntry.hadir;
      myEntryTerlambat = myEntry.terlambat;
      myEntryTotalMasuk = myEntry.total_masuk;
      myEntryPercentage = myEntry.percentage;
    }
    topTen = ranked.slice(0, 10).map((r, i) => ({
      rank: i + 1,
      full_name: r.full_name,
      class_name: r.class_name,
      gender: r.gender,
      hadir: r.hadir,
      terlambat: r.terlambat,
      total_masuk: r.total_masuk,
      effective_days: r.effective_days,
      percentage: r.percentage,
      avg_check_in: r.avg_check_in,
      isCurrentStudent: r.id === session.id,
    }));
  }

  const hasCustomPw = Boolean(stu.password_hash);
  const pendingPw = Boolean(stu.pending_password_requested_at);
  const firstLoginIso = stu.first_login_at ? String(stu.first_login_at) : null;
  const deadlineHours = settings.password_change_deadline_hours;
  const totalDeadlineMs = deadlineHours > 0 ? deadlineHours * 60 * 60 * 1000 : 0;
  const isStudentActive = stu.aktif !== false;
  const deadlineIso =
    isStudentActive && !hasCustomPw && !pendingPw && firstLoginIso && totalDeadlineMs > 0
      ? new Date(Date.parse(firstLoginIso) + totalDeadlineMs).toISOString()
      : null;
  const reactivationReqAt = !isStudentActive && stu.reactivation_requested_at
    ? String(stu.reactivation_requested_at)
    : null;
  const deactivatedReasonRaw = !isStudentActive ? String(stu.alasan_nonaktif || '') : '';

  const periodLabels: Record<StudentPeriodType, string> = {
    daily: 'Hari Ini',
    weekly: '7 Hari Terakhir',
    monthly: 'Bulan Ini',
  };

  return {
    schoolName: settings.nama_sekolah,
    checkInLimit: settings.batas_jam_masuk,
    checkOutStart: settings.mulai_jam_pulang,
    studentIdleTimeoutMinutes: settings.student_idle_timeout_minutes,
    serverDate: today,
    serverTime,
    todayStatus: evaluateDayStatus(today, schoolDays, holidays),
    student: {
      id: session.id,
      nisn: String(stu.nisn),
      full_name: String(stu.nama),
      class_name: String(stu.kelas || 'Belum Ada Kelas'),
      gender: stu.jenis_kelamin === 'P' ? 'P' : 'L',
      rfid_uid: stu.rfid_uid ? String(stu.rfid_uid) : null,
      is_active: isStudentActive,
      deactivated_reason: deactivatedReasonRaw,
      deactivated_reason_label: !isStudentActive
        ? formatDeactivatedReasonLabel(deactivatedReasonRaw, deadlineHours)
        : '',
      reactivation_requested_at: reactivationReqAt,
      reactivation_note: !isStudentActive ? String(stu.reactivation_note || '') : '',
      reactivation_auto_verify_at: reactivationReqAt ? computeAutoVerifyIso(reactivationReqAt) : null,
      missed_card_count: Number(stu.kartu_ketinggalan_count || 0),
      pending_password_change: pendingPw,
      pending_password_requested_at: stu.pending_password_requested_at
        ? String(stu.pending_password_requested_at)
        : null,
      pending_password_auto_verify_at: pendingPw
        ? computeAutoVerifyIso(stu.pending_password_requested_at)
        : null,
      password_change_required: !hasCustomPw && !pendingPw,
      first_login_at: firstLoginIso,
      password_change_deadline_at: deadlineIso,
      password_change_total_ms: totalDeadlineMs,
      password_change_deadline_hours: deadlineHours,
    },
    period: {
      type: period,
      label: periodLabels[period],
      startDate,
      endDate,
      effectiveDays,
      holidayDays,
    },
    todayLog: logs.find((l) => l.date === today) ?? null,
    summary: {
      effective_days: effectiveDays,
      hadir,
      terlambat,
      izin,
      sakit,
      alpa,
      belum_absen: belumAbsen,
      total_masuk: totalMasuk,
      percentage,
    },
    timeline,
    logs,
    pagination: buildPaginationMeta(1, Math.max(1, logs.length), logs.length),
    ranking: {
      ...rankingAvailability,
      totalStudents: rankedCount,
      myRank: {
        rank: myRankNumber,
        inTopTen: myInTopTen,
        hadir: myEntryHadir,
        terlambat: myEntryTerlambat,
        total_masuk: myEntryTotalMasuk,
        effective_days: effectiveDays,
        percentage: myEntryPercentage,
        avg_check_in: myEntryAvgCheckIn,
      },
      topTen,
    },
    announcements: activeAnnouncements,
  };
}

async function handleStudentPasswordRequest(body: {
  currentPassword?: string;
  newPassword?: string;
  rfidUid?: string;
  confirmRfid?: boolean;
}) {
  const session = requireStudentSession();
  checkClientRateLimit('student-password', String(session.id), 6, 5 * 60_000);
  const sb = requireSupabase();
  const currentPassword = String(body.currentPassword || '');
  const newPassword = String(body.newPassword || '');

  if (!isStrongStudentPassword(newPassword)) {
    throw createHttpError(
      'Password baru wajib minimal 8 karakter, mengandung huruf besar, angka, dan simbol.',
      400
    );
  }

  const { data: rows, error: fetchErr } = await sb
    .from('siswa')
    .select('id, nisn, password_hash, pending_password_requested_at, rfid_uid')
    .eq('id', session.id)
    .limit(1);
  if (fetchErr) throw createHttpError(`Gagal memuat data siswa: ${fetchErr.message}`, 500);
  const stu = rows?.[0];
  if (!stu) throw createHttpError('Data siswa tidak ditemukan.', 404);

  const storedHash = stu.password_hash ? String(stu.password_hash) : '';
  const validCurrent = storedHash
    ? await verifyPasswordBrowser(currentPassword, storedHash)
    : currentPassword === String(stu.nisn || '');

  if (!validCurrent) {
    throw createHttpError('Password saat ini tidak cocok.', 400);
  }

  const isFirstTimeSetup = !storedHash && !stu.pending_password_requested_at;
  const existingRfid = stu.rfid_uid ? String(stu.rfid_uid).trim().toUpperCase() : '';
  let finalRfid: string | null = existingRfid || null;
  let rfidUpdated = false;

  if (isFirstTimeSetup) {
    const rawCandidate =
      typeof body.rfidUid === 'string' && body.rfidUid.trim().length > 0
        ? body.rfidUid
        : existingRfid;
    const normalizedRfid = rawCandidate.replace(/\s+/g, '').toUpperCase();

    if (!normalizedRfid) {
      throw createHttpError(
        'Nomor kartu RFID masih kosong. Masukkan nomor kartu RFID Anda terlebih dahulu.',
        400
      );
    }
    if (normalizedRfid.length < 4 || normalizedRfid.length > 64 || !/^[A-Z0-9_-]+$/.test(normalizedRfid)) {
      throw createHttpError(
        'Nomor kartu RFID minimal 4 karakter dan hanya boleh berisi huruf, angka, atau tanda hubung.',
        400
      );
    }
    if (existingRfid && body.confirmRfid === false) {
      throw createHttpError(
        'Harap centang konfirmasi kesesuaian nomor kartu RFID Anda terlebih dahulu.',
        400
      );
    }

    if (normalizedRfid !== existingRfid) {
      const { data: conflictRows, error: conflictErr } = await sb
        .from('siswa')
        .select('id')
        .eq('rfid_uid', normalizedRfid)
        .neq('id', session.id)
        .limit(1);

      if (conflictErr) {
        throw createHttpError(`Gagal memeriksa nomor kartu RFID: ${conflictErr.message}`, 500);
      }
      if (conflictRows && conflictRows.length > 0) {
        throw createHttpError(
          'Nomor kartu RFID tersebut sudah terdaftar pada siswa lain. Periksa kembali nomor kartu Anda atau hubungi admin/operator.',
          409
        );
      }
      rfidUpdated = true;
    }
    finalRfid = normalizedRfid;
  }

  const newHash = await hashPasswordBrowser(newPassword);
  const requestedAt = new Date().toISOString();
  const updatePayload: Record<string, unknown> = {
    pending_password_hash: newHash,
    pending_password_requested_at: requestedAt,
  };
  if (isFirstTimeSetup && finalRfid) {
    updatePayload.rfid_uid = finalRfid;
  }

  const { error } = await sb
    .from('siswa')
    .update(updatePayload)
    .eq('id', session.id);

  if (error) {
    if (error.code === '23505') {
      throw createHttpError(
        'Nomor kartu RFID tersebut sudah terdaftar pada siswa lain. Periksa kembali nomor kartu Anda.',
        409
      );
    }
    throw createHttpError(`Gagal mengajukan ganti password: ${error.message}`, 500);
  }

  if (isFirstTimeSetup && finalRfid) {
    if (currentSessionUser && currentSessionUser.id === session.id) {
      currentSessionUser = { ...currentSessionUser, rfid_uid: finalRfid };
    }
    invalidateStudentsCache();
  }

  const autoVerifyAt = computeAutoVerifyIso(requestedAt);
  return {
    pending: true,
    requestedAt,
    requested_at: requestedAt,
    autoVerifyAt,
    rfid_uid: finalRfid,
    rfid_updated: rfidUpdated,
    message: isFirstTimeSetup
      ? 'Nomor kartu RFID telah dikonfirmasi dan pengajuan password baru sedang menunggu verifikasi Admin (atau otomatis terverifikasi dalam 1x24 jam).'
      : 'Pengajuan perubahan password telah dikirim dan menunggu verifikasi Admin (atau otomatis terverifikasi dalam 1x24 jam).',
  };
}

async function handleStudentReactivationRequest(body: { note?: string }) {
  const session = requireStudentSession();
  checkClientRateLimit('student-reactivation', String(session.id), 6, 5 * 60_000);
  const sb = requireSupabase();
  const [stu, settings] = await Promise.all([
    fetchSiswaAuthById(sb, session.id),
    loadSettingsRow(),
  ]);
  if (!stu) throw createHttpError('Data siswa tidak ditemukan.', 404);
  await reconcileStudentPendingAndExpiry(sb, stu, settings.password_change_deadline_hours);

  if (stu.aktif !== false) {
    throw createHttpError('Akun Anda sudah berstatus Aktif.', 400);
  }
  if (stu.reactivation_requested_at) {
    throw createHttpError(
      'Pengajuan pengaktifan akun Anda sudah dikirim dan sedang menunggu verifikasi Admin (atau otomatis aktif dalam 1x24 jam).',
      409
    );
  }

  const cleanNote = String(body.note || '').trim().slice(0, 240);
  const requestedAt = new Date().toISOString();
  const autoVerifyAt = computeAutoVerifyIso(requestedAt);

  const res = await sb
    .from('siswa')
    .update({
      reactivation_requested_at: requestedAt,
      reactivation_note: cleanNote,
      updated_at: requestedAt,
    })
    .eq('id', session.id);

  if (res.error) {
    if (isMissingReactivationColError(res.error)) {
      saveLocalReactivationEntry(session.id, requestedAt, cleanNote);
    } else {
      throw createHttpError(`Gagal mengirim pengajuan pengaktifan akun: ${res.error.message}`, 500);
    }
  } else {
    saveLocalReactivationEntry(session.id, requestedAt, cleanNote);
  }

  invalidateStudentsCache();
  return {
    requested: true,
    reactivation_requested_at: requestedAt,
    reactivation_note: cleanNote,
    reactivation_auto_verify_at: autoVerifyAt,
    message:
      'Pengajuan pengaktifan akun berhasil dikirim. Menunggu verifikasi Admin atau akan otomatis aktif dalam 1x24 jam.',
  };
}

// ============================================================================
// Supabase Status, Schema & Reset Logs (Direct Static Mode)
// ============================================================================
async function handleSupabaseStatus() {
  requireStaff(['admin']);
  const cfg = getSupabasePublicConfig();
  const tables: Array<{
    name: string;
    label: string;
    description: string;
    exists: boolean;
    rowCount: number | null;
    missingColumns: string[];
    errorCode?: string;
  }> = [];

  const schemaUpdates: Array<{
    id: string;
    type: 'create_table' | 'add_column';
    table: string;
    column?: string;
    label: string;
    detail: string;
  }> = [];

  let reachable = false;
  if (supabase) {
    const sb = supabase;
    const results = await Promise.all(
      MANAGED_SUPABASE_TABLE_SPECS.map(async (spec) => {
        // Fast probe: 1 count query + 1 metadata select(allExpectedCols).limit(0) in parallel
        const allColsStr = spec.requiredColumns.map((c) => c.name).join(', ');
        const [countRes, colsRes] = await Promise.all([
          sb.from(spec.name).select('id', { count: 'exact', head: true }),
          sb.from(spec.name).select(allColsStr).limit(0),
        ]);

        if (!countRes.error) reachable = true;

        if (countRes.error) {
          return {
            name: spec.name,
            label: spec.label,
            description: spec.description,
            exists: false,
            rowCount: null,
            missingColumns: [],
            errorCode: countRes.error.code,
          };
        }

        let missingColumns: string[] = [];
        if (colsRes.error) {
          // Only probe individual columns if the combined metadata check failed
          const colChecks = await Promise.all(
            spec.requiredColumns.map(async (col) => {
              const { error: colErr } = await sb.from(spec.name).select(col.name).limit(0);
              return colErr ? col.name : null;
            })
          );
          missingColumns = colChecks.filter((c): c is string => Boolean(c));
        }

        return {
          name: spec.name,
          label: spec.label,
          description: spec.description,
          exists: true,
          rowCount: countRes.count ?? 0,
          missingColumns,
          errorCode: undefined,
        };
      })
    );
    tables.push(...results);

    for (const t of results) {
      if (!t.exists) {
        schemaUpdates.push({
          id: `table:${t.name}`,
          type: 'create_table',
          table: t.name,
          label: `Buat Tabel public.${t.name}`,
          detail: `Tabel ${t.label} belum tersedia di Supabase.`,
        });
      } else if (t.missingColumns.length > 0) {
        const spec = MANAGED_SUPABASE_TABLE_SPECS.find((s) => s.name === t.name);
        for (const colName of t.missingColumns) {
          const colSpec = spec?.requiredColumns.find((c) => c.name === colName);
          schemaUpdates.push({
            id: `col:${t.name}.${colName}`,
            type: 'add_column',
            table: t.name,
            column: colName,
            label: `Tambah kolom ${t.name}.${colName}`,
            detail: colSpec?.detail || `Kolom baru dari update aplikasi v${APP_VERSION}.`,
          });
        }
      }
    }
  }

  const countOf = (name: string) => tables.find((t) => t.name === name)?.rowCount ?? 0;
  const incrementalSql = buildIncrementalMigrationSql(
    tables
      .filter((t) => t.exists && t.missingColumns.length > 0)
      .map((t) => ({ table: t.name, missingColumns: t.missingColumns }))
  );

  return {
    config: cfg,
    reachable,
    allTablesReady:
      tables.length === MANAGED_SUPABASE_TABLE_SPECS.length &&
      tables.every((t) => t.exists && t.missingColumns.length === 0),
    tables,
    schemaUpdates,
    incrementalSql,
    appVersion: APP_VERSION,
    appReleaseDate: APP_RELEASE_DATE,
    appUpdates: APP_UPDATES,
    dataUpdates: tables.map((t) => ({
      table: t.name,
      label: t.label,
      localCount: t.rowCount ?? 0,
      supabaseCount: t.rowCount,
      pendingCount: 0,
      status: t.exists ? 'synced' : 'table_missing',
      sampleItems: [],
    })),
    totalPendingSchemaUpdates: schemaUpdates.length,
    totalPendingDataRows: 0,
    recentSyncLogs: [],
    localCounts: {
      users: countOf('users'),
      classes: countOf('kelas'),
      students: countOf('siswa'),
      announcements: countOf('pengumuman'),
      attendanceLast31Days: countOf('absensi'),
      attendanceAll: countOf('absensi'),
      tapEvents: recentTapFeed.length,
      holidays: countOf('hari_libur'),
      settings: countOf('pengaturan'),
    },
    localInitialUsers: [],
  };
}

// ============================================================================
// Full Data Backup Export & Safe Restore (Admin-Only, Never Exposes Passwords)
// ============================================================================
async function handleBackupExport() {
  requireStaff(['admin']);
  const sb = requireSupabase();

  const [settingsRow, kelasRes, siswaRes, absensiRes, holidaysRes, announcementsRes, usersRes] =
    await Promise.all([
      loadSettingsRow(true),
      sb.from('kelas').select(COLS.kelas).order('nama_kelas', { ascending: true }).limit(500),
      sb
        .from('siswa')
        .select(
          'id, nisn, username, nama, jenis_kelamin, kelas, rfid_uid, no_hp_ortu, aktif, kartu_ketinggalan_count, alasan_nonaktif'
        )
        .order('kelas', { ascending: true })
        .order('nama', { ascending: true })
        .limit(5000),
      sb
        .from('absensi')
        .select(COLS.absensi)
        .order('tanggal', { ascending: false })
        .order('id', { ascending: false })
        .limit(20000),
      sb.from('hari_libur').select(COLS.hariLibur).order('tanggal', { ascending: true }).limit(1000),
      sb.from('pengumuman').select(COLS.pengumuman).order('id', { ascending: false }).limit(500),
      sb.from('users').select(COLS.usersPublic).order('id', { ascending: true }).limit(500),
    ]);

  const siswaList = siswaRes.data || [];
  const nisnBySiswaId = new Map<number, string>(
    siswaList.map((s) => [Number(s.id), String(s.nisn)])
  );

  const absensiExport = (absensiRes.data || []).map((a) => ({
    siswa_nisn: nisnBySiswaId.get(Number(a.siswa_id)) || null,
    tanggal: String(a.tanggal),
    jam_masuk: a.jam_masuk ? String(a.jam_masuk) : null,
    jam_pulang: a.jam_pulang ? String(a.jam_pulang) : null,
    status: String(a.status),
    keterangan_kartu: String(a.keterangan_kartu || ''),
    keterangan: String(a.keterangan || ''),
  }));

  const payload = {
    app: 'SiAbsen RFID',
    format_version: 1,
    app_version: APP_VERSION,
    exported_at: new Date().toISOString(),
    school_name: settingsRow.nama_sekolah,
    counts: {
      classes: (kelasRes.data || []).length,
      students: siswaList.length,
      attendance: absensiExport.length,
      holidays: (holidaysRes.data || []).length,
      announcements: (announcementsRes.data || []).length,
      users: (usersRes.data || []).length,
    },
    data: {
      settings: {
        school_name: settingsRow.nama_sekolah,
        school_address: settingsRow.alamat_sekolah,
        created_by: settingsRow.created_by,
        check_in_limit: settingsRow.batas_jam_masuk,
        check_out_start: settingsRow.mulai_jam_pulang,
        school_days: parseSchoolDays(settingsRow.hari_sekolah),
        student_idle_timeout_minutes: settingsRow.student_idle_timeout_minutes,
        password_change_deadline_hours: settingsRow.password_change_deadline_hours,
      },
      classes: (kelasRes.data || []).map((k) => ({
        nama_kelas: String(k.nama_kelas),
        wali_kelas_email: k.wali_kelas_email ? String(k.wali_kelas_email) : null,
      })),
      students: siswaList.map((s) => ({
        nisn: String(s.nisn),
        username: s.username ? String(s.username) : String(s.nisn),
        nama: String(s.nama),
        jenis_kelamin: s.jenis_kelamin === 'P' ? 'P' : 'L',
        kelas: String(s.kelas || 'Belum Ada Kelas'),
        rfid_uid: s.rfid_uid ? String(s.rfid_uid) : null,
        no_hp_ortu: String(s.no_hp_ortu || ''),
        aktif: s.aktif !== false,
        kartu_ketinggalan_count: Number(s.kartu_ketinggalan_count || 0),
        alasan_nonaktif: String(s.alasan_nonaktif || ''),
      })),
      attendance: absensiExport,
      holidays: (holidaysRes.data || []).map((h) => ({
        tanggal: String(h.tanggal),
        nama: String(h.nama),
        kategori: String(h.kategori || 'dapodik'),
      })),
      announcements: (announcementsRes.data || []).map((p) => ({
        judul: String(p.judul),
        isi: String(p.isi),
        kategori: String(p.kategori || 'umum'),
        aktif: p.aktif !== false,
        dibuat_oleh: String(p.dibuat_oleh || 'Administrator'),
      })),
      // Public metadata only (never exports password hashes)
      users_reference: (usersRes.data || []).map((u) => ({
        name: String(u.name),
        email: String(u.email),
        role: String(u.role),
        phone: String(u.phone || ''),
      })),
    },
  };

  return payload;
}

async function handleBackupRestore(body: Record<string, unknown>) {
  requireStaff(['admin']);
  const sb = requireSupabase();

  const rawData = body?.data;
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    throw createHttpError('Format file backup tidak valid. Pastikan file berasal dari fitur Backup SiAbsen.', 400);
  }
  const dataObj = rawData as Record<string, unknown>;
  const warnings: string[] = [];
  const restored = {
    settings: 0,
    classes: 0,
    students: 0,
    attendance: 0,
    holidays: 0,
    announcements: 0,
  };

  // 1. Restore Settings
  if (dataObj.settings && typeof dataObj.settings === 'object' && !Array.isArray(dataObj.settings)) {
    const s = dataObj.settings as Record<string, unknown>;
    try {
      await handleUpdateSettings({
        school_name: typeof s.school_name === 'string' ? s.school_name : undefined,
        school_address: typeof s.school_address === 'string' ? s.school_address : undefined,
        created_by: typeof s.created_by === 'string' ? s.created_by : undefined,
        check_in_limit: typeof s.check_in_limit === 'string' ? s.check_in_limit : undefined,
        check_out_start: typeof s.check_out_start === 'string' ? s.check_out_start : undefined,
        school_days: Array.isArray(s.school_days)
          ? s.school_days.filter((d): d is number => typeof d === 'number' && d >= 0 && d <= 6)
          : undefined,
        student_idle_timeout_minutes:
          typeof s.student_idle_timeout_minutes === 'number'
            ? s.student_idle_timeout_minutes
            : undefined,
        password_change_deadline_hours:
          typeof s.password_change_deadline_hours === 'number'
            ? s.password_change_deadline_hours
            : undefined,
      });
      restored.settings = 1;
    } catch (err) {
      warnings.push(`Pengaturan sebagian dilewati: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`);
    }
  }

  // 2. Restore Classes (upsert by nama_kelas)
  if (Array.isArray(dataObj.classes) && dataObj.classes.length > 0) {
    const classRows = dataObj.classes
      .slice(0, 500)
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      .map((c) => ({
        nama_kelas: String(c.nama_kelas || '').trim().slice(0, 80),
        wali_kelas_email: c.wali_kelas_email ? String(c.wali_kelas_email).trim().slice(0, 120) : null,
      }))
      .filter((c) => c.nama_kelas.length > 0);

    if (classRows.length > 0) {
      const { error } = await sb.from('kelas').upsert(classRows, { onConflict: 'nama_kelas' });
      if (error) warnings.push(`Kelas: ${error.message}`);
      else restored.classes = classRows.length;
    }
  }

  // 3. Restore Holidays (upsert by tanggal)
  if (Array.isArray(dataObj.holidays) && dataObj.holidays.length > 0) {
    const holidayRows = dataObj.holidays
      .slice(0, 1000)
      .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
      .map((h) => ({
        tanggal: String(h.tanggal || '').trim(),
        nama: String(h.nama || '').trim().slice(0, 150),
        kategori: ['nasional', 'sekolah', 'dapodik'].includes(String(h.kategori))
          ? String(h.kategori)
          : 'dapodik',
      }))
      .filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h.tanggal) && h.nama.length > 0);

    if (holidayRows.length > 0) {
      const { error } = await sb.from('hari_libur').upsert(holidayRows, { onConflict: 'tanggal' });
      if (error) warnings.push(`Hari libur: ${error.message}`);
      else restored.holidays = holidayRows.length;
    }
  }

  // 4. Restore Students (upsert by nisn — NEVER touches password_hash / pending_password_hash!)
  if (Array.isArray(dataObj.students) && dataObj.students.length > 0) {
    const studentRows = dataObj.students
      .slice(0, 5000)
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s) => {
        const nisn = String(s.nisn || '').trim().slice(0, 40);
        const rfidRaw = s.rfid_uid ? String(s.rfid_uid).trim().toUpperCase().slice(0, 64) : null;
        return {
          nisn,
          username: String(s.username || nisn).trim().slice(0, 60),
          nama: String(s.nama || '').trim().slice(0, 150),
          jenis_kelamin: s.jenis_kelamin === 'P' ? 'P' : 'L',
          kelas: String(s.kelas || 'Belum Ada Kelas').trim().slice(0, 80),
          rfid_uid: rfidRaw || null,
          no_hp_ortu: String(s.no_hp_ortu || '').trim().slice(0, 30),
          aktif: s.aktif !== false,
          kartu_ketinggalan_count: Math.max(0, Number(s.kartu_ketinggalan_count) || 0),
          alasan_nonaktif: String(s.alasan_nonaktif || '').trim().slice(0, 200),
          updated_at: new Date().toISOString(),
        };
      })
      .filter((s) => s.nisn.length > 0 && s.nama.length > 0);

    const CHUNK = 200;
    for (let i = 0; i < studentRows.length; i += CHUNK) {
      const slice = studentRows.slice(i, i + CHUNK);
      const { error } = await sb.from('siswa').upsert(slice, { onConflict: 'nisn' });
      if (error) {
        warnings.push(`Siswa batch ${Math.floor(i / CHUNK) + 1}: ${error.message}`);
      } else {
        restored.students += slice.length;
      }
    }
  }

  // 5. Restore Attendance (mapped safely via siswa_nisn -> live siswa.id)
  if (Array.isArray(dataObj.attendance) && dataObj.attendance.length > 0) {
    const { data: liveStudents } = await sb.from('siswa').select('id, nisn').limit(5000);
    const idByNisn = new Map<string, number>(
      (liveStudents || []).map((s) => [String(s.nisn), Number(s.id)])
    );
    const validStatuses = new Set(['hadir', 'terlambat', 'izin', 'sakit', 'alpa']);
    const attRows = dataObj.attendance
      .slice(0, 20000)
      .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
      .map((a) => {
        const sid = a.siswa_nisn ? idByNisn.get(String(a.siswa_nisn).trim()) : undefined;
        const tanggal = String(a.tanggal || '').trim();
        const status = String(a.status || 'hadir').trim();
        if (!sid || !/^\d{4}-\d{2}-\d{2}$/.test(tanggal) || !validStatuses.has(status)) return null;
        return {
          siswa_id: sid,
          tanggal,
          jam_masuk: a.jam_masuk ? String(a.jam_masuk).slice(0, 8) : null,
          jam_pulang: a.jam_pulang ? String(a.jam_pulang).slice(0, 8) : null,
          status,
          keterangan_kartu: String(a.keterangan_kartu || '').slice(0, 60),
          keterangan: String(a.keterangan || '').slice(0, 300),
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    const CHUNK = 300;
    for (let i = 0; i < attRows.length; i += CHUNK) {
      const slice = attRows.slice(i, i + CHUNK);
      const { error } = await sb
        .from('absensi')
        .upsert(slice, { onConflict: 'siswa_id,tanggal' });
      if (error) {
        warnings.push(`Absensi batch ${Math.floor(i / CHUNK) + 1}: ${error.message}`);
      } else {
        restored.attendance += slice.length;
      }
    }
  }

  // 6. Restore Announcements (insert non-duplicates by judul + isi)
  if (Array.isArray(dataObj.announcements) && dataObj.announcements.length > 0) {
    const { data: existingAnn } = await sb.from('pengumuman').select('judul, isi').limit(500);
    const existingKeys = new Set(
      (existingAnn || []).map((p) => `${String(p.judul).trim().toLowerCase()}||${String(p.isi).trim().toLowerCase()}`)
    );
    const validCats = new Set(['umum', 'penting', 'akademik', 'kegiatan']);
    const newAnnRows = dataObj.announcements
      .slice(0, 300)
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .map((p) => ({
        judul: String(p.judul || '').trim().slice(0, 200),
        isi: String(p.isi || '').trim().slice(0, 1500),
        kategori: validCats.has(String(p.kategori)) ? String(p.kategori) : 'umum',
        aktif: p.aktif !== false,
        dibuat_oleh: String(p.dibuat_oleh || 'Administrator').trim().slice(0, 100),
      }))
      .filter((p) => {
        if (!p.judul || !p.isi) return false;
        const k = `${p.judul.toLowerCase()}||${p.isi.toLowerCase()}`;
        if (existingKeys.has(k)) return false;
        existingKeys.add(k);
        return true;
      });

    if (newAnnRows.length > 0) {
      const { error } = await sb.from('pengumuman').insert(newAnnRows);
      if (error) warnings.push(`Pengumuman: ${error.message}`);
      else restored.announcements = newAnnRows.length;
    }
  }

  invalidateReferenceCaches();
  invalidateStudentsCache();
  invalidateAttendanceCaches();

  return {
    ok: true,
    message:
      warnings.length > 0
        ? 'Pemulihan backup selesai dengan beberapa catatan peringatan.'
        : 'Pemulihan data backup berhasil dijalankan tanpa menghapus password kustom siswa.',
    restored,
    warnings,
  };
}

async function handleResetSupabaseLogs(body: { scope?: 'all' | 'today'; resetAttendanceLogs?: boolean; resetTapEvents?: boolean }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const scope = body.scope === 'today' ? 'today' : 'all';
  const today = getJakartaNow().date;
  let deletedAbsensi = 0;

  if (body.resetAttendanceLogs !== false) {
    const query =
      scope === 'today'
        ? sb.from('absensi').delete().eq('tanggal', today).select('id')
        : sb.from('absensi').delete().gte('id', 0).select('id');
    const { data, error } = await query;
    if (error) throw createHttpError(`Gagal menghapus log absensi di Supabase: ${error.message}`, 500);
    deletedAbsensi = (data || []).length;
    invalidateAttendanceCaches();
  }

  let clearedTaps = 0;
  if (body.resetTapEvents !== false) {
    clearedTaps = recentTapFeed.length;
    recentTapFeed.length = 0;
  }

  const status = await handleSupabaseStatus();
  return {
    ok: true,
    message:
      scope === 'today'
        ? `Riwayat absensi hari ini (${deletedAbsensi} baris) berhasil dibersihkan.`
        : `Seluruh riwayat absensi (${deletedAbsensi} baris) berhasil direset.`,
    scope,
    deleted: {
      localAttendanceLogs: deletedAbsensi,
      supabaseAbsensi: deletedAbsensi,
      localTapEvents: clearedTaps,
      syncActivityLogs: 0,
    },
    warnings: [],
    status,
  };
}

// ============================================================================
// CSV Export Generators (100% Client-Side for Static Hostinger Deployment)
// ============================================================================
function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  // Neutralize spreadsheet formula injection while keeping standalone '-' placeholders intact
  const needsFormulaGuard = s.length > 1 && /^[=+\-@\t\r]/.test(s);
  const safe = needsFormulaGuard || /^[=+\t\r@]/.test(s) ? `'${s}` : s;
  if (needsFormulaGuard || /[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export async function buildAttendanceCsvDirect(params: URLSearchParams): Promise<string> {
  const mode = params.get('mode') === 'summary' ? 'summary' : 'logs';
  const p = new URLSearchParams(params);
  p.set('printAll', '1');

  if (mode === 'summary') {
    const res = await handleAttendanceSummary(p);
    const header = ['No', 'NISN', 'Nama Siswa', 'Kelas', 'Hari Efektif', 'Hadir', 'Terlambat', 'Izin', 'Sakit', 'Alpa', 'Belum Absen', 'Persentase (%)'];
    const lines = [header.join(',')];
    res.summary.forEach((r, idx) => {
      lines.push(
        [idx + 1, r.nisn, r.full_name, r.class_name, r.effective_days, r.hadir, r.terlambat, r.izin, r.sakit, r.alpa, r.belum_absen, r.percentage]
          .map(escapeCsvCell)
          .join(',')
      );
    });
    return '\uFEFF' + lines.join('\r\n');
  }

  const res = await handleAttendanceReports(p);
  const header = ['No', 'Tanggal', 'NISN', 'Nama Siswa', 'Kelas', 'Jam Masuk', 'Jam Pulang', 'Status', 'Keterangan'];
  const lines = [header.join(',')];
  res.records.forEach((r, idx) => {
    lines.push(
      [idx + 1, r.date, r.nisn, r.full_name, r.class_name, r.check_in_time || '-', r.check_out_time || '-', r.status, r.notes]
        .map(escapeCsvCell)
        .join(',')
    );
  });
  return '\uFEFF' + lines.join('\r\n');
}

export function buildStudentsTemplateCsvDirect(): string {
  const lines = [
    'NISN,Nama Lengkap,Jenis Kelamin (L/P),Kelas,Username,Password (Opsional),UID RFID (Opsional)',
    '0081234501,Ahmad Fauzan,L,X IPA 1,0081234501,,A1B2C3D4',
    '0081234502,Siti Rahmawati,P,X IPA 1,0081234502,,',
  ];
  return '\uFEFF' + lines.join('\r\n');
}

export async function buildStudentReportCsvDirect(params: URLSearchParams): Promise<string> {
  const includeCredentials = params.get('includeCredentials') !== '0';
  const p = new URLSearchParams(params);
  p.set('printAll', '1');
  const res = await handleStudentReports(p);

  const header = includeCredentials
    ? ['No', 'NISN', 'Nama Siswa', 'L/P', 'Kelas', 'UID RFID', 'No HP Ortu', 'Status', 'Username', 'Password Akun']
    : ['No', 'NISN', 'Nama Siswa', 'L/P', 'Kelas', 'UID RFID', 'No HP Ortu', 'Status'];
  const lines = [header.join(',')];

  res.students.forEach((s, idx) => {
    const base = [
      idx + 1,
      s.nisn,
      s.full_name,
      s.gender,
      s.class_name,
      s.rfid_uid || '-',
      s.parent_phone || '-',
      s.is_active ? 'Aktif' : 'Nonaktif',
    ];
    if (includeCredentials) {
      base.push(s.username, s.account_password || '(Password Kustom Terenkripsi)');
    }
    lines.push(base.map(escapeCsvCell).join(','));
  });
  return '\uFEFF' + lines.join('\r\n');
}

// ============================================================================
// Unified Router Dispatch (Replaces /api/* backend calls on Static Hostinger)
// ============================================================================
export async function dispatchSupabaseApi<T>(url: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const parsedUrl = new URL(url, 'http://localhost');
  const pathname = parsedUrl.pathname;
  const params = parsedUrl.searchParams;

  let body: Record<string, unknown> = {};
  if (typeof options.body === 'string' && options.body.trim()) {
    try {
      body = JSON.parse(options.body) as Record<string, unknown>;
    } catch {
      throw createHttpError('Format data JSON tidak valid.', 400);
    }
  }

  // Auth routes
  if (pathname === '/api/auth/status' && method === 'GET') {
    return (await handleAuthStatus()) as T;
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    return (await handleStaffLogin(body as { username?: string; email?: string; password?: string })) as T;
  }
  if (pathname === '/api/auth/student-login' && method === 'POST') {
    return (await handleStudentLogin(body as { username?: string; nisn?: string; password?: string })) as T;
  }
  if (pathname === '/api/auth/me' && method === 'GET') {
    return (await handleAuthMe()) as T;
  }
  if (pathname === '/api/auth/refresh' && method === 'POST') {
    if (!currentSessionUser) throw createHttpError('Sesi berakhir.', 401);
    return {
      token: `sb-session-${currentSessionUser.role}-${currentSessionUser.id}`,
      user: currentSessionUser,
    } as T;
  }

  // Menu routes
  if (pathname === '/api/menu' && method === 'GET') {
    requireStaff();
    return { items: inMemoryMenuConfig } as T;
  }
  if (pathname === '/api/menu' && method === 'PUT') {
    requireStaff(['admin']);
    if (Array.isArray(body.items)) {
      inMemoryMenuConfig = (body.items as MenuItemConfig[]).map((item, idx) => ({
        ...item,
        order: idx + 1,
      }));
    }
    return { items: inMemoryMenuConfig } as T;
  }

  // Dashboard & Kiosk & RFID
  if (pathname === '/api/dashboard' && method === 'GET') {
    return (await handleDashboard(params)) as T;
  }
  if (pathname === '/api/kiosk/status' && method === 'GET') {
    return (await handleKioskStatus()) as T;
  }
  if (pathname === '/api/kiosk/absent' && method === 'GET') {
    return (await handleKioskAbsent(params)) as T;
  }
  if (pathname === '/api/rfid/kiosk-tap' && method === 'POST') {
    return (await processRfidTapDirect(String(body.rfid_uid || ''), { simulated: false })) as T;
  }
  if (pathname === '/api/rfid/simulate-tap' && method === 'POST') {
    return (await processRfidTapDirect(String(body.rfid_uid || ''), { simulated: true })) as T;
  }

  // Classes
  if (pathname === '/api/classes/options' && method === 'GET') {
    return (await handleClassesOptions()) as T;
  }
  if (pathname === '/api/classes' && method === 'GET') {
    return (await handleClassesList(params)) as T;
  }
  if (pathname === '/api/classes' && method === 'POST') {
    return (await handleCreateClass(body as { class_name?: string; homeroom_teacher_id?: number | null })) as T;
  }
  const classIdMatch = pathname.match(/^\/api\/classes\/(\d+)$/);
  if (classIdMatch) {
    const id = Number(classIdMatch[1]);
    if (method === 'PUT') {
      return (await handleUpdateClass(id, body as { class_name?: string; homeroom_teacher_id?: number | null })) as T;
    }
    if (method === 'DELETE') {
      return (await handleDeleteClass(id)) as T;
    }
  }

  // Students
  if (pathname === '/api/students' && method === 'GET') {
    return (await handleStudentsList(params)) as T;
  }
  if (pathname === '/api/students' && method === 'POST') {
    return (await handleCreateStudent(body)) as T;
  }
  if (pathname === '/api/students/bulk/validate' && method === 'POST') {
    return (await handleBulkValidateStudents(body as BulkStudentRequestBody)) as T;
  }
  if (pathname === '/api/students/bulk' && method === 'POST') {
    return (await handleBulkImportStudents(body as BulkStudentRequestBody)) as T;
  }
  if (pathname === '/api/students/bulk-delete' && method === 'POST') {
    return (await handleBulkDeleteStudents(body as { ids?: number[] })) as T;
  }
  if (pathname === '/api/students/bulk-status-targets' && method === 'GET') {
    return (await handleBulkStudentStatusTargets(params)) as T;
  }
  if (pathname === '/api/students/bulk-status' && method === 'POST') {
    return (await handleBulkUpdateStudentStatus(
      body as { ids?: number[]; is_active?: boolean; reason?: string }
    )) as T;
  }
  if (pathname === '/api/students/password-requests' && method === 'GET') {
    return (await handleStudentPasswordRequests(params)) as T;
  }
  if (pathname === '/api/students/password-verify-bulk' && method === 'POST') {
    return (await handleVerifyStudentPasswordBulk(
      body as { action?: 'approve' | 'reject'; studentIds?: number[]; allPending?: boolean }
    )) as T;
  }
  if (pathname === '/api/students/reactivation-requests' && method === 'GET') {
    return (await handleStudentReactivationRequests(params)) as T;
  }
  if (pathname === '/api/students/reactivation-verify-bulk' && method === 'POST') {
    return (await handleVerifyStudentReactivationBulk(
      body as { action?: 'approve' | 'reject'; studentIds?: number[]; allPending?: boolean }
    )) as T;
  }
  const stuStatusMatch = pathname.match(/^\/api\/students\/(\d+)\/status$/);
  if (stuStatusMatch && (method === 'PATCH' || method === 'PUT')) {
    return (await handleToggleStudentStatus(Number(stuStatusMatch[1]), body as { is_active?: boolean })) as T;
  }
  const stuPwVerifyMatch = pathname.match(/^\/api\/students\/(\d+)\/password-verify$/);
  if (stuPwVerifyMatch && method === 'POST') {
    const act = body.action === 'reject' ? 'reject' : 'approve';
    return (await handleVerifyStudentPassword(Number(stuPwVerifyMatch[1]), act)) as T;
  }
  const stuReactVerifyMatch = pathname.match(/^\/api\/students\/(\d+)\/reactivation-verify$/);
  if (stuReactVerifyMatch && method === 'POST') {
    const act = body.action === 'reject' ? 'reject' : 'approve';
    return (await handleVerifyStudentReactivation(Number(stuReactVerifyMatch[1]), act)) as T;
  }
  const stuIdMatch = pathname.match(/^\/api\/students\/(\d+)$/);
  if (stuIdMatch) {
    const id = Number(stuIdMatch[1]);
    if (method === 'PUT') return (await handleUpdateStudent(id, body)) as T;
    if (method === 'DELETE') return (await handleDeleteStudent(id)) as T;
  }

  // Users
  if (pathname === '/api/users' && method === 'GET') {
    return (await handleUsersList(params)) as T;
  }
  if (pathname === '/api/users' && method === 'POST') {
    return (await handleCreateUser(body as { name?: string; email?: string; phone?: string; role?: UserRole; password?: string })) as T;
  }
  const userIdMatch = pathname.match(/^\/api\/users\/(\d+)$/);
  if (userIdMatch) {
    const id = Number(userIdMatch[1]);
    if (method === 'PUT') {
      return (await handleUpdateUser(id, body as { name?: string; email?: string; phone?: string; role?: UserRole; password?: string })) as T;
    }
    if (method === 'DELETE') return (await handleDeleteUser(id)) as T;
  }

  // Announcements
  if (pathname === '/api/announcements' && method === 'GET') {
    return (await handleAnnouncementsList(params)) as T;
  }
  if (pathname === '/api/announcements' && method === 'POST') {
    return (await handleCreateAnnouncement(
      body as { title?: string; content?: string; category?: AnnouncementCategory; is_active?: boolean }
    )) as T;
  }
  const annIdMatch = pathname.match(/^\/api\/announcements\/(\d+)$/);
  if (annIdMatch) {
    const id = Number(annIdMatch[1]);
    if (method === 'PUT') {
      return (await handleUpdateAnnouncement(
        id,
        body as { title?: string; content?: string; category?: AnnouncementCategory; is_active?: boolean }
      )) as T;
    }
    if (method === 'DELETE') return (await handleDeleteAnnouncement(id)) as T;
  }

  // Attendance manual & reports
  if (pathname === '/api/attendance/roster' && method === 'GET') {
    return (await handleAttendanceRoster(params)) as T;
  }
  if (pathname === '/api/attendance/manual' && method === 'POST') {
    return (await handleSaveManualAttendance(body as unknown as Parameters<typeof handleSaveManualAttendance>[0])) as T;
  }
  if (pathname === '/api/attendance/manual/checkin-bulk-targets' && method === 'GET') {
    return (await handleBulkManualCheckInTargets(params)) as T;
  }
  if (pathname === '/api/attendance/manual/checkin-bulk' && method === 'POST') {
    return (await handleBulkManualCheckIn(body as unknown as Parameters<typeof handleBulkManualCheckIn>[0])) as T;
  }
  if (pathname === '/api/attendance/manual/checkout' && method === 'POST') {
    return (await handleManualCheckOut(body as { student_id: number; date?: string; check_out_time?: string })) as T;
  }
  if (pathname === '/api/attendance/manual/checkout-bulk' && method === 'POST') {
    return (await handleBulkManualCheckOut(body as { date?: string; classId?: string | number })) as T;
  }
  if (pathname === '/api/attendance/manual/unlock' && method === 'POST') {
    requireStaff(['admin']);
    manualUnlockedKeys.add(`${Number(body.student_id)}:${String(body.date || getJakartaNow().date)}`);
    return { unlocked: true } as T;
  }
  if (pathname === '/api/attendance/manual/lock' && method === 'POST') {
    requireStaff(['admin']);
    manualUnlockedKeys.delete(`${Number(body.student_id)}:${String(body.date || getJakartaNow().date)}`);
    return { locked: true } as T;
  }
  if (pathname === '/api/attendance/summary' && method === 'GET') {
    return (await handleAttendanceSummary(params)) as T;
  }
  if (pathname === '/api/attendance/reports' && method === 'GET') {
    return (await handleAttendanceReports(params)) as T;
  }

  // Student Reports & Analytics
  if (pathname === '/api/reports/students' && method === 'GET') {
    return (await handleStudentReports(params)) as T;
  }
  if (pathname === '/api/reports/students/reset-passwords' && method === 'POST') {
    return (await handleResetStudentPasswords(body as { studentIds?: number[]; classId?: number; status?: string })) as T;
  }
  if (pathname === '/api/analytics' && method === 'GET') {
    return (await handleAnalytics()) as T;
  }

  // Settings & Holidays
  if (pathname === '/api/settings' && method === 'GET') {
    return (await handleGetSettings()) as T;
  }
  if (pathname === '/api/settings' && method === 'PUT') {
    return (await handleUpdateSettings(body)) as T;
  }
  if (pathname === '/api/settings/rotate-token' && method === 'POST') {
    requireStaff(['admin']);
    return { device_token: 'STATIC-SUPABASE-MODE', token_from_env: true } as T;
  }
  if (pathname === '/api/holidays' && method === 'POST') {
    return (await handleAddHoliday(body as { date?: string; name?: string; category?: HolidayItem['category'] })) as T;
  }
  const holIdMatch = pathname.match(/^\/api\/holidays\/(\d+)$/);
  if (holIdMatch && method === 'DELETE') {
    return (await handleDeleteHoliday(Number(holIdMatch[1]))) as T;
  }

  // Student Portal
  if (pathname === '/api/student/dashboard' && method === 'GET') {
    return (await handleStudentDashboard(params)) as T;
  }
  if (pathname === '/api/student/password' && (method === 'PUT' || method === 'POST')) {
    return (await handleStudentPasswordRequest(
      body as {
        currentPassword?: string;
        newPassword?: string;
        rfidUid?: string;
        confirmRfid?: boolean;
      }
    )) as T;
  }
  if (pathname === '/api/student/reactivation-request' && method === 'POST') {
    return (await handleStudentReactivationRequest(body as { note?: string })) as T;
  }

  // Backup & Restore (Admin-Only)
  if (pathname === '/api/backup/export' && method === 'GET') {
    return (await handleBackupExport()) as T;
  }
  if (pathname === '/api/backup/restore' && method === 'POST') {
    return (await handleBackupRestore(body as Record<string, unknown>)) as T;
  }

  // Supabase Settings View
  if (pathname === '/api/supabase/status' && method === 'GET') {
    return (await handleSupabaseStatus()) as T;
  }
  if (pathname === '/api/supabase/schema' && method === 'GET') {
    requireStaff(['admin']);
    return {
      filename: 'schema.sql',
      sql: SUPABASE_FULL_SCHEMA_SQL,
      tables: MANAGED_SUPABASE_TABLE_SPECS.map((t) => t.name),
    } as T;
  }
  if (pathname === '/api/supabase/sync-updates' && method === 'POST') {
    requireStaff(['admin']);
    const status = await handleSupabaseStatus();
    return {
      ok: true,
      message: 'Aplikasi berjalan langsung menggunakan database Supabase real-time (tidak ada antrean lokal tertunda).',
      migrated: { users: 0, kelas: 0, siswa: 0, pengumuman: 0, absensi: 0, hari_libur: 0, pengaturan: 0 },
      usersList: [],
      warnings: [],
      status,
    } as T;
  }
  if (pathname === '/api/supabase/reset-logs' && method === 'POST') {
    return (await handleResetSupabaseLogs(
      body as { scope?: 'all' | 'today'; resetAttendanceLogs?: boolean; resetTapEvents?: boolean }
    )) as T;
  }
  if (pathname === '/api/supabase/create-tables' || pathname === '/api/supabase/migrate-initial-data') {
    requireStaff(['admin']);
    throw createHttpError(
      'Pada mode hosting statis (public_html), jalankan skrip SQL schema.sql langsung melalui menu SQL Editor di dashboard Supabase.',
      400
    );
  }

  throw createHttpError(`Endpoint tidak dikenali: ${pathname}`, 404);
}
