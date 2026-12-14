import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Clock, LogOut, Menu, Monitor, Printer } from 'lucide-react';
import { LoginView, type LoginMode } from './components/LoginView';
import { apiFetch, setAuthToken } from './lib/api';
import { DEFAULT_MENU_ITEMS } from './lib/defaultMenu';
import {
  AUTH_SESSION_STORAGE_KEY,
  clearPersistedSession,
  readPersistedSession,
  updatePersistedActivePage,
  updatePersistedLastActivity,
} from './lib/sessionStore';
import {
  clearStudentDashboardCache,
  clearStudentSessionProfile,
  saveStudentSessionProfile,
} from './lib/studentCache';
import type { AuthUser, MenuItemConfig } from './types';

const SCHOOL_META_CACHE_KEY = 'siabsen_school_meta_v1';
const DEFAULT_SCHOOL_NAME = 'SMAN 1 Lumbung';
const DEFAULT_SCHOOL_ADDRESS =
  'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258';
const DEFAULT_CREATED_BY = 'Tim IT Sekolah';
const DEFAULT_STUDENT_IDLE_MINUTES = 15;

interface CachedSchoolMeta {
  schoolName: string;
  schoolAddress: string;
  createdBy: string;
  studentIdleTimeoutMinutes: number;
}

function readCachedSchoolMeta(): CachedSchoolMeta {
  try {
    if (typeof window === 'undefined') {
      return {
        schoolName: DEFAULT_SCHOOL_NAME,
        schoolAddress: DEFAULT_SCHOOL_ADDRESS,
        createdBy: DEFAULT_CREATED_BY,
        studentIdleTimeoutMinutes: DEFAULT_STUDENT_IDLE_MINUTES,
      };
    }
    const raw = window.localStorage.getItem(SCHOOL_META_CACHE_KEY);
    if (!raw) {
      return {
        schoolName: DEFAULT_SCHOOL_NAME,
        schoolAddress: DEFAULT_SCHOOL_ADDRESS,
        createdBy: DEFAULT_CREATED_BY,
        studentIdleTimeoutMinutes: DEFAULT_STUDENT_IDLE_MINUTES,
      };
    }
    const parsed = JSON.parse(raw) as Partial<CachedSchoolMeta>;
    const idleMin =
      typeof parsed.studentIdleTimeoutMinutes === 'number' &&
      Number.isFinite(parsed.studentIdleTimeoutMinutes) &&
      parsed.studentIdleTimeoutMinutes >= 0
        ? parsed.studentIdleTimeoutMinutes
        : DEFAULT_STUDENT_IDLE_MINUTES;
    return {
      schoolName: parsed.schoolName?.trim() || DEFAULT_SCHOOL_NAME,
      schoolAddress: parsed.schoolAddress?.trim() || DEFAULT_SCHOOL_ADDRESS,
      createdBy: parsed.createdBy?.trim() || DEFAULT_CREATED_BY,
      studentIdleTimeoutMinutes: idleMin,
    };
  } catch {
    return {
      schoolName: DEFAULT_SCHOOL_NAME,
      schoolAddress: DEFAULT_SCHOOL_ADDRESS,
      createdBy: DEFAULT_CREATED_BY,
      studentIdleTimeoutMinutes: DEFAULT_STUDENT_IDLE_MINUTES,
    };
  }
}

function saveCachedSchoolMeta(meta: CachedSchoolMeta): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SCHOOL_META_CACHE_KEY, JSON.stringify(meta));
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function getInitialSupabaseConfigError(): string | null {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const key = (
    import.meta.env.VITE_SUPABASE_ANON_KEY ||
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
  if (!url || !key) {
    return 'Konfigurasi Supabase belum lengkap. Pastikan VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY sudah diisi sebelum build.';
  }
  return null;
}

// Code splitting: load workspace views & Sidebar on demand so initial page load stays ultra-light
const Sidebar = lazy(() =>
  import('./components/Sidebar').then((m) => ({ default: m.Sidebar }))
);
const AnalyticsView = lazy(() =>
  import('./components/AnalyticsView').then((m) => ({ default: m.AnalyticsView }))
);
const AnnouncementsView = lazy(() =>
  import('./components/AnnouncementsView').then((m) => ({ default: m.AnnouncementsView }))
);
const ClassesView = lazy(() =>
  import('./components/ClassesView').then((m) => ({ default: m.ClassesView }))
);
const DashboardView = lazy(() =>
  import('./components/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const KioskView = lazy(() =>
  import('./components/KioskView').then((m) => ({ default: m.KioskView }))
);
const ManualAttendanceView = lazy(() =>
  import('./components/ManualAttendanceView').then((m) => ({ default: m.ManualAttendanceView }))
);
const MenuManagerView = lazy(() =>
  import('./components/MenuManagerView').then((m) => ({ default: m.MenuManagerView }))
);
const ReportsView = lazy(() =>
  import('./components/ReportsView').then((m) => ({ default: m.ReportsView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const StudentDashboardView = lazy(() =>
  import('./components/StudentDashboardView').then((m) => ({ default: m.StudentDashboardView }))
);
const StudentReportView = lazy(() =>
  import('./components/StudentReportView').then((m) => ({ default: m.StudentReportView }))
);
const StudentsView = lazy(() =>
  import('./components/StudentsView').then((m) => ({ default: m.StudentsView }))
);
const SupabaseSettingsView = lazy(() =>
  import('./components/SupabaseSettingsView').then((m) => ({ default: m.SupabaseSettingsView }))
);
const UsersView = lazy(() =>
  import('./components/UsersView').then((m) => ({ default: m.UsersView }))
);

function ViewLoadingFallback() {
  return (
    <div className="flex min-h-[260px] items-center justify-center rounded-2xl border border-slate-200/80 bg-white/80 p-8">
      <div className="text-xs font-medium text-slate-500">Memuat halaman...</div>
    </div>
  );
}

export default function App() {
  const [initialMeta] = useState<CachedSchoolMeta>(() => readCachedSchoolMeta());
  const [initialSession] = useState(() => readPersistedSession());
  const [bootError, setBootError] = useState<string | null>(() => getInitialSupabaseConfigError());
  const [schoolName, setSchoolName] = useState(initialMeta.schoolName);
  const [schoolAddress, setSchoolAddress] = useState(initialMeta.schoolAddress);
  const [createdBy, setCreatedBy] = useState(initialMeta.createdBy);
  const [studentIdleTimeoutMinutes, setStudentIdleTimeoutMinutes] = useState(
    initialMeta.studentIdleTimeoutMinutes
  );
  const [user, setUser] = useState<AuthUser | null>(() => {
    if (initialSession?.user.role === 'student') {
      saveStudentSessionProfile(initialSession.user);
    }
    return initialSession?.user ?? null;
  });
  const [kioskActive, setKioskActive] = useState(false);
  const [menuItems, setMenuItems] = useState<MenuItemConfig[]>(DEFAULT_MENU_ITEMS);
  const [activePage, setActivePage] = useState(() => initialSession?.activePage || 'dashboard');
  const [registerSignal, setRegisterSignal] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loginModeHint, setLoginModeHint] = useState<LoginMode>('staff');
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  // Student idle auto-logout countdown state
  const [idleWarningSeconds, setIdleWarningSeconds] = useState<number | null>(null);
  const lastStudentActivityRef = useRef<number>(initialSession?.lastActivityAt ?? Date.now());
  const lastActivityPersistRef = useRef<number>(0);

  useEffect(() => {
    if (schoolName) {
      document.title = `SiAbsen RFID — ${schoolName}`;
    }
  }, [schoolName]);

  const fetchAuthStatus = useCallback(async () => {
    try {
      const status = await apiFetch<{
        schoolName: string;
        schoolAddress?: string;
        createdBy?: string;
        studentIdleTimeoutMinutes?: number;
        supabaseError?: string | null;
      }>('/api/auth/status');
      const nextSchoolName = status.schoolName || DEFAULT_SCHOOL_NAME;
      const currentMeta = readCachedSchoolMeta();
      const nextSchoolAddress =
        typeof status.schoolAddress === 'string' ? status.schoolAddress : currentMeta.schoolAddress;
      const nextCreatedBy =
        typeof status.createdBy === 'string' ? status.createdBy : currentMeta.createdBy;
      const nextIdleMinutes =
        typeof status.studentIdleTimeoutMinutes === 'number' &&
        Number.isFinite(status.studentIdleTimeoutMinutes) &&
        status.studentIdleTimeoutMinutes >= 0
          ? status.studentIdleTimeoutMinutes
          : currentMeta.studentIdleTimeoutMinutes;

      setSchoolName(nextSchoolName);
      if (typeof status.schoolAddress === 'string') {
        setSchoolAddress(status.schoolAddress);
      }
      if (typeof status.createdBy === 'string') {
        setCreatedBy(status.createdBy);
      }
      setStudentIdleTimeoutMinutes(nextIdleMinutes);
      saveCachedSchoolMeta({
        schoolName: nextSchoolName,
        schoolAddress: nextSchoolAddress,
        createdBy: nextCreatedBy,
        studentIdleTimeoutMinutes: nextIdleMinutes,
      });
      setBootError(status.supabaseError || getInitialSupabaseConfigError() || null);
    } catch (err) {
      console.error('Failed to check auth status:', err);
      setBootError(
        err instanceof Error
          ? err.message
          : 'Gagal terhubung ke database Supabase. Periksa koneksi internet dan konfigurasi environment.'
      );
    }
  }, []);

  // Only call /api/auth/status on boot when not already logged in as staff (staff loads /api/settings directly)
  useEffect(() => {
    if (initialSession && initialSession.user.role !== 'student') return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(() => {
        void fetchAuthStatus();
      }, { timeout: 600 });
      return () => win.cancelIdleCallback?.(idleId);
    }
    const timer = window.setTimeout(() => {
      void fetchAuthStatus();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [fetchAuthStatus, initialSession]);

  const loadWorkspaceMeta = useCallback(async () => {
    try {
      const [menuRes, settingsRes] = await Promise.all([
        apiFetch<{ items: MenuItemConfig[] }>('/api/menu'),
        apiFetch<{
          school_name: string;
          school_address?: string;
          created_by?: string;
          student_idle_timeout_minutes?: number;
        }>('/api/settings'),
      ]);
      const currentMeta = readCachedSchoolMeta();
      setMenuItems(menuRes.items);
      const nextSchoolName = settingsRes.school_name || currentMeta.schoolName;
      const nextSchoolAddress =
        typeof settingsRes.school_address === 'string'
          ? settingsRes.school_address
          : currentMeta.schoolAddress;
      const nextCreatedBy =
        typeof settingsRes.created_by === 'string' ? settingsRes.created_by : currentMeta.createdBy;
      const nextIdleMinutes =
        typeof settingsRes.student_idle_timeout_minutes === 'number' &&
        Number.isFinite(settingsRes.student_idle_timeout_minutes)
          ? settingsRes.student_idle_timeout_minutes
          : currentMeta.studentIdleTimeoutMinutes;

      if (settingsRes.school_name) setSchoolName(settingsRes.school_name);
      if (typeof settingsRes.school_address === 'string') setSchoolAddress(settingsRes.school_address);
      if (typeof settingsRes.created_by === 'string') setCreatedBy(settingsRes.created_by);
      setStudentIdleTimeoutMinutes(nextIdleMinutes);
      saveCachedSchoolMeta({
        schoolName: nextSchoolName,
        schoolAddress: nextSchoolAddress,
        createdBy: nextCreatedBy,
        studentIdleTimeoutMinutes: nextIdleMinutes,
      });
    } catch (err) {
      const status = (err as Error & { status?: number })?.status;
      if (status === 401 || status === 403) {
        return;
      }
      console.error('Failed to load workspace metadata:', err);
    }
  }, []);

  const handleSelectPage = useCallback((pageId: string) => {
    setActivePage(pageId);
    updatePersistedActivePage(pageId);
  }, []);

  const handleLogout = useCallback(
    (reason: 'manual' | 'idle' = 'manual', idleDurationMinutes?: number) => {
      const wasStudent = user?.role === 'student';
      clearPersistedSession();
      setAuthToken(null);
      clearStudentSessionProfile();
      clearStudentDashboardCache();
      setIdleWarningSeconds(null);
      setUser(null);
      setKioskActive(false);
      setActivePage('dashboard');
      if (reason === 'idle') {
        const mins = idleDurationMinutes ?? studentIdleTimeoutMinutes;
        setLoginModeHint('student');
        setSessionNotice(
          `Sesi login siswa ditutup otomatis karena tidak ada aktivitas selama ${mins} menit. Silakan login kembali untuk melanjutkan.`
        );
      } else {
        setLoginModeHint(wasStudent ? 'student' : 'staff');
        setSessionNotice(null);
      }
      void fetchAuthStatus();
    },
    [fetchAuthStatus, studentIdleTimeoutMinutes, user?.role]
  );

  const handleLogoutRef = useRef(handleLogout);
  handleLogoutRef.current = handleLogout;
  const hasVerifiedInitialSessionRef = useRef(false);

  // Student idle auto-logout monitor (configurable by Admin; 0 = disabled)
  useEffect(() => {
    if (!user || user.role !== 'student' || studentIdleTimeoutMinutes <= 0) {
      setIdleWarningSeconds(null);
      return;
    }

    const timeoutMs = studentIdleTimeoutMinutes * 60 * 1000;
    const warningWindowMs = Math.min(60_000, Math.max(15_000, Math.floor(timeoutMs * 0.25)));

    // Respect persisted lastActivityAt on page reload so idle sessions close cleanly even after sleeping/reopening tab
    const persisted = readPersistedSession();
    const baseActivity =
      persisted && persisted.user.id === user.id && persisted.lastActivityAt
        ? persisted.lastActivityAt
        : Date.now();
    lastStudentActivityRef.current = baseActivity;

    if (Date.now() - baseActivity >= timeoutMs) {
      handleLogout('idle', studentIdleTimeoutMinutes);
      return;
    }

    const markActivity = () => {
      const now = Date.now();
      lastStudentActivityRef.current = now;
      setIdleWarningSeconds((prev) => (prev !== null ? null : prev));
      if (now - lastActivityPersistRef.current >= 4000) {
        lastActivityPersistRef.current = now;
        updatePersistedLastActivity(now);
      }
    };

    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'touchstart',
      'scroll',
      'click',
    ];
    for (const ev of events) {
      window.addEventListener(ev, markActivity, { passive: true });
    }

    const intervalId = window.setInterval(() => {
      const elapsed = Date.now() - lastStudentActivityRef.current;
      const remaining = timeoutMs - elapsed;
      if (remaining <= 0) {
        window.clearInterval(intervalId);
        handleLogout('idle', studentIdleTimeoutMinutes);
        return;
      }
      if (remaining <= warningWindowMs) {
        setIdleWarningSeconds(Math.max(1, Math.ceil(remaining / 1000)));
      } else {
        setIdleWarningSeconds((prev) => (prev !== null ? null : prev));
      }
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
      for (const ev of events) {
        window.removeEventListener(ev, markActivity);
      }
    };
  }, [user, studentIdleTimeoutMinutes, handleLogout]);

  // Verify restored session once on initial mount (revokes deleted/password-changed accounts without re-running on logout)
  useEffect(() => {
    if (!initialSession || hasVerifiedInitialSessionRef.current) return;
    hasVerifiedInitialSessionRef.current = true;
    let cancelled = false;

    if (initialSession.user.role !== 'student') {
      void loadWorkspaceMeta();
    }

    void (async () => {
      try {
        const res = await apiFetch<{ user: AuthUser }>('/api/auth/me');
        if (cancelled) return;
        setUser(res.user);
        if (res.user.role === 'student') {
          saveStudentSessionProfile(res.user);
        }
      } catch (err) {
        if (cancelled) return;
        const status = (err as Error & { status?: number })?.status;
        if (status === 401 || status === 403) {
          handleLogoutRef.current('manual');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initialSession, loadWorkspaceMeta]);

  // Sync sign-out cleanly across multiple open browser tabs
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === AUTH_SESSION_STORAGE_KEY && !e.newValue) {
        setAuthToken(null);
        clearStudentSessionProfile();
        clearStudentDashboardCache();
        setIdleWarningSeconds(null);
        setUser(null);
        setKioskActive(false);
        setActivePage('dashboard');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  function handleAuthenticated(authenticatedUser: AuthUser) {
    const now = Date.now();
    lastStudentActivityRef.current = now;
    lastActivityPersistRef.current = now;
    updatePersistedLastActivity(now);
    setSessionNotice(null);
    setIdleWarningSeconds(null);
    setUser(authenticatedUser);
    setKioskActive(false);
    setActivePage('dashboard');
    updatePersistedActivePage('dashboard');
    if (authenticatedUser.role === 'student') {
      saveStudentSessionProfile(authenticatedUser);
      void fetchAuthStatus();
    } else {
      clearStudentSessionProfile();
      void loadWorkspaceMeta();
    }
  }

  function handleKeepStudentSessionAlive() {
    const now = Date.now();
    lastStudentActivityRef.current = now;
    lastActivityPersistRef.current = now;
    updatePersistedLastActivity(now);
    setIdleWarningSeconds(null);
  }

  // Always require login first — Kiosk mode is never publicly exposed before login
  if (!user) {
    return (
      <>
        {bootError && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 text-center text-xs font-medium text-amber-800 flex items-center justify-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>{bootError}</span>
          </div>
        )}
        <LoginView
          initialMode={loginModeHint}
          schoolName={schoolName}
          schoolAddress={schoolAddress}
          createdBy={createdBy}
          sessionNotice={sessionNotice}
          onDismissSessionNotice={() => setSessionNotice(null)}
          onAuthenticated={handleAuthenticated}
        />
      </>
    );
  }

  if (user.role === 'student') {
    return (
      <>
        <Suspense fallback={<ViewLoadingFallback />}>
          <StudentDashboardView user={user} onLogout={() => handleLogout('manual')} />
        </Suspense>

        {idleWarningSeconds !== null && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-4">
            <div
              role="dialog"
              aria-modal="true"
              className="w-full max-w-md rounded-2xl border border-amber-200 bg-white p-6 shadow-2xl"
            >
              <div className="flex items-start gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-600">
                  <Clock className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Sesi Akan Ditutup Otomatis
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Tidak ada aktivitas terdeteksi pada portal siswa. Demi keamanan akun Anda, sesi akan keluar otomatis dalam{' '}
                    <strong className="font-mono text-amber-700 tabular-nums">
                      {idleWarningSeconds} detik
                    </strong>
                    .
                  </p>
                </div>
              </div>

              <div className="mt-6 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => handleLogout('manual')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Keluar Sekarang</span>
                </button>
                <button
                  type="button"
                  onClick={handleKeepStudentSessionAlive}
                  className="rounded-lg bg-sky-600 hover:bg-sky-700 px-4 py-2 text-xs font-semibold text-white transition-colors"
                >
                  Tetap Masuk
                </button>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  const canOperateKiosk = user.role === 'admin' || user.role === 'piket';

  // Kiosk mode is strictly gated to authenticated Administrator & Guru Piket sessions
  if (kioskActive && canOperateKiosk) {
    return (
      <Suspense fallback={<ViewLoadingFallback />}>
        <KioskView
          operator={user}
          onBackToDashboard={() => setKioskActive(false)}
          onLogout={() => handleLogout('manual')}
        />
      </Suspense>
    );
  }

  const activeMenuItem = menuItems.find((m) => m.id === activePage);

  return (
    <div className="min-h-screen bg-slate-50/90 flex text-slate-900 overflow-x-clip">
      <Suspense fallback={<div className="hidden lg:block w-[256px] shrink-0 bg-white border-r border-slate-200/90" />}>
        <Sidebar
          schoolName={schoolName}
          user={user}
          menuItems={menuItems}
          activePage={activePage}
          onSelectPage={handleSelectPage}
          onLogout={() => handleLogout('manual')}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />
      </Suspense>

      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Workspace Header */}
        <header className="print:hidden sticky top-0 z-30 flex items-center justify-between gap-2 sm:gap-4 bg-white/95 backdrop-blur-xs border-b border-slate-200/90 px-3 sm:px-6 py-2.5 sm:py-3">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 transition-colors"
              aria-label="Buka menu navigasi"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-1.5 sm:gap-2 text-xs text-slate-500 min-w-0">
              <span className="hidden md:inline font-medium text-slate-600 truncate max-w-[200px]">
                {schoolName}
              </span>
              <span className="hidden md:inline text-slate-300" aria-hidden="true">/</span>
              <span className="font-bold text-slate-900 truncate">
                {activeMenuItem?.label || 'Dashboard'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {user.role === 'admin' && activePage !== 'students' && (
              <button
                type="button"
                onClick={() => {
                  handleSelectPage('students');
                  setRegisterSignal((prev) => prev + 1);
                }}
                className="hidden sm:inline-flex items-center justify-center rounded-lg border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100/80 px-3 py-2 text-xs font-semibold text-indigo-700 transition-colors whitespace-nowrap shrink-0"
              >
                Registrasi Kartu
              </button>
            )}
            {canOperateKiosk && (
              <button
                type="button"
                onClick={() => setKioskActive(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 px-3 sm:px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-all whitespace-nowrap shrink-0"
              >
                <Monitor className="h-3.5 w-3.5 shrink-0" />
                <span>Mode Kiosk</span>
              </button>
            )}
            {user.role === 'teacher' && activePage !== 'reports' && (
              <button
                type="button"
                onClick={() => handleSelectPage('reports')}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50/70 hover:bg-teal-100/80 px-3 py-2 text-xs font-semibold text-teal-700 transition-colors whitespace-nowrap shrink-0"
              >
                <Printer className="h-3.5 w-3.5 shrink-0" />
                <span>Cetak Laporan</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Content Viewport with Lazy-Loaded Route Views */}
        <main className="flex-1 min-w-0 p-3.5 sm:p-6 lg:p-8 max-w-[1360px] w-full mx-auto print:p-0 print:max-w-none">
          <Suspense fallback={<ViewLoadingFallback />}>
            {activePage === 'dashboard' && (
              <DashboardView currentUser={user} onNavigate={handleSelectPage} />
            )}
            {activePage === 'classes' && <ClassesView currentUser={user} />}
            {activePage === 'students' && (
              <StudentsView
                currentUser={user}
                openRegisterSignal={registerSignal}
                onOpenStudentReport={() => handleSelectPage('student-reports')}
              />
            )}
            {activePage === 'manual' && canOperateKiosk && <ManualAttendanceView currentUser={user} />}
            {activePage === 'users' && user.role === 'admin' && <UsersView currentUser={user} />}
            {activePage === 'announcements' && user.role === 'admin' && <AnnouncementsView />}
            {activePage === 'reports' && <ReportsView schoolName={schoolName} />}
            {activePage === 'student-reports' && user.role === 'admin' && (
              <StudentReportView schoolName={schoolName} />
            )}
            {activePage === 'analytics' && <AnalyticsView />}
            {activePage === 'settings' && user.role === 'admin' && (
              <SettingsView
                onSettingsUpdated={(meta) => {
                  setSchoolName(meta.school_name);
                  if (meta.school_address !== undefined) setSchoolAddress(meta.school_address);
                  if (meta.created_by !== undefined) setCreatedBy(meta.created_by);
                  if (meta.student_idle_timeout_minutes !== undefined) {
                    setStudentIdleTimeoutMinutes(meta.student_idle_timeout_minutes);
                  }
                }}
              />
            )}
            {activePage === 'supabase' && user.role === 'admin' && <SupabaseSettingsView />}
            {activePage === 'menu-manager' && user.role === 'admin' && (
              <MenuManagerView menuItems={menuItems} onMenuSaved={setMenuItems} />
            )}
          </Suspense>
        </main>
      </div>
    </div>
  );
}
