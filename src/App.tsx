import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Menu, Monitor, Printer } from 'lucide-react';
import { LoginView } from './components/LoginView';
import { apiFetch, setAuthToken } from './lib/api';
import { DEFAULT_MENU_ITEMS } from './lib/defaultMenu';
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

interface CachedSchoolMeta {
  schoolName: string;
  schoolAddress: string;
  createdBy: string;
}

function readCachedSchoolMeta(): CachedSchoolMeta {
  try {
    if (typeof window === 'undefined') {
      return {
        schoolName: DEFAULT_SCHOOL_NAME,
        schoolAddress: DEFAULT_SCHOOL_ADDRESS,
        createdBy: DEFAULT_CREATED_BY,
      };
    }
    const raw = window.localStorage.getItem(SCHOOL_META_CACHE_KEY);
    if (!raw) {
      return {
        schoolName: DEFAULT_SCHOOL_NAME,
        schoolAddress: DEFAULT_SCHOOL_ADDRESS,
        createdBy: DEFAULT_CREATED_BY,
      };
    }
    const parsed = JSON.parse(raw) as Partial<CachedSchoolMeta>;
    return {
      schoolName: parsed.schoolName?.trim() || DEFAULT_SCHOOL_NAME,
      schoolAddress: parsed.schoolAddress?.trim() || DEFAULT_SCHOOL_ADDRESS,
      createdBy: parsed.createdBy?.trim() || DEFAULT_CREATED_BY,
    };
  } catch {
    return {
      schoolName: DEFAULT_SCHOOL_NAME,
      schoolAddress: DEFAULT_SCHOOL_ADDRESS,
      createdBy: DEFAULT_CREATED_BY,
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
  const [bootError, setBootError] = useState<string | null>(() => getInitialSupabaseConfigError());
  const [schoolName, setSchoolName] = useState(initialMeta.schoolName);
  const [schoolAddress, setSchoolAddress] = useState(initialMeta.schoolAddress);
  const [createdBy, setCreatedBy] = useState(initialMeta.createdBy);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [kioskActive, setKioskActive] = useState(false);
  const [menuItems, setMenuItems] = useState<MenuItemConfig[]>(DEFAULT_MENU_ITEMS);
  const [activePage, setActivePage] = useState('dashboard');
  const [registerSignal, setRegisterSignal] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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
        supabaseError?: string | null;
      }>('/api/auth/status');
      const nextSchoolName = status.schoolName || DEFAULT_SCHOOL_NAME;
      const currentMeta = readCachedSchoolMeta();
      const nextSchoolAddress =
        typeof status.schoolAddress === 'string' ? status.schoolAddress : currentMeta.schoolAddress;
      const nextCreatedBy =
        typeof status.createdBy === 'string' ? status.createdBy : currentMeta.createdBy;

      setSchoolName(nextSchoolName);
      if (typeof status.schoolAddress === 'string') {
        setSchoolAddress(status.schoolAddress);
      }
      if (typeof status.createdBy === 'string') {
        setCreatedBy(status.createdBy);
      }
      saveCachedSchoolMeta({
        schoolName: nextSchoolName,
        schoolAddress: nextSchoolAddress,
        createdBy: nextCreatedBy,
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

  // Refresh school metadata & warm Supabase chunk AFTER first paint so LoginView renders instantaneously
  useEffect(() => {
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
  }, [fetchAuthStatus]);

  const loadWorkspaceMeta = useCallback(async () => {
    try {
      const [menuRes, settingsRes] = await Promise.all([
        apiFetch<{ items: MenuItemConfig[] }>('/api/menu'),
        apiFetch<{ school_name: string; school_address?: string; created_by?: string }>('/api/settings'),
      ]);
      setMenuItems(menuRes.items);
      const nextSchoolName = settingsRes.school_name || schoolName;
      const nextSchoolAddress =
        typeof settingsRes.school_address === 'string' ? settingsRes.school_address : schoolAddress;
      const nextCreatedBy =
        typeof settingsRes.created_by === 'string' ? settingsRes.created_by : createdBy;
      if (settingsRes.school_name) {
        setSchoolName(settingsRes.school_name);
      }
      if (typeof settingsRes.school_address === 'string') {
        setSchoolAddress(settingsRes.school_address);
      }
      if (typeof settingsRes.created_by === 'string') {
        setCreatedBy(settingsRes.created_by);
      }
      saveCachedSchoolMeta({
        schoolName: nextSchoolName,
        schoolAddress: nextSchoolAddress,
        createdBy: nextCreatedBy,
      });
    } catch (err) {
      console.error('Failed to load workspace metadata:', err);
    }
  }, [createdBy, schoolAddress, schoolName]);

  function handleAuthenticated(authenticatedUser: AuthUser) {
    setUser(authenticatedUser);
    setKioskActive(false);
    setActivePage('dashboard');
    if (authenticatedUser.role === 'student') {
      saveStudentSessionProfile(authenticatedUser);
    } else {
      clearStudentSessionProfile();
      void loadWorkspaceMeta();
    }
  }

  function handleLogout() {
    setAuthToken(null);
    clearStudentSessionProfile();
    clearStudentDashboardCache();
    setUser(null);
    setKioskActive(false);
    setActivePage('dashboard');
    void fetchAuthStatus();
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
          initialMode="staff"
          schoolName={schoolName}
          schoolAddress={schoolAddress}
          createdBy={createdBy}
          onAuthenticated={handleAuthenticated}
        />
      </>
    );
  }

  if (user.role === 'student') {
    return (
      <Suspense fallback={<ViewLoadingFallback />}>
        <StudentDashboardView user={user} onLogout={handleLogout} />
      </Suspense>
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
          onLogout={handleLogout}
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
          onSelectPage={setActivePage}
          onLogout={handleLogout}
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
                  setActivePage('students');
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
                onClick={() => setActivePage('reports')}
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
              <DashboardView currentUser={user} onNavigate={setActivePage} />
            )}
            {activePage === 'classes' && <ClassesView currentUser={user} />}
            {activePage === 'students' && (
              <StudentsView
                currentUser={user}
                openRegisterSignal={registerSignal}
                onOpenStudentReport={() => setActivePage('student-reports')}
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
