-- ============================================================================
-- SiAbsen RFID — Penguncian Keamanan Database Produksi (Supabase RLS Lockdown)
-- Jalankan skrip ini di Supabase SQL Editor SETELAH mengisi SUPABASE_SERVICE_ROLE_KEY
-- di variabel lingkungan server Hostinger.
--
-- Efek: Menutup seluruh akses langsung dari internet (anon / authenticated key)
-- ke tabel database. Hanya backend Express di server Hostinger (service_role)
-- yang dapat membaca dan menulis data.
-- ============================================================================

-- 1. Pastikan Row Level Security (RLS) aktif pada seluruh tabel
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kelas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.siswa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.absensi ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pengumuman ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hari_libur ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pengaturan ENABLE ROW LEVEL SECURITY;

-- 2. Hapus seluruh kebijakan permisif (USING true) untuk anon & authenticated
DROP POLICY IF EXISTS "siabsen_users_select" ON public.users;
DROP POLICY IF EXISTS "siabsen_users_insert" ON public.users;
DROP POLICY IF EXISTS "siabsen_users_update" ON public.users;
DROP POLICY IF EXISTS "siabsen_users_delete" ON public.users;

DROP POLICY IF EXISTS "siabsen_kelas_select" ON public.kelas;
DROP POLICY IF EXISTS "siabsen_kelas_insert" ON public.kelas;
DROP POLICY IF EXISTS "siabsen_kelas_update" ON public.kelas;
DROP POLICY IF EXISTS "siabsen_kelas_delete" ON public.kelas;

DROP POLICY IF EXISTS "siabsen_siswa_select" ON public.siswa;
DROP POLICY IF EXISTS "siabsen_siswa_insert" ON public.siswa;
DROP POLICY IF EXISTS "siabsen_siswa_update" ON public.siswa;
DROP POLICY IF EXISTS "siabsen_siswa_delete" ON public.siswa;

DROP POLICY IF EXISTS "siabsen_absensi_select" ON public.absensi;
DROP POLICY IF EXISTS "siabsen_absensi_insert" ON public.absensi;
DROP POLICY IF EXISTS "siabsen_absensi_update" ON public.absensi;
DROP POLICY IF EXISTS "siabsen_absensi_delete" ON public.absensi;

DROP POLICY IF EXISTS "siabsen_pengumuman_select" ON public.pengumuman;
DROP POLICY IF EXISTS "siabsen_pengumuman_insert" ON public.pengumuman;
DROP POLICY IF EXISTS "siabsen_pengumuman_update" ON public.pengumuman;
DROP POLICY IF EXISTS "siabsen_pengumuman_delete" ON public.pengumuman;

DROP POLICY IF EXISTS "siabsen_hari_libur_select" ON public.hari_libur;
DROP POLICY IF EXISTS "siabsen_hari_libur_insert" ON public.hari_libur;
DROP POLICY IF EXISTS "siabsen_hari_libur_update" ON public.hari_libur;
DROP POLICY IF EXISTS "siabsen_hari_libur_delete" ON public.hari_libur;

DROP POLICY IF EXISTS "siabsen_pengaturan_select" ON public.pengaturan;
DROP POLICY IF EXISTS "siabsen_pengaturan_insert" ON public.pengaturan;
DROP POLICY IF EXISTS "siabsen_pengaturan_update" ON public.pengaturan;
DROP POLICY IF EXISTS "siabsen_pengaturan_delete" ON public.pengaturan;

-- 3. Cabut seluruh hak akses langsung (table & sequence) dari role publik
REVOKE ALL ON TABLE public.users FROM anon, authenticated;
REVOKE ALL ON TABLE public.kelas FROM anon, authenticated;
REVOKE ALL ON TABLE public.siswa FROM anon, authenticated;
REVOKE ALL ON TABLE public.absensi FROM anon, authenticated;
REVOKE ALL ON TABLE public.pengumuman FROM anon, authenticated;
REVOKE ALL ON TABLE public.hari_libur FROM anon, authenticated;
REVOKE ALL ON TABLE public.pengaturan FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;

-- 4. Segarkan cache PostgREST agar perubahan langsung berlaku
NOTIFY pgrst, 'reload schema';
