import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  Eye,
  EyeOff,
  HelpCircle,
  IdCard,
  Lock,
  MapPin,
  ShieldCheck,
  User,
  UserCheck,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { AuthUser } from '../types';

export type LoginMode = 'student' | 'staff';

interface LoginViewProps {
  initialMode?: LoginMode;
  schoolName: string;
  schoolAddress?: string;
  createdBy?: string;
  sessionNotice?: string | null;
  onDismissSessionNotice?: () => void;
  onAuthenticated: (user: AuthUser) => void;
  onBackToKiosk?: () => void;
}

export function LoginView({
  initialMode = 'staff',
  schoolName,
  schoolAddress,
  createdBy,
  sessionNotice,
  onDismissSessionNotice,
  onAuthenticated,
  onBackToKiosk,
}: LoginViewProps) {
  const [mode, setMode] = useState<LoginMode>(initialMode);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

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

  async function handleStaffSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const loginId = email.trim();
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: loginId,
          email: loginId,
          password,
        }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memproses autentikasi.');
    } finally {
      setLoading(false);
    }
  }

  async function handleStudentSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const loginId = nisn.trim();
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/student-login', {
        method: 'POST',
        body: JSON.stringify({
          username: loginId,
          nisn: loginId,
          password: studentPassword,
        }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal masuk ke portal siswa.');
    } finally {
      setLoading(false);
    }
  }

  const isStudentMode = mode === 'student';
  const resolvedSchoolName = schoolName?.trim() || 'SMAN 1 Lumbung';
  const resolvedAddress =
    schoolAddress?.trim() ||
    'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258';
  const resolvedCreatedBy = createdBy?.trim() || 'Tim IT Sekolah';

  return (
    <div
      className={`min-h-screen flex flex-col justify-between p-4 sm:p-6 lg:p-8 transition-colors ${
        isStudentMode
          ? 'bg-gradient-to-br from-[#EFF8FF] via-[#F7F3FF] to-[#FFF2F8]'
          : 'bg-[#F4F7FB]'
      }`}
    >
      {/* Top School Title & Address Header */}
      <header className="w-full max-w-[1000px] mx-auto pt-1 pb-4 sm:pb-6 text-center">
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 text-balance">
          {resolvedSchoolName}
        </h1>
        {resolvedAddress && (
          <p className="mt-1.5 inline-flex items-center justify-center gap-1.5 text-xs sm:text-[13px] font-medium text-slate-600 max-w-2xl mx-auto">
            <MapPin className="h-3.5 w-3.5 text-sky-600 shrink-0" />
            <span>{resolvedAddress}</span>
          </p>
        )}
      </header>

      <main className="w-full max-w-[1000px] mx-auto my-auto grid grid-cols-1 lg:grid-cols-12 rounded-3xl border border-slate-200/90 bg-white overflow-hidden shadow-sm">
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
                <div className="text-base font-bold tracking-tight text-white">{resolvedSchoolName}</div>
                <div className="text-xs text-white/80">
                  {isStudentMode ? 'Portal Siswa' : 'Portal Akun Sekolah'}
                </div>
              </div>
            </div>

            <h2 className="mt-8 text-2xl font-bold tracking-tight text-white leading-snug text-balance">
              {isStudentMode
                ? 'Selamat datang di Portal Masuk Siswa.'
                : 'Selamat datang di Portal Petugas & Pendidik.'}
            </h2>
            <p className="mt-3 text-[13.5px] leading-relaxed text-white/85">
              {isStudentMode
                ? 'Masuk menggunakan Username atau NISN serta kata sandi Anda untuk mengakses layanan siswa.'
                : 'Silakan masuk cukup menggunakan username akun yang terdaftar tanpa perlu memakai domain email.'}
            </p>
          </div>

          <div className="mt-8 space-y-4 border-t border-white/20 pt-6">
            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-sky-200">
                <UserCheck className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-white">Akun Terdaftar</div>
                <div className="text-[12px] text-white/80">
                  {isStudentMode
                    ? 'Akses tersedia khusus untuk siswa aktif yang terdaftar di sekolah.'
                    : 'Hanya akun petugas dan guru terdaftar yang dapat mengakses portal ini.'}
                </div>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-emerald-200">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-white">Keamanan Sesi Terlindungi</div>
                <div className="text-[12px] text-white/80">
                  Masuk langsung menggunakan akun terdaftar tanpa perlu kode captcha tambahan.
                </div>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-amber-200">
                <HelpCircle className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-white">Pusat Bantuan Akun</div>
                <div className="text-[12px] text-white/80">
                  Hubungi Administrator atau tata usaha sekolah jika lupa kata sandi.
                </div>
              </div>
            </div>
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
                {isStudentMode ? 'Masuk Portal Siswa' : 'Masuk Portal Petugas & Guru'}
              </h2>
              <p className="mt-1.5 text-[13px] text-slate-500 leading-relaxed">
                {isStudentMode
                  ? 'Masukkan Username atau NISN dan password Anda untuk melanjutkan.'
                  : 'Masukkan username akun Anda (tanpa perlu domain email) dan password untuk melanjutkan.'}
              </p>
            </div>

            {sessionNotice && (
              <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2">
                  <Clock className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{sessionNotice}</span>
                </div>
                {onDismissSessionNotice && (
                  <button
                    type="button"
                    onClick={onDismissSessionNotice}
                    className="text-[11px] font-semibold text-amber-700 hover:text-amber-900 shrink-0"
                  >
                    Tutup
                  </button>
                )}
              </div>
            )}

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
                      placeholder="Masukkan password Anda"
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

                <button
                  type="submit"
                  disabled={loading}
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
                    Username
                  </label>
                  <div className="relative">
                    <User className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-email"
                      type="text"
                      required
                      autoComplete="username"
                      spellCheck={false}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                      placeholder="Masukkan Username"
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

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0EA5E9] hover:bg-sky-600 disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-white transition-colors"
                >
                  <span>{loading ? 'Memproses...' : 'Masuk ke Dashboard'}</span>
                  {!loading && <ArrowRight className="h-4 w-4" />}
                </button>
              </form>
            )}
          </div>
        </div>
      </main>

      {/* Login Footer: Saved School Address & Created By Attribution */}
      <footer className="w-full max-w-[1000px] mx-auto pt-5 pb-1 mt-5 border-t border-slate-200/80 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-600 text-center sm:text-left">
        <div className="flex flex-wrap items-center justify-center sm:justify-start gap-1.5">
          <MapPin className="h-3.5 w-3.5 text-slate-400 shrink-0" />
          <span className="font-semibold text-slate-800">{resolvedSchoolName}</span>
          {resolvedAddress && (
            <>
              <span aria-hidden="true">·</span>
              <span>{resolvedAddress}</span>
            </>
          )}
        </div>
        <div className="shrink-0 text-slate-500 tabular-nums">
          Created by <span className="font-semibold text-slate-800">{resolvedCreatedBy}</span>
          <span className="mx-1.5" aria-hidden="true">·</span>
          <span>&copy; {new Date().getFullYear()}</span>
        </div>
      </footer>
    </div>
  );
}
