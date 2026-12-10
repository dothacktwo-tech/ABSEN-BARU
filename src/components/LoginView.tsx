import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  Calendar,
  Clock,
  CreditCard,
  Eye,
  EyeOff,
  FileSpreadsheet,
  IdCard,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Trophy,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { AuthUser } from '../types';

export type LoginMode = 'student' | 'staff';

interface LoginViewProps {
  initialMode?: LoginMode;
  schoolName: string;
  onAuthenticated: (user: AuthUser) => void;
  onBackToKiosk?: () => void;
}

export function LoginView({
  initialMode = 'staff',
  schoolName,
  onAuthenticated,
  onBackToKiosk,
}: LoginViewProps) {
  const [mode, setMode] = useState<LoginMode>(initialMode);

  // Staff fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Student fields
  const [nisn, setNisn] = useState('');
  const [studentPassword, setStudentPassword] = useState('');
  const [showStudentPassword, setShowStudentPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Server-verified CAPTCHA state
  const [captchaId, setCaptchaId] = useState('');
  const [captchaImage, setCaptchaImage] = useState('');
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);

  const loadCaptcha = useCallback(async () => {
    setCaptchaLoading(true);
    setCaptchaAnswer('');
    try {
      const res = await apiFetch<{ captchaId: string; imageDataUrl: string }>('/api/auth/captcha');
      setCaptchaId(res.captchaId);
      setCaptchaImage(res.imageDataUrl);
    } catch {
      setCaptchaId('');
      setCaptchaImage('');
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCaptcha();
  }, [loadCaptcha]);

  async function handleStaffSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!captchaId || !captchaAnswer.trim()) {
      setError('Kode captcha wajib diisi sebelum login.');
      return;
    }
    setLoading(true);

    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim(),
          password,
          captchaId,
          captchaAnswer: captchaAnswer.trim(),
        }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memproses autentikasi.');
      void loadCaptcha();
    } finally {
      setLoading(false);
    }
  }

  async function handleStudentSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!captchaId || !captchaAnswer.trim()) {
      setError('Kode captcha wajib diisi sebelum login.');
      return;
    }
    setLoading(true);

    try {
      const loginId = nisn.trim();
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/student-login', {
        method: 'POST',
        body: JSON.stringify({
          username: loginId,
          nisn: loginId,
          password: studentPassword,
          captchaId,
          captchaAnswer: captchaAnswer.trim(),
        }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal masuk ke portal siswa.');
      void loadCaptcha();
    } finally {
      setLoading(false);
    }
  }

  const isStudentMode = mode === 'student';

  return (
    <div
      className={`min-h-screen flex items-center justify-center p-4 sm:p-6 lg:p-10 transition-colors ${
        isStudentMode
          ? 'bg-gradient-to-br from-[#EFF8FF] via-[#F7F3FF] to-[#FFF2F8]'
          : 'bg-[#F4F7FB]'
      }`}
    >
      <div className="w-full max-w-[1000px] grid grid-cols-1 lg:grid-cols-12 rounded-3xl border border-slate-200/90 bg-white overflow-hidden shadow-sm">
        {/* Left Brand & Overview Panel — Bright & Colorful (No Black) */}
        <div
          className={`lg:col-span-5 p-8 flex flex-col justify-between transition-colors ${
            isStudentMode
              ? 'bg-gradient-to-br from-sky-600 via-indigo-600 to-fuchsia-600 text-white'
              : 'bg-gradient-to-br from-sky-700 via-blue-700 to-indigo-800 text-white'
          }`}
        >
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/20 backdrop-blur-xs text-white">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-5 w-5"
                  aria-hidden="true"
                >
                  <path d="M7 3H5a2 2 0 0 0-2 2v2" />
                  <path d="M17 3h2a2 2 0 0 1 2 2v2" />
                  <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
                  <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
                  <path d="M8 12h8" />
                </svg>
              </div>
              <div>
                <div className="text-base font-bold tracking-tight text-white">{schoolName}</div>
                <div className="text-xs text-white/80">
                  {isStudentMode ? 'Portal Kehadiran Siswa' : 'Sistem Absensi RFID'}
                </div>
              </div>
            </div>

            <h1 className="mt-8 text-2xl font-bold tracking-tight text-white leading-snug text-balance">
              {isStudentMode
                ? 'Cek kehadiran harian, mingguan, bulanan & peringkatmu di sekolah.'
                : 'Pantau kehadiran siswa secara cepat, akurat, dan terpusat.'}
            </h1>
            <p className="mt-3 text-[13.5px] leading-relaxed text-white/85">
              {isStudentMode
                ? 'Masuk menggunakan Username atau NISN untuk melihat riwayat tap kartu pribadimu dan daftar Top 10 siswa dengan absensi terbaik.'
                : 'Mode Kiosk gerbang hanya dapat diaktifkan setelah login oleh Administrator atau Guru Piket untuk mencegah kecurangan absensi.'}
            </p>
          </div>

          <div className="mt-8 space-y-4 border-t border-white/20 pt-6">
            {isStudentMode ? (
              <>
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-amber-200">
                    <Calendar className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-white">Rekap Periode Berjalan</div>
                    <div className="text-[12px] text-white/80">
                      Lihat catatan kehadiran pribadi per hari, minggu ini, dan bulan berjalan.
                    </div>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-emerald-200">
                    <Trophy className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-white">Top 10 & Peringkat Pribadi</div>
                    <div className="text-[12px] text-white/80">
                      Pantau posisi ranking kehadiranmu dibandingkan seluruh siswa sekolah.
                    </div>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-pink-200">
                    <Award className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-white">Privasi Terjaga</div>
                    <div className="text-[12px] text-white/80">
                      Hanya menampilkan riwayat absensi milikmu sendiri secara aman.
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-sky-200">
                    <CreditCard className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-white">Tap Kartu & Pantau Live</div>
                    <div className="text-[12px] text-white/80">
                      Hasil tap kartu tampil seketika di layar monitoring sekolah.
                    </div>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-emerald-200">
                    <Clock className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-white">Jadwal Dapodik & Hari Libur</div>
                    <div className="text-[12px] text-white/80">
                      Status hadir, terlambat, dan hari libur sekolah disesuaikan otomatis.
                    </div>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-amber-200">
                    <FileSpreadsheet className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-white">Upload Masal & Export Excel</div>
                    <div className="text-[12px] text-white/80">
                      Unggah data siswa cepat via template CSV dan unduh rekap bulanan.
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Right Sign-In & Role Switcher Panel */}
        <div className="lg:col-span-7 p-7 sm:p-9 flex flex-col justify-center">
          <div className="max-w-md w-full mx-auto">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              {onBackToKiosk && (
                <button
                  type="button"
                  onClick={onBackToKiosk}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Kembali ke Kiosk
                </button>
              )}

              {/* Mode Switcher: Portal Siswa vs Admin / Guru */}
              <div className="inline-flex items-center gap-1 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setMode('student');
                    setError('');
                    void loadCaptcha();
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    isStudentMode
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Login Siswa
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('staff');
                    setError('');
                    void loadCaptcha();
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    !isStudentMode
                      ? 'bg-white text-sky-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Admin / Guru
                </button>
              </div>
            </div>

            <div className="mb-6">
              <h2 className="text-xl font-bold text-slate-900">
                {isStudentMode ? 'Masuk Portal Siswa' : 'Masuk Dashboard & Kiosk'}
              </h2>
              <p className="mt-1.5 text-[13px] text-slate-500 leading-relaxed">
                {isStudentMode
                  ? 'Masukkan Username atau NISN dan password Anda (password default awal sama dengan NISN).'
                  : 'Masuk sebagai Administrator, Guru Piket (pengelola Kiosk & absensi manual), atau Guru / Wali Kelas.'}
              </p>
            </div>

            {error && (
              <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
                {error}
              </div>
            )}

            {isStudentMode ? (
              <form onSubmit={handleStudentSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="student-login-nisn">
                    Username / NISN Siswa
                  </label>
                  <div className="relative">
                    <IdCard className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="student-login-nisn"
                      type="text"
                      required
                      value={nisn}
                      onChange={(e) => setNisn(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 py-2.5 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      placeholder="Contoh: 0081234501 atau username siswa"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="student-login-pw">
                    Password Siswa
                  </label>
                  <div className="relative">
                    <Lock className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="student-login-pw"
                      type={showStudentPassword ? 'text' : 'password'}
                      required
                      value={studentPassword}
                      onChange={(e) => setStudentPassword(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-10 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      placeholder="Masukkan password atau NISN Anda"
                    />
                    <button
                      type="button"
                      onClick={() => setShowStudentPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:text-slate-700"
                      aria-label={showStudentPassword ? 'Sembunyikan password' : 'Lihat password'}
                    >
                      {showStudentPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* Required CAPTCHA Verification (Student) */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="student-captcha">
                    Kode Keamanan (Captcha)
                  </label>
                  <div className="flex flex-wrap items-center gap-2.5 mb-2">
                    <div className="flex h-[52px] w-[180px] items-center justify-center rounded-xl border border-slate-200 bg-slate-50 overflow-hidden select-none shrink-0">
                      {captchaImage ? (
                        <img
                          src={captchaImage}
                          alt="Kode keamanan captcha"
                          className="h-full w-full object-contain"
                          draggable={false}
                        />
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          {captchaLoading ? 'Memuat...' : 'Captcha tidak tersedia'}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={captchaLoading}
                      onClick={() => void loadCaptcha()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors"
                      title="Muat ulang kode captcha"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 text-indigo-600 ${captchaLoading ? 'animate-spin' : ''}`} />
                      <span>Ganti Kode</span>
                    </button>
                  </div>
                  <div className="relative">
                    <ShieldCheck className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="student-captcha"
                      type="text"
                      required
                      maxLength={6}
                      autoComplete="off"
                      spellCheck={false}
                      value={captchaAnswer}
                      onChange={(e) => setCaptchaAnswer(e.target.value.toUpperCase())}
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 py-2.5 font-mono text-sm uppercase tracking-widest text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      placeholder="Ketik 5 karakter pada gambar"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || captchaLoading}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 via-indigo-600 to-fuchsia-600 hover:opacity-95 disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-opacity"
                >
                  <span>{loading ? 'Memproses...' : 'Masuk Portal Siswa'}</span>
                  {!loading && <ArrowRight className="h-4 w-4" />}
                </button>
              </form>
            ) : (
              <form onSubmit={handleStaffSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="auth-email">
                    Email Sekolah
                  </label>
                  <div className="relative">
                    <Mail className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                      placeholder="Masukkan email sekolah"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="auth-password">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={1}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-10 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                      placeholder="Masukkan password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:text-slate-700"
                      aria-label={showPassword ? 'Sembunyikan password' : 'Lihat password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* Required CAPTCHA Verification (Staff / Admin) */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="staff-captcha">
                    Kode Keamanan (Captcha)
                  </label>
                  <div className="flex flex-wrap items-center gap-2.5 mb-2">
                    <div className="flex h-[52px] w-[180px] items-center justify-center rounded-xl border border-slate-200 bg-slate-50 overflow-hidden select-none shrink-0">
                      {captchaImage ? (
                        <img
                          src={captchaImage}
                          alt="Kode keamanan captcha"
                          className="h-full w-full object-contain"
                          draggable={false}
                        />
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          {captchaLoading ? 'Memuat...' : 'Captcha tidak tersedia'}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={captchaLoading}
                      onClick={() => void loadCaptcha()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors"
                      title="Muat ulang kode captcha"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 text-sky-600 ${captchaLoading ? 'animate-spin' : ''}`} />
                      <span>Ganti Kode</span>
                    </button>
                  </div>
                  <div className="relative">
                    <ShieldCheck className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="staff-captcha"
                      type="text"
                      required
                      maxLength={6}
                      autoComplete="off"
                      spellCheck={false}
                      value={captchaAnswer}
                      onChange={(e) => setCaptchaAnswer(e.target.value.toUpperCase())}
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 py-2.5 font-mono text-sm uppercase tracking-widest text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                      placeholder="Ketik 5 karakter pada gambar"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || captchaLoading}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0EA5E9] hover:bg-sky-600 disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-white transition-colors"
                >
                  <span>{loading ? 'Memproses...' : 'Masuk ke Dashboard'}</span>
                  {!loading && <ArrowRight className="h-4 w-4" />}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
