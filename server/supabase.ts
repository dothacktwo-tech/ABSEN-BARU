import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Client as PgClient } from 'pg';
import { db, getJakartaDateTime } from './db.ts';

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
  'VITE_SUPABASE_URL',
  'SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
]);

const supabaseKey = readTrimmedServerEnv([
  'VITE_SUPABASE_PUBLISHABLE_KEY',
  'VITE_SUPABASE_ANON_KEY',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
]);

const missingVars: string[] = [];
if (!supabaseUrl) {
  missingVars.push('VITE_SUPABASE_URL');
}
if (!supabaseKey) {
  missingVars.push('VITE_SUPABASE_PUBLISHABLE_KEY (atau VITE_SUPABASE_ANON_KEY)');
}

if (missingVars.length > 0) {
  console.error(
    `[Supabase Server] Variabel environment belum diisi: ${missingVars.join(', ')}. ` +
      'Periksa file .env dan pastikan tidak ada spasi di awal/akhir nilai.'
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
    description: 'Nama sekolah, jam masuk, jam pulang & hari efektif',
    requiredColumns: ['id', 'nama_sekolah', 'batas_jam_masuk', 'mulai_jam_pulang', 'hari_sekolah'],
  },
] as const;

export type ManagedTableName = (typeof MANAGED_SUPABASE_TABLES)[number]['name'];

export interface SyncActivityLog {
  id: string;
  timestamp: string;
  table: string;
  action: 'upsert' | 'delete' | 'schema' | 'migrate';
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
  if (fs.existsSync(schemaPath)) {
    return fs.readFileSync(schemaPath, 'utf8');
  }
  return '-- schema.sql tidak ditemukan';
}

export function getSupabasePublicConfigInfo(): {
  configured: boolean;
  projectUrl: string;
  projectRef: string;
  keyPrefix: string;
  keyFormat: 'publishable' | 'anon' | 'missing';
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

  let keyFormat: 'publishable' | 'anon' | 'missing' = 'missing';
  if (supabaseKey.startsWith('sb_publishable_')) {
    keyFormat = 'publishable';
  } else if (supabaseKey.length > 0) {
    keyFormat = 'anon';
  }

  const keyPrefix = supabaseKey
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
  const isAllowedSupabaseHost =
    (host.endsWith('.supabase.co') && host.length > '.supabase.co'.length) ||
    (host.endsWith('.supabase.com') && host.length > '.supabase.com'.length);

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

  // 2. Detect pending data diffs between Local SQLite & Supabase (lightweight key-only selects)
  const tableMap = new Map(tables.map((t) => [t.name, t]));
  const dataUpdates: SupabaseDataUpdateItem[] = [];

  // 2a. Users diff (compare by lowercase email)
  {
    const sbTable = tableMap.get('users');
    const localUsers = db
      .prepare('SELECT name, email, role FROM users ORDER BY id ASC')
      .all() as Array<{ name: string; email: string; role: string }>;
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
      const { data: sbUsers } = await serverSupabase.from('users').select('email, role').limit(500);
      const sbEmailRole = new Map(
        (sbUsers || []).map((u) => [String(u.email || '').toLowerCase(), String(u.role || '')])
      );
      const pendingUsers = localUsers.filter((u) => !sbEmailRole.has(u.email.toLowerCase()));
      dataUpdates.push({
        table: 'users',
        label: 'Akun Staf & User',
        localCount: localUsers.length,
        supabaseCount: sbTable.rowCount ?? (sbUsers?.length ?? 0),
        pendingCount: pendingUsers.length,
        status: pendingUsers.length > 0 ? 'pending' : 'synced',
        sampleItems: pendingUsers.slice(0, 5).map((u) => `${u.name} (${u.email})`),
      });
    }
  }

  // 2b. Kelas diff (compare by nama_kelas)
  {
    const sbTable = tableMap.get('kelas');
    const localClasses = db
      .prepare('SELECT class_name FROM classes ORDER BY class_name ASC')
      .all() as Array<{ class_name: string }>;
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
      const { data: sbClasses } = await serverSupabase.from('kelas').select('nama_kelas').limit(500);
      const sbSet = new Set((sbClasses || []).map((c) => String(c.nama_kelas || '').toLowerCase()));
      const pending = localClasses.filter((c) => !sbSet.has(c.class_name.toLowerCase()));
      dataUpdates.push({
        table: 'kelas',
        label: 'Data Kelas',
        localCount: localClasses.length,
        supabaseCount: sbTable.rowCount ?? (sbClasses?.length ?? 0),
        pendingCount: pending.length,
        status: pending.length > 0 ? 'pending' : 'synced',
        sampleItems: pending.slice(0, 5).map((c) => c.class_name),
      });
    }
  }

  // 2c. Siswa diff (compare by nisn)
  {
    const sbTable = tableMap.get('siswa');
    const localStudents = db
      .prepare('SELECT nisn, full_name FROM students ORDER BY id DESC')
      .all() as Array<{ nisn: string; full_name: string }>;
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
      const { data: sbStudents } = await serverSupabase.from('siswa').select('nisn').limit(2000);
      const sbSet = new Set((sbStudents || []).map((s) => String(s.nisn || '')));
      const pending = localStudents.filter((s) => !sbSet.has(s.nisn));
      dataUpdates.push({
        table: 'siswa',
        label: 'Data Siswa',
        localCount: localStudents.length,
        supabaseCount: sbTable.rowCount ?? (sbStudents?.length ?? 0),
        pendingCount: pending.length,
        status: pending.length > 0 ? 'pending' : 'synced',
        sampleItems: pending.slice(0, 5).map((s) => `${s.full_name} (${s.nisn})`),
      });
    }
  }

  // 2d. Absensi diff (last 31 days)
  {
    const sbTable = tableMap.get('absensi');
    const local31 = localCounts.attendanceLast31Days;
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
      const pendingEst = Math.max(0, local31 - sbCount);
      dataUpdates.push({
        table: 'absensi',
        label: 'Riwayat Absensi (31 Hari)',
        localCount: local31,
        supabaseCount: sbCount,
        pendingCount: pendingEst,
        status: pendingEst > 0 ? 'pending' : 'synced',
        sampleItems: pendingEst > 0 ? [`${pendingEst} catatan absensi belum masuk ke Supabase`] : [],
      });
    }
  }

  // 2e. Pengumuman diff
  {
    const sbTable = tableMap.get('pengumuman');
    const localAnn = db
      .prepare('SELECT id, title FROM announcements ORDER BY id DESC')
      .all() as Array<{ id: number; title: string }>;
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
      const { data: sbAnn } = await serverSupabase.from('pengumuman').select('id').limit(500);
      const sbSet = new Set((sbAnn || []).map((a) => Number(a.id)));
      const pending = localAnn.filter((a) => !sbSet.has(a.id));
      dataUpdates.push({
        table: 'pengumuman',
        label: 'Pengumuman Sekolah',
        localCount: localAnn.length,
        supabaseCount: sbTable.rowCount ?? (sbAnn?.length ?? 0),
        pendingCount: pending.length,
        status: pending.length > 0 ? 'pending' : 'synced',
        sampleItems: pending.slice(0, 4).map((a) => a.title),
      });
    }
  }

  // 2f. Hari Libur diff
  {
    const sbTable = tableMap.get('hari_libur');
    const localHol = db
      .prepare('SELECT date, name FROM holidays ORDER BY date DESC')
      .all() as Array<{ date: string; name: string }>;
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
      const { data: sbHol } = await serverSupabase.from('hari_libur').select('tanggal').limit(500);
      const sbSet = new Set((sbHol || []).map((h) => String(h.tanggal || '')));
      const pending = localHol.filter((h) => !sbSet.has(h.date));
      dataUpdates.push({
        table: 'hari_libur',
        label: 'Hari Libur Sekolah',
        localCount: localHol.length,
        supabaseCount: sbTable.rowCount ?? (sbHol?.length ?? 0),
        pendingCount: pending.length,
        status: pending.length > 0 ? 'pending' : 'synced',
        sampleItems: pending.slice(0, 4).map((h) => `${h.date} — ${h.name}`),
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
      const sbCount = sbTable.rowCount ?? 0;
      const pending = sbCount === 0 && localCounts.settings > 0 ? 1 : 0;
      dataUpdates.push({
        table: 'pengaturan',
        label: 'Pengaturan Absensi',
        localCount: localCounts.settings,
        supabaseCount: sbCount,
        pendingCount: pending,
        status: pending > 0 ? 'pending' : 'synced',
        sampleItems: pending > 0 ? ['Pengaturan jadwal sekolah belum disinkronkan'] : [],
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
// Real-Time Automatic CRUD Sync Helpers (App -> Supabase)
// ============================================================================

export async function syncUserToSupabase(userId: number, previousEmail?: string): Promise<void> {
  if (!serverSupabase) return;
  try {
    const row = db
      .prepare('SELECT name, email, password_hash, role, phone FROM users WHERE id = ?')
      .get(userId) as
      | { name: string; email: string; password_hash: string; role: string; phone: string }
      | undefined;
    if (!row) return;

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
    } else {
      recordSyncLog('users', 'upsert', true, `User ${row.name} (${cleanEmail}) tersinkron ke Supabase.`);
    }
  } catch (err) {
    recordSyncLog('users', 'upsert', false, err instanceof Error ? err.message : 'Network error');
  }
}

export async function deleteUserFromSupabase(email: string): Promise<void> {
  if (!serverSupabase || !email) return;
  try {
    const cleanEmail = email.trim().toLowerCase();
    const { error } = await serverSupabase.from('users').delete().eq('email', cleanEmail);
    if (error) {
      recordSyncLog('users', 'delete', false, `Gagal hapus user ${cleanEmail}: ${error.message}`);
    } else {
      recordSyncLog('users', 'delete', true, `User ${cleanEmail} dihapus dari Supabase.`);
    }
  } catch (err) {
    recordSyncLog('users', 'delete', false, err instanceof Error ? err.message : 'Network error');
  }
}

export async function syncClassToSupabase(classId: number, previousClassName?: string): Promise<void> {
  if (!serverSupabase) return;
  try {
    const row = db
      .prepare(
        `SELECT c.class_name, u.email as wali_email
         FROM classes c
         LEFT JOIN users u ON u.id = c.homeroom_teacher_id
         WHERE c.id = ?`
      )
      .get(classId) as { class_name: string; wali_email: string | null } | undefined;
    if (!row) return;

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
    } else {
      recordSyncLog('kelas', 'upsert', true, `Kelas ${row.class_name} tersinkron ke Supabase.`);
    }
  } catch (err) {
    recordSyncLog('kelas', 'upsert', false, err instanceof Error ? err.message : 'Network error');
  }
}

export async function deleteClassFromSupabase(className: string): Promise<void> {
  if (!serverSupabase || !className) return;
  try {
    const { error } = await serverSupabase.from('kelas').delete().eq('nama_kelas', className);
    if (error) {
      recordSyncLog('kelas', 'delete', false, `Gagal hapus kelas ${className}: ${error.message}`);
    } else {
      recordSyncLog('kelas', 'delete', true, `Kelas ${className} dihapus dari Supabase.`);
    }
  } catch (err) {
    recordSyncLog('kelas', 'delete', false, err instanceof Error ? err.message : 'Network error');
  }
}

function buildSupabaseStudentPayload(
  s: {
    nisn: string;
    username: string | null;
    full_name: string;
    gender: string;
    class_name: string;
    rfid_uid: string | null;
    parent_phone: string;
    password_hash: string | null;
    is_active: number;
    missed_card_count: number;
    deactivated_reason: string;
  },
  includePasswordHash: boolean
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
  return base;
}

export async function syncStudentToSupabase(studentId: number, previousNisn?: string): Promise<number | null> {
  if (!serverSupabase) return null;
  try {
    const row = db
      .prepare(
        `SELECT s.nisn, s.username, s.full_name, s.gender,
                COALESCE(c.class_name, 'Belum Ada Kelas') as class_name,
                s.rfid_uid, s.parent_phone, s.password_hash,
                s.is_active, s.missed_card_count, s.deactivated_reason
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         WHERE s.id = ?`
      )
      .get(studentId) as
      | {
          nisn: string;
          username: string | null;
          full_name: string;
          gender: string;
          class_name: string;
          rfid_uid: string | null;
          parent_phone: string;
          password_hash: string | null;
          is_active: number;
          missed_card_count: number;
          deactivated_reason: string;
        }
      | undefined;
    if (!row) return null;

    if (previousNisn && previousNisn !== row.nisn) {
      await serverSupabase.from('siswa').delete().eq('nisn', previousNisn);
    }

    let result = await serverSupabase
      .from('siswa')
      .upsert(buildSupabaseStudentPayload(row, true), { onConflict: 'nisn' })
      .select('id')
      .single();

    // Fallback gracefully if Supabase `siswa` table does not yet have `password_hash` column
    if (result.error && (result.error.code === 'PGRST204' || result.error.message.includes('password_hash'))) {
      result = await serverSupabase
        .from('siswa')
        .upsert(buildSupabaseStudentPayload(row, false), { onConflict: 'nisn' })
        .select('id')
        .single();
    }

    if (result.error) {
      recordSyncLog('siswa', 'upsert', false, `Gagal sinkron siswa ${row.full_name}: ${result.error.message}`);
      return null;
    }

    recordSyncLog('siswa', 'upsert', true, `Siswa ${row.full_name} (${row.nisn}) tersinkron ke Supabase.`);
    return typeof result.data?.id === 'number' ? result.data.id : null;
  } catch (err) {
    recordSyncLog('siswa', 'upsert', false, err instanceof Error ? err.message : 'Network error');
    return null;
  }
}

export async function deleteStudentFromSupabase(nisn: string): Promise<void> {
  if (!serverSupabase || !nisn) return;
  try {
    const { error } = await serverSupabase.from('siswa').delete().eq('nisn', nisn);
    if (error) {
      recordSyncLog('siswa', 'delete', false, `Gagal hapus siswa NISN ${nisn}: ${error.message}`);
    } else {
      recordSyncLog('siswa', 'delete', true, `Siswa NISN ${nisn} dihapus dari Supabase.`);
    }
  } catch (err) {
    recordSyncLog('siswa', 'delete', false, err instanceof Error ? err.message : 'Network error');
  }
}

export async function deleteStudentsBulkFromSupabase(nisns: string[]): Promise<void> {
  if (!serverSupabase || nisns.length === 0) return;
  const cleaned = Array.from(new Set(nisns.map((n) => n.trim()).filter(Boolean)));
  if (cleaned.length === 0) return;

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
        return;
      }
      deletedCount += batch.length;
    }
    recordSyncLog('siswa', 'delete', true, `${deletedCount} siswa dihapus masal dari Supabase.`);
  } catch (err) {
    recordSyncLog('siswa', 'delete', false, err instanceof Error ? err.message : 'Network error');
  }
}

export async function syncAnnouncementToSupabase(announcementId: number): Promise<void> {
  if (!serverSupabase) return;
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
    if (!row) return;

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
    } else {
      recordSyncLog('pengumuman', 'upsert', true, `Pengumuman "${row.title.slice(0, 40)}" tersinkron ke Supabase.`);
    }
  } catch (err) {
    recordSyncLog('pengumuman', 'upsert', false, err instanceof Error ? err.message : 'Network error');
  }
}

export async function deleteAnnouncementFromSupabase(announcementId: number): Promise<void> {
  if (!serverSupabase) return;
  try {
    const { error } = await serverSupabase.from('pengumuman').delete().eq('id', announcementId);
    if (error) {
      recordSyncLog('pengumuman', 'delete', false, `Gagal hapus pengumuman #${announcementId}: ${error.message}`);
    } else {
      recordSyncLog('pengumuman', 'delete', true, `Pengumuman #${announcementId} dihapus dari Supabase.`);
    }
  } catch (err) {
    recordSyncLog('pengumuman', 'delete', false, err instanceof Error ? err.message : 'Network error');
  }
}

export async function syncHolidayToSupabase(holidayId: number): Promise<void> {
  if (!serverSupabase) return;
  try {
    const row = db
      .prepare('SELECT date, name, category FROM holidays WHERE id = ?')
      .get(holidayId) as { date: string; name: string; category: string } | undefined;
    if (!row) return;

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
    } else {
      recordSyncLog('hari_libur', 'upsert', true, `Hari libur ${row.date} (${row.name}) tersinkron ke Supabase.`);
    }
  } catch {
    // non-blocking
  }
}

export async function deleteHolidayFromSupabase(date: string): Promise<void> {
  if (!serverSupabase || !date) return;
  try {
    const { error } = await serverSupabase.from('hari_libur').delete().eq('tanggal', date);
    if (!error) {
      recordSyncLog('hari_libur', 'delete', true, `Hari libur ${date} dihapus dari Supabase.`);
    }
  } catch {
    // non-blocking
  }
}

export async function syncSettingsToSupabase(): Promise<void> {
  if (!serverSupabase) return;
  try {
    const row = db
      .prepare('SELECT school_name, check_in_limit, check_out_start, school_days FROM settings WHERE id = 1')
      .get() as
      | { school_name: string; check_in_limit: string; check_out_start: string; school_days: string }
      | undefined;
    if (!row) return;

    const { error } = await serverSupabase
      .from('pengaturan')
      .upsert(
        {
          id: 1,
          nama_sekolah: row.school_name,
          batas_jam_masuk: row.check_in_limit,
          mulai_jam_pulang: row.check_out_start,
          hari_sekolah: row.school_days || '[1,2,3,4,5]',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      )
      .select('id');

    if (!error) {
      recordSyncLog('pengaturan', 'upsert', true, 'Pengaturan jadwal sekolah tersinkron ke Supabase.');
    }
  } catch {
    // non-blocking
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
}): Promise<void> {
  if (!serverSupabase) return;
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
        // Auto-create student in Supabase first so FK constraint succeeds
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
      return;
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
    } else {
      recordSyncLog(
        'absensi',
        'upsert',
        true,
        `Absensi NISN ${targetNisn} (${record.tanggal}, ${record.status}) tersinkron ke Supabase.`
      );
    }
  } catch (err) {
    recordSyncLog('absensi', 'upsert', false, err instanceof Error ? err.message : 'Network error');
  }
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
      .prepare('SELECT name, email, password_hash, role, phone FROM users ORDER BY id ASC')
      .all() as Array<{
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
        `SELECT c.class_name, u.email as homeroom_email
         FROM classes c
         LEFT JOIN users u ON u.id = c.homeroom_teacher_id
         ORDER BY c.class_name ASC`
      )
      .all() as Array<{ class_name: string; homeroom_email: string | null }>;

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
                s.is_active, s.missed_card_count, s.deactivated_reason
         FROM students s
         LEFT JOIN classes c ON c.id = s.class_id
         ORDER BY s.id ASC`
      )
      .all() as Array<{
      id: number;
      nisn: string;
      username: string | null;
      full_name: string;
      gender: string;
      class_name: string;
      rfid_uid: string | null;
      parent_phone: string;
      password_hash: string | null;
      is_active: number;
      missed_card_count: number;
      deactivated_reason: string;
    }>;

    let supportsPasswordHash = true;
    const CHUNK = 150;
    for (let i = 0; i < localStudents.length; i += CHUNK) {
      const batch = localStudents.slice(i, i + CHUNK);
      let res = await serverSupabase
        .from('siswa')
        .upsert(
          batch.map((s) => buildSupabaseStudentPayload(s, supportsPasswordHash)),
          { onConflict: 'nisn' }
        )
        .select('id, nisn');

      if (
        res.error &&
        supportsPasswordHash &&
        (res.error.code === 'PGRST204' || res.error.message.includes('password_hash'))
      ) {
        supportsPasswordHash = false;
        res = await serverSupabase
          .from('siswa')
          .upsert(
            batch.map((s) => buildSupabaseStudentPayload(s, false)),
            { onConflict: 'nisn' }
          )
          .select('id, nisn');
      }

      if (res.error) {
        if (isMissingTableError(res.error.code)) {
          warnings.push('Tabel "siswa" belum dibuat di Supabase.');
        } else {
          warnings.push(`Batch migrasi siswa gagal: ${res.error.message}`);
        }
        break;
      }

      migrated.siswa += batch.length;
      if (Array.isArray(res.data)) {
        for (const row of res.data) {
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
        migrated.pengumuman = localAnnouncements.length;
      }
    }
  }

  // 5. Migrate Attendance Logs (Last 31 days max) -> public.absensi
  if (includeAttendance) {
    const localLogs = db
      .prepare(
        `SELECT s.nisn, al.date, al.check_in_time, al.check_out_time, al.status, al.notes, al.card_issue_reason
         FROM attendance_logs al
         JOIN students s ON s.id = al.student_id
         WHERE al.date >= date('now', '-31 days')
         ORDER BY al.date DESC`
      )
      .all() as Array<{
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
          siswa_id: supabaseSiswaId,
          tanggal: log.date,
          jam_masuk: log.check_in_time || null,
          jam_pulang: log.check_out_time || null,
          status: log.status,
          keterangan_kartu: log.card_issue_reason || '',
          keterangan: log.notes || '',
          updated_at: new Date().toISOString(),
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    for (let i = 0; i < mappedFull.length; i += CHUNK) {
      const batch = mappedFull.slice(i, i + CHUNK);
      const payload = supportsCardCol
        ? batch
        : batch.map(({ keterangan_kartu: _drop, ...rest }) => rest);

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
        const stripped = batch.map(({ keterangan_kartu: _drop, ...rest }) => rest);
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
        migrated.hari_libur = localHol.length;
      }
    }
  }

  // 7. Migrate Settings -> public.pengaturan
  if (includeSettings) {
    const localSet = db
      .prepare('SELECT school_name, check_in_limit, check_out_start, school_days FROM settings WHERE id = 1')
      .get() as
      | { school_name: string; check_in_limit: string; check_out_start: string; school_days: string }
      | undefined;

    if (localSet) {
      const { error } = await serverSupabase
        .from('pengaturan')
        .upsert(
          {
            id: 1,
            nama_sekolah: localSet.school_name,
            batas_jam_masuk: localSet.check_in_limit,
            mulai_jam_pulang: localSet.check_out_start,
            hari_sekolah: localSet.school_days || '[1,2,3,4,5]',
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        )
        .select('id');

      if (error) {
        if (isMissingTableError(error.code)) {
          warnings.push('Tabel "pengaturan" belum dibuat di Supabase — jalankan "Buat / Update Tabel Otomatis".');
        } else {
          warnings.push(`Migrasi pengaturan gagal: ${error.message}`);
        }
      } else {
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
