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
  StudentReportRow,
  StudentReportStats,
  StudentTimelineDay,
  TapEvent,
  UserItem,
  UserRole,
} from '../types';
import { hashPasswordBrowser, verifyPasswordBrowser } from './cryptoBrowser';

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
    'id, nisn, username, nama, jenis_kelamin, kelas, rfid_uid, aktif, password_hash, pending_password_requested_at, password_verified_at, first_login_at, alasan_nonaktif, kartu_ketinggalan_count',
  siswaLite: 'id, nisn, nama, kelas, rfid_uid, aktif, kartu_ketinggalan_count, alasan_nonaktif',
  siswaRfid: 'id, nisn, nama, kelas, rfid_uid, aktif, alasan_nonaktif',
  siswaRanking: 'id, nama, kelas, jenis_kelamin',
  absensi: 'id, siswa_id, tanggal, jam_masuk, jam_pulang, status, keterangan_kartu, keterangan',
  absensiLite: 'id, siswa_id, tanggal, jam_masuk, jam_pulang, status',
  pengumuman: 'id, judul, isi, kategori, aktif, dibuat_oleh, created_at, updated_at',
  hariLibur: 'id, tanggal, nama, kategori',
  pengaturan:
    'id, nama_sekolah, alamat_sekolah, created_by, batas_jam_masuk, mulai_jam_pulang, hari_sekolah',
} as const;

export const DEFAULT_MENU_ITEMS: MenuItemConfig[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'LayoutGrid', visible: true, order: 1, roles: ['admin', 'piket', 'teacher'] },
  { id: 'classes', label: 'Data Kelas', icon: 'School', visible: true, order: 2, roles: ['admin', 'piket', 'teacher'] },
  { id: 'students', label: 'Data Siswa', icon: 'Users', visible: true, order: 3, roles: ['admin', 'piket', 'teacher'] },
  { id: 'manual', label: 'Absensi Manual', icon: 'CalendarCheck', visible: true, order: 4, roles: ['admin', 'piket'] },
  { id: 'users', label: 'Data User', icon: 'UserCog', visible: true, order: 5, roles: ['admin'] },
  { id: 'announcements', label: 'Pengumuman', icon: 'Megaphone', visible: true, order: 6, roles: ['admin'] },
  { id: 'reports', label: 'Rekap Absensi', icon: 'ClipboardList', visible: true, order: 7, roles: ['admin', 'piket', 'teacher'] },
  { id: 'student-reports', label: 'Laporan Data Siswa', icon: 'FileText', visible: true, order: 8, roles: ['admin'] },
  { id: 'analytics', label: 'Analitik & Grafik', icon: 'BarChart3', visible: true, order: 9, roles: ['admin', 'piket', 'teacher'] },
  { id: 'settings', label: 'Pengaturan Absensi', icon: 'Clock', visible: true, order: 10, roles: ['admin'] },
  { id: 'supabase', label: 'Pengaturan Supabase', icon: 'Database', visible: true, order: 11, roles: ['admin'] },
  { id: 'menu-manager', label: 'Kelola Menu', icon: 'SlidersHorizontal', visible: true, order: 12, roles: ['admin'] },
];

// ============================================================================
// In-Memory Session, Caches & Live Tap Feed (zero localStorage usage)
// ============================================================================
let currentSessionUser: AuthUser | null = null;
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
}

let settingsCache: { data: SettingsRow; expiresAt: number } | null = null;
let holidaysCache: { data: HolidayItem[]; expiresAt: number } | null = null;
let kelasCache: { data: Array<{ id: number; nama_kelas: string; wali_kelas_email: string | null }>; expiresAt: number } | null = null;

export function setCurrentSessionUser(user: AuthUser | null): void {
  currentSessionUser = user;
  if (!user) {
    manualUnlockedKeys.clear();
  }
}

export function getCurrentSessionUser(): AuthUser | null {
  return currentSessionUser;
}

export function invalidateReferenceCaches(): void {
  settingsCache = null;
  holidaysCache = null;
  kelasCache = null;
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

// Sanitize user input before placing inside PostgREST `.or(...)` filter expressions
function sanitizeSearchTerm(raw: string): string {
  return raw.replace(/[,()\\*%']/g, ' ').trim();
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
// Cached Reference Loaders (Settings, Holidays, Kelas)
// ============================================================================
async function loadSettingsRow(force = false): Promise<SettingsRow> {
  if (!force && settingsCache && Date.now() < settingsCache.expiresAt) {
    return settingsCache.data;
  }
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('pengaturan')
    .select(COLS.pengaturan)
    .order('id', { ascending: true })
    .limit(1);

  if (error) {
    throw createHttpError(`Gagal memuat pengaturan sekolah: ${error.message}`, 500);
  }
  const row: SettingsRow = data && data.length > 0
    ? {
        id: Number(data[0].id),
        nama_sekolah: String(data[0].nama_sekolah || 'SMAN 1 Lumbung'),
        alamat_sekolah: String(
          data[0].alamat_sekolah || 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258'
        ),
        created_by: String(data[0].created_by || 'Tim IT Sekolah'),
        batas_jam_masuk: String(data[0].batas_jam_masuk || '07:15'),
        mulai_jam_pulang: String(data[0].mulai_jam_pulang || '14:00'),
        hari_sekolah: String(data[0].hari_sekolah || '[1,2,3,4,5]'),
      }
    : {
        id: 1,
        nama_sekolah: 'SMAN 1 Lumbung',
        alamat_sekolah: 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258',
        created_by: 'Tim IT Sekolah',
        batas_jam_masuk: '07:15',
        mulai_jam_pulang: '14:00',
        hari_sekolah: '[1,2,3,4,5]',
      };

  settingsCache = { data: row, expiresAt: Date.now() + 60_000 };
  return row;
}

async function loadHolidays(force = false): Promise<HolidayItem[]> {
  if (!force && holidaysCache && Date.now() < holidaysCache.expiresAt) {
    return holidaysCache.data;
  }
  const sb = requireSupabase();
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
  holidaysCache = { data: list, expiresAt: Date.now() + 60_000 };
  return list;
}

async function loadAllKelas(force = false): Promise<Array<{ id: number; nama_kelas: string; wali_kelas_email: string | null }>> {
  if (!force && kelasCache && Date.now() < kelasCache.expiresAt) {
    return kelasCache.data;
  }
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('kelas')
    .select(COLS.kelas)
    .order('nama_kelas', { ascending: true })
    .limit(200);

  if (error) {
    throw createHttpError(`Gagal memuat daftar kelas: ${error.message}`, 500);
  }
  const list = (data || []).map((k) => ({
    id: Number(k.id),
    nama_kelas: String(k.nama_kelas),
    wali_kelas_email: k.wali_kelas_email ? String(k.wali_kelas_email) : null,
  }));
  kelasCache = { data: list, expiresAt: Date.now() + 60_000 };
  return list;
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

export function subscribeAttendanceRealtime(onChange: () => void): () => void {
  if (!supabase) return () => {};
  const channelName = `siabsen-absensi-${Math.random().toString(36).slice(2, 8)}`;
  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'absensi' },
      () => {
        onChange();
      }
    )
    .subscribe();

  return () => {
    void supabase?.removeChannel(channel);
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

  const safeLogin = sanitizeSearchTerm(rawLogin);
  const { data, error } = await sb
    .from('users')
    .select(COLS.usersAuth)
    .or(`email.ilike.${safeLogin},email.ilike.${safeLogin}@%`)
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

  const user: AuthUser = {
    id: Number(matched.id),
    name: String(matched.name),
    email: String(matched.email),
    role: (matched.role === 'admin' || matched.role === 'piket' ? matched.role : 'teacher') as AuthRole,
  };

  currentSessionUser = user;
  return { token: `sb-session-${user.role}-${user.id}`, user };
}

async function handleStudentLogin(body: { username?: string; nisn?: string; password?: string }) {
  const sb = requireSupabase();
  const rawLogin = String(body.username || body.nisn || '').trim();
  const password = String(body.password || '');

  if (!rawLogin || !password) {
    throw createHttpError('Username/NISN dan password wajib diisi.', 400);
  }

  const safeLogin = sanitizeSearchTerm(rawLogin);
  const { data, error } = await sb
    .from('siswa')
    .select(COLS.siswaAuth)
    .or(`nisn.eq.${safeLogin},username.ilike.${safeLogin}`)
    .limit(5);

  if (error) {
    throw createHttpError(`Gagal memeriksa akun siswa di Supabase: ${error.message}`, 500);
  }

  const stu = (data || []).find((row) => {
    const rowNisn = String(row.nisn || '').trim().toLowerCase();
    const rowUsername = String(row.username || '').trim().toLowerCase();
    return rowNisn === rawLogin.toLowerCase() || rowUsername === rawLogin.toLowerCase();
  });

  if (!stu) {
    throw createHttpError('Username/NISN atau password salah.', 401);
  }

  if (stu.aktif === false) {
    const reason = String(stu.alasan_nonaktif || '').trim();
    throw createHttpError(
      reason || 'Akun siswa sedang nonaktif. Silakan hubungi Administrator sekolah.',
      403
    );
  }

  // Verify custom hashed password OR default NISN password
  const storedHash = stu.password_hash ? String(stu.password_hash) : '';
  let valid = false;
  if (storedHash) {
    valid = await verifyPasswordBrowser(password, storedHash);
  } else {
    valid = password === String(stu.nisn || '').trim();
  }

  if (!valid) {
    throw createHttpError('Username/NISN atau password salah.', 401);
  }

  // Record first_login_at if unset
  if (!stu.first_login_at) {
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
  return { token: `sb-session-student-${user.id}`, user };
}

// ============================================================================
// Dashboard, Kiosk & RFID Tap Handlers
// ============================================================================
async function handleDashboard(params: URLSearchParams) {
  requireStaff();
  const sb = requireSupabase();
  const { date: today, time: serverTime } = getJakartaNow();
  const { page: logsPage, limit: logsLimit, offset } = normalizePagination(
    params.get('logsPage'),
    params.get('logsLimit'),
    10,
    30
  );

  const [settings, holidays, kelasList, stuCountRes, todayAllLogsRes, quickCardsRes] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    loadAllKelas(),
    sb.from('siswa').select('id', { count: 'exact', head: true }).eq('aktif', true),
    sb.from('absensi').select(COLS.absensi).eq('tanggal', today).order('id', { ascending: false }).limit(1000),
    sb.from('siswa').select('id, nama, rfid_uid').eq('aktif', true).not('rfid_uid', 'is', null).limit(6),
  ]);

  const schoolDays = parseSchoolDays(settings.hari_sekolah);
  const dayStatus = evaluateDayStatus(today, schoolDays, holidays);
  const totalStudents = stuCountRes.count ?? 0;
  const totalClasses = kelasList.length;

  const allTodayRows = todayAllLogsRes.data || [];
  let tepatWaktu = 0;
  let terlambat = 0;
  let izinSakit = 0;
  let alpa = 0;
  for (const r of allTodayRows) {
    if (r.status === 'hadir') tepatWaktu++;
    else if (r.status === 'terlambat') terlambat++;
    else if (r.status === 'izin' || r.status === 'sakit') izinSakit++;
    else if (r.status === 'alpa') alpa++;
  }
  const hadirHariIni = tepatWaktu + terlambat;
  const belumAbsen = Math.max(0, totalStudents - allTodayRows.length);

  // Paginate today's logs and fetch only those students' names (minimal egress!)
  const paginatedRows = allTodayRows.slice(offset, offset + logsLimit);
  const studentIds = Array.from(new Set(paginatedRows.map((r) => Number(r.siswa_id))));
  const studentMap = new Map<number, { nisn: string; nama: string; kelas: string; rfid_uid: string | null }>();
  if (studentIds.length > 0) {
    const { data: stus } = await sb
      .from('siswa')
      .select('id, nisn, nama, kelas, rfid_uid')
      .in('id', studentIds);
    for (const s of stus || []) {
      studentMap.set(Number(s.id), {
        nisn: String(s.nisn),
        nama: String(s.nama),
        kelas: String(s.kelas || 'Belum Ada Kelas'),
        rfid_uid: s.rfid_uid ? String(s.rfid_uid) : null,
      });
    }
  }

  const todayLogs: AttendanceRecord[] = paginatedRows.map((r) => {
    const stu = studentMap.get(Number(r.siswa_id));
    const lateMeta = computeLateMeta(String(r.status), r.jam_masuk ? String(r.jam_masuk) : null, settings.batas_jam_masuk);
    return {
      id: Number(r.id),
      student_id: Number(r.siswa_id),
      nisn: stu?.nisn || '-',
      full_name: stu?.nama || 'Siswa',
      rfid_uid: stu?.rfid_uid ?? null,
      class_name: stu?.kelas || '-',
      date: String(r.tanggal),
      check_in_time: r.jam_masuk ? String(r.jam_masuk).slice(0, 8) : null,
      check_out_time: r.jam_pulang ? String(r.jam_pulang).slice(0, 8) : null,
      status: r.status as AttendanceRecord['status'],
      notes: String(r.keterangan || ''),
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
  };

  return {
    today,
    serverTime,
    dayStatus,
    kpis,
    liveFeed: recentTapFeed,
    todayLogs,
    todayLogsPagination: buildPaginationMeta(logsPage, logsLimit, allTodayRows.length),
    quickTestCards: (quickCardsRes.data || []).map((c) => ({
      id: Number(c.id),
      full_name: String(c.nama),
      rfid_uid: String(c.rfid_uid),
    })),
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
  const { date: today, time, hhmm } = getJakartaNow();

  if (!uid) {
    return { ok: false, status: 'error', message: 'UID Kartu RFID tidak boleh kosong.' };
  }

  const [settings, holidays, stuRes] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    sb.from('siswa').select(COLS.siswaRfid).ilike('rfid_uid', uid).limit(1),
  ]);

  if (stuRes.error) {
    throw createHttpError(`Gagal membaca kartu dari Supabase: ${stuRes.error.message}`, 500);
  }

  const student = stuRes.data?.[0];
  if (!student) {
    const tap: TapEvent = {
      id: tapSeq++,
      rfid_uid: uid,
      student_id: null,
      student_name: 'Kartu Tidak Terdaftar',
      class_name: '-',
      action: 'unknown',
      status: 'error',
      attendance_status: 'error',
      message: `Kartu RFID ${uid} belum terdaftar di sistem.`,
      tap_time: time,
      tap_date: today,
    };
    pushTapEvent(tap);
    return { ok: false, status: 'error', action: 'unknown', message: tap.message, time };
  }

  const studentId = Number(student.id);
  const studentName = String(student.nama);
  const className = String(student.kelas || 'Belum Ada Kelas');

  if (student.aktif === false) {
    const msg = `Akun ${studentName} sedang nonaktif (${student.alasan_nonaktif || 'hubungi Admin'}).`;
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
    return { ok: false, status: 'rejected', student_name: studentName, class_name: className, time, message: msg };
  }

  const dayStatus = evaluateDayStatus(today, parseSchoolDays(settings.hari_sekolah), holidays);
  if (dayStatus.isHoliday) {
    const msg = `Hari ini libur: ${dayStatus.reason}.`;
    return { ok: false, status: 'rejected', student_name: studentName, class_name: className, time, message: msg };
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

    if (!options.simulated) {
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
    }

    const msg = isLate
      ? `Absen masuk tercatat (${lateMeta.late_detail || 'Terlambat'}).`
      : 'Absen masuk tepat waktu berhasil dicatat.';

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
      simulated: options.simulated,
    };
  }

  if (existing.jam_pulang) {
    const msg = `${studentName} sudah melakukan absen masuk & pulang hari ini.`;
    return {
      ok: false,
      status: 'rejected',
      action: 'duplicate',
      student_name: studentName,
      class_name: className,
      time,
      attendance_status: String(existing.status),
      message: msg,
    };
  }

  if (hhmm < checkOutStart) {
    const msg = `Absen pulang baru dibuka mulai pukul ${checkOutStart} WIB.`;
    return {
      ok: false,
      status: 'rejected',
      action: 'early_checkout',
      student_name: studentName,
      class_name: className,
      time,
      attendance_status: String(existing.status),
      message: msg,
    };
  }

  if (!options.simulated) {
    const { error: updErr } = await sb
      .from('absensi')
      .update({ jam_pulang: time, updated_at: new Date().toISOString() })
      .eq('id', Number(existing.id));
    if (updErr) {
      throw createHttpError(`Gagal menyimpan absen pulang: ${updErr.message}`, 500);
    }
  }

  const msg = 'Absen pulang berhasil dicatat. Hati-hati di jalan!';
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

  return {
    ok: true,
    status: 'success',
    action: 'check_out',
    student_name: studentName,
    class_name: className,
    time,
    attendance_status: String(existing.status),
    message: msg,
    simulated: options.simulated,
  };
}

async function handleKioskStatus() {
  requireStaff(['admin', 'piket']);
  const sb = requireSupabase();
  const { date: today, time: serverTime } = getJakartaNow();

  const [settings, holidays, stuCountRes, todayLogsRes] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    sb.from('siswa').select('id', { count: 'exact', head: true }).eq('aktif', true),
    sb.from('absensi').select('id, status, jam_pulang').eq('tanggal', today).limit(1000),
  ]);

  const totalStudents = stuCountRes.count ?? 0;
  const rows = todayLogsRes.data || [];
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
  const sb = requireSupabase();
  const { date: today } = getJakartaNow();
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 30);
  const classIdFilter = params.get('class_id');
  const search = (params.get('search') || '').trim().toLowerCase();

  const [kelasList, teachersRes, todayIdsRes, allStudentsRes] = await Promise.all([
    loadAllKelas(),
    sb.from('users').select(COLS.usersTeacher).limit(200),
    sb.from('absensi').select('siswa_id').eq('tanggal', today).limit(1500),
    sb.from('siswa').select('id, nisn, nama, kelas, rfid_uid').eq('aktif', true).order('kelas').order('nama').limit(1500),
  ]);

  const loggedIds = new Set((todayIdsRes.data || []).map((r) => Number(r.siswa_id)));
  const teacherByEmail = new Map<string, { id: number; name: string; phone: string }>();
  for (const t of teachersRes.data || []) {
    teacherByEmail.set(String(t.email || '').toLowerCase(), {
      id: Number(t.id),
      name: String(t.name),
      phone: String(t.phone || ''),
    });
  }
  const kelasByName = new Map(kelasList.map((k) => [k.nama_kelas, k]));
  const filterClassName = await resolveClassNameById(classIdFilter);

  const absentAll: KioskAbsentStudent[] = [];
  for (const s of allStudentsRes.data || []) {
    const sid = Number(s.id);
    if (loggedIds.has(sid)) continue;
    const className = String(s.kelas || 'Belum Ada Kelas');
    if (filterClassName && className !== filterClassName) continue;
    if (
      search &&
      !String(s.nama).toLowerCase().includes(search) &&
      !String(s.nisn).toLowerCase().includes(search) &&
      !className.toLowerCase().includes(search)
    ) {
      continue;
    }
    const kInfo = kelasByName.get(className);
    const teacher = kInfo?.wali_kelas_email ? teacherByEmail.get(kInfo.wali_kelas_email.toLowerCase()) : undefined;
    absentAll.push({
      id: sid,
      nisn: String(s.nisn),
      full_name: String(s.nama),
      class_id: kInfo?.id ?? null,
      class_name: className,
      rfid_uid: s.rfid_uid ? String(s.rfid_uid) : null,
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
  const sb = requireSupabase();
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 10, 30);
  const search = (params.get('search') || '').trim().toLowerCase();

  const [kelasList, teachersRes, stuClassesRes] = await Promise.all([
    loadAllKelas(),
    sb.from('users').select(COLS.usersTeacher).order('name').limit(200),
    sb.from('siswa').select('kelas').eq('aktif', true).limit(2000),
  ]);

  const countByClass = new Map<string, number>();
  for (const s of stuClassesRes.data || []) {
    const cname = String(s.kelas || '');
    countByClass.set(cname, (countByClass.get(cname) || 0) + 1);
  }

  const teachers: UserItem[] = (teachersRes.data || []).map((t) => ({
    id: Number(t.id),
    name: String(t.name),
    email: String(t.email),
    role: (t.role === 'admin' || t.role === 'piket' ? t.role : 'teacher') as UserRole,
    phone: String(t.phone || ''),
  }));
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
  const className = await resolveClassNameById(params.get('classId'));
  const statusFilter = params.get('status') || '';

  const kelasList = await loadAllKelas();
  const kelasIdByName = new Map(kelasList.map((k) => [k.nama_kelas, k.id]));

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

  const [pageRes, cardsCountRes, activeCountRes] = await Promise.all([
    query.range(offset, offset + limit - 1),
    sb.from('siswa').select('id', { count: 'exact', head: true }).not('rfid_uid', 'is', null),
    sb.from('siswa').select('id', { count: 'exact', head: true }).eq('aktif', true),
  ]);

  if (pageRes.error) {
    throw createHttpError(`Gagal memuat data siswa: ${pageRes.error.message}`, 500);
  }

  const total = pageRes.count ?? 0;
  return {
    students: (pageRes.data || []).map((r) => mapSiswaToStudentItem(r, kelasIdByName)),
    totalRegisteredCards: cardsCountRes.count ?? 0,
    totalActiveStudents: activeCountRes.count ?? 0,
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
    }
  }
  if (body.reset_password) {
    updates.password_hash = null;
    updates.pending_password_hash = null;
    updates.pending_password_requested_at = null;
    updates.password_verified_at = null;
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
  } else {
    updates.alasan_nonaktif = 'Dinonaktifkan oleh Administrator';
  }
  const { error } = await sb.from('siswa').update(updates).eq('id', id);
  if (error) throw createHttpError(`Gagal mengubah status siswa: ${error.message}`, 500);
  return {
    id,
    is_active: nextActive,
    message: nextActive ? 'Siswa berhasil diaktifkan kembali.' : 'Siswa berhasil dinonaktifkan.',
  };
}

async function handleDeleteStudent(id: number) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const { error } = await sb.from('siswa').delete().eq('id', id);
  if (error) throw createHttpError(`Gagal menghapus siswa: ${error.message}`, 500);
  return { deleted: true, id };
}

async function handleBulkDeleteStudents(body: { ids?: number[] }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Number.isFinite) : [];
  if (ids.length === 0) throw createHttpError('Pilih minimal satu siswa untuk dihapus.', 400);
  const { error } = await sb.from('siswa').delete().in('id', ids);
  if (error) throw createHttpError(`Gagal menghapus siswa terpilih: ${error.message}`, 500);
  return { deletedCount: ids.length, message: `${ids.length} data siswa berhasil dihapus.` };
}

async function handleStudentPasswordRequests(params: URLSearchParams) {
  requireStaff(['admin']);
  const sb = requireSupabase();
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
  }));

  const total = count ?? requests.length;
  return {
    requests,
    totalPending: total,
    pagination: buildPaginationMeta(page, limit, total),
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

async function handleBulkValidateStudents(body: { rows?: Array<Record<string, string>>; mode?: string }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const [kelasList, existingRes] = await Promise.all([
    loadAllKelas(),
    sb.from('siswa').select('id, nisn, nama, kelas, username, rfid_uid').limit(3000),
  ]);

  const existingByNisn = new Map((existingRes.data || []).map((s) => [String(s.nisn).trim(), s]));
  const existingKelasSet = new Set(kelasList.map((k) => k.nama_kelas.toLowerCase()));
  const newClasses = new Set<string>();
  const items: Array<Record<string, unknown>> = [];
  let toCreate = 0;
  let toUpdate = 0;
  let toSkip = 0;
  let invalid = 0;

  rows.forEach((raw, idx) => {
    const rowNum = idx + 2;
    const nisn = String(raw.nis || raw.nisn || '').trim();
    const fullName = String(raw.full_name || '').trim();
    const gender: 'L' | 'P' = String(raw.gender || 'L').trim().toUpperCase().startsWith('P') ? 'P' : 'L';
    const className = String(raw.class_name || 'Belum Ada Kelas').trim() || 'Belum Ada Kelas';
    const username = String(raw.username || '').trim() || nisn;
    const pw = String(raw.password || '').trim();
    const rfid = String(raw.rfid_uid || '').trim().toUpperCase() || null;

    if (!nisn || !fullName) {
      invalid++;
      items.push({
        row: rowNum,
        nisn,
        full_name: fullName,
        gender,
        class_name: className,
        username,
        has_custom_password: Boolean(pw),
        password_mode: pw ? 'custom' : 'default_nisn',
        rfid_uid: rfid,
        action: 'error',
        reason: 'NISN dan Nama Lengkap wajib diisi.',
        changes: [],
      });
      return;
    }

    if (className !== 'Belum Ada Kelas' && !existingKelasSet.has(className.toLowerCase())) {
      newClasses.add(className);
    }

    const existing = existingByNisn.get(nisn);
    if (existing) {
      if (body.mode === 'skip') {
        toSkip++;
        items.push({
          row: rowNum,
          nisn,
          full_name: fullName,
          gender,
          class_name: className,
          username,
          has_custom_password: Boolean(pw),
          password_mode: pw ? 'custom' : 'keep_existing',
          rfid_uid: rfid,
          action: 'skip',
          existing_student_id: Number(existing.id),
          reason: 'NISN sudah ada (dilewati).',
          changes: [],
        });
      } else {
        toUpdate++;
        items.push({
          row: rowNum,
          nisn,
          full_name: fullName,
          gender,
          class_name: className,
          username,
          has_custom_password: Boolean(pw),
          password_mode: pw ? 'custom' : 'keep_existing',
          rfid_uid: rfid,
          action: 'update',
          existing_student_id: Number(existing.id),
          changes: ['Perbarui data siswa'],
        });
      }
    } else {
      toCreate++;
      items.push({
        row: rowNum,
        nisn,
        full_name: fullName,
        gender,
        class_name: className,
        username,
        has_custom_password: Boolean(pw),
        password_mode: pw ? 'custom' : 'default_nisn',
        rfid_uid: rfid,
        action: 'create',
        changes: ['Siswa baru'],
      });
    }
  });

  return {
    summary: {
      total: rows.length,
      toCreate,
      toUpdate,
      toSkip,
      invalid,
      newClasses: Array.from(newClasses),
    },
    items,
  };
}

async function handleBulkImportStudents(body: { rows?: Array<Record<string, string>>; mode?: string }) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const kelasList = await loadAllKelas();
  const kelasSet = new Set(kelasList.map((k) => k.nama_kelas.toLowerCase()));

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const errors: Array<{ row: number; nisn: string; reason: string }> = [];

  // Ensure any new classes exist first
  const newClassesToInsert: Array<{ nama_kelas: string }> = [];
  for (const raw of rows) {
    const cname = String(raw.class_name || '').trim();
    if (cname && cname !== 'Belum Ada Kelas' && !kelasSet.has(cname.toLowerCase())) {
      kelasSet.add(cname.toLowerCase());
      newClassesToInsert.push({ nama_kelas: cname });
    }
  }
  if (newClassesToInsert.length > 0) {
    await sb.from('kelas').upsert(newClassesToInsert, { onConflict: 'nama_kelas' });
    kelasCache = null;
  }

  const { data: existingRows } = await sb.from('siswa').select('id, nisn').limit(3000);
  const existingMap = new Map((existingRows || []).map((s) => [String(s.nisn).trim(), Number(s.id)]));

  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i];
    const nisn = String(raw.nis || raw.nisn || '').trim();
    const fullName = String(raw.full_name || '').trim();
    if (!nisn || !fullName) {
      errors.push({ row: i + 2, nisn, reason: 'NISN atau Nama kosong' });
      continue;
    }
    const gender = String(raw.gender || 'L').trim().toUpperCase().startsWith('P') ? 'P' : 'L';
    const className = String(raw.class_name || 'Belum Ada Kelas').trim() || 'Belum Ada Kelas';
    const username = String(raw.username || '').trim() || nisn;
    const rfid = String(raw.rfid_uid || '').trim().toUpperCase() || null;
    const rawPw = String(raw.password || '').trim();
    const pwHash = rawPw.length >= 4 ? await hashPasswordBrowser(rawPw) : undefined;

    const existingId = existingMap.get(nisn);
    if (existingId) {
      if (body.mode === 'skip') {
        skipped++;
        continue;
      }
      const patch: Record<string, unknown> = {
        nama: fullName,
        jenis_kelamin: gender,
        kelas: className,
        username,
        updated_at: new Date().toISOString(),
      };
      if (rfid) patch.rfid_uid = rfid;
      if (pwHash) patch.password_hash = pwHash;
      const { error } = await sb.from('siswa').update(patch).eq('id', existingId);
      if (error) errors.push({ row: i + 2, nisn, reason: error.message });
      else updated++;
    } else {
      const { error } = await sb.from('siswa').insert({
        nisn,
        username,
        nama: fullName,
        jenis_kelamin: gender,
        kelas: className,
        rfid_uid: rfid,
        password_hash: pwHash ?? null,
        aktif: true,
      });
      if (error) errors.push({ row: i + 2, nisn, reason: error.message });
      else created++;
    }
  }

  return { created, updated, skipped, errors };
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
  return updated;
}

async function handleDeleteUser(id: number) {
  const actor = requireStaff(['admin']);
  if (actor.id === id) {
    throw createHttpError('Anda tidak dapat menghapus akun Anda sendiri.', 400);
  }
  const sb = requireSupabase();
  const { error } = await sb.from('users').delete().eq('id', id);
  if (error) throw createHttpError(`Gagal menghapus user: ${error.message}`, 500);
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
  return { item: mapPengumumanRow(data) };
}

async function handleDeleteAnnouncement(id: number) {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const { error } = await sb.from('pengumuman').delete().eq('id', id);
  if (error) throw createHttpError(`Gagal menghapus pengumuman: ${error.message}`, 500);
  return { deleted: true, id };
}

// ============================================================================
// Manual Attendance Roster & Save
// ============================================================================
async function handleAttendanceRoster(params: URLSearchParams) {
  requireStaff(['admin', 'piket']);
  const sb = requireSupabase();
  const date = params.get('date') || getJakartaNow().date;
  const className = await resolveClassNameById(params.get('classId'));
  const statusFilter = params.get('status') || '';
  const search = (params.get('search') || '').trim().toLowerCase();
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 30);

  const [settings, holidays, kelasList, logsRes] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    loadAllKelas(),
    sb.from('absensi').select(COLS.absensi).eq('tanggal', date).limit(1500),
  ]);

  let stuQuery = sb
    .from('siswa')
    .select(COLS.siswaLite)
    .order('kelas', { ascending: true })
    .order('nama', { ascending: true })
    .limit(1500);
  if (className) stuQuery = stuQuery.eq('kelas', className);

  const { data: stuData, error: stuErr } = await stuQuery;
  if (stuErr) throw createHttpError(`Gagal memuat daftar siswa: ${stuErr.message}`, 500);

  const kelasIdByName = new Map(kelasList.map((k) => [k.nama_kelas, k.id]));
  const logByStudent = new Map((logsRes.data || []).map((l) => [Number(l.siswa_id), l]));

  const summary = {
    total: 0,
    hadirCount: 0,
    izinSakitCount: 0,
    belumCount: 0,
    sudahCount: 0,
    byStatus: { hadir: 0, terlambat: 0, sakit: 0, izin: 0, alpa: 0 },
  };

  const fullRoster: ManualRosterItem[] = [];
  for (const s of stuData || []) {
    const sid = Number(s.id);
    const log = logByStudent.get(sid);
    const st = (log?.status as ManualRosterItem['status']) ?? null;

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
    } else {
      summary.belumCount++;
    }

    if (search) {
      const matchSearch =
        String(s.nama).toLowerCase().includes(search) ||
        String(s.nisn).toLowerCase().includes(search) ||
        String(s.kelas || '').toLowerCase().includes(search);
      if (!matchSearch) continue;
    }

    if (statusFilter === 'belum' && st !== null) continue;
    if (statusFilter === 'sudah' && st === null) continue;
    if (
      statusFilter &&
      statusFilter !== 'belum' &&
      statusFilter !== 'sudah' &&
      st !== statusFilter
    ) {
      continue;
    }

    const lateMeta = st
      ? computeLateMeta(st, log?.jam_masuk ? String(log.jam_masuk) : null, settings.batas_jam_masuk)
      : { late_minutes: null, late_detail: null };
    const lockKey = `${sid}:${date}`;
    const cardReason = (log?.keterangan_kartu === 'kartu_hilang' || log?.keterangan_kartu === 'kartu_ketinggalan'
      ? log.keterangan_kartu
      : '') as CardIssueReason;

    fullRoster.push({
      student_id: sid,
      nisn: String(s.nisn),
      full_name: String(s.nama),
      rfid_uid: s.rfid_uid ? String(s.rfid_uid) : null,
      class_id: kelasIdByName.get(String(s.kelas || '')) ?? null,
      class_name: String(s.kelas || 'Belum Ada Kelas'),
      is_active: s.aktif !== false,
      missed_card_count: Number(s.kartu_ketinggalan_count || 0),
      deactivated_reason: String(s.alasan_nonaktif || ''),
      log_id: log ? Number(log.id) : null,
      check_in_time: log?.jam_masuk ? String(log.jam_masuk).slice(0, 8) : null,
      check_out_time: log?.jam_pulang ? String(log.jam_pulang).slice(0, 8) : null,
      status: st,
      card_issue_reason: cardReason,
      notes: log?.keterangan ? String(log.keterangan) : '',
      is_locked: Boolean(log) && !manualUnlockedKeys.has(lockKey),
      ...lateMeta,
    });
  }

  return {
    date,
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

// ============================================================================
// Reports (Attendance Summary & Logs + Student Report + Analytics)
// ============================================================================
async function handleAttendanceSummary(params: URLSearchParams) {
  requireStaff();
  const sb = requireSupabase();
  const today = getJakartaNow().date;
  const startDate = params.get('startDate') || today;
  const endDate = params.get('endDate') || today;
  const className = await resolveClassNameById(params.get('classId'));
  const search = (params.get('search') || '').trim().toLowerCase();
  const printAll = params.get('printAll') === '1';
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 50);

  const [settings, holidays, logsRes] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    sb
      .from('absensi')
      .select('siswa_id, tanggal, status')
      .gte('tanggal', startDate)
      .lte('tanggal', endDate)
      .limit(10000),
  ]);

  let stuQuery = sb
    .from('siswa')
    .select('id, nisn, nama, kelas, rfid_uid')
    .eq('aktif', true)
    .order('kelas')
    .order('nama')
    .limit(2000);
  if (className) stuQuery = stuQuery.eq('kelas', className);
  const { data: stuData, error: stuErr } = await stuQuery;
  if (stuErr) throw createHttpError(`Gagal memuat rekap absensi: ${stuErr.message}`, 500);

  const schoolDays = parseSchoolDays(settings.hari_sekolah);
  const allDates = enumerateDates(startDate, endDate);
  let effectiveDays = 0;
  let holidayDays = 0;
  for (const d of allDates) {
    if (evaluateDayStatus(d, schoolDays, holidays).isHoliday) holidayDays++;
    else effectiveDays++;
  }

  const countsByStudent = new Map<number, { hadir: number; terlambat: number; izin: number; sakit: number; alpa: number }>();
  for (const l of logsRes.data || []) {
    const sid = Number(l.siswa_id);
    const cur = countsByStudent.get(sid) || { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 };
    if (l.status === 'hadir') cur.hadir++;
    else if (l.status === 'terlambat') cur.terlambat++;
    else if (l.status === 'izin') cur.izin++;
    else if (l.status === 'sakit') cur.sakit++;
    else if (l.status === 'alpa') cur.alpa++;
    countsByStudent.set(sid, cur);
  }

  const summaries: StudentAttendanceSummary[] = [];
  for (const s of stuData || []) {
    if (
      search &&
      !String(s.nama).toLowerCase().includes(search) &&
      !String(s.nisn).toLowerCase().includes(search) &&
      !String(s.kelas || '').toLowerCase().includes(search)
    ) {
      continue;
    }
    const c = countsByStudent.get(Number(s.id)) || { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 };
    const totalMasuk = c.hadir + c.terlambat;
    const totalLogged = totalMasuk + c.izin + c.sakit + c.alpa;
    const belumAbsen = Math.max(0, effectiveDays - totalLogged);
    const percentage = effectiveDays > 0 ? Math.min(100, Math.round((totalMasuk / effectiveDays) * 100)) : 0;

    summaries.push({
      student_id: Number(s.id),
      nisn: String(s.nisn),
      full_name: String(s.nama),
      rfid_uid: s.rfid_uid ? String(s.rfid_uid) : null,
      class_name: String(s.kelas || 'Belum Ada Kelas'),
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
  const sb = requireSupabase();
  const today = getJakartaNow().date;
  const startDate = params.get('startDate') || today;
  const endDate = params.get('endDate') || today;
  const className = await resolveClassNameById(params.get('classId'));
  const statusFilter = params.get('status') || '';
  const search = (params.get('search') || '').trim().toLowerCase();
  const printAll = params.get('printAll') === '1';
  const { page, limit, offset } = normalizePagination(params.get('page'), params.get('limit'), 15, 50);

  const settings = await loadSettingsRow();

  let stuQuery = sb.from('siswa').select('id, nisn, nama, kelas, rfid_uid').limit(2000);
  if (className) stuQuery = stuQuery.eq('kelas', className);
  const { data: stuData } = await stuQuery;
  const studentMap = new Map<number, { nisn: string; nama: string; kelas: string; rfid_uid: string | null }>();
  for (const s of stuData || []) {
    if (
      search &&
      !String(s.nama).toLowerCase().includes(search) &&
      !String(s.nisn).toLowerCase().includes(search) &&
      !String(s.kelas || '').toLowerCase().includes(search)
    ) {
      continue;
    }
    studentMap.set(Number(s.id), {
      nisn: String(s.nisn),
      nama: String(s.nama),
      kelas: String(s.kelas || 'Belum Ada Kelas'),
      rfid_uid: s.rfid_uid ? String(s.rfid_uid) : null,
    });
  }

  let logQuery = sb
    .from('absensi')
    .select(COLS.absensi)
    .gte('tanggal', startDate)
    .lte('tanggal', endDate)
    .order('tanggal', { ascending: false })
    .order('id', { ascending: false })
    .limit(5000);
  if (statusFilter) logQuery = logQuery.eq('status', statusFilter);

  const { data: logData, error } = await logQuery;
  if (error) throw createHttpError(`Gagal memuat log absensi: ${error.message}`, 500);

  const stats = { total: 0, hadir: 0, terlambat: 0, izinSakit: 0, alpa: 0 };
  const matchedLogs: AttendanceRecord[] = [];

  for (const r of logData || []) {
    const stu = studentMap.get(Number(r.siswa_id));
    if (!stu) continue;
    stats.total++;
    if (r.status === 'hadir') stats.hadir++;
    else if (r.status === 'terlambat') stats.terlambat++;
    else if (r.status === 'izin' || r.status === 'sakit') stats.izinSakit++;
    else if (r.status === 'alpa') stats.alpa++;

    const lateMeta = computeLateMeta(String(r.status), r.jam_masuk ? String(r.jam_masuk) : null, settings.batas_jam_masuk);
    matchedLogs.push({
      id: Number(r.id),
      student_id: Number(r.siswa_id),
      nisn: stu.nisn,
      full_name: stu.nama,
      rfid_uid: stu.rfid_uid,
      class_name: stu.kelas,
      date: String(r.tanggal),
      check_in_time: r.jam_masuk ? String(r.jam_masuk).slice(0, 8) : null,
      check_out_time: r.jam_pulang ? String(r.jam_pulang).slice(0, 8) : null,
      status: r.status as AttendanceRecord['status'],
      notes: String(r.keterangan || ''),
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
  const sb = requireSupabase();
  const today = getJakartaNow().date;
  const startDate = offsetDateStr(today, -6);
  const dates = enumerateDates(startDate, today);

  const [kelasList, stusRes, logsRes] = await Promise.all([
    loadAllKelas(),
    sb.from('siswa').select('id, kelas').eq('aktif', true).limit(2000),
    sb.from('absensi').select('siswa_id, tanggal, status').gte('tanggal', startDate).lte('tanggal', today).limit(10000),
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
  for (const s of stusRes.data || []) {
    const cname = String(s.kelas || 'Belum Ada Kelas');
    studentClassMap.set(Number(s.id), cname);
    const bucket = classCounts.get(cname);
    if (bucket) bucket.total_students++;
  }

  for (const l of logsRes.data || []) {
    const dayBucket = trendMap.get(String(l.tanggal));
    if (dayBucket) {
      if (l.status === 'hadir') dayBucket.hadir++;
      else if (l.status === 'terlambat') dayBucket.terlambat++;
      else if (l.status === 'izin') dayBucket.izin++;
      else if (l.status === 'sakit') dayBucket.sakit++;
      else if (l.status === 'alpa') dayBucket.alpa++;
    }
    const cname = studentClassMap.get(Number(l.siswa_id));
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
  };
}

async function handleUpdateSettings(body: {
  school_name?: string;
  school_address?: string;
  created_by?: string;
  check_in_limit?: string;
  check_out_start?: string;
  school_days?: number[];
}): Promise<AppSettings> {
  requireStaff(['admin']);
  const sb = requireSupabase();
  const current = await loadSettingsRow();

  const patch = {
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

  const { error } = await sb.from('pengaturan').update(patch).eq('id', current.id);
  if (error) throw createHttpError(`Gagal menyimpan pengaturan: ${error.message}`, 500);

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

  const [settings, holidays, stuRes, myLogsRes, allPeriodLogsRes, allStudentsRes, annRes] = await Promise.all([
    loadSettingsRow(),
    loadHolidays(),
    sb.from('siswa').select(COLS.siswaAuth).eq('id', session.id).limit(1),
    sb
      .from('absensi')
      .select(COLS.absensi)
      .eq('siswa_id', session.id)
      .gte('tanggal', startDate)
      .lte('tanggal', endDate)
      .order('tanggal', { ascending: false })
      .limit(100),
    sb
      .from('absensi')
      .select('siswa_id, status, jam_masuk')
      .gte('tanggal', startDate)
      .lte('tanggal', endDate)
      .limit(8000),
    sb.from('siswa').select(COLS.siswaRanking).eq('aktif', true).limit(1500),
    sb.from('pengumuman').select(COLS.pengumuman).eq('aktif', true).order('id', { ascending: false }).limit(10),
  ]);

  const stu = stuRes.data?.[0];
  if (!stu) throw createHttpError('Data siswa tidak ditemukan.', 404);
  if (stu.aktif === false) {
    throw createHttpError(
      String(stu.alasan_nonaktif || 'Akun Anda sedang nonaktif. Hubungi Admin sekolah.'),
      403,
      { accountDeactivated: true }
    );
  }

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

  const logs: StudentLogItem[] = (myLogsRes.data || []).map((l) => {
    if (l.status === 'hadir') hadir++;
    else if (l.status === 'terlambat') terlambat++;
    else if (l.status === 'izin') izin++;
    else if (l.status === 'sakit') sakit++;
    else if (l.status === 'alpa') alpa++;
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

  // Build compact leaderboard
  const scoreMap = new Map<number, { hadir: number; terlambat: number; minSum: number; minCount: number }>();
  for (const r of allPeriodLogsRes.data || []) {
    const sid = Number(r.siswa_id);
    const cur = scoreMap.get(sid) || { hadir: 0, terlambat: 0, minSum: 0, minCount: 0 };
    if (r.status === 'hadir') cur.hadir++;
    else if (r.status === 'terlambat') cur.terlambat++;
    const mins = parseTimeToMinutes(r.jam_masuk ? String(r.jam_masuk) : null);
    if (mins !== null) {
      cur.minSum += mins;
      cur.minCount++;
    }
    scoreMap.set(sid, cur);
  }

  const ranked = (allStudentsRes.data || [])
    .map((s) => {
      const sid = Number(s.id);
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
        full_name: String(s.nama),
        class_name: String(s.kelas || 'Belum Ada Kelas'),
        gender: (s.jenis_kelamin === 'P' ? 'P' : 'L') as 'L' | 'P',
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

  const myIndex = ranked.findIndex((r) => r.id === session.id);
  const myEntry = myIndex >= 0 ? ranked[myIndex] : null;
  const topTen: StudentLeaderboardItem[] = ranked.slice(0, 10).map((r, i) => ({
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

  const hasCustomPw = Boolean(stu.password_hash);
  const pendingPw = Boolean(stu.pending_password_requested_at);
  const firstLoginIso = stu.first_login_at ? String(stu.first_login_at) : null;
  const totalDeadlineMs = 48 * 60 * 60 * 1000;
  const deadlineIso = firstLoginIso
    ? new Date(Date.parse(firstLoginIso) + totalDeadlineMs).toISOString()
    : null;

  const periodLabels: Record<StudentPeriodType, string> = {
    daily: 'Hari Ini',
    weekly: '7 Hari Terakhir',
    monthly: 'Bulan Ini',
  };

  return {
    schoolName: settings.nama_sekolah,
    checkInLimit: settings.batas_jam_masuk,
    checkOutStart: settings.mulai_jam_pulang,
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
      missed_card_count: Number(stu.kartu_ketinggalan_count || 0),
      pending_password_change: pendingPw,
      pending_password_requested_at: stu.pending_password_requested_at
        ? String(stu.pending_password_requested_at)
        : null,
      password_change_required: !hasCustomPw && !pendingPw,
      first_login_at: firstLoginIso,
      password_change_deadline_at: deadlineIso,
      password_change_total_ms: totalDeadlineMs,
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
      totalStudents: ranked.length,
      myRank: {
        rank: myIndex >= 0 ? myIndex + 1 : ranked.length,
        inTopTen: myIndex >= 0 && myIndex < 10,
        hadir: myEntry?.hadir ?? hadir,
        terlambat: myEntry?.terlambat ?? terlambat,
        total_masuk: myEntry?.total_masuk ?? totalMasuk,
        effective_days: effectiveDays,
        percentage: myEntry?.percentage ?? percentage,
        avg_check_in: myEntry?.avg_check_in ?? null,
      },
      topTen,
    },
    announcements: (annRes.data || []).map(mapPengumumanRow),
  };
}

async function handleStudentPasswordRequest(body: { currentPassword?: string; newPassword?: string }) {
  const session = requireStudentSession();
  const sb = requireSupabase();
  const currentPassword = String(body.currentPassword || '');
  const newPassword = String(body.newPassword || '');

  if (newPassword.length < 6) {
    throw createHttpError('Password baru minimal 6 karakter.', 400);
  }

  const { data: rows } = await sb
    .from('siswa')
    .select('id, nisn, password_hash')
    .eq('id', session.id)
    .limit(1);
  const stu = rows?.[0];
  if (!stu) throw createHttpError('Data siswa tidak ditemukan.', 404);

  const storedHash = stu.password_hash ? String(stu.password_hash) : '';
  const validCurrent = storedHash
    ? await verifyPasswordBrowser(currentPassword, storedHash)
    : currentPassword === String(stu.nisn || '');

  if (!validCurrent) {
    throw createHttpError('Password saat ini tidak cocok.', 400);
  }

  const newHash = await hashPasswordBrowser(newPassword);
  const requestedAt = new Date().toISOString();
  const { error } = await sb
    .from('siswa')
    .update({
      pending_password_hash: newHash,
      pending_password_requested_at: requestedAt,
    })
    .eq('id', session.id);

  if (error) throw createHttpError(`Gagal mengajukan ganti password: ${error.message}`, 500);
  return {
    message: 'Permintaan perubahan password telah dikirim dan menunggu verifikasi Admin.',
    requested_at: requestedAt,
  };
}

// ============================================================================
// Supabase Status, Schema & Reset Logs (Direct Static Mode)
// ============================================================================
const MANAGED_TABLES = [
  { name: 'users', label: 'Akun Staf & Guru', description: 'Admin, Guru Piket, dan Wali Kelas' },
  { name: 'kelas', label: 'Master Kelas', description: 'Daftar rombongan belajar dan wali kelas' },
  { name: 'siswa', label: 'Data Siswa', description: 'Biodata siswa, kartu RFID, dan kredensial portal' },
  { name: 'absensi', label: 'Riwayat Absensi', description: 'Catatan masuk, pulang, dan status harian' },
  { name: 'pengumuman', label: 'Pengumuman Sekolah', description: 'Informasi resmi ke portal siswa' },
  { name: 'hari_libur', label: 'Kalender Hari Libur', description: 'Hari libur nasional, sekolah, dan Dapodik' },
  { name: 'pengaturan', label: 'Pengaturan Sekolah', description: 'Identitas sekolah dan jam masuk/pulang' },
] as const;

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

  let reachable = false;
  if (supabase) {
    const sb = supabase;
    const results = await Promise.all(
      MANAGED_TABLES.map(async (t) => {
        const { count, error } = await sb.from(t.name).select('id', { count: 'exact', head: true });
        if (!error) reachable = true;
        return {
          name: t.name,
          label: t.label,
          description: t.description,
          exists: !error,
          rowCount: error ? null : count ?? 0,
          missingColumns: [],
          errorCode: error?.code,
        };
      })
    );
    tables.push(...results);
  }

  const countOf = (name: string) => tables.find((t) => t.name === name)?.rowCount ?? 0;

  return {
    config: cfg,
    reachable,
    allTablesReady: tables.length === MANAGED_TABLES.length && tables.every((t) => t.exists),
    tables,
    schemaUpdates: [],
    dataUpdates: tables.map((t) => ({
      table: t.name,
      label: t.label,
      localCount: t.rowCount ?? 0,
      supabaseCount: t.rowCount,
      pendingCount: 0,
      status: t.exists ? 'synced' : 'table_missing',
      sampleItems: [],
    })),
    totalPendingSchemaUpdates: 0,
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
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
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
    return (await processRfidTapDirect(String(body.rfid_uid || ''), { simulated: false })) as T;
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
    return (await handleBulkValidateStudents(body as { rows?: Array<Record<string, string>>; mode?: string })) as T;
  }
  if (pathname === '/api/students/bulk' && method === 'POST') {
    return (await handleBulkImportStudents(body as { rows?: Array<Record<string, string>>; mode?: string })) as T;
  }
  if (pathname === '/api/students/bulk-delete' && method === 'POST') {
    return (await handleBulkDeleteStudents(body as { ids?: number[] })) as T;
  }
  if (pathname === '/api/students/password-requests' && method === 'GET') {
    return (await handleStudentPasswordRequests(params)) as T;
  }
  if (pathname === '/api/students/password-verify-bulk' && method === 'POST') {
    return (await handleVerifyStudentPasswordBulk(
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
  if (pathname === '/api/student/password' && method === 'POST') {
    return (await handleStudentPasswordRequest(body as { currentPassword?: string; newPassword?: string })) as T;
  }

  // Supabase Settings View
  if (pathname === '/api/supabase/status' && method === 'GET') {
    return (await handleSupabaseStatus()) as T;
  }
  if (pathname === '/api/supabase/schema' && method === 'GET') {
    requireStaff(['admin']);
    return {
      sql: '-- Jalankan file schema.sql di Supabase SQL Editor untuk membuat seluruh tabel, index, dan RLS Policy.',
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
