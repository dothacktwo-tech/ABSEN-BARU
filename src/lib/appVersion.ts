export interface AppUpdateEntry {
  version: string;
  releasedAt: string;
  title: string;
  summary: string;
  changes: string[];
  requiresSchemaUpdate?: boolean;
  affectedTables?: string[];
}

export interface ManagedSupabaseTableSpec {
  name: 'users' | 'kelas' | 'siswa' | 'absensi' | 'pengumuman' | 'hari_libur' | 'pengaturan';
  label: string;
  description: string;
  requiredColumns: Array<{
    name: string;
    sqlDefinition: string;
    detail: string;
  }>;
}

export const APP_VERSION = '2.9.0';
export const APP_RELEASE_DATE = '2026-05-19';

export function formatPasswordDeadlineLabel(hours: number): string {
  const safeHours = Math.max(0, Math.round(Number(hours) || 0));
  if (safeHours <= 0) return 'Nonaktif (Tanpa batas otomatis)';
  if (safeHours % 24 === 0) {
    const days = safeHours / 24;
    if (days <= 3) {
      return `${days}x24 jam (${safeHours} jam)`;
    }
    return `${days} hari (${safeHours} jam)`;
  }
  if (safeHours > 24) {
    const days = Math.floor(safeHours / 24);
    const rem = safeHours % 24;
    return `${days} hari ${rem} jam (${safeHours} jam)`;
  }
  return `${safeHours} jam`;
}

export const APP_UPDATES: AppUpdateEntry[] = [
  {
    version: '2.9.0',
    releasedAt: '2026-05-19',
    title: 'Login Portal Akun Nonaktif, Pengajuan Aktivasi & Verifikasi Otomatis 1x24 Jam',
    summary:
      'Siswa dengan akun nonaktif tetap dapat login ke portal untuk melihat status akun (Aktif/Nonaktif), penjelasan larangan absensi RFID, serta mengajukan pengaktifan akun yang diverifikasi Admin atau otomatis aktif dalam 1x24 jam — skema yang sama berlaku untuk verifikasi ganti password awal.',
    requiresSchemaUpdate: true,
    affectedTables: ['siswa'],
    changes: [
      'Kolom baru siswa.reactivation_requested_at dan siswa.reactivation_note untuk mencatat pengajuan aktivasi ulang akun dari portal siswa.',
      'Siswa dengan akun nonaktif tetap bisa login ke dashboard untuk melihat status Aktif/Nonaktif dan mengajukan pengaktifan akun, sementara absensi kartu RFID tetap diblokir sampai akun aktif.',
      'Verifikasi Admin & verifikasi otomatis 1x24 jam diterapkan seragam untuk pengajuan pengaktifan akun siswa maupun pengajuan penggantian password awal.',
      'Antrean Verifikasi Pengaktifan Akun Siswa tersedia di halaman Data Siswa bagi Administrator.',
    ],
  },
  {
    version: '2.8.0',
    releasedAt: '2026-05-18',
    title: 'Batas Waktu Ganti Password Awal & Aktif/Nonaktif Siswa Masal',
    summary:
      'Admin kini dapat mengatur durasi batas waktu penggantian password default siswa (1–720 jam atau nonaktif) serta mengaktifkan/menonaktifkan siswa secara masal dengan pop-up animasi progress penyimpanan ke database.',
    requiresSchemaUpdate: true,
    affectedTables: ['pengaturan'],
    changes: [
      'Kolom baru pengaturan.password_change_deadline_hours (default 48 jam; 0 = nonaktif) untuk mengelola tenggat penggantian password awal siswa.',
      'Fitur Aktif/Nonaktif Siswa Masal (per siswa terpilih, per kelas, atau semua siswa) dengan tombol Simpan dan pop-up animasi loading progress ke database.',
      'Penonaktifan otomatis akun siswa yang melewati batas waktu kini mengikuti durasi yang diatur Admin secara real-time di Supabase maupun server.',
      'Mengaktifkan kembali akun siswa atau mereset password otomatis menyegarkan waktu login awal sehingga siswa mendapat tenggat waktu baru.',
    ],
  },
  {
    version: '2.7.0',
    releasedAt: '2026-05-15',
    title: 'Backup & Restore Data, Auto-Logout Siswa, Konfirmasi Hapus & Info Update Supabase',
    summary:
      'Menambahkan pengamanan hapus data di seluruh menu, backup & pulihkan data lengkap, batas waktu sesi login siswa tidak aktif yang dapat diatur admin, serta deteksi update aplikasi & skema database di Pengaturan Supabase.',
    requiresSchemaUpdate: true,
    affectedTables: ['pengaturan'],
    changes: [
      'Kolom baru pengaturan.student_idle_timeout_minutes (default 15 menit) untuk mengatur durasi tutup otomatis sesi siswa saat tidak ada aktivitas.',
      'Fitur Backup (.json) & Pulihkan Data lengkap untuk Administrator (pengaturan, kelas, siswa, riwayat absensi, hari libur, dan pengumuman) tanpa mereset password kustom siswa.',
      'Konfirmasi modal seragam untuk seluruh aksi hapus data (termasuk pengumuman dan pembersihan log sinkronisasi).',
      'Panel Info Update Aplikasi & pemeriksaan kolom skema otomatis di halaman Pengaturan Supabase.',
    ],
  },
  {
    version: '2.6.0',
    releasedAt: '2026-05-10',
    title: 'Sesi Login Tetap Aktif, Progress Upload/Update Siswa & Perlindungan Password',
    summary:
      'Menjaga sesi login saat refresh browser, menampilkan progress bar langsung saat upload/update data siswa, dan melindungi password kustom siswa agar tidak kembali ke default.',
    requiresSchemaUpdate: false,
    changes: [
      'Refresh browser mempertahankan sesi login pengguna sampai klik tombol Keluar / Sign Out.',
      'Upload masal siswa mendukung mode Upload Baru & Update Data dengan konfirmasi data eksisting dan progress real-time.',
      'Password kustom yang sudah diubah siswa tidak akan ter-reset ke default saat Admin melakukan update data.',
    ],
  },
  {
    version: '2.5.0',
    releasedAt: '2026-05-04',
    title: 'Konfirmasi Kartu RFID Awal, Peringkat 1 Minggu & Kelola Banner Siswa',
    summary:
      'Verifikasi kartu RFID saat login perdana, pembukaan peringkat absensi setelah 7 hari berjalan, serta peningkatan keamanan & kecepatan aplikasi.',
    requiresSchemaUpdate: true,
    affectedTables: ['siswa', 'pengaturan', 'absensi'],
    changes: [
      'Siswa wajib mengonfirmasi/mengisi nomor kartu RFID 1 kali pada login awal bersamaan dengan perubahan password default.',
      'Peringkat absensi siswa ditampilkan setelah periode absensi berjalan minimal 1 minggu (7 hari).',
      'Simulasi tap kartu tidak menyimpan riwayat log, dan tap ganda siswa yang sudah absen hanya menampilkan notifikasi status.',
    ],
  },
];

export const MANAGED_SUPABASE_TABLE_SPECS: readonly ManagedSupabaseTableSpec[] = [
  {
    name: 'users',
    label: 'Akun Staf & User',
    description: 'Administrator, Guru Piket, dan Wali Kelas',
    requiredColumns: [
      { name: 'id', sqlDefinition: 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY', detail: 'Primary key user' },
      { name: 'name', sqlDefinition: "TEXT NOT NULL DEFAULT ''", detail: 'Nama lengkap staf' },
      { name: 'email', sqlDefinition: 'TEXT NOT NULL', detail: 'Email/username login staf' },
      { name: 'password_hash', sqlDefinition: 'TEXT NOT NULL', detail: 'Hash password aman' },
      { name: 'role', sqlDefinition: "TEXT NOT NULL DEFAULT 'teacher'", detail: 'Peran akses (admin/piket/teacher)' },
      { name: 'phone', sqlDefinition: "TEXT NOT NULL DEFAULT ''", detail: 'Nomor telepon/WA wali kelas' },
    ],
  },
  {
    name: 'kelas',
    label: 'Data Kelas',
    description: 'Daftar rombongan belajar & wali kelas',
    requiredColumns: [
      { name: 'id', sqlDefinition: 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY', detail: 'Primary key kelas' },
      { name: 'nama_kelas', sqlDefinition: 'TEXT NOT NULL', detail: 'Nama rombel/kelas' },
      { name: 'wali_kelas_email', sqlDefinition: 'TEXT NULL', detail: 'Email wali kelas terkait' },
    ],
  },
  {
    name: 'siswa',
    label: 'Data Siswa',
    description: 'Biodata siswa, NISN, username, password, dan kartu RFID',
    requiredColumns: [
      { name: 'id', sqlDefinition: 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY', detail: 'Primary key siswa' },
      { name: 'nisn', sqlDefinition: 'TEXT NOT NULL', detail: 'Nomor Induk Siswa Nasional' },
      { name: 'username', sqlDefinition: 'TEXT UNIQUE', detail: 'Username portal siswa' },
      { name: 'nama', sqlDefinition: 'TEXT NOT NULL', detail: 'Nama lengkap siswa' },
      { name: 'jenis_kelamin', sqlDefinition: "TEXT NOT NULL DEFAULT 'L'", detail: 'Jenis kelamin (L/P)' },
      { name: 'kelas', sqlDefinition: "TEXT NOT NULL DEFAULT 'Belum Ada Kelas'", detail: 'Nama kelas siswa' },
      { name: 'rfid_uid', sqlDefinition: 'TEXT UNIQUE', detail: 'UID kartu RFID siswa' },
      { name: 'no_hp_ortu', sqlDefinition: "TEXT NOT NULL DEFAULT ''", detail: 'Nomor HP orang tua' },
      { name: 'password_hash', sqlDefinition: 'TEXT NULL', detail: 'Hash password kustom siswa' },
      { name: 'pending_password_hash', sqlDefinition: 'TEXT NULL', detail: 'Hash pengajuan password baru siswa' },
      { name: 'pending_password_requested_at', sqlDefinition: 'TEXT NULL', detail: 'Waktu pengajuan ubah password' },
      { name: 'password_verified_at', sqlDefinition: 'TEXT NULL', detail: 'Waktu verifikasi password oleh admin' },
      { name: 'first_login_at', sqlDefinition: 'TEXT NULL', detail: 'Waktu login pertama siswa' },
      { name: 'aktif', sqlDefinition: 'BOOLEAN NOT NULL DEFAULT TRUE', detail: 'Status aktif akun siswa' },
      { name: 'kartu_ketinggalan_count', sqlDefinition: 'INTEGER NOT NULL DEFAULT 0', detail: 'Jumlah kartu ketinggalan' },
      { name: 'alasan_nonaktif', sqlDefinition: "TEXT NOT NULL DEFAULT ''", detail: 'Alasan penonaktifan akun' },
      { name: 'reactivation_requested_at', sqlDefinition: 'TEXT NULL', detail: 'Waktu pengajuan pengaktifan akun siswa (auto-verifikasi 1x24 jam)' },
      { name: 'reactivation_note', sqlDefinition: "TEXT NOT NULL DEFAULT ''", detail: 'Catatan pengajuan pengaktifan akun dari siswa' },
    ],
  },
  {
    name: 'absensi',
    label: 'Riwayat Absensi',
    description: 'Log absensi masuk/pulang harian siswa',
    requiredColumns: [
      { name: 'id', sqlDefinition: 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY', detail: 'Primary key absensi' },
      { name: 'siswa_id', sqlDefinition: 'BIGINT NOT NULL', detail: 'Relasi ID siswa' },
      { name: 'tanggal', sqlDefinition: 'DATE NOT NULL', detail: 'Tanggal absensi (WIB)' },
      { name: 'jam_masuk', sqlDefinition: 'TIME NULL', detail: 'Jam masuk siswa' },
      { name: 'jam_pulang', sqlDefinition: 'TIME NULL', detail: 'Jam pulang siswa' },
      { name: 'status', sqlDefinition: "TEXT NOT NULL DEFAULT 'hadir'", detail: 'Status kehadiran' },
      { name: 'keterangan_kartu', sqlDefinition: "TEXT NOT NULL DEFAULT ''", detail: 'Keterangan kendala kartu RFID' },
      { name: 'keterangan', sqlDefinition: "TEXT NOT NULL DEFAULT ''", detail: 'Catatan absensi' },
    ],
  },
  {
    name: 'pengumuman',
    label: 'Pengumuman Sekolah',
    description: 'Informasi resmi ke portal siswa',
    requiredColumns: [
      { name: 'id', sqlDefinition: 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY', detail: 'Primary key pengumuman' },
      { name: 'judul', sqlDefinition: 'TEXT NOT NULL', detail: 'Judul pengumuman' },
      { name: 'isi', sqlDefinition: 'TEXT NOT NULL', detail: 'Isi pengumuman' },
      { name: 'kategori', sqlDefinition: "TEXT NOT NULL DEFAULT 'umum'", detail: 'Kategori pengumuman' },
      { name: 'aktif', sqlDefinition: 'BOOLEAN NOT NULL DEFAULT TRUE', detail: 'Status tampil di portal siswa' },
      { name: 'dibuat_oleh', sqlDefinition: "TEXT NOT NULL DEFAULT 'Administrator'", detail: 'Nama pembuat pengumuman' },
    ],
  },
  {
    name: 'hari_libur',
    label: 'Kalender Hari Libur',
    description: 'Hari libur nasional, sekolah, dan Dapodik',
    requiredColumns: [
      { name: 'id', sqlDefinition: 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY', detail: 'Primary key hari libur' },
      { name: 'tanggal', sqlDefinition: 'DATE NOT NULL', detail: 'Tanggal libur' },
      { name: 'nama', sqlDefinition: 'TEXT NOT NULL', detail: 'Nama/keterangan hari libur' },
      { name: 'kategori', sqlDefinition: "TEXT NOT NULL DEFAULT 'nasional'", detail: 'Kategori libur' },
    ],
  },
  {
    name: 'pengaturan',
    label: 'Pengaturan Sekolah',
    description: 'Identitas sekolah, jam masuk/pulang, dan sesi idle siswa',
    requiredColumns: [
      { name: 'id', sqlDefinition: 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY', detail: 'Primary key pengaturan' },
      { name: 'nama_sekolah', sqlDefinition: "TEXT NOT NULL DEFAULT 'SMAN 1 Lumbung'", detail: 'Nama sekolah' },
      {
        name: 'alamat_sekolah',
        sqlDefinition:
          "TEXT NOT NULL DEFAULT 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258'",
        detail: 'Alamat sekolah pada halaman login',
      },
      { name: 'created_by', sqlDefinition: "TEXT NOT NULL DEFAULT 'Tim IT Sekolah'", detail: 'Teks footer halaman login' },
      { name: 'batas_jam_masuk', sqlDefinition: "TEXT NOT NULL DEFAULT '07:15'", detail: 'Batas jam masuk WIB' },
      { name: 'mulai_jam_pulang', sqlDefinition: "TEXT NOT NULL DEFAULT '14:00'", detail: 'Mulai jam pulang WIB' },
      { name: 'hari_sekolah', sqlDefinition: "TEXT NOT NULL DEFAULT '[1,2,3,4,5]'", detail: 'Jadwal hari efektif sekolah' },
      {
        name: 'student_idle_timeout_minutes',
        sqlDefinition: 'INTEGER NOT NULL DEFAULT 15',
        detail: 'Durasi auto-logout siswa saat tidak ada aktivitas (menit, 0 = nonaktif)',
      },
      {
        name: 'password_change_deadline_hours',
        sqlDefinition: 'INTEGER NOT NULL DEFAULT 48',
        detail: 'Batas waktu ganti password awal sebelum akun siswa nonaktif otomatis (jam, 0 = nonaktif)',
      },
    ],
  },
] as const;

export function buildIncrementalMigrationSql(
  missingByTable: Array<{ table: string; missingColumns: string[] }>
): string {
  const lines: string[] = [
    `-- Update Skema Otomatis SiAbsen RFID v${APP_VERSION}`,
    '-- Aman dijalankan berulang kali di Supabase SQL Editor',
    '',
  ];
  let count = 0;

  for (const entry of missingByTable) {
    const spec = MANAGED_SUPABASE_TABLE_SPECS.find((t) => t.name === entry.table);
    if (!spec) continue;
    for (const colName of entry.missingColumns) {
      const col = spec.requiredColumns.find((c) => c.name === colName);
      if (!col) continue;
      lines.push(`ALTER TABLE public.${spec.name} ADD COLUMN IF NOT EXISTS ${col.name} ${col.sqlDefinition};`);
      count += 1;
    }
  }

  if (count === 0) return '';
  lines.push('');
  lines.push("NOTIFY pgrst, 'reload schema';");
  return lines.join('\n');
}

export const SUPABASE_FULL_SCHEMA_SQL = `-- ============================================================================
-- SiAbsen RFID — SMAN 1 Lumbung (v${APP_VERSION})
-- Skema Database PostgreSQL (Supabase) + Migrasi Kolom + Index + Kebijakan RLS
-- Aman dijalankan berulang kali (CREATE TABLE IF NOT EXISTS & ADD COLUMN IF NOT EXISTS)
-- ============================================================================

-- 1. Tabel Akun Staf & User (Admin, Guru Piket, Wali Kelas)
CREATE TABLE IF NOT EXISTS public.users (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'piket')),
  phone TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Tabel Master Kelas
CREATE TABLE IF NOT EXISTS public.kelas (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  nama_kelas TEXT NOT NULL UNIQUE,
  wali_kelas_email TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Tabel Data Siswa
CREATE TABLE IF NOT EXISTS public.siswa (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  nisn TEXT NOT NULL UNIQUE,
  username TEXT UNIQUE,
  nama TEXT NOT NULL,
  jenis_kelamin TEXT NOT NULL DEFAULT 'L' CHECK (jenis_kelamin IN ('L', 'P')),
  kelas TEXT NOT NULL DEFAULT 'Belum Ada Kelas',
  rfid_uid TEXT UNIQUE,
  no_hp_ortu TEXT NOT NULL DEFAULT '',
  password_hash TEXT NULL,
  pending_password_hash TEXT NULL,
  pending_password_requested_at TEXT NULL,
  password_verified_at TEXT NULL,
  first_login_at TEXT NULL,
  aktif BOOLEAN NOT NULL DEFAULT TRUE,
  kartu_ketinggalan_count INTEGER NOT NULL DEFAULT 0,
  alasan_nonaktif TEXT NOT NULL DEFAULT '',
  reactivation_requested_at TEXT NULL,
  reactivation_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Tabel Riwayat Absensi Harian
CREATE TABLE IF NOT EXISTS public.absensi (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  siswa_id BIGINT NOT NULL REFERENCES public.siswa(id) ON DELETE CASCADE,
  tanggal DATE NOT NULL,
  jam_masuk TIME NULL,
  jam_pulang TIME NULL,
  status TEXT NOT NULL CHECK (status IN ('hadir', 'terlambat', 'izin', 'sakit', 'alpa')),
  keterangan_kartu TEXT NOT NULL DEFAULT '',
  keterangan TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_absensi_siswa_tanggal UNIQUE (siswa_id, tanggal)
);

-- 5. Tabel Pengumuman Sekolah
CREATE TABLE IF NOT EXISTS public.pengumuman (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  judul TEXT NOT NULL,
  isi TEXT NOT NULL,
  kategori TEXT NOT NULL DEFAULT 'umum' CHECK (kategori IN ('umum', 'penting', 'akademik', 'kegiatan')),
  aktif BOOLEAN NOT NULL DEFAULT TRUE,
  dibuat_oleh TEXT NOT NULL DEFAULT 'Administrator',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Tabel Hari Libur Sekolah & Dapodik
CREATE TABLE IF NOT EXISTS public.hari_libur (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  tanggal DATE NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  kategori TEXT NOT NULL DEFAULT 'nasional' CHECK (kategori IN ('nasional', 'sekolah', 'dapodik')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Tabel Pengaturan Jadwal Absensi Sekolah
CREATE TABLE IF NOT EXISTS public.pengaturan (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  nama_sekolah TEXT NOT NULL DEFAULT 'SMAN 1 Lumbung',
  alamat_sekolah TEXT NOT NULL DEFAULT 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258',
  created_by TEXT NOT NULL DEFAULT 'Tim IT Sekolah',
  batas_jam_masuk TEXT NOT NULL DEFAULT '07:15',
  mulai_jam_pulang TEXT NOT NULL DEFAULT '14:00',
  hari_sekolah TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
  student_idle_timeout_minutes INTEGER NOT NULL DEFAULT 15,
  password_change_deadline_hours INTEGER NOT NULL DEFAULT 48,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Update Kolom Otomatis untuk Tabel Lama (Idempotent ALTER TABLE)
ALTER TABLE public.siswa ADD COLUMN IF NOT EXISTS password_hash TEXT NULL;
ALTER TABLE public.siswa ADD COLUMN IF NOT EXISTS pending_password_hash TEXT NULL;
ALTER TABLE public.siswa ADD COLUMN IF NOT EXISTS pending_password_requested_at TEXT NULL;
ALTER TABLE public.siswa ADD COLUMN IF NOT EXISTS password_verified_at TEXT NULL;
ALTER TABLE public.siswa ADD COLUMN IF NOT EXISTS first_login_at TEXT NULL;
ALTER TABLE public.siswa ADD COLUMN IF NOT EXISTS kartu_ketinggalan_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.siswa ADD COLUMN IF NOT EXISTS alasan_nonaktif TEXT NOT NULL DEFAULT '';
ALTER TABLE public.siswa ADD COLUMN IF NOT EXISTS reactivation_requested_at TEXT NULL;
ALTER TABLE public.siswa ADD COLUMN IF NOT EXISTS reactivation_note TEXT NOT NULL DEFAULT '';
ALTER TABLE public.absensi ADD COLUMN IF NOT EXISTS keterangan_kartu TEXT NOT NULL DEFAULT '';
ALTER TABLE public.pengaturan ADD COLUMN IF NOT EXISTS alamat_sekolah TEXT NOT NULL DEFAULT 'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258';
ALTER TABLE public.pengaturan ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT 'Tim IT Sekolah';
ALTER TABLE public.pengaturan ADD COLUMN IF NOT EXISTS student_idle_timeout_minutes INTEGER NOT NULL DEFAULT 15;
ALTER TABLE public.pengaturan ADD COLUMN IF NOT EXISTS password_change_deadline_hours INTEGER NOT NULL DEFAULT 48;

-- 9. Index Performa untuk 800+ Siswa & Scan RFID Instan
CREATE INDEX IF NOT EXISTS idx_users_email ON public.users (email);
CREATE INDEX IF NOT EXISTS idx_users_role ON public.users (role);
CREATE INDEX IF NOT EXISTS idx_kelas_nama ON public.kelas (nama_kelas);
CREATE INDEX IF NOT EXISTS idx_siswa_rfid_uid ON public.siswa (rfid_uid);
CREATE INDEX IF NOT EXISTS idx_siswa_rfid_upper ON public.siswa (UPPER(rfid_uid)) WHERE rfid_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_siswa_nisn ON public.siswa (nisn);
CREATE INDEX IF NOT EXISTS idx_siswa_kelas ON public.siswa (kelas);
CREATE INDEX IF NOT EXISTS idx_siswa_aktif_kelas_nama ON public.siswa (aktif, kelas, nama);
CREATE INDEX IF NOT EXISTS idx_siswa_pending_pw ON public.siswa (pending_password_requested_at DESC) WHERE pending_password_requested_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_absensi_siswa_tanggal ON public.absensi (siswa_id, tanggal DESC);
CREATE INDEX IF NOT EXISTS idx_absensi_tanggal ON public.absensi (tanggal);
CREATE INDEX IF NOT EXISTS idx_absensi_tanggal_id ON public.absensi (tanggal, id DESC);
CREATE INDEX IF NOT EXISTS idx_absensi_tanggal_status ON public.absensi (tanggal, status);
CREATE INDEX IF NOT EXISTS idx_pengumuman_aktif_id ON public.pengumuman (aktif, id DESC);
CREATE INDEX IF NOT EXISTS idx_hari_libur_tanggal ON public.hari_libur (tanggal);

-- 10. Hak Akses Schema & Tabel untuk Role Publishable Key (anon & authenticated)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.users TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.kelas TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.siswa TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.absensi TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pengumuman TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.hari_libur TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pengaturan TO anon, authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;

-- 11. Segarkan cache schema PostgREST agar tabel & kolom baru langsung terbaca API
NOTIFY pgrst, 'reload schema';
`;
