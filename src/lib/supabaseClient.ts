import { createClient, type SupabaseClient } from '@supabase/supabase-js';

type ViteEnvRecord = Record<string, string | boolean | undefined>;

function readTrimmedEnv(env: ViteEnvRecord, keys: string[]): string {
  for (const key of keys) {
    const val = env[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

const env = (import.meta.env ?? {}) as ViteEnvRecord;

const supabaseUrl = readTrimmedEnv(env, [
  'VITE_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
]);

const supabaseKey = readTrimmedEnv(env, [
  'VITE_SUPABASE_PUBLISHABLE_KEY',
  'VITE_SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
]);

const missingEnvVars: string[] = [];
if (!supabaseUrl) {
  missingEnvVars.push('VITE_SUPABASE_URL');
}
if (!supabaseKey) {
  missingEnvVars.push('VITE_SUPABASE_PUBLISHABLE_KEY (atau VITE_SUPABASE_ANON_KEY)');
}

if (missingEnvVars.length > 0) {
  console.error(
    `[Supabase] Konfigurasi environment belum lengkap. Variabel yang belum diisi: ${missingEnvVars.join(', ')}. ` +
      'Pastikan file .env sudah diisi tanpa spasi berlebih.'
  );
}

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      realtime: {
        params: {
          eventsPerSecond: 1,
        },
      },
    })
  : null;

// Specific column selections to minimize bandwidth (no select('*'))
export const SISWA_PROFILE_COLUMNS = 'id, nisn, nama, kelas, jenis_kelamin, rfid_uid, aktif';
export const ABSENSI_HISTORY_COLUMNS = 'id, tanggal, jam_masuk, jam_pulang, status, keterangan';
export const MAX_STUDENT_HISTORY_ROWS = 31;

export async function fetchStudentAttendanceFromSupabase(siswaId: number, limit = MAX_STUDENT_HISTORY_ROWS) {
  if (!supabase) {
    return { data: null, error: new Error('Supabase client belum terkonfigurasi.') };
  }
  const safeLimit = Math.min(Math.max(1, limit), MAX_STUDENT_HISTORY_ROWS);
  return supabase
    .from('absensi')
    .select(ABSENSI_HISTORY_COLUMNS)
    .eq('siswa_id', siswaId)
    .order('tanggal', { ascending: false })
    .limit(safeLimit);
}
