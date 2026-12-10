import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'siabsen.db');
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA temp_store = MEMORY;');
db.exec('PRAGMA cache_size = -16000;');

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
  { id: 'analytics', label: 'Analitik & Grafik', icon: 'BarChart3', visible: true, order: 8, roles: ['admin', 'piket', 'teacher'] },
  { id: 'settings', label: 'Pengaturan Absensi', icon: 'Clock', visible: true, order: 9, roles: ['admin'] },
  { id: 'supabase', label: 'Pengaturan Supabase', icon: 'Database', visible: true, order: 10, roles: ['admin'] },
  { id: 'menu-manager', label: 'Kelola Menu', icon: 'SlidersHorizontal', visible: true, order: 11, roles: ['admin'] },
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
      is_active INTEGER NOT NULL DEFAULT 1,
      missed_card_count INTEGER NOT NULL DEFAULT 0,
      deactivated_reason TEXT NOT NULL DEFAULT ''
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
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(student_id, date)
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      school_name TEXT NOT NULL,
      check_in_limit TEXT NOT NULL,
      check_out_start TEXT NOT NULL,
      device_token TEXT NOT NULL,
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
  if (!settingsCols.some((c) => c.name === 'school_days')) {
    db.exec("ALTER TABLE settings ADD COLUMN school_days TEXT NOT NULL DEFAULT '[1,2,3,4,5]'");
  }

  const studentCols = db.prepare('PRAGMA table_info(students)').all() as Array<{ name: string }>;
  if (!studentCols.some((c) => c.name === 'username')) {
    db.exec('ALTER TABLE students ADD COLUMN username TEXT NULL');
  }
  // Ensure every existing student has a default username equal to their NISN
  db.exec("UPDATE students SET username = nisn WHERE username IS NULL OR TRIM(username) = ''");
  if (!studentCols.some((c) => c.name === 'gender')) {
    db.exec("ALTER TABLE students ADD COLUMN gender TEXT NOT NULL DEFAULT 'L'");
    // Backfill known seeded female students
    db.prepare("UPDATE students SET gender = 'P' WHERE nisn IN ('0081234502', '0081234504')").run();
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
  if (!studentCols.some((c) => c.name === 'is_active')) {
    db.exec('ALTER TABLE students ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1');
  }
  if (!studentCols.some((c) => c.name === 'missed_card_count')) {
    db.exec('ALTER TABLE students ADD COLUMN missed_card_count INTEGER NOT NULL DEFAULT 0');
  }
  if (!studentCols.some((c) => c.name === 'deactivated_reason')) {
    db.exec("ALTER TABLE students ADD COLUMN deactivated_reason TEXT NOT NULL DEFAULT ''");
  }

  const attendanceCols = db.prepare('PRAGMA table_info(attendance_logs)').all() as Array<{ name: string }>;
  if (!attendanceCols.some((c) => c.name === 'card_issue_reason')) {
    db.exec("ALTER TABLE attendance_logs ADD COLUMN card_issue_reason TEXT NOT NULL DEFAULT ''");
  }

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

  // Safe migration: ensure users table has phone column for WhatsApp Wali Kelas
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'phone')) {
    db.exec("ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
  }

  // Seed settings row
  const existingSettings = db.prepare('SELECT id, menu_config FROM settings WHERE id = 1').get() as
    | { id: number; menu_config?: string }
    | undefined;
  if (!existingSettings) {
    const generatedDeviceToken = crypto.randomBytes(16).toString('hex');
    db.prepare(
      'INSERT INTO settings (id, school_name, check_in_limit, check_out_start, device_token, menu_config, school_days) VALUES (1, ?, ?, ?, ?, ?, ?)'
    ).run(
      'SMAN 1 Lumbung',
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

      if (mutated) {
        db.prepare('UPDATE settings SET menu_config = ? WHERE id = 1').run(JSON.stringify(nextItems));
      }
    } catch {
      // ignore invalid JSON
    }
  }

  const isFreshDatabase = !existingSettings;

  // Seed default school announcements only on first-run empty database
  if (isFreshDatabase) {
    const announcementCount = (
      db.prepare('SELECT COUNT(*) as count FROM announcements').get() as { count: number }
    ).count;
    if (announcementCount === 0) {
    const nowInfo = getJakartaDateTime();
    const nowStamp = `${nowInfo.date} ${nowInfo.time}`;
    const insertAnnouncement = db.prepare(
      'INSERT INTO announcements (title, content, category, is_active, created_by_name, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)'
    );
    insertAnnouncement.run(
      'Pengumpulan Laporan Proyek P5 & Konsultasi Wali Kelas',
      'Batas akhir pengumpulan laporan proyek P5 dilaksanakan Jumat pukul 14:00 WIB melalui wali kelas masing-masing. Pastikan kehadiran minimal 90% terpenuhi menjelang penilaian akhir semester.',
      'akademik',
      'Administrator SMAN 1 Lumbung',
      nowStamp,
      nowStamp
    );
    insertAnnouncement.run(
      'Upacara Bendera & Pemeriksaan Kerapihan Seragam Hari Senin',
      'Seluruh siswa SMAN 1 Lumbung wajib hadir sebelum pukul 07:00 WIB dengan seragam putih abu-abu lengkap, atribut dasi, topi, serta membawa kartu RFID aktif untuk absensi di gerbang utama.',
      'penting',
      'Administrator SMAN 1 Lumbung',
      nowStamp,
      nowStamp
    );
  }

  // Seed default Dapodik / National holidays if empty
  const holidayCount = (db.prepare('SELECT COUNT(*) as count FROM holidays').get() as { count: number }).count;
  if (holidayCount === 0) {
    const insertHoliday = db.prepare('INSERT OR IGNORE INTO holidays (date, name, category) VALUES (?, ?, ?)');
    insertHoliday.run('2026-12-25', 'Hari Raya Natal', 'nasional');
    insertHoliday.run('2026-12-26', 'Cuti Bersama & Libur Akhir Semester Dapodik', 'dapodik');
  }

  // Seed classes & 12 realistic students (mix of L & P) so Top 10 ranking + student portal work richly
  const classCount = (db.prepare('SELECT COUNT(*) as count FROM classes').get() as { count: number }).count;
  const studentCount = (db.prepare('SELECT COUNT(*) as count FROM students').get() as { count: number }).count;

  if (classCount === 0) {
    const insertClass = db.prepare('INSERT INTO classes (class_name, homeroom_teacher_id) VALUES (?, ?)');
    insertClass.run('X IPA 1', null);
    insertClass.run('X IPS 1', null);
    insertClass.run('XI IPA 1', null);
  }

  // Ensure default homeroom teachers exist with WhatsApp numbers and are linked to unassigned seed classes
  const seedHomerooms = [
    {
      className: 'X IPA 1',
      name: 'Budi Santoso, S.Pd (Wali Kelas)',
      email: 'demo.guru@sman1lumbung.sch.id',
      phone: '081223344551',
    },
    {
      className: 'X IPS 1',
      name: 'Dewi Lestari, S.Pd',
      email: 'dewi.wali@sman1lumbung.sch.id',
      phone: '081223344552',
    },
    {
      className: 'XI IPA 1',
      name: 'Agus Hermawan, M.Pd',
      email: 'agus.wali@sman1lumbung.sch.id',
      phone: '081223344553',
    },
  ];

  for (const hr of seedHomerooms) {
    let teacher = db
      .prepare('SELECT id, phone FROM users WHERE LOWER(email) = ?')
      .get(hr.email) as { id: number; phone: string } | undefined;

    if (!teacher) {
      const randomSecret = crypto.randomBytes(24).toString('hex');
      const inserted = db
        .prepare('INSERT INTO users (name, email, password_hash, role, phone) VALUES (?, ?, ?, ?, ?)')
        .run(hr.name, hr.email, hashPassword(randomSecret), 'teacher', hr.phone);
      teacher = { id: Number(inserted.lastInsertRowid), phone: hr.phone };
    } else if (!teacher.phone) {
      db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(hr.phone, teacher.id);
    }

    db.prepare(
      'UPDATE classes SET homeroom_teacher_id = ? WHERE class_name = ? AND homeroom_teacher_id IS NULL'
    ).run(teacher.id, hr.className);
  }

  const ensureClassId = (className: string): number => {
    const found = db.prepare('SELECT id FROM classes WHERE class_name = ?').get(className) as
      | { id: number }
      | undefined;
    if (found) return found.id;
    const inserted = db.prepare('INSERT INTO classes (class_name, homeroom_teacher_id) VALUES (?, NULL)').run(className);
    return Number(inserted.lastInsertRowid);
  };

  if (studentCount === 0) {
    const class1Id = ensureClassId('X IPA 1');
    const class2Id = ensureClassId('X IPS 1');
    const class3Id = ensureClassId('XI IPA 1');

    const studentsSeed: Array<{
      nisn: string;
      fullName: string;
      gender: 'L' | 'P';
      classId: number;
      rfidUid: string;
      phone: string;
      baseCheckIn: string;
      lateOffsets: number[];
      absentOffsets: Array<{ offset: number; status: 'izin' | 'sakit' | 'alpa'; note: string }>;
      checkedInToday: boolean;
      todayTime?: string;
      todayStatus?: 'hadir' | 'terlambat';
    }> = [
      {
        nisn: '0081234501',
        fullName: 'Ahmad Fauzan Ramadhan',
        gender: 'L',
        classId: class1Id,
        rfidUid: 'A1B2C3D4',
        phone: '081234567801',
        baseCheckIn: '06:52:10',
        lateOffsets: [],
        absentOffsets: [],
        checkedInToday: true,
        todayTime: '06:58:12',
        todayStatus: 'hadir',
      },
      {
        nisn: '0081234502',
        fullName: 'Siti Nurhaliza Putri',
        gender: 'P',
        classId: class1Id,
        rfidUid: 'B2C3D4E5',
        phone: '081234567802',
        baseCheckIn: '06:56:30',
        lateOffsets: [],
        absentOffsets: [],
        checkedInToday: true,
        todayTime: '07:02:44',
        todayStatus: 'hadir',
      },
      {
        nisn: '0081234503',
        fullName: 'Dimas Pratama Wijaya',
        gender: 'L',
        classId: class1Id,
        rfidUid: 'C3D4E5F6',
        phone: '081234567803',
        baseCheckIn: '07:19:45',
        lateOffsets: [1, 3, 4],
        absentOffsets: [{ offset: 2, status: 'izin', note: 'Lomba OSN Kabupaten' }],
        checkedInToday: false,
      },
      {
        nisn: '0081234504',
        fullName: 'Nadia Kusuma Wardani',
        gender: 'P',
        classId: class2Id,
        rfidUid: 'D4E5F6A1',
        phone: '081234567804',
        baseCheckIn: '07:02:11',
        lateOffsets: [0],
        absentOffsets: [],
        checkedInToday: true,
        todayTime: '07:24:18',
        todayStatus: 'terlambat',
      },
      {
        nisn: '0081234505',
        fullName: 'Rizky Aditya Maulana',
        gender: 'L',
        classId: class2Id,
        rfidUid: 'E5F6A1B2',
        phone: '081234567805',
        baseCheckIn: '07:10:02',
        lateOffsets: [],
        absentOffsets: [{ offset: 1, status: 'sakit', note: 'Surat keterangan dokter' }],
        checkedInToday: false,
      },
      {
        nisn: '0081234506',
        fullName: 'Aisyah Rahmawati Azzahra',
        gender: 'P',
        classId: class3Id,
        rfidUid: 'F6A1B2C3',
        phone: '081234567806',
        baseCheckIn: '06:48:25',
        lateOffsets: [],
        absentOffsets: [],
        checkedInToday: true,
        todayTime: '06:49:15',
        todayStatus: 'hadir',
      },
      {
        nisn: '0081234507',
        fullName: 'Muhammad Rafli Saputra',
        gender: 'L',
        classId: class3Id,
        rfidUid: 'A2B3C4D5',
        phone: '081234567807',
        baseCheckIn: '06:59:18',
        lateOffsets: [],
        absentOffsets: [],
        checkedInToday: true,
        todayTime: '06:59:05',
        todayStatus: 'hadir',
      },
      {
        nisn: '0081234508',
        fullName: 'Zahra Amelia Kartika',
        gender: 'P',
        classId: class1Id,
        rfidUid: 'B3C4D5E6',
        phone: '081234567808',
        baseCheckIn: '07:01:40',
        lateOffsets: [],
        absentOffsets: [],
        checkedInToday: true,
        todayTime: '07:03:20',
        todayStatus: 'hadir',
      },
      {
        nisn: '0081234509',
        fullName: 'Fajar Nugroho Hidayat',
        gender: 'L',
        classId: class3Id,
        rfidUid: 'C4D5E6F7',
        phone: '081234567809',
        baseCheckIn: '07:05:12',
        lateOffsets: [4],
        absentOffsets: [],
        checkedInToday: true,
        todayTime: '07:05:50',
        todayStatus: 'hadir',
      },
      {
        nisn: '0081234510',
        fullName: 'Salma Khairunnisa',
        gender: 'P',
        classId: class2Id,
        rfidUid: 'D5E6F7A8',
        phone: '081234567810',
        baseCheckIn: '07:07:33',
        lateOffsets: [3],
        absentOffsets: [],
        checkedInToday: true,
        todayTime: '07:08:10',
        todayStatus: 'hadir',
      },
      {
        nisn: '0081234511',
        fullName: 'Bagas Prakoso Santoso',
        gender: 'L',
        classId: class2Id,
        rfidUid: 'E6F7A8B9',
        phone: '081234567811',
        baseCheckIn: '07:11:20',
        lateOffsets: [2, 5],
        absentOffsets: [{ offset: 3, status: 'izin', note: 'Keperluan keluarga' }],
        checkedInToday: true,
        todayTime: '07:12:40',
        todayStatus: 'hadir',
      },
      {
        nisn: '0081234512',
        fullName: 'Dewi Anggraini Lestari',
        gender: 'P',
        classId: class3Id,
        rfidUid: 'F7A8B9C0',
        phone: '081234567812',
        baseCheckIn: '07:06:05',
        lateOffsets: [1],
        absentOffsets: [],
        checkedInToday: true,
        todayTime: '07:06:30',
        todayStatus: 'hadir',
      },
    ];

    const insertStudent = db.prepare(
      'INSERT OR IGNORE INTO students (nisn, full_name, gender, class_id, rfid_uid, parent_phone) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const findStudentId = db.prepare('SELECT id FROM students WHERE nisn = ?');
    const insertLog = db.prepare(
      'INSERT OR IGNORE INTO attendance_logs (student_id, date, check_in_time, check_out_time, status, notes) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const insertTapEvent = db.prepare(
      'INSERT INTO tap_events (rfid_uid, student_id, student_name, class_name, action, status, attendance_status, message, tap_time, tap_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const existingTapCount = (
      db.prepare('SELECT COUNT(*) as count FROM tap_events').get() as { count: number }
    ).count;

    const todayInfo = getJakartaDateTime();
    const classNameById = new Map<number, string>([
      [class1Id, 'X IPA 1'],
      [class2Id, 'X IPS 1'],
      [class3Id, 'XI IPA 1'],
    ]);

    for (const s of studentsSeed) {
      insertStudent.run(s.nisn, s.fullName, s.gender, s.classId, s.rfidUid, s.phone);
      const stuRow = findStudentId.get(s.nisn) as { id: number } | undefined;
      if (!stuRow) continue;

      if (s.checkedInToday && s.todayTime && s.todayStatus) {
        insertLog.run(stuRow.id, todayInfo.date, s.todayTime, null, s.todayStatus, 'Tap RFID Gerbang Utama');
        if (existingTapCount === 0) {
          insertTapEvent.run(
            s.rfidUid,
            stuRow.id,
            s.fullName,
            classNameById.get(s.classId) || '-',
            'check_in',
            'success',
            s.todayStatus,
            s.todayStatus === 'terlambat' ? 'Absen masuk terlambat' : 'Absen masuk berhasil',
            s.todayTime,
            todayInfo.date
          );
        }
      }

      // Seed past 10 calendar days (skipping non-school days via getDayStatus)
      for (let offset = 1; offset <= 10; offset++) {
        const past = new Date(Date.now() - offset * 86400000);
        const pastStr = getJakartaDateTime(past).date;
        if (getDayStatus(pastStr).isHoliday) continue;

        const absentSpec = s.absentOffsets.find((a) => a.offset === offset);
        if (absentSpec) {
          insertLog.run(stuRow.id, pastStr, null, null, absentSpec.status, absentSpec.note);
        } else if (s.lateOffsets.includes(offset)) {
          insertLog.run(stuRow.id, pastStr, '07:22:15', '14:17:10', 'terlambat', 'Tap RFID Gerbang Utama');
        } else {
          insertLog.run(stuRow.id, pastStr, s.baseCheckIn, '14:15:22', 'hadir', 'Tap RFID Gerbang Utama');
        }
      }
    }
    }
  }
}

const DAY_NAMES_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

let cachedSchoolDays: number[] | null = null;

export function invalidateScheduleCache(): void {
  cachedSchoolDays = null;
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

