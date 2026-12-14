import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const configuredDataDir = process.env.DATA_DIR?.trim();
export const DATA_DIR = configuredDataDir
  ? path.resolve(configuredDataDir)
  : path.resolve(process.cwd(), 'data');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
} else {
  try {
    fs.chmodSync(DATA_DIR, 0o700);
  } catch {
    // Ignore chmod failures on filesystems that do not support POSIX modes
  }
}

const DB_PATH = path.join(DATA_DIR, 'siabsen.db');
export const db = new DatabaseSync(DB_PATH);

try {
  if (fs.existsSync(DB_PATH)) {
    fs.chmodSync(DB_PATH, 0o600);
  }
} catch {
  // Ignore chmod failures on restricted filesystems
}

// Enable WAL mode, busy timeout, foreign keys, and in-memory temp store for Hostinger production stability
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA temp_store = MEMORY;');
db.exec('PRAGMA cache_size = -16000;');

let dbClosed = false;
export function closeDatabaseSafely(): void {
  if (dbClosed) return;
  dbClosed = true;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Ignore checkpoint errors during shutdown
  }
  try {
    db.close();
  } catch {
    // Ignore close errors during shutdown
  }
}

export type StaffRole = 'admin' | 'teacher' | 'piket';

export interface MenuItemConfig {
  id: string;
  label: string;
  icon: string;
  visible: boolean;
  order: number;
  roles: StaffRole[];
}

export const DEFAULT_MENU_CONFIG: MenuItemConfig[] = [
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

export function getJakartaDateTime(dateInput: Date = new Date()): { date: string; time: string; hhmm: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(dateInput);

  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }

  const hour = map.hour === '24' ? '00' : map.hour;
  const date = `${map.year}-${map.month}-${map.day}`;
  const time = `${hour}:${map.minute}:${map.second}`;
  const hhmm = `${hour}:${map.minute}`;
  return { date, time, hhmm };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function runMigrationsAndSeed(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'teacher', 'piket')),
      phone TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_name TEXT NOT NULL UNIQUE,
      homeroom_teacher_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nisn TEXT NOT NULL UNIQUE,
      username TEXT NULL,
      full_name TEXT NOT NULL,
      gender TEXT NOT NULL DEFAULT 'L' CHECK(gender IN ('L', 'P')),
      class_id INTEGER NULL REFERENCES classes(id) ON DELETE SET NULL,
      rfid_uid TEXT NULL UNIQUE,
      parent_phone TEXT NOT NULL DEFAULT '',
      password_hash TEXT NULL,
      pending_password_hash TEXT NULL,
      pending_password_requested_at TEXT NULL,
      password_verified_at TEXT NULL,
      first_login_at TEXT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      missed_card_count INTEGER NOT NULL DEFAULT 0,
      deactivated_reason TEXT NOT NULL DEFAULT '',
      reactivation_requested_at TEXT NULL,
      reactivation_note TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      check_in_time TEXT NULL,
      check_out_time TEXT NULL,
      status TEXT NOT NULL CHECK(status IN ('hadir', 'terlambat', 'izin', 'sakit', 'alpa')),
      card_issue_reason TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      is_locked INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(student_id, date)
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      school_name TEXT NOT NULL,
      school_address TEXT NOT NULL DEFAULT 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258',
      created_by TEXT NOT NULL DEFAULT 'Tim IT Sekolah',
      check_in_limit TEXT NOT NULL,
      check_out_start TEXT NOT NULL,
      device_token TEXT NOT NULL,
      student_login_token TEXT NOT NULL DEFAULT '',
      student_login_token_date TEXT NOT NULL DEFAULT '',
      menu_config TEXT NOT NULL,
      school_days TEXT NOT NULL DEFAULT '[1,2,3,4,5]'
    );

    CREATE TABLE IF NOT EXISTS holidays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'nasional' CHECK(category IN ('nasional', 'sekolah', 'dapodik')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tap_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rfid_uid TEXT NOT NULL,
      student_id INTEGER NULL REFERENCES students(id) ON DELETE SET NULL,
      student_name TEXT NOT NULL,
      class_name TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      attendance_status TEXT NOT NULL,
      message TEXT NOT NULL,
      tap_time TEXT NOT NULL,
      tap_date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'umum' CHECK(category IN ('umum', 'penting', 'akademik', 'kegiatan')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
      created_by_name TEXT NOT NULL DEFAULT 'Administrator',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Safe migration for existing DBs that might lack newer columns
  const settingsCols = db.prepare('PRAGMA table_info(settings)').all() as Array<{ name: string }>;
  if (!settingsCols.some((c) => c.name === 'school_address')) {
    db.exec(
      "ALTER TABLE settings ADD COLUMN school_address TEXT NOT NULL DEFAULT 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258'"
    );
  }
  if (!settingsCols.some((c) => c.name === 'created_by')) {
    db.exec("ALTER TABLE settings ADD COLUMN created_by TEXT NOT NULL DEFAULT 'Tim IT Sekolah'");
  }
  if (!settingsCols.some((c) => c.name === 'school_days')) {
    db.exec("ALTER TABLE settings ADD COLUMN school_days TEXT NOT NULL DEFAULT '[1,2,3,4,5]'");
  }
  if (!settingsCols.some((c) => c.name === 'student_login_token')) {
    db.exec("ALTER TABLE settings ADD COLUMN student_login_token TEXT NOT NULL DEFAULT ''");
  }
  if (!settingsCols.some((c) => c.name === 'student_login_token_date')) {
    db.exec("ALTER TABLE settings ADD COLUMN student_login_token_date TEXT NOT NULL DEFAULT ''");
  }
  if (!settingsCols.some((c) => c.name === 'synced_to_supabase')) {
    db.exec('ALTER TABLE settings ADD COLUMN synced_to_supabase INTEGER NOT NULL DEFAULT 1');
  }
  if (!settingsCols.some((c) => c.name === 'student_idle_timeout_minutes')) {
    db.exec('ALTER TABLE settings ADD COLUMN student_idle_timeout_minutes INTEGER NOT NULL DEFAULT 15');
  }
  if (!settingsCols.some((c) => c.name === 'password_change_deadline_hours')) {
    db.exec('ALTER TABLE settings ADD COLUMN password_change_deadline_hours INTEGER NOT NULL DEFAULT 48');
  }

  const classCols = db.prepare('PRAGMA table_info(classes)').all() as Array<{ name: string }>;
  if (!classCols.some((c) => c.name === 'synced_to_supabase')) {
    db.exec('ALTER TABLE classes ADD COLUMN synced_to_supabase INTEGER NOT NULL DEFAULT 0');
  }

  const holidayCols = db.prepare('PRAGMA table_info(holidays)').all() as Array<{ name: string }>;
  if (!holidayCols.some((c) => c.name === 'synced_to_supabase')) {
    db.exec('ALTER TABLE holidays ADD COLUMN synced_to_supabase INTEGER NOT NULL DEFAULT 0');
  }

  const annCols = db.prepare('PRAGMA table_info(announcements)').all() as Array<{ name: string }>;
  if (!annCols.some((c) => c.name === 'synced_to_supabase')) {
    db.exec('ALTER TABLE announcements ADD COLUMN synced_to_supabase INTEGER NOT NULL DEFAULT 0');
  }

  const studentCols = db.prepare('PRAGMA table_info(students)').all() as Array<{ name: string }>;
  if (!studentCols.some((c) => c.name === 'username')) {
    db.exec('ALTER TABLE students ADD COLUMN username TEXT NULL');
  }
  // Ensure every existing student has a default username equal to their NISN
  db.exec("UPDATE students SET username = nisn WHERE username IS NULL OR TRIM(username) = ''");
  if (!studentCols.some((c) => c.name === 'gender')) {
    db.exec("ALTER TABLE students ADD COLUMN gender TEXT NOT NULL DEFAULT 'L'");
  }
  if (!studentCols.some((c) => c.name === 'password_hash')) {
    db.exec('ALTER TABLE students ADD COLUMN password_hash TEXT NULL');
  }
  if (!studentCols.some((c) => c.name === 'pending_password_hash')) {
    db.exec('ALTER TABLE students ADD COLUMN pending_password_hash TEXT NULL');
  }
  if (!studentCols.some((c) => c.name === 'pending_password_requested_at')) {
    db.exec('ALTER TABLE students ADD COLUMN pending_password_requested_at TEXT NULL');
  }
  if (!studentCols.some((c) => c.name === 'password_verified_at')) {
    db.exec('ALTER TABLE students ADD COLUMN password_verified_at TEXT NULL');
  }
  if (!studentCols.some((c) => c.name === 'first_login_at')) {
    db.exec('ALTER TABLE students ADD COLUMN first_login_at TEXT NULL');
  }
  if (!studentCols.some((c) => c.name === 'is_active')) {
    db.exec('ALTER TABLE students ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1');
  }
  if (!studentCols.some((c) => c.name === 'missed_card_count')) {
    db.exec('ALTER TABLE students ADD COLUMN missed_card_count INTEGER NOT NULL DEFAULT 0');
  }
  if (!studentCols.some((c) => c.name === 'deactivated_reason')) {
    db.exec("ALTER TABLE students ADD COLUMN deactivated_reason TEXT NOT NULL DEFAULT ''");
  }
  if (!studentCols.some((c) => c.name === 'reactivation_requested_at')) {
    db.exec('ALTER TABLE students ADD COLUMN reactivation_requested_at TEXT NULL');
  }
  if (!studentCols.some((c) => c.name === 'reactivation_note')) {
    db.exec("ALTER TABLE students ADD COLUMN reactivation_note TEXT NOT NULL DEFAULT ''");
  }
  if (!studentCols.some((c) => c.name === 'synced_to_supabase')) {
    db.exec('ALTER TABLE students ADD COLUMN synced_to_supabase INTEGER NOT NULL DEFAULT 0');
  }

  const attendanceCols = db.prepare('PRAGMA table_info(attendance_logs)').all() as Array<{ name: string }>;
  if (!attendanceCols.some((c) => c.name === 'card_issue_reason')) {
    db.exec("ALTER TABLE attendance_logs ADD COLUMN card_issue_reason TEXT NOT NULL DEFAULT ''");
  }
  if (!attendanceCols.some((c) => c.name === 'is_locked')) {
    db.exec('ALTER TABLE attendance_logs ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 1');
  }
  if (!attendanceCols.some((c) => c.name === 'synced_to_supabase')) {
    db.exec('ALTER TABLE attendance_logs ADD COLUMN synced_to_supabase INTEGER NOT NULL DEFAULT 0');
  }
  db.exec("UPDATE attendance_logs SET notes = 'Absensi RFID' WHERE notes = 'Tap RFID Reader'");

  // Strategic indexes to prevent full table scans & keep DB I/O minimal
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_students_class_id ON students(class_id);
    CREATE INDEX IF NOT EXISTS idx_students_full_name ON students(full_name);
    CREATE INDEX IF NOT EXISTS idx_students_is_active ON students(is_active);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_students_username_lower ON students(LOWER(username)) WHERE username IS NOT NULL AND username != '';
    CREATE INDEX IF NOT EXISTS idx_attendance_logs_date_status ON attendance_logs(date, status);
    CREATE INDEX IF NOT EXISTS idx_attendance_logs_student_date ON attendance_logs(student_id, date);
    CREATE INDEX IF NOT EXISTS idx_tap_events_date_id ON tap_events(tap_date, id DESC);
    CREATE INDEX IF NOT EXISTS idx_holidays_date ON holidays(date);
    CREATE INDEX IF NOT EXISTS idx_announcements_active_id ON announcements(is_active, id DESC);
  `);

  // Optional initial admin password via env var (never hardcoded in source)
  const envAdminPass = process.env.ADMIN_INITIAL_PASSWORD?.trim();
  const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as
    | { id: number }
    | undefined;

  if (!existingAdmin && envAdminPass) {
    db.prepare(
      'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)'
    ).run('Administrator SMAN 1 Lumbung', 'admin@sman1lumbung.sch.id', hashPassword(envAdminPass), 'admin');
  }

  // Safe migration: upgrade existing users table CHECK constraint to include 'piket'
  const usersTableMeta = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get() as { sql?: string } | undefined;
  if (usersTableMeta?.sql && !usersTableMeta.sql.includes("'piket'")) {
    const existingUserCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
    const hasPhoneCol = existingUserCols.some((c) => c.name === 'phone');
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN TRANSACTION;');
    try {
      db.exec(`
        CREATE TABLE users_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('admin', 'teacher', 'piket')),
          phone TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO users_migrated (id, name, email, password_hash, role, phone, created_at)
        SELECT id, name, email, password_hash, role, ${hasPhoneCol ? 'phone' : "''"}, created_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_migrated RENAME TO users;
      `);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  // Safe migration: ensure users table has phone & synced_to_supabase columns
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'phone')) {
    db.exec("ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
  }
  if (!userCols.some((c) => c.name === 'synced_to_supabase')) {
    db.exec('ALTER TABLE users ADD COLUMN synced_to_supabase INTEGER NOT NULL DEFAULT 0');
  }

  // Seed settings row
  const existingSettings = db.prepare('SELECT id, menu_config FROM settings WHERE id = 1').get() as
    | { id: number; menu_config?: string }
    | undefined;
  if (!existingSettings) {
    const generatedDeviceToken = crypto.randomBytes(16).toString('hex');
    db.prepare(
      'INSERT INTO settings (id, school_name, school_address, created_by, check_in_limit, check_out_start, device_token, menu_config, school_days, synced_to_supabase) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, 1)'
    ).run(
      'SMAN 1 Lumbung',
      'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258',
      'Tim IT Sekolah',
      '07:15',
      '14:00',
      generatedDeviceToken,
      JSON.stringify(DEFAULT_MENU_CONFIG),
      JSON.stringify([1, 2, 3, 4, 5])
    );
  } else if (existingSettings.menu_config) {
    // Upgrade legacy menu_config to 3-role defaults & ensure Pengumuman menu exists for admin
    try {
      const parsed = JSON.parse(existingSettings.menu_config) as MenuItemConfig[];
      let mutated = false;
      let nextItems = parsed;

      const hasPiketRole = nextItems.some((item) => Array.isArray(item.roles) && item.roles.includes('piket'));
      if (!hasPiketRole) {
        const defaultRolesById = new Map(DEFAULT_MENU_CONFIG.map((item) => [item.id, item.roles]));
        nextItems = nextItems.map((item) => ({
          ...item,
          roles: defaultRolesById.get(item.id) ?? ['admin'],
        }));
        mutated = true;
      }

      const hasAnnouncements = nextItems.some((item) => item.id === 'announcements');
      if (!hasAnnouncements) {
        const sorted = [...nextItems].sort((a, b) => a.order - b.order);
        const usersIdx = sorted.findIndex((item) => item.id === 'users');
        const insertAt = usersIdx >= 0 ? usersIdx + 1 : Math.min(5, sorted.length);
        sorted.splice(insertAt, 0, {
          id: 'announcements',
          label: 'Pengumuman',
          icon: 'Megaphone',
          visible: true,
          order: insertAt + 1,
          roles: ['admin'],
        });
        nextItems = sorted.map((item, idx) => ({ ...item, order: idx + 1 }));
        mutated = true;
      }

      const hasSupabaseMenu = nextItems.some((item) => item.id === 'supabase');
      if (!hasSupabaseMenu) {
        const sorted = [...nextItems].sort((a, b) => a.order - b.order);
        const settingsIdx = sorted.findIndex((item) => item.id === 'settings');
        const insertAt = settingsIdx >= 0 ? settingsIdx + 1 : sorted.length;
        sorted.splice(insertAt, 0, {
          id: 'supabase',
          label: 'Pengaturan Supabase',
          icon: 'Database',
          visible: true,
          order: insertAt + 1,
          roles: ['admin'],
        });
        nextItems = sorted.map((item, idx) => ({ ...item, order: idx + 1 }));
        mutated = true;
      }

      const hasStudentReportsMenu = nextItems.some((item) => item.id === 'student-reports');
      if (!hasStudentReportsMenu) {
        const sorted = [...nextItems].sort((a, b) => a.order - b.order);
        const reportsIdx = sorted.findIndex((item) => item.id === 'reports');
        const insertAt = reportsIdx >= 0 ? reportsIdx + 1 : sorted.length;
        sorted.splice(insertAt, 0, {
          id: 'student-reports',
          label: 'Laporan Data Siswa',
          icon: 'FileText',
          visible: true,
          order: insertAt + 1,
          roles: ['admin'],
        });
        nextItems = sorted.map((item, idx) => ({ ...item, order: idx + 1 }));
        mutated = true;
      }

      if (mutated) {
        db.prepare('UPDATE settings SET menu_config = ? WHERE id = 1').run(JSON.stringify(nextItems));
      }
    } catch {
      // ignore invalid JSON
    }
  }

}

const DAY_NAMES_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

let cachedSchoolDays: number[] | null = null;
let cachedPasswordDeadlineHours: number | null = null;

export function invalidateScheduleCache(): void {
  cachedSchoolDays = null;
  cachedPasswordDeadlineHours = null;
}

export function getSchoolDays(): number[] {
  if (cachedSchoolDays) {
    return cachedSchoolDays;
  }
  const row = db.prepare('SELECT school_days FROM settings WHERE id = 1').get() as
    | { school_days?: string }
    | undefined;
  if (!row?.school_days) {
    cachedSchoolDays = [1, 2, 3, 4, 5];
    return cachedSchoolDays;
  }
  try {
    const parsed = JSON.parse(row.school_days);
    if (Array.isArray(parsed)) {
      cachedSchoolDays = parsed.filter((d): d is number => typeof d === 'number' && d >= 0 && d <= 6);
      return cachedSchoolDays;
    }
  } catch {
    // fallback
  }
  cachedSchoolDays = [1, 2, 3, 4, 5];
  return cachedSchoolDays;
}

export interface DayScheduleStatus {
  isHoliday: boolean;
  reason: string;
  category: 'holiday' | 'off_day' | 'school_day';
}

export function getDayStatus(dateStr: string): DayScheduleStatus {
  const holidayRow = db
    .prepare('SELECT name, category FROM holidays WHERE date = ?')
    .get(dateStr) as { name: string; category: string } | undefined;

  if (holidayRow) {
    return {
      isHoliday: true,
      reason: holidayRow.name,
      category: 'holiday',
    };
  }

  const parsedDate = new Date(`${dateStr}T12:00:00Z`);
  if (!Number.isNaN(parsedDate.getTime())) {
    const weekday = parsedDate.getUTCDay();
    const activeDays = getSchoolDays();
    if (!activeDays.includes(weekday)) {
      return {
        isHoliday: true,
        reason: `Hari Non-Efektif Dapodik (${DAY_NAMES_ID[weekday]})`,
        category: 'off_day',
      };
    }
  }

  return {
    isHoliday: false,
    reason: '',
    category: 'school_day',
  };
}

export function countEffectiveSchoolDays(
  startDate: string,
  endDate: string
): { effectiveDays: number; holidayDays: number; totalCalendarDays: number; effectiveDates: string[] } {
  const start = new Date(`${startDate}T12:00:00Z`);
  const end = new Date(`${endDate}T12:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return { effectiveDays: 0, holidayDays: 0, totalCalendarDays: 0, effectiveDates: [] };
  }

  const holidayRows = db
    .prepare('SELECT date FROM holidays WHERE date >= ? AND date <= ?')
    .all(startDate, endDate) as Array<{ date: string }>;
  const holidaySet = new Set(holidayRows.map((h) => h.date));
  const activeDays = new Set(getSchoolDays());

  let effectiveDays = 0;
  let holidayDays = 0;
  let totalCalendarDays = 0;
  const effectiveDates: string[] = [];

  const cursor = new Date(start);
  while (cursor <= end && totalCalendarDays < 366) {
    totalCalendarDays++;
    const y = cursor.getUTCFullYear();
    const m = String(cursor.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cursor.getUTCDate()).padStart(2, '0');
    const dateKey = `${y}-${m}-${d}`;
    const weekday = cursor.getUTCDay();

    if (holidaySet.has(dateKey) || !activeDays.has(weekday)) {
      holidayDays++;
    } else {
      effectiveDays++;
      effectiveDates.push(dateKey);
    }

    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return { effectiveDays, holidayDays, totalCalendarDays, effectiveDates };
}

export const STUDENT_PASSWORD_DEADLINE_MS = 48 * 60 * 60 * 1000; // default 48 jam

export function getStudentPasswordDeadlineHours(): number {
  if (cachedPasswordDeadlineHours !== null) {
    return cachedPasswordDeadlineHours;
  }
  try {
    const row = db
      .prepare('SELECT password_change_deadline_hours FROM settings WHERE id = 1')
      .get() as { password_change_deadline_hours?: number } | undefined;
    const raw = row?.password_change_deadline_hours;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      cachedPasswordDeadlineHours = raw <= 0 ? 0 : Math.min(720, Math.max(1, Math.round(raw)));
      return cachedPasswordDeadlineHours;
    }
  } catch {
    // fallback to default
  }
  cachedPasswordDeadlineHours = 48;
  return cachedPasswordDeadlineHours;
}

export function getStudentPasswordDeadlineMs(): number {
  const hours = getStudentPasswordDeadlineHours();
  return hours > 0 ? hours * 60 * 60 * 1000 : 0;
}

export function formatStudentPasswordDeadlineLabel(hours = getStudentPasswordDeadlineHours()): string {
  const safeHours = Math.max(0, Math.round(Number(hours) || 0));
  if (safeHours <= 0) return 'yang ditetapkan Admin';
  if (safeHours % 24 === 0) {
    const days = safeHours / 24;
    return days <= 3 ? `${days}x24 jam (${safeHours} jam)` : `${days} hari (${safeHours} jam)`;
  }
  if (safeHours > 24) {
    const days = Math.floor(safeHours / 24);
    const rem = safeHours % 24;
    return `${days} hari ${rem} jam (${safeHours} jam)`;
  }
  return `${safeHours} jam`;
}

let lastPasswordSweepAt = 0;

export function findAndDeactivateExpiredPasswordStudents(options?: {
  studentId?: number;
  force?: boolean;
}): number[] {
  const deadlineMs = getStudentPasswordDeadlineMs();
  if (deadlineMs <= 0) {
    return [];
  }

  const nowMs = Date.now();
  const singleId = options?.studentId;
  const force = Boolean(options?.force || singleId);

  if (!force && nowMs - lastPasswordSweepAt < 15_000) {
    return [];
  }
  if (!singleId) {
    lastPasswordSweepAt = nowMs;
  }

  const rows = singleId
    ? (db
        .prepare(
          `SELECT id, first_login_at
           FROM students
           WHERE id = ?
             AND is_active = 1
             AND password_hash IS NULL
             AND pending_password_hash IS NULL
             AND first_login_at IS NOT NULL`
        )
        .all(singleId) as Array<{ id: number; first_login_at: string }>)
    : (db
        .prepare(
          `SELECT id, first_login_at
           FROM students
           WHERE is_active = 1
             AND password_hash IS NULL
             AND pending_password_hash IS NULL
             AND first_login_at IS NOT NULL`
        )
        .all() as Array<{ id: number; first_login_at: string }>);

  const expiredIds: number[] = [];
  for (const row of rows) {
    const startMs = Date.parse(row.first_login_at);
    if (Number.isFinite(startMs) && nowMs >= startMs + deadlineMs) {
      expiredIds.push(row.id);
    }
  }

  if (expiredIds.length === 0) {
    return [];
  }

  const deactivateStmt = db.prepare(
    `UPDATE students
     SET is_active = 0,
         deactivated_reason = 'auto_password_expired',
         synced_to_supabase = 0
     WHERE id = ?
       AND is_active = 1
       AND password_hash IS NULL
       AND pending_password_hash IS NULL`
  );

  const deactivatedIds: number[] = [];
  db.exec('BEGIN TRANSACTION');
  try {
    for (const id of expiredIds) {
      const info = deactivateStmt.run(id);
      if (Number(info.changes) > 0) {
        deactivatedIds.push(id);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return deactivatedIds;
}

export const AUTO_VERIFY_WINDOW_MS = 24 * 60 * 60 * 1000; // 1x24 jam

export function parseFlexibleTimestampMs(raw: string | null | undefined): number {
  if (!raw) return Number.NaN;
  const trimmed = String(raw).trim();
  if (!trimmed) return Number.NaN;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    const parsedWib = Date.parse(`${trimmed.replace(' ', 'T')}+07:00`);
    if (Number.isFinite(parsedWib)) return parsedWib;
  }
  return Date.parse(trimmed);
}

export function computeAutoVerifyIso(requestedAt: string | null | undefined): string | null {
  const reqMs = parseFlexibleTimestampMs(requestedAt);
  if (!Number.isFinite(reqMs)) return null;
  return new Date(reqMs + AUTO_VERIFY_WINDOW_MS).toISOString();
}

export function formatDeactivatedReasonLabelServer(reason: string, deadlineHours = getStudentPasswordDeadlineHours()): string {
  const clean = String(reason || '').trim();
  if (clean === 'auto_password_expired') {
    const label = deadlineHours > 0 ? formatStudentPasswordDeadlineLabel(deadlineHours) : 'yang ditentukan Admin';
    return `Dinonaktifkan otomatis karena melewati batas waktu ${label} penggantian password awal`;
  }
  if (clean === 'auto_missed_card') {
    return 'Dinonaktifkan otomatis (3x kartu RFID ketinggalan)';
  }
  if (clean === 'manual_admin' || !clean) {
    return 'Dinonaktifkan oleh Administrator sekolah';
  }
  return clean;
}

let lastAutoVerifySweepAt = 0;

export function autoVerifyExpiredStudentRequests(options?: {
  studentId?: number;
  force?: boolean;
}): { verifiedPasswordIds: number[]; reactivatedIds: number[] } {
  const nowMs = Date.now();
  const singleId = options?.studentId;
  const force = Boolean(options?.force || singleId);

  if (!force && nowMs - lastAutoVerifySweepAt < 10_000) {
    return { verifiedPasswordIds: [], reactivatedIds: [] };
  }
  if (!singleId) {
    lastAutoVerifySweepAt = nowMs;
  }

  const nowIso = new Date(nowMs).toISOString();
  const verifiedPasswordIds: number[] = [];
  const reactivatedIds: number[] = [];

  const pwRows = singleId
    ? (db
        .prepare(
          `SELECT id, pending_password_requested_at
           FROM students
           WHERE id = ?
             AND pending_password_hash IS NOT NULL
             AND pending_password_requested_at IS NOT NULL`
        )
        .all(singleId) as Array<{ id: number; pending_password_requested_at: string }>)
    : (db
        .prepare(
          `SELECT id, pending_password_requested_at
           FROM students
           WHERE pending_password_hash IS NOT NULL
             AND pending_password_requested_at IS NOT NULL`
        )
        .all() as Array<{ id: number; pending_password_requested_at: string }>);

  const duePwIds = pwRows
    .filter((r) => {
      const ms = parseFlexibleTimestampMs(r.pending_password_requested_at);
      return Number.isFinite(ms) && nowMs >= ms + AUTO_VERIFY_WINDOW_MS;
    })
    .map((r) => r.id);

  const reactRows = singleId
    ? (db
        .prepare(
          `SELECT id, reactivation_requested_at
           FROM students
           WHERE id = ?
             AND is_active = 0
             AND reactivation_requested_at IS NOT NULL`
        )
        .all(singleId) as Array<{ id: number; reactivation_requested_at: string }>)
    : (db
        .prepare(
          `SELECT id, reactivation_requested_at
           FROM students
           WHERE is_active = 0
             AND reactivation_requested_at IS NOT NULL`
        )
        .all() as Array<{ id: number; reactivation_requested_at: string }>);

  const dueReactIds = reactRows
    .filter((r) => {
      const ms = parseFlexibleTimestampMs(r.reactivation_requested_at);
      return Number.isFinite(ms) && nowMs >= ms + AUTO_VERIFY_WINDOW_MS;
    })
    .map((r) => r.id);

  if (duePwIds.length === 0 && dueReactIds.length === 0) {
    return { verifiedPasswordIds, reactivatedIds };
  }

  const promotePwStmt = db.prepare(
    `UPDATE students
     SET password_hash = pending_password_hash,
         pending_password_hash = NULL,
         pending_password_requested_at = NULL,
         password_verified_at = ?,
         synced_to_supabase = 0
     WHERE id = ? AND pending_password_hash IS NOT NULL`
  );

  const activateStuStmt = db.prepare(
    `UPDATE students
     SET is_active = 1,
         missed_card_count = 0,
         deactivated_reason = '',
         first_login_at = CASE WHEN password_hash IS NULL THEN NULL ELSE first_login_at END,
         reactivation_requested_at = NULL,
         reactivation_note = '',
         synced_to_supabase = 0
     WHERE id = ? AND is_active = 0 AND reactivation_requested_at IS NOT NULL`
  );

  db.exec('BEGIN TRANSACTION');
  try {
    for (const id of duePwIds) {
      const info = promotePwStmt.run(nowIso, id);
      if (Number(info.changes) > 0) verifiedPasswordIds.push(id);
    }
    for (const id of dueReactIds) {
      const info = activateStuStmt.run(id);
      if (Number(info.changes) > 0) reactivatedIds.push(id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { verifiedPasswordIds, reactivatedIds };
}

export interface LateDetailResult {
  lateMinutes: number;
  lateDetail: string;
}

export function formatLateDurationID(totalMinutes: number): string {
  const mins = Math.max(1, Math.round(totalMinutes));
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours > 0 && remMins > 0) {
    return `${hours} jam ${remMins} menit`;
  }
  if (hours > 0) {
    return `${hours} jam`;
  }
  return `${remMins} menit`;
}

export function computeLateDetail(
  checkInTime: string | null | undefined,
  checkInLimit: string | null | undefined
): LateDetailResult | null {
  if (!checkInTime || !checkInLimit) return null;
  const inMatch = checkInTime.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  const limMatch = checkInLimit.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!inMatch || !limMatch) return null;

  const inHour = Number(inMatch[1]);
  const inMin = Number(inMatch[2]);
  const limHour = Number(limMatch[1]);
  const limMin = Number(limMatch[2]);
  if (
    !Number.isFinite(inHour) ||
    !Number.isFinite(inMin) ||
    !Number.isFinite(limHour) ||
    !Number.isFinite(limMin)
  ) {
    return null;
  }

  const inTotalMin = inHour * 60 + inMin;
  const limTotalMin = limHour * 60 + limMin;
  if (inTotalMin <= limTotalMin) return null;

  const diffMinutes = inTotalMin - limTotalMin;
  return {
    lateMinutes: diffMinutes,
    lateDetail: formatLateDurationID(diffMinutes),
  };
}

export function stripAutoLateNotes(rawNotes: string): string {
  return rawNotes
    .replace(/\s*[·-]\s*Terlambat\s+\d+\s+(?:jam(?:\s+\d+\s+menit)?|menit)/gi, '')
    .replace(/^Terlambat\s+\d+\s+(?:jam(?:\s+\d+\s+menit)?|menit)\s*(?:[·-]\s*)?/i, '')
    .trim();
}

export function buildAttendanceNotesWithLate(
  baseNotes: string,
  status: string,
  lateDetail: string | null
): string {
  const cleaned = stripAutoLateNotes(baseNotes);
  if (status !== 'terlambat' || !lateDetail) {
    return cleaned;
  }
  const lateTag = `Terlambat ${lateDetail}`;
  if (!cleaned) return lateTag;
  return `${cleaned} · ${lateTag}`;
}

export function getCheckInLimitSetting(): string {
  const row = db.prepare('SELECT check_in_limit FROM settings WHERE id = 1').get() as
    | { check_in_limit?: string }
    | undefined;
  return row?.check_in_limit || '07:15';
}

export function withLateInfo<T extends object>(
  row: T,
  checkInLimit: string
): T & { late_minutes: number | null; late_detail: string | null } {
  const record = row as { status?: unknown; check_in_time?: unknown };
  if (record.status !== 'terlambat') {
    return { ...row, late_minutes: null, late_detail: null };
  }
  const checkInStr = typeof record.check_in_time === 'string' ? record.check_in_time : null;
  const late = computeLateDetail(checkInStr, checkInLimit);
  return {
    ...row,
    late_minutes: late?.lateMinutes ?? null,
    late_detail: late?.lateDetail ?? null,
  };
}

const STUDENT_TOKEN_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateStudentLoginTokenCode(length = 6): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += STUDENT_TOKEN_ALPHABET[crypto.randomInt(0, STUDENT_TOKEN_ALPHABET.length)];
  }
  return code;
}

export interface ActiveStudentLoginToken {
  token: string;
  date: string;
  rotated: boolean;
}

export function getActiveStudentLoginToken(options?: {
  forceRotate?: boolean;
}): ActiveStudentLoginToken {
  const { date: todayDate } = getJakartaDateTime();
  const row = db
    .prepare(
      "SELECT COALESCE(student_login_token, '') AS student_login_token, COALESCE(student_login_token_date, '') AS student_login_token_date FROM settings WHERE id = 1"
    )
    .get() as { student_login_token: string; student_login_token_date: string } | undefined;

  const existingToken = row?.student_login_token?.trim().toUpperCase() || '';
  const existingDate = row?.student_login_token_date?.trim() || '';

  if (options?.forceRotate || !existingToken || existingDate !== todayDate) {
    let nextToken = generateStudentLoginTokenCode(6);
    if (options?.forceRotate && nextToken === existingToken) {
      nextToken = generateStudentLoginTokenCode(6);
    }
    db.prepare(
      'UPDATE settings SET student_login_token = ?, student_login_token_date = ?, synced_to_supabase = 0 WHERE id = 1'
    ).run(nextToken, todayDate);
    return {
      token: nextToken,
      date: todayDate,
      rotated: true,
    };
  }

  return {
    token: existingToken,
    date: existingDate,
    rotated: false,
  };
}



