import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Client as PgClient } from 'pg';
import { db, getJakartaDateTime, invalidateScheduleCache } from './db.ts';

function readTrimmedServerEnv(keys: string[]): string {
  for (const key of keys) {
    const raw = process.env[key];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
  }
  return '';
}

const supabaseUrl = readTrimmedServerEnv([
  'SUPABASE_URL',
  'VITE_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
]);

const serviceRoleKey = readTrimmedServerEnv([
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SECRET_KEY',
]);

const fallbackPublicKey = readTrimmedServerEnv([
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_ANON_KEY',
  'VITE_SUPABASE_PUBLISHABLE_KEY',
  'VITE_SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
]);

const isUsingServiceRoleKey = serviceRoleKey.length > 0;
const supabaseKey = isUsingServiceRoleKey ? serviceRoleKey : fallbackPublicKey;

const missingVars: string[] = [];
if (!supabaseUrl) {
  missingVars.push('SUPABASE_URL (atau VITE_SUPABASE_URL)');
}
if (!supabaseKey) {
  missingVars.push('SUPABASE_SERVICE_ROLE_KEY (atau SUPABASE_ANON_KEY)');
}

if (missingVars.length > 0) {
  console.error(
    `[Supabase Server] Variabel environment belum diisi: ${missingVars.join(', ')}. ` +
      'Periksa file .env dan pastikan tidak ada spasi di awal/akhir nilai.'
  );
} else if (!isUsingServiceRoleKey && process.env.NODE_ENV === 'production') {
  console.warn(
    '[Supabase Security] Disarankan menggunakan SUPABASE_SERVICE_ROLE_KEY (server-only) di environment production Hostinger ' +
      'serta menjalankan schema.production-rls.sql agar akses anon langsung ke tabel database ditutup.'
  );
}

export const isServerSupabaseConfigured = Boolean(supabaseUrl && supabaseKey);

export const serverSupabase: SupabaseClient | null = isServerSupabaseConfigured
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    })
  : null;

export const MANAGED_SUPABASE_TABLES = [
  {
    name: 'users',
    label: 'Akun Staf & User',
    description: 'Administrator, Guru Piket, dan Wali Kelas',
    requiredColumns: ['id', 'name', 'email', 'password_hash', 'role', 'phone'],
  },
  {
    name: 'kelas',
    label: 'Data Kelas',
    description: 'Daftar rombongan belajar & wali kelas',
    requiredColumns: ['id', 'nama_kelas', 'wali_kelas_email'],
  },
  {
    name: 'siswa',
    label: 'Data Siswa',
    description: 'Biodata siswa, NISN, username, password, dan kartu RFID',
    requiredColumns: [
      'id',
      'nisn',
      'username',
      'nama',
      'jenis_kelamin',
      'kelas',
      'rfid_uid',
      'no_hp_ortu',
      'password_hash',
      'aktif',
      'kartu_ketinggalan_count',
      'alasan_nonaktif',
      'reactivation_requested_at',
      'reactivation_note',
    ],
  },
  {
    name: 'absensi',
    label: 'Riwayat Absensi',
    description: 'Log absensi masuk/pulang harian siswa',
    requiredColumns: [
      'id',
      'siswa_id',
      'tanggal',
      'jam_masuk',
      'jam_pulang',
      'status',
      'keterangan_kartu',
      'keterangan',
    ],
  },
  {
    name: 'pengumuman',
    label: 'Pengumuman Sekolah',
    description: 'Informasi dan pengumuman resmi sekolah',
    requiredColumns: ['id', 'judul', 'isi', 'kategori', 'aktif', 'dibuat_oleh'],
  },
  {
    name: 'hari_libur',
    label: 'Hari Libur Sekolah',
    description: 'Kalender hari libur nasional, sekolah & Dapodik',
    requiredColumns: ['id', 'tanggal', 'nama', 'kategori'],
  },
  {
    name: 'pengaturan',
    label: 'Pengaturan Absensi',
    description: 'Nama sekolah, alamat, footer, jam masuk/pulang & hari efektif',
    requiredColumns: [
      'id',
      'nama_sekolah',
      'alamat_sekolah',
      'created_by',
      'batas_jam_masuk',
      'mulai_jam_pulang',
      'hari_sekolah',
      'student_idle_timeout_minutes',
      'password_change_deadline_hours',
    ],
  },
] as const;

export type ManagedTableName = (typeof MANAGED_SUPABASE_TABLES)[number]['name'];

export interface SyncActivityLog {
  id: string;
  timestamp: string;
  table: string;
  action: 'upsert' | 'delete' | 'schema' | 'migrate' | 'pull';
  ok: boolean;
  detail: string;
}

const recentSyncLogs: SyncActivityLog[] = [];
const MAX_SYNC_LOGS = 20;

function recordSyncLog(
  table: string,
  action: SyncActivityLog['action'],
  ok: boolean,
  detail: string
): void {
  const now = getJakartaDateTime();
  recentSyncLogs.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: `${now.date} ${now.time} WIB`,
    table,
    action,
    ok,
    detail,
  });
  if (recentSyncLogs.length > MAX_SYNC_LOGS) {
    recentSyncLogs.length = MAX_SYNC_LOGS;
  }
}

export function getRecentSyncLogs(): SyncActivityLog[] {
  return [...recentSyncLogs];
}

export function getSupabaseSchemaSql(): string {
  const schemaPath = path.resolve(process.cwd(), 'schema.sql');
  const baseSql = fs.existsSync(schemaPath)
    ? fs.readFileSync(schemaPath, 'utf8')
    : '-- schema.sql tidak ditemukan';

  if (isUsingServiceRoleKey) {
    const rlsHardeningPath = path.resolve(process.cwd(), 'schema.production-rls.sql');
    if (fs.existsSync(rlsHardeningPath)) {
      return `${baseSql}\n\n${fs.readFileSync(rlsHardeningPath, 'utf8')}`;
    }
  }
  return baseSql;
}

export function getSupabasePublicConfigInfo(): {
  configured: boolean;
  projectUrl: string;
  projectRef: string;
  keyPrefix: string;
  keyFormat: 'service_role' | 'publishable' | 'anon' | 'missing';
} {
  let projectRef = '';
  try {
    if (supabaseUrl) {
      const parsed = new URL(supabaseUrl);
      projectRef = parsed.hostname.split('.')[0] || '';
    }
  } catch {
    projectRef = '';
  }

  let keyFormat: 'service_role' | 'publishable' | 'anon' | 'missing' = 'missing';
  if (isUsingServiceRoleKey) {
    keyFormat = 'service_role';
  } else if (supabaseKey.startsWith('sb_publishable_')) {
    keyFormat = 'publishable';
  } else if (supabaseKey.length > 0) {
    keyFormat = 'anon';
  }

  // Never expose any prefix characters of server-side service_role/secret keys
  const keyPrefix = isUsingServiceRoleKey
    ? '•••••••••••••••• (Server-Only)'
    : supabaseKey
      ? `${supabaseKey.slice(0, Math.min(18, supabaseKey.length))}...`
      : '';

  return {
    configured: isServerSupabaseConfigured,
    projectUrl: supabaseUrl,
    projectRef,
    keyPrefix,
    keyFormat,
  };
}

/**
 * Validate a user-supplied Supabase PostgreSQL connection string strictly to prevent SSRF.
 * Only allows postgres:// or postgresql:// targeting *.supabase.co or *.supabase.com.
 */
export function validateSupabasePostgresUri(rawInput: unknown): {
  valid: boolean;
  uri?: string;
  host?: string;
  error?: string;
} {
  if (typeof rawInput !== 'string') {
    return { valid: false, error: 'Connection string PostgreSQL Supabase wajib diisi.' };
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { valid: false, error: 'Connection string PostgreSQL Supabase tidak boleh kosong.' };
  }
  if (trimmed.length > 1000) {
    return { valid: false, error: 'Connection string terlalu panjang.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error:
        'Format connection string tidak valid. Contoh: postgresql://postgres:[PASSWORD]@db.<project-ref>.supabase.co:5432/postgres',
    };
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    return {
      valid: false,
      error: 'Protokol wajib menggunakan postgres:// atau postgresql://.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  const hasSafeHostnameChars = /^[a-z0-9.-]+$/.test(host) && !host.includes('..');
  const isAllowedSupabaseHost =
    hasSafeHostnameChars &&
    ((host.endsWith('.supabase.co') && host.length > '.supabase.co'.length) ||
      (host.endsWith('.supabase.com') && host.length > '.supabase.com'.length));

  if (!isAllowedSupabaseHost) {
    return {
      valid: false,
      error:
        'Demi keamanan jaringan, hanya host resmi Supabase (*.supabase.co atau *.supabase.com) yang diizinkan.',
    };
  }

  if (!parsed.username || !parsed.password) {
    return {
      valid: false,
      error: 'Username dan password database Supabase wajib disertakan pada connection string.',
    };
  }

  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      return { valid: false, error: 'Port PostgreSQL tidak valid.' };
    }
  }

  return { valid: true, uri: trimmed, host };
}

/**
 * Lightweight keep-alive check executing minimal query: SELECT id FROM siswa LIMIT 1
 */
export async function pingSupabaseHealth(): Promise<{
  reachable: boolean;
  schemaReady: boolean;
  errorCode?: string;
}> {
  if (!serverSupabase) {
    return { reachable: false, schemaReady: false, errorCode: 'MISSING_ENV' };
  }

  try {
    const { error } = await serverSupabase.from('siswa').select('id').limit(1);
    if (!error) {
      return { reachable: true, schemaReady: true };
    }
    if (error.code === 'PGRST205') {
      return { reachable: true, schemaReady: false, errorCode: error.code };
    }
    return { reachable: false, schemaReady: false, errorCode: error.code || 'SUPABASE_ERROR' };
  } catch {
    return { reachable: false, schemaReady: false, errorCode: 'NETWORK_ERROR' };
  }
}

export interface SupabaseTableStatus {
  name: ManagedTableName;
  label: string;
  description: string;
  exists: boolean;
  rowCount: number | null;
  missingColumns: string[];
  errorCode?: string;
}

export interface SupabaseSchemaUpdateItem {
  id: string;
  type: 'create_table' | 'add_column';
  table: ManagedTableName;
  column?: string;
  label: string;
  detail: string;
}

export interface SupabaseDataUpdateItem {
  table: ManagedTableName;
  label: string;
  localCount: number;
  supabaseCount: number | null;
  pendingCount: number;
  status: 'synced' | 'pending' | 'table_missing';
  sampleItems: string[];
}

export async function getSupabaseDetailedStatus(): Promise<{
  config: ReturnType<typeof getSupabasePublicConfigInfo>;
  reachable: boolean;
  allTablesReady: boolean;
  tables: SupabaseTableStatus[];
  schemaUpdates: SupabaseSchemaUpdateItem[];
  dataUpdates: SupabaseDataUpdateItem[];
  totalPendingSchemaUpdates: number;
  totalPendingDataRows: number;
  recentSyncLogs: SyncActivityLog[];
  localCounts: {
    users: number;
    classes: number;
    students: number;
    announcements: number;
    attendanceLast31Days: number;
    attendanceAll: number;
    tapEvents: number;
    holidays: number;
    settings: number;
  };
  localInitialUsers: Array<{ id: number; name: string; email: string; role: string }>;
}> {
  const config = getSupabasePublicConfigInfo();

  const localCounts = {
    users: (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c,
    classes: (db.prepare('SELECT COUNT(*) as c FROM classes').get() as { c: number }).c,
    students: (db.prepare('SELECT COUNT(*) as c FROM students').get() as { c: number }).c,
    announcements: (db.prepare('SELECT COUNT(*) as c FROM announcements').get() as { c: number }).c,
    attendanceLast31Days: (
      db
        .prepare("SELECT COUNT(*) as c FROM attendance_logs WHERE date >= date('now', '-31 days')")
        .get() as { c: number }
    ).c,
    attendanceAll: (db.prepare('SELECT COUNT(*) as c FROM attendance_logs').get() as { c: number }).c,
    tapEvents: (db.prepare('SELECT COUNT(*) as c FROM tap_events').get() as { c: number }).c,
    holidays: (db.prepare('SELECT COUNT(*) as c FROM holidays').get() as { c: number }).c,
    settings: (db.prepare('SELECT COUNT(*) as c FROM settings').get() as { c: number }).c,
  };

  const localInitialUsers = db
    .prepare('SELECT id, name, email, role FROM users ORDER BY id ASC LIMIT 25')
    .all() as Array<{ id: number; name: string; email: string; role: string }>;

  if (!serverSupabase) {
    return {
      config,
      reachable: false,
      allTablesReady: false,
      tables: MANAGED_SUPABASE_TABLES.map((t) => ({
        name: t.name,
        label: t.label,
        description: t.description,
        exists: false,
        rowCount: null,
        missingColumns: [],
        errorCode: 'MISSING_ENV',
      })),
      schemaUpdates: [],
      dataUpdates: [],
      totalPendingSchemaUpdates: 0,
      totalPendingDataRows: 0,
      recentSyncLogs: getRecentSyncLogs(),
      localCounts,
      localInitialUsers,
    };
  }

  let reachable = false;
  const schemaUpdates: SupabaseSchemaUpdateItem[] = [];

  // 1. Inspect every managed table & detect missing columns cleanly (zero row data transferred)
  const tables: SupabaseTableStatus[] = await Promise.all(
    MANAGED_SUPABASE_TABLES.map(async (table) => {
      try {
        const { count, error } = await serverSupabase
          .from(table.name)
          .select('id', { count: 'exact' })
          .limit(1);

        if (!error) {
          reachable = true;
          // Check required columns with minimal 1-row query (HEAD masks 404 on some PostgREST builds)
          const missingColumns: string[] = [];
          const { error: colsErr } = await serverSupabase
            .from(table.name)
            .select(table.requiredColumns.join(','))
            .limit(1);

          if (colsErr) {
            // Probe individually only when combined column check fails
            for (const col of table.requiredColumns) {
              const { error: singleErr } = await serverSupabase
                .from(table.name)
                .select(col)
                .limit(1);
              if (singleErr) {
                missingColumns.push(col);
              }
            }
          }

          return {
            name: table.name,
            label: table.label,
            description: table.description,
            exists: true,
            rowCount: typeof count === 'number' ? count : 0,
            missingColumns,
          };
        }

        if (error.code === 'PGRST205') {
          reachable = true;
          return {
            name: table.name,
            label: table.label,
            description: table.description,
            exists: false,
            rowCount: null,
            missingColumns: [],
            errorCode: 'PGRST205',
          };
        }

        return {
          name: table.name,
          label: table.label,
          description: table.description,
          exists: false,
          rowCount: null,
          missingColumns: [],
          errorCode: error.code || 'SUPABASE_ERROR',
        };
      } catch {
        return {
          name: table.name,
          label: table.label,
          description: table.description,
          exists: false,
          rowCount: null,
          missingColumns: [],
          errorCode: 'NETWORK_ERROR',
        };
      }
    })
  );

  for (const t of tables) {
    if (!t.exists) {
      schemaUpdates.push({
        id: `create-${t.name}`,
        type: 'create_table',
        table: t.name,
        label: `Buat Tabel Baru: public.${t.name}`,
        detail: `${t.label} (${t.description}) belum ada di Supabase.`,
      });
    } else if (t.missingColumns.length > 0) {
      for (const col of t.missingColumns) {
        schemaUpdates.push({
          id: `alter-${t.name}-${col}`,
          type: 'add_column',
          table: t.name,
          column: col,
          label: `Tambah Kolom: public.${t.name}.${col}`,
          detail: `Kolom "${col}" dibutuhkan untuk sinkronisasi penuh fitur terbaru.`,
        });
      }
    }
  }

  // 2. Detect pending data diffs bidirectionally between Local SQLite & Supabase
  const tableMap = new Map(tables.map((t) => [t.name, t]));
  const dataUpdates: SupabaseDataUpdateItem[] = [];

  // 2a. Users diff (compare by lowercase email + synced_to_supabase)
  {
    const sbTable = tableMap.get('users');
    const localUsers = db
      .prepare('SELECT name, email, role, synced_to_supabase FROM users ORDER BY id ASC')
      .all() as Array<{ name: string; email: string; role: string; synced_to_supabase: number }>;
    if (!sbTable?.exists) {
      dataUpdates.push({
        table: 'users',
        label: 'Akun Staf & User',
        localCount: localUsers.length,
        supabaseCount: null,
        pendingCount: localUsers.length,
        status: 'table_missing',
        sampleItems: localUsers.slice(0, 5).map((u) => `${u.name} (${u.email})`),
      });
    } else {
      const { data: sbUsers } = await serverSupabase.from('users').select('name, email, role').limit(1000);
      const sbEmailRole = new Map(
        (sbUsers || []).map((u) => [String(u.email || '').toLowerCase(), String(u.role || '')])
      );
      const localEmailSet = new Set(localUsers.map((u) => u.email.toLowerCase()));
      const pendingUp = localUsers.filter(
        (u) => !sbEmailRole.has(u.email.toLowerCase()) || u.synced_to_supabase === 0
      );
      const pendingDown = (sbUsers || []).filter(
        (u) => !localEmailSet.has(String(u.email || '').toLowerCase())
      );
      const pendingCount = pendingUp.length + pendingDown.length;
      const samples = [
        ...pendingUp.slice(0, 3).map((u) => `Kirim: ${u.name} (${u.email})`),
        ...pendingDown.slice(0, 3).map((u) => `Tarik: ${String(u.name || u.email)}`),
      ];
      dataUpdates.push({
        table: 'users',
        label: 'Akun Staf & User',
        localCount: localUsers.length,
        supabaseCount: sbTable.rowCount ?? (sbUsers?.length ?? 0),
        pendingCount,
        status: pendingCount > 0 ? 'pending' : 'synced',
        sampleItems: samples,
      });
    }
  }

  // 2b. Kelas diff (compare by nama_kelas + synced_to_supabase)
  {
    const sbTable = tableMap.get('kelas');
    const localClasses = db
      .prepare('SELECT class_name, synced_to_supabase FROM classes ORDER BY class_name ASC')
      .all() as Array<{ class_name: string; synced_to_supabase: number }>;
    if (!sbTable?.exists) {
      dataUpdates.push({
        table: 'kelas',
        label: 'Data Kelas',
        localCount: localClasses.length,
        supabaseCount: null,
        pendingCount: localClasses.length,
        status: 'table_missing',
        sampleItems: localClasses.slice(0, 5).map((c) => c.class_name),
      });
    } else {
      const { data: sbClasses } = await serverSupabase.from('kelas').select('nama_kelas').limit(1000);
      const sbSet = new Set((sbClasses || []).map((c) => String(c.nama_kelas || '').toLowerCase()));
      const localSet = new Set(localClasses.map((c) => c.class_name.toLowerCase()));
      const pendingUp = localClasses.filter(
        (c) => !sbSet.has(c.class_name.toLowerCase()) || c.synced_to_supabase === 0
      );
      const pendingDown = (sbClasses || []).filter(
        (c) => !localSet.has(String(c.nama_kelas || '').toLowerCase())
      );
      const pendingCount = pendingUp.length + pendingDown.length;
      const samples = [
        ...pendingUp.slice(0, 3).map((c) => `Kirim: ${c.class_name}`),
        ...pendingDown.slice(0, 3).map((c) => `Tarik: ${String(c.nama_kelas || '')}`),
      ];
      dataUpdates.push({
        table: 'kelas',
        label: 'Data Kelas',
        localCount: localClasses.length,
        supabaseCount: sbTable.rowCount ?? (sbClasses?.length ?? 0),
        pendingCount,
        status: pendingCount > 0 ? 'pending' : 'synced',
        sampleItems: samples,
      });
    }
  }

  // 2c. Siswa diff (compare by nisn + synced_to_supabase bidirectionally)
  {
    const sbTable = tableMap.get('siswa');
    const localStudents = db
      .prepare('SELECT nisn, full_name, synced_to_supabase FROM students ORDER BY id DESC')
      .all() as Array<{ nisn: string; full_name: string; synced_to_supabase: number }>;
    if (!sbTable?.exists) {
      dataUpdates.push({
        table: 'siswa',
        label: 'Data Siswa',
        localCount: localStudents.length,
        supabaseCount: null,
        pendingCount: localStudents.length,
        status: 'table_missing',
        sampleItems: localStudents.slice(0, 5).map((s) => `${s.full_name} (${s.nisn})`),
      });
    } else {
      const sbNisnRows: Array<{ nisn: string; nama?: string }> = [];
      for (let from = 0; from < 10000; from += 1000) {
        const { data: chunk } = await serverSupabase
          .from('siswa')
          .select('nisn, nama')
          .range(from, from + 999);
        if (!chunk || chunk.length === 0) break;
        sbNisnRows.push(...chunk);
        if (chunk.length < 1000) break;
      }
      const sbSet = new Set(sbNisnRows.map((s) => String(s.nisn || '')));
      const localSet = new Set(localStudents.map((s) => s.nisn));
      const pendingUp = localStudents.filter((s) => !sbSet.has(s.nisn) || s.synced_to_supabase === 0);
      const pendingDown = sbNisnRows.filter((s) => !localSet.has(String(s.nisn || '')));
      const pendingCount = pendingUp.length + pendingDown.length;
      const samples = [
        ...pendingUp.slice(0, 3).map((s) => `Kirim: ${s.full_name} (${s.nisn})`),
        ...pendingDown.slice(0, 3).map((s) => `Tarik: ${String(s.nama || s.nisn)} (${s.nisn})`),
      ];
      dataUpdates.push({
        table: 'siswa',
        label: 'Data Siswa',
        localCount: localStudents.length,
        supabaseCount: sbTable.rowCount ?? sbNisnRows.length,
        pendingCount,
        status: pendingCount > 0 ? 'pending' : 'synced',
        sampleItems: samples,
      });
    }
  }

  // 2d. Absensi diff (bidirectional count/dirty awareness)
  {
    const sbTable = tableMap.get('absensi');
    const local31 = localCounts.attendanceLast31Days;
    const localAllCount = (db.prepare('SELECT COUNT(*) as c FROM attendance_logs').get() as { c: number }).c;
    const dirtyAttendanceCount = (
      db.prepare('SELECT COUNT(*) as c FROM attendance_logs WHERE synced_to_supabase = 0').get() as { c: number }
    ).c;
    if (!sbTable?.exists) {
      dataUpdates.push({
        table: 'absensi',
        label: 'Riwayat Absensi (31 Hari)',
        localCount: local31,
        supabaseCount: null,
        pendingCount: local31,
        status: 'table_missing',
        sampleItems: local31 > 0 ? [`${local31} catatan absensi 31 hari terakhir`] : [],
      });
    } else {
      const sbCount = sbTable.rowCount ?? 0;
      const missingDown = Math.max(0, sbCount - localAllCount);
      const missingUp = Math.max(dirtyAttendanceCount, Math.max(0, local31 - sbCount));
      const pendingTotal = missingUp + missingDown;
      const samples: string[] = [];
      if (missingUp > 0) samples.push(`${missingUp} catatan absensi perlu dikirim ke Supabase`);
      if (missingDown > 0) samples.push(`${missingDown} catatan absensi di Supabase belum masuk ke aplikasi`);
      dataUpdates.push({
        table: 'absensi',
        label: 'Riwayat Absensi (31 Hari)',
        localCount: local31,
        supabaseCount: sbCount,
        pendingCount: pendingTotal,
        status: pendingTotal > 0 ? 'pending' : 'synced',
        sampleItems: samples,
      });
    }
  }

  // 2e. Pengumuman diff
  {
    const sbTable = tableMap.get('pengumuman');
    const localAnn = db
      .prepare('SELECT id, title, synced_to_supabase FROM announcements ORDER BY id DESC')
      .all() as Array<{ id: number; title: string; synced_to_supabase: number }>;
    if (!sbTable?.exists) {
      dataUpdates.push({
        table: 'pengumuman',
        label: 'Pengumuman Sekolah',
        localCount: localAnn.length,
        supabaseCount: null,
        pendingCount: localAnn.length,
        status: 'table_missing',
        sampleItems: localAnn.slice(0, 4).map((a) => a.title),
      });
    } else {
      const { data: sbAnn } = await serverSupabase.from('pengumuman').select('id, judul').limit(500);
      const sbSet = new Set((sbAnn || []).map((a) => Number(a.id)));
      const localSet = new Set(localAnn.map((a) => a.id));
      const pendingUp = localAnn.filter((a) => !sbSet.has(a.id) || a.synced_to_supabase === 0);
      const pendingDown = (sbAnn || []).filter((a) => !localSet.has(Number(a.id)));
      const pendingCount = pendingUp.length + pendingDown.length;
      const samples = [
        ...pendingUp.slice(0, 2).map((a) => `Kirim: ${a.title}`),
        ...pendingDown.slice(0, 2).map((a) => `Tarik: ${String(a.judul || `#${a.id}`)}`),
      ];
      dataUpdates.push({
        table: 'pengumuman',
        label: 'Pengumuman Sekolah',
        localCount: localAnn.length,
        supabaseCount: sbTable.rowCount ?? (sbAnn?.length ?? 0),
        pendingCount,
        status: pendingCount > 0 ? 'pending' : 'synced',
        sampleItems: samples,
      });
    }
  }

  // 2f. Hari Libur diff
  {
    const sbTable = tableMap.get('hari_libur');
    const localHol = db
      .prepare('SELECT date, name, synced_to_supabase FROM holidays ORDER BY date DESC')
      .all() as Array<{ date: string; name: string; synced_to_supabase: number }>;
    if (!sbTable?.exists) {
      dataUpdates.push({
        table: 'hari_libur',
        label: 'Hari Libur Sekolah',
        localCount: localHol.length,
        supabaseCount: null,
        pendingCount: localHol.length,
        status: 'table_missing',
        sampleItems: localHol.slice(0, 4).map((h) => `${h.date} — ${h.name}`),
      });
    } else {
      const { data: sbHol } = await serverSupabase.from('hari_libur').select('tanggal, nama').limit(500);
      const sbSet = new Set((sbHol || []).map((h) => String(h.tanggal || '')));
      const localSet = new Set(localHol.map((h) => h.date));
      const pendingUp = localHol.filter((h) => !sbSet.has(h.date) || h.synced_to_supabase === 0);
      const pendingDown = (sbHol || []).filter((h) => !localSet.has(String(h.tanggal || '')));
      const pendingCount = pendingUp.length + pendingDown.length;
      const samples = [
        ...pendingUp.slice(0, 2).map((h) => `Kirim: ${h.date} — ${h.name}`),
        ...pendingDown.slice(0, 2).map((h) => `Tarik: ${String(h.tanggal)} — ${String(h.nama || '')}`),
      ];
      dataUpdates.push({
        table: 'hari_libur',
        label: 'Hari Libur Sekolah',
        localCount: localHol.length,
        supabaseCount: sbTable.rowCount ?? (sbHol?.length ?? 0),
        pendingCount,
        status: pendingCount > 0 ? 'pending' : 'synced',
        sampleItems: samples,
      });
    }
  }

  // 2g. Pengaturan diff
  {
    const sbTable = tableMap.get('pengaturan');
    if (!sbTable?.exists) {
      dataUpdates.push({
        table: 'pengaturan',
        label: 'Pengaturan Absensi',
        localCount: localCounts.settings,
        supabaseCount: null,
        pendingCount: localCounts.settings,
        status: 'table_missing',
        sampleItems: ['Pengaturan jadwal masuk, pulang & hari efektif sekolah'],
      });
    } else {
      const localSet = db
        .prepare(
          'SELECT school_name, school_address, created_by, check_in_limit, check_out_start, school_days, synced_to_supabase FROM settings WHERE id = 1'
        )
        .get() as
        | {
            school_name: string;
            school_address: string;
            created_by: string;
            check_in_limit: string;
            check_out_start: string;
            school_days: string;
            synced_to_supabase: number;
          }
        | undefined;
      let sbSetRes = await serverSupabase
        .from('pengaturan')
        .select('nama_sekolah, alamat_sekolah, created_by, batas_jam_masuk, mulai_jam_pulang, hari_sekolah')
        .eq('id', 1)
        .maybeSingle();

      if (sbSetRes.error && isExtendedSettingsColError(sbSetRes.error)) {
        supportsExtendedSettingsCols = false;
        sbSetRes = (await serverSupabase
          .from('pengaturan')
          .select('nama_sekolah, batas_jam_masuk, mulai_jam_pulang, hari_sekolah')
          .eq('id', 1)
          .maybeSingle()) as typeof sbSetRes;
      }

      const sbSet = sbSetRes.data as
        | {
            nama_sekolah?: string;
            alamat_sekolah?: string;
            created_by?: string;
            batas_jam_masuk?: string;
            mulai_jam_pulang?: string;
            hari_sekolah?: string;
          }
        | null;

      let pending = 0;
      const samples: string[] = [];
      if (!sbSet && localSet) {
        pending = 1;
        samples.push('Pengaturan jadwal sekolah belum masuk ke Supabase');
      } else if (sbSet && localSet) {
        const differs =
          sbSet.nama_sekolah !== localSet.school_name ||
          (supportsExtendedSettingsCols &&
            ((sbSet.alamat_sekolah ?? '') !== (localSet.school_address || '') ||
              (sbSet.created_by ?? '') !== (localSet.created_by || ''))) ||
          sbSet.batas_jam_masuk !== localSet.check_in_limit ||
          sbSet.mulai_jam_pulang !== localSet.check_out_start ||
          (sbSet.hari_sekolah || '[1,2,3,4,5]') !== (localSet.school_days || '[1,2,3,4,5]');
        if (differs || localSet.synced_to_supabase === 0) {
          pending = 1;
          samples.push(
            localSet.synced_to_supabase === 0
              ? 'Perubahan pengaturan lokal siap dikirim ke Supabase'
              : `Pengaturan Supabase (${sbSet.batas_jam_masuk}–${sbSet.mulai_jam_pulang}) berbeda dari lokal`
          );
        }
      }
      dataUpdates.push({
        table: 'pengaturan',
        label: 'Pengaturan Absensi',
        localCount: localCounts.settings,
        supabaseCount: sbTable.rowCount ?? (sbSet ? 1 : 0),
        pendingCount: pending,
        status: pending > 0 ? 'pending' : 'synced',
        sampleItems: samples,
      });
    }
  }

  const allTablesReady = tables.every((t) => t.exists && t.missingColumns.length === 0);
  const totalPendingDataRows = dataUpdates.reduce((sum, d) => sum + d.pendingCount, 0);

  return {
    config,
    reachable,
    allTablesReady,
    tables,
    schemaUpdates,
    dataUpdates,
    totalPendingSchemaUpdates: schemaUpdates.length,
    totalPendingDataRows,
    recentSyncLogs: getRecentSyncLogs(),
    localCounts,
    localInitialUsers,
  };
}

/**
 * Executes full idempotent schema.sql (CREATE TABLE IF NOT EXISTS + ALTER TABLE ADD COLUMN IF NOT EXISTS + RLS)
 * directly on the user's Supabase PostgreSQL instance via a one-time TLS connection.
 */
export async function executeSupabaseSchemaDDL(connectionString: string): Promise<{
  ok: boolean;
  createdTables: string[];
  message: string;
  error?: string;
}> {
  const validation = validateSupabasePostgresUri(connectionString);
  if (!validation.valid || !validation.uri) {
    return {
      ok: false,
      createdTables: [],
      message: validation.error || 'Connection string tidak valid.',
      error: validation.error || 'INVALID_URI',
    };
  }

  const schemaSql = getSupabaseSchemaSql();
  const client = new PgClient({
    connectionString: validation.uri,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 10000,
    statement_timeout: 25000,
  });

  try {
    await client.connect();
    await client.query(schemaSql);

    const verify = await client.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('users', 'kelas', 'siswa', 'absensi', 'pengumuman', 'hari_libur', 'pengaturan')
       ORDER BY table_name ASC`
    );

    const createdTables = verify.rows.map((r) => r.table_name);
    const msg = `Berhasil membuat & memperbarui ${createdTables.length} tabel beserta kolom & aturan RLS (${createdTables.join(', ')}).`;
    recordSyncLog('schema', 'schema', true, msg);
    return {
      ok: true,
      createdTables,
      message: msg,
    };
  } catch (err) {
    const pgErr = err as { code?: string; message?: string };
    let friendly = 'Gagal terhubung atau mengeksekusi DDL ke database Supabase.';
    if (pgErr?.code === '28P01') {
      friendly = 'Autentikasi database ditolak (password PostgreSQL Supabase salah).';
    } else if (pgErr?.code === 'ENOTFOUND' || pgErr?.code === 'EAI_AGAIN') {
      friendly =
        'Host database Supabase tidak ditemukan. Gunakan Session Pooler URI (aws-0-...pooler.supabase.com:5432) jika jaringan tidak mendukung IPv6.';
    } else if (pgErr?.code === 'ETIMEDOUT' || pgErr?.code === 'ECONNREFUSED') {
      friendly =
        'Koneksi ke PostgreSQL Supabase timeout atau ditolak. Pastikan menggunakan URI Session Pooler port 5432 dari menu Connect Supabase.';
    } else if (pgErr?.code === '3D000') {
      friendly = 'Nama database tidak ditemukan (default Supabase biasanya /postgres).';
    }
    recordSyncLog('schema', 'schema', false, friendly);
    return {
      ok: false,
      createdTables: [],
      message: friendly,
      error: pgErr?.code || 'PG_EXEC_ERROR',
    };
  } finally {
    await client.end().catch(() => {});
  }
}

// ============================================================================
// Real-Time Automatic CRUD Sync Helpers (App <-> Supabase)
// ============================================================================

let supportsExtendedStudentCols = true;
let supportsPasswordHashCol = true;
let supportsExtendedSettingsCols = true;

function isExtendedSettingsColError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = error.message || '';
  return (
    (error.code === 'PGRST204' ||
      error.code === '42703' ||
      msg.includes('Could not find') ||
      msg.includes('does not exist')) &&
    (msg.includes('alamat_sekolah') || msg.includes('created_by'))
  );
}

function isExtendedStudentColError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = error.message || '';
  return (
    (error.code === 'PGRST204' ||
      error.code === '42703' ||
      msg.includes('Could not find') ||
      msg.includes('does not exist')) &&
    (msg.includes('pending_password_hash') ||
      msg.includes('pending_password_requested_at') ||
      msg.includes('password_verified_at') ||
      msg.includes('first_login_at'))
  );
}

function isPasswordHashColError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = error.message || '';
  return (
    (error.code === 'PGRST204' ||
      error.code === '42703' ||
      msg.includes('Could not find') ||
      msg.includes('does not exist')) &&
    msg.includes('password_hash') &&
    !msg.includes('pending_password_hash')
  );
}

export async function syncUserToSupabase(userId: number, previousEmail?: string): Promise<boolean> {
  if (!serverSupabase) return false;
  try {
    const row = db
      .prepare('SELECT name, email, password_hash, role, phone FROM users WHERE id = ?')
      .get(userId) as
      | { name: string; email: string; password_hash: string; role: string; phone: string }
      | undefined;
    if (!row) return false;

    const cleanEmail = row.email.trim().toLowerCase();
    if (previousEmail && previousEmail.trim().toLowerCase() !== cleanEmail) {
      await serverSupabase.from('users').delete().eq('email', previousEmail.trim().toLowerCase());
    }

    const { error } = await serverSupabase
      .from('users')
      .upsert(
        {
          name: row.name,
          email: cleanEmail,
          password_hash: row.password_hash,
          role: row.role,
          phone: row.phone || '',
        },
        { onConflict: 'email' }
      )
      .select('id');

    if (error) {
      recordSyncLog('users', 'upsert', false, `Gagal sinkron user ${cleanEmail}: ${error.message}`);
      return false;
    }

    db.prepare('UPDATE users SET synced_to_supabase = 1 WHERE id = ?').run(userId);
    recordSyncLog('users', 'upsert', true, `User ${row.name} (${cleanEmail}) tersinkron ke Supabase.`);
    return true;
  } catch (err) {
    recordSyncLog('users', 'upsert', false, err instanceof Error ? err.message : 'Network error');
    return false;
  }
}

export async function deleteUserFromSupabase(email: string): Promise<boolean> {
  if (!serverSupabase || !email) return false;
  try {
    const cleanEmail = email.trim().toLowerCase();
    const { error } = await serverSupabase.from('users').delete().eq('email', cleanEmail);
    if (error) {
      recordSyncLog('users', 'delete', false, `Gagal hapus user ${cleanEmail}: ${error.message}`);
      return false;
    }
    recordSyncLog('users', 'delete', true, `User ${cleanEmail} dihapus dari Supabase.`);
    return true;
  } catch (err) {
    recordSyncLog('users', 'delete', false, err instanceof Error ? err.message : 'Network error');
    return false;
  }
}

export async function syncClassToSupabase(classId: number, previousClassName?: string): Promise<boolean> {
  if (!serverSupabase) return false;
  try {
    const row = db
      .prepare(
        `SELECT c.class_name, u.email as wali_email
         FROM classes c
         LEFT JOIN users u ON u.id = c.homeroom_teacher_id
         WHERE c.id = ?`
      )
      .get(classId) as { class_name: string; wali_email: string | null } | undefined;
    if (!row) return false;

    if (previousClassName && previousClassName !== row.class_name) {
      await serverSupabase.from('kelas').delete().eq('nama_kelas', previousClassName);
      await serverSupabase
        .from('siswa')
        .update({ kelas: row.class_name })
        .eq('kelas', previousClassName);
    }

    const { error } = await serverSupabase
      .from('kelas')
      .upsert(
        {
          nama_kelas: row.class_name,
          wali_kelas_email: row.wali_email || null,
        },
        { onConflict: 'nama_kelas' }
      )
      .select('id');

    if (error) {
      recordSyncLog('kelas', 'upsert', false, `Gagal sinkron kelas ${row.class_name}: ${error.message}`);
      return false;
    }

    db.prepare('UPDATE classes SET synced_to_supabase = 1 WHERE id = ?').run(classId);
    recordSyncLog('kelas', 'upsert', true, `Kelas ${row.class_name} tersinkron ke Supabase.`);
    return true;
  } catch (err) {
    recordSyncLog('kelas', 'upsert', false, err instanceof Error ? err.message : 'Network error');
    return false;
  }
}

export async function deleteClassFromSupabase(className: string): Promise<boolean> {
  if (!serverSupabase || !className) return false;
  try {
    const { error } = await serverSupabase.from('kelas').delete().eq('nama_kelas', className);
    if (error) {
      recordSyncLog('kelas', 'delete', false, `Gagal hapus kelas ${className}: ${error.message}`);
      return false;
    }
    recordSyncLog('kelas', 'delete', true, `Kelas ${className} dihapus dari Supabase.`);
    return true;
  } catch (err) {
    recordSyncLog('kelas', 'delete', false, err instanceof Error ? err.message : 'Network error');
    return false;
  }
}

interface LocalStudentSyncRow {
  id: number;
  nisn: string;
  username: string | null;
  full_name: string;
  gender: string;
  class_name: string;
  rfid_uid: string | null;
  parent_phone: string;
  password_hash: string | null;
  pending_password_hash?: string | null;
  pending_password_requested_at?: string | null;
  password_verified_at?: string | null;
  first_login_at?: string | null;
  is_active: number;
  missed_card_count: number;
  deactivated_reason: string;
}

function buildSupabaseStudentPayload(
  s: LocalStudentSyncRow,
  includePasswordHash: boolean,
  includeExtendedPasswordCols: boolean
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    nisn: s.nisn,
    username: s.username || s.nisn,
    nama: s.full_name,
    jenis_kelamin: s.gender === 'P' ? 'P' : 'L',
    kelas: s.class_name || 'Belum Ada Kelas',
    rfid_uid: s.rfid_uid && s.rfid_uid.trim() ? s.rfid_uid.trim() : null,
    no_hp_ortu: s.parent_phone || '',
    aktif: s.is_active === 1,
    kartu_ketinggalan_count: s.missed_card_count || 0,
    alasan_nonaktif: s.deactivated_reason || '',
    updated_at: new Date().toISOString(),
  };
  if (includePasswordHash) {
    base.password_hash = s.password_hash || null;
  }
  if (includeExtendedPasswordCols) {
    base.pending_password_hash = s.pending_password_hash || null;
    base.pending_password_requested_at = s.pending_password_requested_at || null;
    base.password_verified_at = s.password_verified_at || null;
    base.first_login_at = s.first_login_at || null;
  }
  return base;
}

async function upsertStudentBatchToSupabase(
  rows: LocalStudentSyncRow[],
  selectCols: 'id' | 'id, nisn'
) {
  if (!serverSupabase) {
    return { data: null, error: { code: 'MISSING_ENV', message: 'Supabase not configured' } };
  }

  let res = await serverSupabase
    .from('siswa')
    .upsert(
      rows.map((s) =>
        buildSupabaseStudentPayload(s, supportsPasswordHashCol, supportsExtendedStudentCols)
      ),
      { onConflict: 'nisn' }
    )
    .select(selectCols);

  if (res.error && supportsExtendedStudentCols && isExtendedStudentColError(res.error)) {
    supportsExtendedStudentCols = false;
    res = await serverSupabase
      .from('siswa')
      .upsert(
        rows.map((s) => buildSupabaseStudentPayload(s, supportsPasswordHashCol, false)),
        { onConflict: 'nisn' }
      )
      .select(selectCols);
  }

  if (res.error && supportsPasswordHashCol && isPasswordHashColError(res.error)) {
    supportsPasswordHashCol = false;
    res = await serverSupabase
      .from('siswa')
      .upsert(
        rows.map((s) => buildSupabaseStudentPayload(s, false, false)),
        { onConflict: 'nisn' }
      )
      .select(selectCols);
  }

  return res;
}

export async function syncStudentToSupabase(studentId: number, previousNisn?: string): Promise<number | null> {
  if (!serverSupabase) return null;
  try {
    const row = db
      .prepare(
        `SELECT s.id, s.nisn, s.username, s.full_name, s.gender,
                COALESCE(c.class_name, 'Belum Ada Kelas') as class_name,
                s.rfid_uid, s.parent_phone, s.password_hash,
                s.pending_password_hash, s.pending_password_requested_at,
                s.password_verified_at, s.first_login_at,
                s.is_active, s.missed_card_count, s.deactivated_reason
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         WHERE s.id = ?`
      )
      .get(studentId) as LocalStudentSyncRow | undefined;
    if (!row) return null;

    if (previousNisn && previousNisn !== row.nisn) {
      await serverSupabase.from('siswa').delete().eq('nisn', previousNisn);
    }

    const result = await upsertStudentBatchToSupabase([row], 'id');
    if (result.error) {
      recordSyncLog('siswa', 'upsert', false, `Gagal sinkron siswa ${row.full_name}: ${result.error.message}`);
      return null;
    }

    db.prepare('UPDATE students SET synced_to_supabase = 1 WHERE id = ?').run(studentId);
    recordSyncLog('siswa', 'upsert', true, `Siswa ${row.full_name} (${row.nisn}) tersinkron ke Supabase.`);
    const firstRow = Array.isArray(result.data)
      ? (result.data[0] as { id?: number } | undefined)
      : (result.data as { id?: number } | null);
    return typeof firstRow?.id === 'number' ? firstRow.id : null;
  } catch (err) {
    recordSyncLog('siswa', 'upsert', false, err instanceof Error ? err.message : 'Network error');
    return null;
  }
}

export async function deleteStudentFromSupabase(nisn: string): Promise<boolean> {
  if (!serverSupabase || !nisn) return false;
  try {
    const { error } = await serverSupabase.from('siswa').delete().eq('nisn', nisn);
    if (error) {
      recordSyncLog('siswa', 'delete', false, `Gagal hapus siswa NISN ${nisn}: ${error.message}`);
      return false;
    }
    recordSyncLog('siswa', 'delete', true, `Siswa NISN ${nisn} dihapus dari Supabase.`);
    return true;
  } catch (err) {
    recordSyncLog('siswa', 'delete', false, err instanceof Error ? err.message : 'Network error');
    return false;
  }
}

export async function deleteStudentsBulkFromSupabase(nisns: string[]): Promise<boolean> {
  if (!serverSupabase || nisns.length === 0) return false;
  const cleaned = Array.from(new Set(nisns.map((n) => n.trim()).filter(Boolean)));
  if (cleaned.length === 0) return false;

  try {
    const CHUNK = 100;
    let deletedCount = 0;
    for (let i = 0; i < cleaned.length; i += CHUNK) {
      const batch = cleaned.slice(i, i + CHUNK);
      const { error } = await serverSupabase.from('siswa').delete().in('nisn', batch);
      if (error) {
        recordSyncLog(
          'siswa',
          'delete',
          false,
          `Gagal hapus masal ${batch.length} siswa di Supabase: ${error.message}`
        );
        return false;
      }
      deletedCount += batch.length;
    }
    recordSyncLog('siswa', 'delete', true, `${deletedCount} siswa dihapus masal dari Supabase.`);
    return true;
  } catch (err) {
    recordSyncLog('siswa', 'delete', false, err instanceof Error ? err.message : 'Network error');
    return false;
  }
}

export async function syncAnnouncementToSupabase(announcementId: number): Promise<boolean> {
  if (!serverSupabase) return false;
  try {
    const row = db
      .prepare(
        `SELECT id, title, content, category, is_active, created_by_name
         FROM announcements
         WHERE id = ?`
      )
      .get(announcementId) as
      | {
          id: number;
          title: string;
          content: string;
          category: string;
          is_active: number;
          created_by_name: string;
        }
      | undefined;
    if (!row) return false;

    const { error } = await serverSupabase
      .from('pengumuman')
      .upsert(
        {
          id: row.id,
          judul: row.title,
          isi: row.content,
          kategori: row.category || 'umum',
          aktif: row.is_active === 1,
          dibuat_oleh: row.created_by_name || 'Administrator',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      )
      .select('id');

    if (error) {
      recordSyncLog('pengumuman', 'upsert', false, `Gagal sinkron pengumuman: ${error.message}`);
      return false;
    }

    db.prepare('UPDATE announcements SET synced_to_supabase = 1 WHERE id = ?').run(announcementId);
    recordSyncLog('pengumuman', 'upsert', true, `Pengumuman "${row.title.slice(0, 40)}" tersinkron ke Supabase.`);
    return true;
  } catch (err) {
    recordSyncLog('pengumuman', 'upsert', false, err instanceof Error ? err.message : 'Network error');
    return false;
  }
}

export async function deleteAnnouncementFromSupabase(announcementId: number): Promise<boolean> {
  if (!serverSupabase) return false;
  try {
    const { error } = await serverSupabase.from('pengumuman').delete().eq('id', announcementId);
    if (error) {
      recordSyncLog('pengumuman', 'delete', false, `Gagal hapus pengumuman #${announcementId}: ${error.message}`);
      return false;
    }
    recordSyncLog('pengumuman', 'delete', true, `Pengumuman #${announcementId} dihapus dari Supabase.`);
    return true;
  } catch (err) {
    recordSyncLog('pengumuman', 'delete', false, err instanceof Error ? err.message : 'Network error');
    return false;
  }
}

export async function syncHolidayToSupabase(holidayId: number): Promise<boolean> {
  if (!serverSupabase) return false;
  try {
    const row = db
      .prepare('SELECT date, name, category FROM holidays WHERE id = ?')
      .get(holidayId) as { date: string; name: string; category: string } | undefined;
    if (!row) return false;

    const { error } = await serverSupabase
      .from('hari_libur')
      .upsert(
        {
          tanggal: row.date,
          nama: row.name,
          kategori: row.category || 'dapodik',
        },
        { onConflict: 'tanggal' }
      )
      .select('id');

    if (error) {
      if (error.code !== 'PGRST205') {
        recordSyncLog('hari_libur', 'upsert', false, `Gagal sinkron hari libur: ${error.message}`);
      }
      return false;
    }

    db.prepare('UPDATE holidays SET synced_to_supabase = 1 WHERE id = ?').run(holidayId);
    recordSyncLog('hari_libur', 'upsert', true, `Hari libur ${row.date} (${row.name}) tersinkron ke Supabase.`);
    return true;
  } catch {
    return false;
  }
}

export async function deleteHolidayFromSupabase(date: string): Promise<boolean> {
  if (!serverSupabase || !date) return false;
  try {
    const { error } = await serverSupabase.from('hari_libur').delete().eq('tanggal', date);
    if (!error) {
      recordSyncLog('hari_libur', 'delete', true, `Hari libur ${date} dihapus dari Supabase.`);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function syncSettingsToSupabase(): Promise<boolean> {
  if (!serverSupabase) return false;
  try {
    const row = db
      .prepare(
        'SELECT school_name, school_address, created_by, check_in_limit, check_out_start, school_days, student_idle_timeout_minutes, password_change_deadline_hours FROM settings WHERE id = 1'
      )
      .get() as
      | {
          school_name: string;
          school_address: string;
          created_by: string;
          check_in_limit: string;
          check_out_start: string;
          school_days: string;
          student_idle_timeout_minutes: number;
          password_change_deadline_hours: number;
        }
      | undefined;
    if (!row) return false;

    const basePayload = {
      id: 1,
      nama_sekolah: row.school_name,
      batas_jam_masuk: row.check_in_limit,
      mulai_jam_pulang: row.check_out_start,
      hari_sekolah: row.school_days || '[1,2,3,4,5]',
      updated_at: new Date().toISOString(),
    };

    const fullPayload = supportsExtendedSettingsCols
      ? {
          ...basePayload,
          alamat_sekolah: row.school_address || '',
          created_by: row.created_by || 'Tim IT Sekolah',
          student_idle_timeout_minutes:
            typeof row.student_idle_timeout_minutes === 'number' ? row.student_idle_timeout_minutes : 15,
          password_change_deadline_hours:
            typeof row.password_change_deadline_hours === 'number' ? row.password_change_deadline_hours : 48,
        }
      : basePayload;

    let res = await serverSupabase
      .from('pengaturan')
      .upsert(fullPayload, { onConflict: 'id' })
      .select('id');

    if (res.error && supportsExtendedSettingsCols && isExtendedSettingsColError(res.error)) {
      supportsExtendedSettingsCols = false;
      res = await serverSupabase
        .from('pengaturan')
        .upsert(basePayload, { onConflict: 'id' })
        .select('id');
    }

    if (res.error) {
      if (res.error.code !== 'PGRST205') {
        recordSyncLog('pengaturan', 'upsert', false, `Gagal sinkron pengaturan: ${res.error.message}`);
      }
      return false;
    }

    db.prepare('UPDATE settings SET synced_to_supabase = 1 WHERE id = 1').run();
    recordSyncLog('pengaturan', 'upsert', true, 'Pengaturan sekolah & jadwal tersinkron ke Supabase.');
    return true;
  } catch {
    return false;
  }
}

/**
 * Syncs a single attendance tap or manual attendance record to Supabase `absensi`.
 * Resolves the real Supabase `siswa.id` by NISN so foreign-key references NEVER fail.
 */
export async function mirrorAbsensiToSupabase(record: {
  siswa_id: number;
  nisn?: string;
  tanggal: string;
  jam_masuk: string | null;
  jam_pulang: string | null;
  status: string;
  card_issue_reason?: string;
  keterangan?: string;
}): Promise<boolean> {
  if (!serverSupabase) return false;
  try {
    let targetNisn = record.nisn?.trim() || '';
    if (!targetNisn) {
      const localStu = db
        .prepare('SELECT nisn FROM students WHERE id = ?')
        .get(record.siswa_id) as { nisn: string } | undefined;
      targetNisn = localStu?.nisn || '';
    }

    let supabaseSiswaId: number | null = null;
    if (targetNisn) {
      const { data: sbStu } = await serverSupabase
        .from('siswa')
        .select('id')
        .eq('nisn', targetNisn)
        .maybeSingle();
      if (typeof sbStu?.id === 'number') {
        supabaseSiswaId = sbStu.id;
      } else {
        supabaseSiswaId = await syncStudentToSupabase(record.siswa_id);
      }
    }

    if (!supabaseSiswaId) {
      recordSyncLog(
        'absensi',
        'upsert',
        false,
        `Gagal memetakan siswa NISN ${targetNisn || record.siswa_id} di Supabase.`
      );
      return false;
    }

    const payloadFull: Record<string, unknown> = {
      siswa_id: supabaseSiswaId,
      tanggal: record.tanggal,
      jam_masuk: record.jam_masuk,
      jam_pulang: record.jam_pulang,
      status: record.status,
      keterangan_kartu: record.card_issue_reason || '',
      keterangan: record.keterangan || '',
      updated_at: new Date().toISOString(),
    };

    let result = await serverSupabase
      .from('absensi')
      .upsert(payloadFull, { onConflict: 'siswa_id,tanggal' })
      .select('id')
      .limit(1);

    if (
      result.error &&
      (result.error.code === 'PGRST204' || result.error.message.includes('keterangan_kartu'))
    ) {
      delete payloadFull.keterangan_kartu;
      result = await serverSupabase
        .from('absensi')
        .upsert(payloadFull, { onConflict: 'siswa_id,tanggal' })
        .select('id')
        .limit(1);
    }

    if (result.error) {
      recordSyncLog('absensi', 'upsert', false, `Gagal sinkron absensi ${record.tanggal}: ${result.error.message}`);
      return false;
    }

    db.prepare('UPDATE attendance_logs SET synced_to_supabase = 1 WHERE student_id = ? AND date = ?').run(
      record.siswa_id,
      record.tanggal
    );
    recordSyncLog(
      'absensi',
      'upsert',
      true,
      `Absensi NISN ${targetNisn} (${record.tanggal}, ${record.status}) tersinkron ke Supabase.`
    );
    return true;
  } catch (err) {
    recordSyncLog('absensi', 'upsert', false, err instanceof Error ? err.message : 'Network error');
    return false;
  }
}

/**
 * Flush any local SQLite records marked synced_to_supabase = 0 up to Supabase.
 */
export async function pushPendingLocalChangesToSupabase(): Promise<{ pushed: number; failed: number }> {
  if (!serverSupabase) return { pushed: 0, failed: 0 };
  let pushed = 0;
  let failed = 0;

  try {
    const dirtyUsers = db
      .prepare('SELECT id FROM users WHERE synced_to_supabase = 0 ORDER BY id ASC')
      .all() as Array<{ id: number }>;
    for (const u of dirtyUsers) {
      if (await syncUserToSupabase(u.id)) pushed++;
      else failed++;
    }

    const dirtyClasses = db
      .prepare('SELECT id FROM classes WHERE synced_to_supabase = 0 ORDER BY id ASC')
      .all() as Array<{ id: number }>;
    for (const c of dirtyClasses) {
      if (await syncClassToSupabase(c.id)) pushed++;
      else failed++;
    }

    const dirtyStudents = db
      .prepare(
        `SELECT s.id, s.nisn, s.username, s.full_name, s.gender,
                COALESCE(c.class_name, 'Belum Ada Kelas') as class_name,
                s.rfid_uid, s.parent_phone, s.password_hash,
                s.pending_password_hash, s.pending_password_requested_at,
                s.password_verified_at, s.first_login_at,
                s.is_active, s.missed_card_count, s.deactivated_reason
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         WHERE s.synced_to_supabase = 0
         ORDER BY s.id ASC`
      )
      .all() as unknown as LocalStudentSyncRow[];

    const CHUNK = 150;
    const markStuStmt = db.prepare('UPDATE students SET synced_to_supabase = 1 WHERE id = ?');
    for (let i = 0; i < dirtyStudents.length; i += CHUNK) {
      const batch = dirtyStudents.slice(i, i + CHUNK);
      const res = await upsertStudentBatchToSupabase(batch, 'id, nisn');
      if (res.error) {
        failed += batch.length;
      } else {
        for (const s of batch) {
          markStuStmt.run(s.id);
        }
        pushed += batch.length;
      }
    }

    const dirtyAtt = db
      .prepare(
        `SELECT al.student_id, s.nisn, al.date, al.check_in_time, al.check_out_time, al.status, al.card_issue_reason, al.notes
         FROM attendance_logs al
         JOIN students s ON s.id = al.student_id
         WHERE al.synced_to_supabase = 0
         ORDER BY al.date DESC`
      )
      .all() as Array<{
      student_id: number;
      nisn: string;
      date: string;
      check_in_time: string | null;
      check_out_time: string | null;
      status: string;
      card_issue_reason: string;
      notes: string;
    }>;

    for (const row of dirtyAtt) {
      const ok = await mirrorAbsensiToSupabase({
        siswa_id: row.student_id,
        nisn: row.nisn,
        tanggal: row.date,
        jam_masuk: row.check_in_time,
        jam_pulang: row.check_out_time,
        status: row.status,
        card_issue_reason: row.card_issue_reason,
        keterangan: row.notes,
      });
      if (ok) pushed++;
      else failed++;
    }

    const dirtyAnn = db
      .prepare('SELECT id FROM announcements WHERE synced_to_supabase = 0 ORDER BY id ASC')
      .all() as Array<{ id: number }>;
    for (const a of dirtyAnn) {
      if (await syncAnnouncementToSupabase(a.id)) pushed++;
      else failed++;
    }

    const dirtyHol = db
      .prepare('SELECT id FROM holidays WHERE synced_to_supabase = 0 ORDER BY id ASC')
      .all() as Array<{ id: number }>;
    for (const h of dirtyHol) {
      if (await syncHolidayToSupabase(h.id)) pushed++;
      else failed++;
    }

    const dirtySettings = db
      .prepare('SELECT id FROM settings WHERE id = 1 AND synced_to_supabase = 0')
      .get() as { id: number } | undefined;
    if (dirtySettings) {
      if (await syncSettingsToSupabase()) pushed++;
      else failed++;
    }
  } catch (err) {
    console.error('[Supabase Flush Error]', err);
  }

  return { pushed, failed };
}

export interface SupabasePullResult {
  ok: boolean;
  skipped?: boolean;
  pushed: number;
  pulled: {
    users: number;
    kelas: number;
    siswa: number;
    absensi: number;
    hari_libur: number;
    pengumuman: number;
    pengaturan: number;
  };
  error?: string;
}

let lastPullAt = 0;
let inflightPullPromise: Promise<SupabasePullResult> | null = null;

async function fetchAllRowsPaginated<T>(
  table: string,
  columns: string,
  orderBy: string,
  pageSize = 1000,
  maxRows = 25000
): Promise<{ ok: boolean; rows: T[]; missingTable?: boolean; errorCode?: string; errorMessage?: string }> {
  if (!serverSupabase) return { ok: false, rows: [] };
  const allRows: T[] = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await serverSupabase
      .from(table)
      .select(columns)
      .order(orderBy, { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      return {
        ok: false,
        rows: allRows,
        missingTable: error.code === 'PGRST205' || error.code === '42P01',
        errorCode: error.code,
        errorMessage: error.message,
      };
    }
    const batch = (data || []) as T[];
    allRows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return { ok: true, rows: allRows };
}

async function runBidirectionalSyncCycle(isForced: boolean): Promise<SupabasePullResult> {
  const emptyCounts = {
    users: 0,
    kelas: 0,
    siswa: 0,
    absensi: 0,
    hari_libur: 0,
    pengumuman: 0,
    pengaturan: 0,
  };

  if (!serverSupabase) {
    return { ok: false, skipped: true, pushed: 0, pulled: emptyCounts };
  }

  try {
    // 1. Push any local dirty changes FIRST so offline edits are never lost
    const { pushed } = await pushPendingLocalChangesToSupabase();

    // 2. Fetch current authoritative state from Supabase
    const [usersRes, kelasRes, holRes, annRes, setRes] = await Promise.all([
      fetchAllRowsPaginated<{
        id: number;
        name: string;
        email: string;
        password_hash: string;
        role: string;
        phone?: string | null;
      }>('users', 'id, name, email, password_hash, role, phone', 'id', 500, 5000),
      fetchAllRowsPaginated<{
        id: number;
        nama_kelas: string;
        wali_kelas_email?: string | null;
      }>('kelas', 'id, nama_kelas, wali_kelas_email', 'id', 500, 5000),
      fetchAllRowsPaginated<{
        id: number;
        tanggal: string;
        nama: string;
        kategori?: string | null;
      }>('hari_libur', 'id, tanggal, nama, kategori', 'id', 500, 5000),
      fetchAllRowsPaginated<{
        id: number;
        judul: string;
        isi: string;
        kategori?: string | null;
        aktif?: boolean | null;
        dibuat_oleh?: string | null;
        created_at?: string | null;
        updated_at?: string | null;
      }>('pengumuman', 'id, judul, isi, kategori, aktif, dibuat_oleh, created_at, updated_at', 'id', 500, 5000),
      supportsExtendedSettingsCols
        ? serverSupabase
            .from('pengaturan')
            .select('id, nama_sekolah, alamat_sekolah, created_by, batas_jam_masuk, mulai_jam_pulang, hari_sekolah')
            .eq('id', 1)
            .maybeSingle()
        : serverSupabase
            .from('pengaturan')
            .select('id, nama_sekolah, batas_jam_masuk, mulai_jam_pulang, hari_sekolah')
            .eq('id', 1)
            .maybeSingle(),
    ]);

    let effectiveSetRes = setRes as {
      data: {
        nama_sekolah?: string;
        alamat_sekolah?: string;
        created_by?: string;
        batas_jam_masuk?: string;
        mulai_jam_pulang?: string;
        hari_sekolah?: string;
      } | null;
      error: { code?: string; message?: string } | null;
    };

    if (
      effectiveSetRes.error &&
      supportsExtendedSettingsCols &&
      isExtendedSettingsColError(effectiveSetRes.error)
    ) {
      supportsExtendedSettingsCols = false;
      effectiveSetRes = (await serverSupabase
        .from('pengaturan')
        .select('id, nama_sekolah, batas_jam_masuk, mulai_jam_pulang, hari_sekolah')
        .eq('id', 1)
        .maybeSingle()) as typeof effectiveSetRes;
    }

    // Fetch siswa with progressive fallback if extended password columns or password_hash are not in Supabase yet
    type SbStudentRow = {
      id: number;
      nisn: string;
      username?: string | null;
      nama: string;
      jenis_kelamin?: string | null;
      kelas?: string | null;
      rfid_uid?: string | null;
      no_hp_ortu?: string | null;
      password_hash?: string | null;
      pending_password_hash?: string | null;
      pending_password_requested_at?: string | null;
      password_verified_at?: string | null;
      first_login_at?: string | null;
      aktif?: boolean | null;
      kartu_ketinggalan_count?: number | null;
      alasan_nonaktif?: string | null;
    };

    let pulledExtendedCols = supportsExtendedStudentCols;
    let pulledPasswordHash = supportsPasswordHashCol;

    const fullStudentCols =
      'id, nisn, username, nama, jenis_kelamin, kelas, rfid_uid, no_hp_ortu, password_hash, pending_password_hash, pending_password_requested_at, password_verified_at, first_login_at, aktif, kartu_ketinggalan_count, alasan_nonaktif';
    const baseWithHashCols =
      'id, nisn, username, nama, jenis_kelamin, kelas, rfid_uid, no_hp_ortu, password_hash, aktif, kartu_ketinggalan_count, alasan_nonaktif';
    const minimalStudentCols =
      'id, nisn, username, nama, jenis_kelamin, kelas, rfid_uid, no_hp_ortu, aktif, kartu_ketinggalan_count, alasan_nonaktif';

    let siswaRes = await fetchAllRowsPaginated<SbStudentRow>(
      'siswa',
      pulledExtendedCols ? fullStudentCols : pulledPasswordHash ? baseWithHashCols : minimalStudentCols,
      'id'
    );

    if (
      !siswaRes.ok &&
      pulledExtendedCols &&
      isExtendedStudentColError({ code: siswaRes.errorCode, message: siswaRes.errorMessage })
    ) {
      supportsExtendedStudentCols = false;
      pulledExtendedCols = false;
      siswaRes = await fetchAllRowsPaginated<SbStudentRow>(
        'siswa',
        pulledPasswordHash ? baseWithHashCols : minimalStudentCols,
        'id'
      );
    }

    if (
      !siswaRes.ok &&
      pulledPasswordHash &&
      isPasswordHashColError({ code: siswaRes.errorCode, message: siswaRes.errorMessage })
    ) {
      supportsPasswordHashCol = false;
      pulledPasswordHash = false;
      siswaRes = await fetchAllRowsPaginated<SbStudentRow>('siswa', minimalStudentCols, 'id');
    }

    // Fetch absensi with progressive fallback for keterangan_kartu
    type SbAbsensiRow = {
      id: number;
      siswa_id: number;
      tanggal: string;
      jam_masuk?: string | null;
      jam_pulang?: string | null;
      status: string;
      keterangan_kartu?: string | null;
      keterangan?: string | null;
    };

    let absensiRes = await fetchAllRowsPaginated<SbAbsensiRow>(
      'absensi',
      'id, siswa_id, tanggal, jam_masuk, jam_pulang, status, keterangan_kartu, keterangan',
      'id'
    );
    if (
      !absensiRes.ok &&
      (absensiRes.errorCode === 'PGRST204' ||
        absensiRes.errorCode === '42703' ||
        String(absensiRes.errorMessage || '').includes('keterangan_kartu'))
    ) {
      absensiRes = await fetchAllRowsPaginated<SbAbsensiRow>(
        'absensi',
        'id, siswa_id, tanggal, jam_masuk, jam_pulang, status, keterangan',
        'id'
      );
    }

    const pulled = { ...emptyCounts };
    let settingsOrHolidaysMutated = false;

    db.exec('BEGIN IMMEDIATE');
    try {
      // A. Users
      const emailToLocalUserId = new Map<string, number>();
      if (usersRes.ok) {
        const localUsers = db
          .prepare('SELECT id, email, name, role, phone, synced_to_supabase FROM users')
          .all() as Array<{
          id: number;
          email: string;
          name: string;
          role: string;
          phone: string;
          synced_to_supabase: number;
        }>;
        const localByEmail = new Map(localUsers.map((u) => [u.email.trim().toLowerCase(), u]));
        const sbEmailSet = new Set<string>();

        const insertUserStmt = db.prepare(
          'INSERT INTO users (name, email, password_hash, role, phone, synced_to_supabase) VALUES (?, ?, ?, ?, ?, 1)'
        );
        const updateUserStmt = db.prepare(
          'UPDATE users SET name = ?, email = ?, password_hash = ?, role = ?, phone = ?, synced_to_supabase = 1 WHERE id = ?'
        );

        for (const su of usersRes.rows) {
          const cleanEmail = String(su.email || '').trim().toLowerCase();
          if (!cleanEmail || typeof su.password_hash !== 'string' || !su.password_hash) continue;
          sbEmailSet.add(cleanEmail);
          const role = su.role === 'admin' || su.role === 'piket' ? su.role : 'teacher';
          const name = String(su.name || cleanEmail);
          const phone = String(su.phone || '');

          const existing = localByEmail.get(cleanEmail);
          if (!existing) {
            const info = insertUserStmt.run(name, cleanEmail, su.password_hash, role, phone);
            emailToLocalUserId.set(cleanEmail, Number(info.lastInsertRowid));
            pulled.users++;
          } else {
            emailToLocalUserId.set(cleanEmail, existing.id);
            if (existing.synced_to_supabase === 1) {
              updateUserStmt.run(name, cleanEmail, su.password_hash, role, phone, existing.id);
            }
          }
        }

        // Prune ONLY synced users that were deleted remotely (only if Supabase actually has >= 1 user)
        if (usersRes.rows.length > 0) {
          const delUserStmt = db.prepare('DELETE FROM users WHERE id = ? AND synced_to_supabase = 1');
          for (const lu of localUsers) {
            if (lu.synced_to_supabase === 1 && !sbEmailSet.has(lu.email.trim().toLowerCase())) {
              delUserStmt.run(lu.id);
            }
          }
        }
      } else {
        const localUsers = db.prepare('SELECT id, email FROM users').all() as Array<{ id: number; email: string }>;
        for (const lu of localUsers) {
          emailToLocalUserId.set(lu.email.trim().toLowerCase(), lu.id);
        }
      }

      // B. Settings (pengaturan)
      if (!effectiveSetRes.error && effectiveSetRes.data) {
        const sbSet = effectiveSetRes.data;
        const localSet = db
          .prepare(
            'SELECT school_name, school_address, created_by, check_in_limit, check_out_start, school_days, synced_to_supabase FROM settings WHERE id = 1'
          )
          .get() as
          | {
              school_name: string;
              school_address: string;
              created_by: string;
              check_in_limit: string;
              check_out_start: string;
              school_days: string;
              synced_to_supabase: number;
            }
          | undefined;

        if (localSet && localSet.synced_to_supabase === 1) {
          const nextName = String(sbSet.nama_sekolah || localSet.school_name);
          const nextAddress =
            typeof sbSet.alamat_sekolah === 'string' && sbSet.alamat_sekolah.trim().length > 0
              ? sbSet.alamat_sekolah.trim()
              : localSet.school_address;
          const nextCreatedBy =
            typeof sbSet.created_by === 'string' && sbSet.created_by.trim().length > 0
              ? sbSet.created_by.trim()
              : localSet.created_by;
          const nextIn = String(sbSet.batas_jam_masuk || localSet.check_in_limit);
          const nextOut = String(sbSet.mulai_jam_pulang || localSet.check_out_start);
          const nextDays = String(sbSet.hari_sekolah || localSet.school_days || '[1,2,3,4,5]');
          if (
            nextName !== localSet.school_name ||
            nextAddress !== localSet.school_address ||
            nextCreatedBy !== localSet.created_by ||
            nextIn !== localSet.check_in_limit ||
            nextOut !== localSet.check_out_start ||
            nextDays !== localSet.school_days
          ) {
            db.prepare(
              'UPDATE settings SET school_name = ?, school_address = ?, created_by = ?, check_in_limit = ?, check_out_start = ?, school_days = ?, synced_to_supabase = 1 WHERE id = 1'
            ).run(nextName, nextAddress, nextCreatedBy, nextIn, nextOut, nextDays);
            pulled.pengaturan = 1;
            settingsOrHolidaysMutated = true;
          }
        }
      }

      // C. Classes (kelas)
      const classLowerToLocalId = new Map<string, number>();
      if (kelasRes.ok) {
        const localClasses = db
          .prepare('SELECT id, class_name, homeroom_teacher_id, synced_to_supabase FROM classes')
          .all() as Array<{
          id: number;
          class_name: string;
          homeroom_teacher_id: number | null;
          synced_to_supabase: number;
        }>;
        const localByLower = new Map(localClasses.map((c) => [c.class_name.trim().toLowerCase(), c]));
        const sbClassSet = new Set<string>();

        const insertClsStmt = db.prepare(
          'INSERT INTO classes (class_name, homeroom_teacher_id, synced_to_supabase) VALUES (?, ?, 1)'
        );
        const updateClsStmt = db.prepare(
          'UPDATE classes SET class_name = ?, homeroom_teacher_id = ?, synced_to_supabase = 1 WHERE id = ?'
        );

        for (const sc of kelasRes.rows) {
          const clsName = String(sc.nama_kelas || '').trim();
          if (!clsName) continue;
          const lower = clsName.toLowerCase();
          sbClassSet.add(lower);

          const waliEmail = sc.wali_kelas_email ? String(sc.wali_kelas_email).trim().toLowerCase() : '';
          const teacherId = waliEmail ? (emailToLocalUserId.get(waliEmail) ?? null) : null;

          const existing = localByLower.get(lower);
          if (!existing) {
            const info = insertClsStmt.run(clsName, teacherId);
            classLowerToLocalId.set(lower, Number(info.lastInsertRowid));
            pulled.kelas++;
          } else {
            classLowerToLocalId.set(lower, existing.id);
            if (existing.synced_to_supabase === 1) {
              updateClsStmt.run(clsName, teacherId, existing.id);
            }
          }
        }

        const delClsStmt = db.prepare('DELETE FROM classes WHERE id = ? AND synced_to_supabase = 1');
        for (const lc of localClasses) {
          if (lc.synced_to_supabase === 1 && !sbClassSet.has(lc.class_name.trim().toLowerCase())) {
            delClsStmt.run(lc.id);
          }
        }
      } else {
        const localClasses = db.prepare('SELECT id, class_name FROM classes').all() as Array<{
          id: number;
          class_name: string;
        }>;
        for (const lc of localClasses) {
          classLowerToLocalId.set(lc.class_name.trim().toLowerCase(), lc.id);
        }
      }

      // D. Students (siswa)
      const sbSiswaIdToLocalId = new Map<number, number>();
      if (siswaRes.ok) {
        const localStudents = db
          .prepare('SELECT id, nisn, username, rfid_uid, synced_to_supabase FROM students')
          .all() as Array<{
          id: number;
          nisn: string;
          username: string | null;
          rfid_uid: string | null;
          synced_to_supabase: number;
        }>;
        const localByNisn = new Map(localStudents.map((s) => [s.nisn.trim(), s]));
        const sbNisnSet = new Set<string>();

        const insertStuStmt = db.prepare(
          `INSERT INTO students (
             nisn, username, full_name, gender, class_id, rfid_uid, parent_phone,
             password_hash, pending_password_hash, pending_password_requested_at,
             password_verified_at, first_login_at, is_active, missed_card_count,
             deactivated_reason, synced_to_supabase
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        );
        const clearDupRfidStmt = db.prepare(
          'UPDATE students SET rfid_uid = NULL WHERE UPPER(rfid_uid) = ? AND id != ?'
        );
        const clearDupUsernameStmt = db.prepare(
          'UPDATE students SET username = nisn WHERE LOWER(username) = ? AND id != ?'
        );
        const insertMissingClsStmt = db.prepare(
          'INSERT INTO classes (class_name, homeroom_teacher_id, synced_to_supabase) VALUES (?, NULL, 0)'
        );

        for (const ss of siswaRes.rows) {
          const nisn = String(ss.nisn || '').trim();
          if (!nisn) continue;
          sbNisnSet.add(nisn);

          const username = String(ss.username || '').trim() || nisn;
          const fullName = String(ss.nama || nisn).trim();
          const gender = String(ss.jenis_kelamin || '').toUpperCase() === 'P' ? 'P' : 'L';
          const kelasName = String(ss.kelas || '').trim();
          let classId: number | null = null;
          if (kelasName && kelasName.toLowerCase() !== 'belum ada kelas') {
            classId = classLowerToLocalId.get(kelasName.toLowerCase()) ?? null;
            if (!classId) {
              const createdCls = insertMissingClsStmt.run(kelasName);
              classId = Number(createdCls.lastInsertRowid);
              classLowerToLocalId.set(kelasName.toLowerCase(), classId);
            }
          }

          const rawRfid = ss.rfid_uid ? String(ss.rfid_uid).trim().toUpperCase() : '';
          const rfidUid = rawRfid.length > 0 ? rawRfid : null;
          const parentPhone = String(ss.no_hp_ortu || '');
          const isActive = ss.aktif === false ? 0 : 1;
          const missedCount = Number(ss.kartu_ketinggalan_count ?? 0);
          const deactivatedReason = String(ss.alasan_nonaktif || '');

          const existing = localByNisn.get(nisn);
          const excludeId = existing ? existing.id : -1;

          // Clear stale RFID / username uniqueness collisions cleanly before writing
          if (rfidUid) {
            clearDupRfidStmt.run(rfidUid, excludeId);
          }
          clearDupUsernameStmt.run(username.toLowerCase(), excludeId);

          if (!existing) {
            const info = insertStuStmt.run(
              nisn,
              username,
              fullName,
              gender,
              classId,
              rfidUid,
              parentPhone,
              pulledPasswordHash ? (ss.password_hash ?? null) : null,
              pulledExtendedCols ? (ss.pending_password_hash ?? null) : null,
              pulledExtendedCols ? (ss.pending_password_requested_at ?? null) : null,
              pulledExtendedCols ? (ss.password_verified_at ?? null) : null,
              pulledExtendedCols ? (ss.first_login_at ?? null) : null,
              isActive,
              missedCount,
              deactivatedReason
            );
            sbSiswaIdToLocalId.set(ss.id, Number(info.lastInsertRowid));
            pulled.siswa++;
          } else {
            sbSiswaIdToLocalId.set(ss.id, existing.id);
            if (existing.synced_to_supabase === 1) {
              const setClauses = [
                'username = ?',
                'full_name = ?',
                'gender = ?',
                'class_id = ?',
                'rfid_uid = ?',
                'parent_phone = ?',
                'is_active = ?',
                'missed_card_count = ?',
                'deactivated_reason = ?',
                'synced_to_supabase = 1',
              ];
              const setParams: Array<string | number | null> = [
                username,
                fullName,
                gender,
                classId,
                rfidUid,
                parentPhone,
                isActive,
                missedCount,
                deactivatedReason,
              ];

              if (pulledPasswordHash) {
                setClauses.push('password_hash = ?');
                setParams.push(ss.password_hash ?? null);
              }
              if (pulledExtendedCols) {
                setClauses.push(
                  'pending_password_hash = ?',
                  'pending_password_requested_at = ?',
                  'password_verified_at = ?',
                  'first_login_at = ?'
                );
                setParams.push(
                  ss.pending_password_hash ?? null,
                  ss.pending_password_requested_at ?? null,
                  ss.password_verified_at ?? null,
                  ss.first_login_at ?? null
                );
              }

              setParams.push(existing.id);
              db.prepare(`UPDATE students SET ${setClauses.join(', ')} WHERE id = ?`).run(...setParams);
            }
          }
        }

        // Prune ONLY students previously synced with Supabase that were deleted remotely
        const delStuStmt = db.prepare('DELETE FROM students WHERE id = ? AND synced_to_supabase = 1');
        for (const ls of localStudents) {
          if (ls.synced_to_supabase === 1 && !sbNisnSet.has(ls.nisn.trim())) {
            delStuStmt.run(ls.id);
          }
        }
      }

      // E. Attendance Logs (absensi)
      if (absensiRes.ok && sbSiswaIdToLocalId.size > 0) {
        const localAttRows = db
          .prepare('SELECT id, student_id, date, synced_to_supabase FROM attendance_logs')
          .all() as Array<{ id: number; student_id: number; date: string; synced_to_supabase: number }>;
        const localAttMap = new Map(localAttRows.map((a) => [`${a.student_id}:${a.date}`, a]));
        const sbAttKeys = new Set<string>();

        const insertAttStmt = db.prepare(
          `INSERT INTO attendance_logs (
             student_id, date, check_in_time, check_out_time, status,
             card_issue_reason, notes, is_locked, synced_to_supabase, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, datetime('now'))`
        );
        const updateAttStmt = db.prepare(
          `UPDATE attendance_logs
           SET check_in_time = ?, check_out_time = ?, status = ?,
               card_issue_reason = ?, notes = ?, synced_to_supabase = 1
           WHERE id = ? AND synced_to_supabase = 1`
        );

        const validStatuses = new Set(['hadir', 'terlambat', 'izin', 'sakit', 'alpa']);

        for (const sa of absensiRes.rows) {
          const localStudentId = sbSiswaIdToLocalId.get(Number(sa.siswa_id));
          if (!localStudentId) continue;
          const tanggal = String(sa.tanggal || '').trim();
          const status = String(sa.status || '').trim();
          if (!tanggal || !validStatuses.has(status)) continue;

          const key = `${localStudentId}:${tanggal}`;
          sbAttKeys.add(key);

          const checkIn = sa.jam_masuk ? String(sa.jam_masuk) : null;
          const checkOut = sa.jam_pulang ? String(sa.jam_pulang) : null;
          const cardIssueReason =
            sa.keterangan_kartu === 'kartu_hilang' || sa.keterangan_kartu === 'kartu_ketinggalan'
              ? sa.keterangan_kartu
              : '';
          const notes = String(sa.keterangan || '');

          const existing = localAttMap.get(key);
          if (!existing) {
            insertAttStmt.run(localStudentId, tanggal, checkIn, checkOut, status, cardIssueReason, notes);
            pulled.absensi++;
          } else if (existing.synced_to_supabase === 1) {
            updateAttStmt.run(checkIn, checkOut, status, cardIssueReason, notes, existing.id);
          }
        }

        const delAttStmt = db.prepare('DELETE FROM attendance_logs WHERE id = ? AND synced_to_supabase = 1');
        for (const la of localAttRows) {
          if (la.synced_to_supabase === 1 && !sbAttKeys.has(`${la.student_id}:${la.date}`)) {
            delAttStmt.run(la.id);
          }
        }
      }

      // F. Holidays (hari_libur)
      if (holRes.ok) {
        const localHol = db
          .prepare('SELECT id, date, synced_to_supabase FROM holidays')
          .all() as Array<{ id: number; date: string; synced_to_supabase: number }>;
        const localByDate = new Map(localHol.map((h) => [h.date, h]));
        const sbDateSet = new Set<string>();

        const insertHolStmt = db.prepare(
          'INSERT INTO holidays (date, name, category, synced_to_supabase) VALUES (?, ?, ?, 1)'
        );
        const updateHolStmt = db.prepare(
          'UPDATE holidays SET name = ?, category = ?, synced_to_supabase = 1 WHERE id = ? AND synced_to_supabase = 1'
        );

        for (const sh of holRes.rows) {
          const dt = String(sh.tanggal || '').trim();
          const nm = String(sh.nama || '').trim();
          if (!dt || !nm) continue;
          sbDateSet.add(dt);
          const cat =
            sh.kategori === 'nasional' || sh.kategori === 'sekolah' || sh.kategori === 'dapodik'
              ? sh.kategori
              : 'dapodik';

          const existing = localByDate.get(dt);
          if (!existing) {
            insertHolStmt.run(dt, nm, cat);
            pulled.hari_libur++;
            settingsOrHolidaysMutated = true;
          } else if (existing.synced_to_supabase === 1) {
            updateHolStmt.run(nm, cat, existing.id);
            settingsOrHolidaysMutated = true;
          }
        }

        const delHolStmt = db.prepare('DELETE FROM holidays WHERE id = ? AND synced_to_supabase = 1');
        for (const lh of localHol) {
          if (lh.synced_to_supabase === 1 && !sbDateSet.has(lh.date)) {
            delHolStmt.run(lh.id);
            settingsOrHolidaysMutated = true;
          }
        }
      }

      // G. Announcements (pengumuman)
      if (annRes.ok) {
        const localAnn = db
          .prepare('SELECT id, synced_to_supabase FROM announcements')
          .all() as Array<{ id: number; synced_to_supabase: number }>;
        const localById = new Map(localAnn.map((a) => [a.id, a]));
        const sbIdSet = new Set<number>();

        const insertAnnStmt = db.prepare(
          `INSERT INTO announcements (
             id, title, content, category, is_active, created_by_name, created_at, updated_at, synced_to_supabase
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
        );
        const updateAnnStmt = db.prepare(
          `UPDATE announcements
           SET title = ?, content = ?, category = ?, is_active = ?, created_by_name = ?, synced_to_supabase = 1
           WHERE id = ? AND synced_to_supabase = 1`
        );

        const nowInfo = getJakartaDateTime();
        const fallbackStamp = `${nowInfo.date} ${nowInfo.time}`;

        for (const sa of annRes.rows) {
          const id = Number(sa.id);
          if (!Number.isInteger(id) || id <= 0) continue;
          sbIdSet.add(id);

          const title = String(sa.judul || '').trim();
          const content = String(sa.isi || '').trim();
          if (!title || !content) continue;
          const category = ['umum', 'penting', 'akademik', 'kegiatan'].includes(String(sa.kategori || ''))
            ? String(sa.kategori)
            : 'umum';
          const isActive = sa.aktif === false ? 0 : 1;
          const author = String(sa.dibuat_oleh || 'Administrator');
          const createdAt = sa.created_at ? String(sa.created_at) : fallbackStamp;
          const updatedAt = sa.updated_at ? String(sa.updated_at) : createdAt;

          const existing = localById.get(id);
          if (!existing) {
            insertAnnStmt.run(id, title, content, category, isActive, author, createdAt, updatedAt);
            pulled.pengumuman++;
          } else if (existing.synced_to_supabase === 1) {
            updateAnnStmt.run(title, content, category, isActive, author, existing.id);
          }
        }

        const delAnnStmt = db.prepare('DELETE FROM announcements WHERE id = ? AND synced_to_supabase = 1');
        for (const la of localAnn) {
          if (la.synced_to_supabase === 1 && !sbIdSet.has(la.id)) {
            delAnnStmt.run(la.id);
          }
        }
      }

      db.exec('COMMIT');
    } catch (txErr) {
      db.exec('ROLLBACK');
      throw txErr;
    }

    if (settingsOrHolidaysMutated) {
      invalidateScheduleCache();
    }

    lastPullAt = Date.now();
    const totalPulled =
      pulled.users +
      pulled.kelas +
      pulled.siswa +
      pulled.absensi +
      pulled.hari_libur +
      pulled.pengumuman +
      pulled.pengaturan;

    if (isForced || totalPulled > 0 || pushed > 0) {
      recordSyncLog(
        'all',
        'pull',
        true,
        `Sinkron otomatis: ${totalPulled} data baru ditarik dari Supabase, ${pushed} perubahan lokal dikirim.`
      );
    }

    return { ok: true, pushed, pulled };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Sync error';
    recordSyncLog('all', 'pull', false, `Gagal sinkron otomatis dari Supabase: ${msg}`);
    return { ok: false, pushed: 0, pulled: emptyCounts, error: msg };
  }
}

/**
 * Bidirectional sync: pushes any unsynced local changes to Supabase and pulls latest data into local SQLite.
 * Safe to call repeatedly across startup, logins, and reads via built-in coalescing & throttling.
 */
export async function syncFromSupabaseToLocal(options?: {
  force?: boolean;
  throttleMs?: number;
}): Promise<SupabasePullResult> {
  const emptyCounts = {
    users: 0,
    kelas: 0,
    siswa: 0,
    absensi: 0,
    hari_libur: 0,
    pengumuman: 0,
    pengaturan: 0,
  };

  if (!serverSupabase) {
    return { ok: false, skipped: true, pushed: 0, pulled: emptyCounts };
  }

  const force = Boolean(options?.force);
  const throttleMs = options?.throttleMs ?? 0;

  if (!force && throttleMs > 0 && lastPullAt > 0 && Date.now() - lastPullAt < throttleMs) {
    return { ok: true, skipped: true, pushed: 0, pulled: emptyCounts };
  }

  if (inflightPullPromise) {
    const firstResult = await inflightPullPromise;
    if (!force) {
      return firstResult;
    }
  }

  inflightPullPromise = runBidirectionalSyncCycle(force).finally(() => {
    inflightPullPromise = null;
  });

  return inflightPullPromise;
}

export interface SupabaseMigrationOptions {
  includeUsers?: boolean;
  includeClasses?: boolean;
  includeStudents?: boolean;
  includeAnnouncements?: boolean;
  includeAttendance?: boolean;
  includeHolidays?: boolean;
  includeSettings?: boolean;
}

export interface SupabaseMigrationSummary {
  ok: boolean;
  schemaPending?: boolean;
  message: string;
  migrated: {
    users: number;
    kelas: number;
    siswa: number;
    pengumuman: number;
    absensi: number;
    hari_libur: number;
    pengaturan: number;
  };
  usersList: Array<{ name: string; email: string; role: string }>;
  warnings: string[];
}

export async function migrateInitialDataToSupabase(
  options: SupabaseMigrationOptions
): Promise<SupabaseMigrationSummary> {
  const migrated = {
    users: 0,
    kelas: 0,
    siswa: 0,
    pengumuman: 0,
    absensi: 0,
    hari_libur: 0,
    pengaturan: 0,
  };
  const usersList: Array<{ name: string; email: string; role: string }> = [];
  const warnings: string[] = [];

  if (!serverSupabase) {
    return {
      ok: false,
      message: 'Konfigurasi Supabase (.env) belum lengkap di server.',
      migrated,
      usersList,
      warnings,
    };
  }

  const includeUsers = options.includeUsers !== false;
  const includeClasses = Boolean(options.includeClasses);
  const includeStudents = Boolean(options.includeStudents) || Boolean(options.includeAttendance);
  const includeAnnouncements = Boolean(options.includeAnnouncements);
  const includeAttendance = Boolean(options.includeAttendance);
  const includeHolidays = Boolean(options.includeHolidays);
  const includeSettings = Boolean(options.includeSettings);

  const isMissingTableError = (code?: string) => code === 'PGRST205' || code === '42P01';

  // 1. Migrate Staff Users
  if (includeUsers) {
    const localUsers = db
      .prepare('SELECT id, name, email, password_hash, role, phone FROM users ORDER BY id ASC')
      .all() as Array<{
      id: number;
      name: string;
      email: string;
      password_hash: string;
      role: string;
      phone: string;
    }>;

    if (localUsers.length > 0) {
      const { error } = await serverSupabase
        .from('users')
        .upsert(
          localUsers.map((u) => ({
            name: u.name,
            email: u.email.toLowerCase(),
            password_hash: u.password_hash,
            role: u.role,
            phone: u.phone || '',
          })),
          { onConflict: 'email' }
        )
        .select('id');

      if (error) {
        if (isMissingTableError(error.code)) {
          return {
            ok: false,
            schemaPending: true,
            message:
              'Tabel "users" belum dibuat di Supabase. Jalankan "Buat / Update Tabel Otomatis" atau eksekusi Skema SQL terlebih dahulu.',
            migrated,
            usersList,
            warnings,
          };
        }
        return {
          ok: false,
          message: `Gagal migrasi data user (${error.code || 'ERROR'}): ${error.message}`,
          migrated,
          usersList,
          warnings,
        };
      }

      db.exec('UPDATE users SET synced_to_supabase = 1');
      migrated.users = localUsers.length;
      for (const u of localUsers) {
        usersList.push({ name: u.name, email: u.email, role: u.role });
      }
    }
  }

  // 2. Migrate Classes -> public.kelas
  if (includeClasses) {
    const localClasses = db
      .prepare(
        `SELECT c.id, c.class_name, u.email as homeroom_email
         FROM classes c
         LEFT JOIN users u ON u.id = c.homeroom_teacher_id
         ORDER BY c.class_name ASC`
      )
      .all() as Array<{ id: number; class_name: string; homeroom_email: string | null }>;

    if (localClasses.length > 0) {
      const { error } = await serverSupabase
        .from('kelas')
        .upsert(
          localClasses.map((c) => ({
            nama_kelas: c.class_name,
            wali_kelas_email: c.homeroom_email || null,
          })),
          { onConflict: 'nama_kelas' }
        )
        .select('id');

      if (error) {
        if (isMissingTableError(error.code)) {
          warnings.push('Tabel "kelas" belum dibuat di Supabase.');
        } else {
          warnings.push(`Migrasi tabel kelas gagal: ${error.message}`);
        }
      } else {
        db.exec('UPDATE classes SET synced_to_supabase = 1');
        migrated.kelas = localClasses.length;
      }
    }
  }

  // 3. Migrate Students -> public.siswa
  const nisnToSupabaseId = new Map<string, number>();
  if (includeStudents) {
    const localStudents = db
      .prepare(
        `SELECT s.id, s.nisn, s.username, s.full_name, s.gender,
                COALESCE(c.class_name, 'Belum Ada Kelas') as class_name,
                s.rfid_uid, s.parent_phone, s.password_hash,
                s.pending_password_hash, s.pending_password_requested_at,
                s.password_verified_at, s.first_login_at,
                s.is_active, s.missed_card_count, s.deactivated_reason
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         ORDER BY s.id ASC`
      )
      .all() as unknown as LocalStudentSyncRow[];

    const CHUNK = 150;
    const markStuStmt = db.prepare('UPDATE students SET synced_to_supabase = 1 WHERE id = ?');
    for (let i = 0; i < localStudents.length; i += CHUNK) {
      const batch = localStudents.slice(i, i + CHUNK);
      const res = await upsertStudentBatchToSupabase(batch, 'id, nisn');

      if (res.error) {
        if (isMissingTableError(res.error.code)) {
          warnings.push('Tabel "siswa" belum dibuat di Supabase.');
        } else {
          warnings.push(`Batch migrasi siswa gagal: ${res.error.message}`);
        }
        break;
      }

      for (const s of batch) {
        markStuStmt.run(s.id);
      }
      migrated.siswa += batch.length;
      if (Array.isArray(res.data)) {
        for (const row of res.data as Array<{ id?: number; nisn?: string }>) {
          if (typeof row.id === 'number' && typeof row.nisn === 'string') {
            nisnToSupabaseId.set(row.nisn, row.id);
          }
        }
      }
    }
  }

  // 4. Migrate Announcements -> public.pengumuman
  if (includeAnnouncements) {
    const localAnnouncements = db
      .prepare(
        `SELECT id, title, content, category, is_active, created_by_name
         FROM announcements
         ORDER BY id ASC`
      )
      .all() as Array<{
      id: number;
      title: string;
      content: string;
      category: string;
      is_active: number;
      created_by_name: string;
    }>;

    if (localAnnouncements.length > 0) {
      const { error } = await serverSupabase
        .from('pengumuman')
        .upsert(
          localAnnouncements.map((a) => ({
            id: a.id,
            judul: a.title,
            isi: a.content,
            kategori: a.category || 'umum',
            aktif: a.is_active === 1,
            dibuat_oleh: a.created_by_name || 'Administrator',
            updated_at: new Date().toISOString(),
          })),
          { onConflict: 'id' }
        )
        .select('id');

      if (error) {
        if (isMissingTableError(error.code)) {
          warnings.push('Tabel "pengumuman" belum tersedia di Supabase.');
        } else {
          warnings.push(`Migrasi pengumuman gagal: ${error.message}`);
        }
      } else {
        db.exec('UPDATE announcements SET synced_to_supabase = 1');
        migrated.pengumuman = localAnnouncements.length;
      }
    }
  }

  // 5. Migrate Attendance Logs (Last 31 days max) -> public.absensi
  if (includeAttendance) {
    const localLogs = db
      .prepare(
        `SELECT al.id as log_id, s.nisn, al.date, al.check_in_time, al.check_out_time, al.status, al.notes, al.card_issue_reason
         FROM attendance_logs al
         JOIN students s ON s.id = al.student_id
         WHERE al.date >= date('now', '-31 days')
         ORDER BY al.date DESC`
      )
      .all() as Array<{
      log_id: number;
      nisn: string;
      date: string;
      check_in_time: string | null;
      check_out_time: string | null;
      status: string;
      notes: string;
      card_issue_reason: string;
    }>;

    let supportsCardCol = true;
    const CHUNK = 200;
    const mappedFull = localLogs
      .map((log) => {
        const supabaseSiswaId = nisnToSupabaseId.get(log.nisn);
        if (!supabaseSiswaId) return null;
        return {
          log_id: log.log_id,
          payload: {
            siswa_id: supabaseSiswaId,
            tanggal: log.date,
            jam_masuk: log.check_in_time || null,
            jam_pulang: log.check_out_time || null,
            status: log.status,
            keterangan_kartu: log.card_issue_reason || '',
            keterangan: log.notes || '',
            updated_at: new Date().toISOString(),
          },
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    const markAttStmt = db.prepare('UPDATE attendance_logs SET synced_to_supabase = 1 WHERE id = ?');
    for (let i = 0; i < mappedFull.length; i += CHUNK) {
      const batch = mappedFull.slice(i, i + CHUNK);
      const payload = supportsCardCol
        ? batch.map((b) => b.payload)
        : batch.map(({ payload: { keterangan_kartu: _drop, ...rest } }) => rest);

      let res = await serverSupabase
        .from('absensi')
        .upsert(payload, { onConflict: 'siswa_id,tanggal' })
        .select('id');

      if (
        res.error &&
        supportsCardCol &&
        (res.error.code === 'PGRST204' || res.error.message.includes('keterangan_kartu'))
      ) {
        supportsCardCol = false;
        const stripped = batch.map(({ payload: { keterangan_kartu: _drop, ...rest } }) => rest);
        res = await serverSupabase
          .from('absensi')
          .upsert(stripped, { onConflict: 'siswa_id,tanggal' })
          .select('id');
      }

      if (res.error) {
        if (isMissingTableError(res.error.code)) {
          warnings.push('Tabel "absensi" belum tersedia di Supabase.');
        } else {
          warnings.push(`Batch migrasi absensi gagal: ${res.error.message}`);
        }
        break;
      }
      for (const b of batch) {
        markAttStmt.run(b.log_id);
      }
      migrated.absensi += batch.length;
    }
  }

  // 6. Migrate Holidays -> public.hari_libur
  if (includeHolidays) {
    const localHol = db
      .prepare('SELECT date, name, category FROM holidays ORDER BY date ASC')
      .all() as Array<{ date: string; name: string; category: string }>;

    if (localHol.length > 0) {
      const { error } = await serverSupabase
        .from('hari_libur')
        .upsert(
          localHol.map((h) => ({
            tanggal: h.date,
            nama: h.name,
            kategori: h.category || 'dapodik',
          })),
          { onConflict: 'tanggal' }
        )
        .select('id');

      if (error) {
        if (isMissingTableError(error.code)) {
          warnings.push('Tabel "hari_libur" belum dibuat di Supabase — jalankan "Buat / Update Tabel Otomatis".');
        } else {
          warnings.push(`Migrasi hari libur gagal: ${error.message}`);
        }
      } else {
        db.exec('UPDATE holidays SET synced_to_supabase = 1');
        migrated.hari_libur = localHol.length;
      }
    }
  }

  // 7. Migrate Settings -> public.pengaturan
  if (includeSettings) {
    const localSet = db
      .prepare(
        'SELECT school_name, school_address, created_by, check_in_limit, check_out_start, school_days FROM settings WHERE id = 1'
      )
      .get() as
      | {
          school_name: string;
          school_address: string;
          created_by: string;
          check_in_limit: string;
          check_out_start: string;
          school_days: string;
        }
      | undefined;

    if (localSet) {
      const baseSetPayload = {
        id: 1,
        nama_sekolah: localSet.school_name,
        batas_jam_masuk: localSet.check_in_limit,
        mulai_jam_pulang: localSet.check_out_start,
        hari_sekolah: localSet.school_days || '[1,2,3,4,5]',
        updated_at: new Date().toISOString(),
      };
      const fullSetPayload = supportsExtendedSettingsCols
        ? {
            ...baseSetPayload,
            alamat_sekolah: localSet.school_address || '',
            created_by: localSet.created_by || 'Tim IT Sekolah',
          }
        : baseSetPayload;

      let res = await serverSupabase
        .from('pengaturan')
        .upsert(fullSetPayload, { onConflict: 'id' })
        .select('id');

      if (res.error && supportsExtendedSettingsCols && isExtendedSettingsColError(res.error)) {
        supportsExtendedSettingsCols = false;
        res = await serverSupabase
          .from('pengaturan')
          .upsert(baseSetPayload, { onConflict: 'id' })
          .select('id');
      }

      if (res.error) {
        if (isMissingTableError(res.error.code)) {
          warnings.push('Tabel "pengaturan" belum dibuat di Supabase — jalankan "Buat / Update Tabel Otomatis".');
        } else {
          warnings.push(`Migrasi pengaturan gagal: ${res.error.message}`);
        }
      } else {
        db.exec('UPDATE settings SET synced_to_supabase = 1 WHERE id = 1');
        migrated.pengaturan = 1;
      }
    }
  }

  const totalMigrated =
    migrated.users +
    migrated.kelas +
    migrated.siswa +
    migrated.pengumuman +
    migrated.absensi +
    migrated.hari_libur +
    migrated.pengaturan;

  const summaryMsg =
    warnings.length === 0
      ? `Sinkronisasi selesai. Total ${totalMigrated} baris data berhasil diperbarui ke Supabase.`
      : `Sinkronisasi selesai (${totalMigrated} baris diperbarui) dengan ${warnings.length} catatan tabel belum dibuat.`;

  recordSyncLog('all', 'migrate', warnings.length === 0, summaryMsg);

  return {
    ok: warnings.length === 0,
    message: summaryMsg,
    migrated,
    usersList,
    warnings,
  };
}

export interface ResetLogsAndHistoryOptions {
  resetAttendanceLogs?: boolean;
  resetTapEvents?: boolean;
  resetSyncLogs?: boolean;
  scope?: 'all' | 'today';
}

export interface ResetLogsAndHistoryResult {
  ok: boolean;
  message: string;
  scope: 'all' | 'today';
  deleted: {
    localAttendanceLogs: number;
    supabaseAbsensi: number;
    localTapEvents: number;
    syncActivityLogs: number;
  };
  warnings: string[];
}

export async function resetLogsAndHistoryInSupabase(
  options: ResetLogsAndHistoryOptions
): Promise<ResetLogsAndHistoryResult> {
  const resetAttendanceLogs = Boolean(options.resetAttendanceLogs);
  const resetTapEvents = Boolean(options.resetTapEvents);
  const resetSyncLogs = Boolean(options.resetSyncLogs);
  const scope: 'all' | 'today' = options.scope === 'today' ? 'today' : 'all';
  const { date: todayDate } = getJakartaDateTime();

  const deleted = {
    localAttendanceLogs: 0,
    supabaseAbsensi: 0,
    localTapEvents: 0,
    syncActivityLogs: 0,
  };
  const warnings: string[] = [];

  if (resetAttendanceLogs) {
    if (scope === 'today') {
      const info = db.prepare('DELETE FROM attendance_logs WHERE date = ?').run(todayDate);
      deleted.localAttendanceLogs = Number(info.changes) || 0;
    } else {
      const info = db.prepare('DELETE FROM attendance_logs').run();
      deleted.localAttendanceLogs = Number(info.changes) || 0;
    }

    if (serverSupabase) {
      try {
        const query =
          scope === 'today'
            ? serverSupabase.from('absensi').delete({ count: 'exact' }).eq('tanggal', todayDate)
            : serverSupabase.from('absensi').delete({ count: 'exact' }).gte('id', 0);
        const { count, error } = await query;
        if (error) {
          if (error.code !== 'PGRST205' && error.code !== '42P01') {
            warnings.push(`Gagal mereset tabel public.absensi di Supabase: ${error.message}`);
          }
        } else {
          deleted.supabaseAbsensi = count ?? 0;
        }
      } catch (err) {
        warnings.push(
          `Koneksi ke Supabase gagal saat mereset public.absensi: ${err instanceof Error ? err.message : 'Unknown error'}`
        );
      }
    }
  }

  if (resetTapEvents) {
    if (scope === 'today') {
      const info = db.prepare('DELETE FROM tap_events WHERE tap_date = ?').run(todayDate);
      deleted.localTapEvents = Number(info.changes) || 0;
    } else {
      const info = db.prepare('DELETE FROM tap_events').run();
      deleted.localTapEvents = Number(info.changes) || 0;
    }
  }

  if (resetSyncLogs) {
    deleted.syncActivityLogs = recentSyncLogs.length;
    recentSyncLogs.length = 0;
  } else if (resetAttendanceLogs || resetTapEvents) {
    const scopeLabel = scope === 'today' ? `hari ini (${todayDate})` : 'seluruh periode';
    recordSyncLog(
      resetAttendanceLogs ? 'absensi' : 'tap_events',
      'delete',
      warnings.length === 0,
      `Reset riwayat (${scopeLabel}): ${deleted.localAttendanceLogs} log absensi lokal, ${deleted.supabaseAbsensi} baris Supabase, ${deleted.localTapEvents} log tap RFID.`
    );
  }

  const parts: string[] = [];
  if (resetAttendanceLogs) {
    parts.push(
      `${deleted.localAttendanceLogs} riwayat absensi aplikasi & ${deleted.supabaseAbsensi} baris public.absensi Supabase`
    );
  }
  if (resetTapEvents) {
    parts.push(`${deleted.localTapEvents} log tap kartu RFID`);
  }
  if (resetSyncLogs) {
    parts.push(`${deleted.syncActivityLogs} log aktivitas sinkronisasi`);
  }

  const scopeDesc = scope === 'today' ? `untuk hari ini (${todayDate})` : 'untuk seluruh periode';
  const summaryMessage =
    parts.length > 0
      ? `Reset data log & riwayat berhasil ${scopeDesc}: ${parts.join(', ')} telah dibersihkan.`
      : 'Tidak ada kategori log yang dipilih untuk direset.';

  return {
    ok: warnings.length === 0,
    message: summaryMessage,
    scope,
    deleted,
    warnings,
  };
}

