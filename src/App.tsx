import { useCallback, useEffect, useState } from 'react';
import { Menu, Monitor, Printer } from 'lucide-react';
import { AnalyticsView } from './components/AnalyticsView';
import { AnnouncementsView } from './components/AnnouncementsView';
import { ClassesView } from './components/ClassesView';
import { DashboardView } from './components/DashboardView';
import { KioskView } from './components/KioskView';
import { LoginView } from './components/LoginView';
import { ManualAttendanceView } from './components/ManualAttendanceView';
import { MenuManagerView } from './components/MenuManagerView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { StudentDashboardView } from './components/StudentDashboardView';
import { StudentReportView } from './components/StudentReportView';
import { StudentsView } from './components/StudentsView';
import { SupabaseSettingsView } from './components/SupabaseSettingsView';
import { UsersView } from './components/UsersView';
import { apiFetch, setAuthToken } from './lib/api';
import {
  clearStudentDashboardCache,
  clearStudentSessionProfile,
  saveStudentSessionProfile,
} from './lib/studentCache';
import './lib/supabaseClient';
import type { AuthUser, MenuItemConfig } from './types';

const FALLBACK_MENU: MenuItemConfig[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'LayoutGrid', visible: true, order: 1, roles: ['admin', 'piket', 'teacher'] },
  { id: 'classes', label: 'Data Kelas', icon: 'School', visible: true, order: 2, roles: ['admin', 'piket', 'teacher'] },
  { id: 'students', label: 'Data Siswa', icon: 'Users', visible: true, order: 3, roles: ['admin', 'piket', 'teacher'] },
  { id: 'manual', label: 'Absensi Manual', icon: 'CalendarCheck', visible: true, order: 4, roles: ['admin', 'piket'] },
  { id: 'users', label: 'Data User', icon: 'UserCog', visible: true, order: 5, roles: ['admin'] },
  { id: 'announcements', label: 'Pengumuman', icon: 'Megaphone', visible: true, order: 6, roles: ['admin'] },
  { id: 'reports', label: 'Rekap Absensi', icon: 'ClipboardList', visible: true, order: 7, roles: ['admin', 'piket', 'teacher'] },
  { id: 'student-reports', label: 'Laporan Data Siswa', icon: 'FileText', visible: true, order: 8, roles: ['admin'] },
  { id: 'analytics', label: 'Analitik & Grafik', icon: 'BarChart3', visible: true, order: 9, roles: ['admin', 'piket', 'teacher'] },
  { id: 'settings', label: 'Pengaturan Absensi', icon: 'Clock', visible: true, order: 10, roles: ['admin'] },
  { id: 'supabase', label: 'Pengaturan Supabase', icon: 'Database', visible: true, order: 11, roles: ['admin'] },
  { id: 'menu-manager', label: 'Kelola Menu', icon: 'SlidersHorizontal', visible: true, order: 12, roles: ['admin'] },
];

export default function App() {
  const [booting, setBooting] = useState(true);
  const [schoolName, setSchoolName] = useState('SMAN 1 Lumbung');
  const [schoolAddress, setSchoolAddress] = useState(
    'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258'
  );
  const [createdBy, setCreatedBy] = useState('Tim IT Sekolah');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [kioskActive, setKioskActive] = useState(false);
  const [menuItems, setMenuItems] = useState<MenuItemConfig[]>(FALLBACK_MENU);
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
      }>('/api/auth/status');
      setSchoolName(status.schoolName || 'SMAN 1 Lumbung');
      if (typeof status.schoolAddress === 'string') {
        setSchoolAddress(status.schoolAddress);
      }
      if (typeof status.createdBy === 'string') {
        setCreatedBy(status.createdBy);
      }
    } catch (err) {
      console.error('Failed to check auth status:', err);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void fetchAuthStatus();
  }, [fetchAuthStatus]);

  // Keep authenticated sessions alive continuously without forced logout or timeout
  useEffect(() => {
    if (!user) return;
    let active = true;

    async function refreshSession() {
      try {
        const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/refresh', {
          method: 'POST',
        });
        if (active && res.token) {
          setAuthToken(res.token);
        }
      } catch {
        // Keep session active silently; retry on next interval or interaction
      }
    }

    const intervalId = window.setInterval(() => {
      void refreshSession();
    }, 15 * 60 * 1000);

    function handleVisibility() {
      if (!document.hidden) {
        void refreshSession();
      }
    }

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [user]);

  const loadWorkspaceMeta = useCallback(async () => {
    try {
      const [menuRes, settingsRes] = await Promise.all([
        apiFetch<{ items: MenuItemConfig[] }>('/api/menu'),
        apiFetch<{ school_name: string; school_address?: string; created_by?: string }>('/api/settings'),
      ]);
      setMenuItems(menuRes.items);
      if (settingsRes.school_name) {
        setSchoolName(settingsRes.school_name);
      }
      if (typeof settingsRes.school_address === 'string') {
        setSchoolAddress(settingsRes.school_address);
      }
      if (typeof settingsRes.created_by === 'string') {
        setCreatedBy(settingsRes.created_by);
      }
    } catch (err) {
      console.error('Failed to load workspace metadata:', err);
    }
  }, []);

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

  if (booting) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-xs font-medium text-slate-500">Memuat aplikasi SiAbsen RFID...</div>
      </div>
    );
  }

  // Always require login first — Kiosk mode is never publicly exposed before login
  if (!user) {
    return (
      <LoginView
        initialMode="staff"
        schoolName={schoolName}
        schoolAddress={schoolAddress}
        createdBy={createdBy}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  if (user.role === 'student') {
    return <StudentDashboardView user={user} onLogout={handleLogout} />;
  }

  const canOperateKiosk = user.role === 'admin' || user.role === 'piket';

  // Kiosk mode is strictly gated to authenticated Administrator & Guru Piket sessions
  if (kioskActive && canOperateKiosk) {
    return (
      <KioskView
        operator={user}
        onBackToDashboard={() => setKioskActive(false)}
        onLogout={handleLogout}
      />
    );
  }

  const activeMenuItem = menuItems.find((m) => m.id === activePage);

  return (
    <div className="min-h-screen bg-slate-50/90 flex text-slate-900 overflow-x-clip">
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
            {canOperateKiosk && activePage !== 'students' && (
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

        {/* Main Content Viewport */}
        <main className="flex-1 min-w-0 p-3.5 sm:p-6 lg:p-8 max-w-[1360px] w-full mx-auto print:p-0 print:max-w-none">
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
        </main>
      </div>
    </div>
  );
}
