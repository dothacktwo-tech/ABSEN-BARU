import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CalendarCheck,
  CalendarOff,
  ClipboardList,
  Clock,
  CreditCard,
  Database,
  FileSpreadsheet,
  Radio,
  RefreshCw,
  Send,
  UserCheck,
  UserX,
  Users,
} from 'lucide-react';
import { apiFetch, clearApiResponseCache } from '../lib/api';
import { formatAttendanceNotesWithLate } from '../lib/attendanceFormat';
import {
  processRfidTapDirect,
  subscribeAttendanceRealtime,
  subscribeLiveTaps,
} from '../lib/supabaseService';
import type {
  AttendanceRecord,
  AuthUser,
  DashboardKpis,
  DayScheduleStatus,
  PaginationMeta,
  TapEvent,
} from '../types';
import { AbsentStudentsPanel } from './AbsentStudentsPanel';
import { Pagination } from './Pagination';
import { DashboardSkeleton, TableSkeletonRows } from './Skeleton';
import { StatusTag } from './StatusTag';

interface QuickTestCard {
  id: number;
  full_name: string;
  rfid_uid: string;
}

interface DashboardResponse {
  today: string;
  serverTime: string;
  dayStatus?: DayScheduleStatus;
  kpis: DashboardKpis;
  liveFeed: TapEvent[];
  todayLogs: AttendanceRecord[];
  todayLogsPagination: PaginationMeta;
  quickTestCards: QuickTestCard[];
  settings: {
    school_name: string;
    check_in_limit: string;
    check_out_start: string;
    student_login_token?: string;
    student_login_token_date?: string;
  };
}

interface DashboardViewProps {
  currentUser: AuthUser;
  onNavigate?: (pageId: string) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function DashboardView({ currentUser, onNavigate }: DashboardViewProps) {
  const canOperate = currentUser.role === 'admin' || currentUser.role === 'piket';
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsPage, setLogsPage] = useState(1);
  const [logsLimit, setLogsLimit] = useState(10);
  const [wsConnected, setWsConnected] = useState(false);
  const [feedFilter, setFeedFilter] = useState<'all' | 'success' | 'issues'>('all');

  // Simulator / RFID Tester state
  const [simUid, setSimUid] = useState('');
  const [simResult, setSimResult] = useState<{
    ok: boolean;
    status?: string;
    student_name?: string;
    class_name?: string;
    time?: string;
    attendance_status?: string;
    message?: string;
    late_detail?: string | null;
  } | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const wsRefreshTimerRef = useRef<number | undefined>(undefined);

  const loadDashboard = useCallback(
    async (silent = false, forceRefresh = false) => {
      if (!silent) {
        setLogsLoading(true);
      }
      try {
        const params = new URLSearchParams({
          logsPage: String(logsPage),
          logsLimit: String(logsLimit),
        });
        if (forceRefresh) {
          params.set('refresh', '1');
        }
        const dash = await apiFetch<DashboardResponse>(`/api/dashboard?${params.toString()}`);
        setData(dash);
      } catch (err) {
        console.error('Failed to load dashboard:', err);
      } finally {
        setInitialLoading(false);
        setLogsLoading(false);
      }
    },
    [logsPage, logsLimit]
  );

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  // Realtime Supabase subscription + local tap emitter (works natively on static Hostinger hosting)
  useEffect(() => {
    setWsConnected(true);
    const unsubTap = subscribeLiveTaps((tap) => {
      setData((prev) =>
        prev
          ? {
              ...prev,
              liveFeed: [tap, ...prev.liveFeed.filter((item) => item.id !== tap.id)].slice(0, 15),
            }
          : prev
      );
    });
    const unsubRealtime = subscribeAttendanceRealtime(() => {
      clearApiResponseCache();
      if (document.hidden) return;
      if (wsRefreshTimerRef.current) window.clearTimeout(wsRefreshTimerRef.current);
      wsRefreshTimerRef.current = window.setTimeout(() => {
        void loadDashboard(true, true);
      }, 600);
    });

    return () => {
      setWsConnected(false);
      if (wsRefreshTimerRef.current) window.clearTimeout(wsRefreshTimerRef.current);
      unsubTap();
      unsubRealtime();
    };
  }, [loadDashboard]);

  async function triggerSimulateTap(uidToTap: string) {
    const cleaned = uidToTap.trim().toUpperCase();
    if (!cleaned) return;
    setSimUid(cleaned);
    setSimLoading(true);
    try {
      // Strictly simulated preview: never writes to Supabase or Live Monitoring feed
      const json = await processRfidTapDirect(cleaned, { simulated: true });
      setSimResult({
        ok: json.ok,
        status: json.status,
        student_name: json.student_name,
        class_name: json.class_name,
        time: json.time,
        attendance_status: json.attendance_status,
        message: json.message,
        late_detail: json.late_detail ?? null,
      });
    } catch (err) {
      setSimResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Gagal menghubungi Supabase untuk tap RFID.',
      });
    } finally {
      setSimLoading(false);
    }
  }

  function handleSimulateTap(e: React.FormEvent) {
    e.preventDefault();
    void triggerSimulateTap(simUid);
  }

  if (initialLoading && !data) {
    return <DashboardSkeleton />;
  }

  const kpis = data?.kpis ?? {
    totalStudents: 0,
    totalClasses: 0,
    hadirHariIni: 0,
    tepatWaktu: 0,
    terlambat: 0,
    izinSakit: 0,
    alpa: 0,
    belumAbsen: 0,
  };

  const attendancePct =
    kpis.totalStudents > 0 ? Math.round((kpis.hadirHariIni / kpis.totalStudents) * 100) : 0;

  const rawFeed = data?.liveFeed ?? [];
  const liveFeed = rawFeed.filter((ev) => {
    if (feedFilter === 'success') return ev.status === 'success';
    if (feedFilter === 'issues') return ev.status !== 'success';
    return true;
  });

  const quickTestStudents = data?.quickTestCards ?? [];
  const todayLogsPagination: PaginationMeta = data?.todayLogsPagination ?? {
    page: logsPage,
    limit: logsLimit,
    total: 0,
    totalPages: 1,
  };

  const todayLogsOffset = (todayLogsPagination.page - 1) * todayLogsPagination.limit;

  const quickShortcuts = [
    {
      id: 'students',
      label: 'Data Siswa & RFID',
      sub: `${kpis.totalStudents} siswa terdaftar`,
      icon: Users,
      accent: 'bg-violet-50 text-violet-600 border-violet-200/80 hover:border-violet-300 hover:bg-violet-50/90',
      show: true,
    },
    {
      id: 'manual',
      label: 'Absensi Manual',
      sub: `${kpis.belumAbsen} belum absen`,
      icon: CalendarCheck,
      accent: 'bg-emerald-50 text-emerald-600 border-emerald-200/80 hover:border-emerald-300 hover:bg-emerald-50/90',
      show: canOperate,
    },
    {
      id: 'reports',
      label: 'Rekap & Cetak PDF',
      sub: 'Laporan per siswa & log',
      icon: ClipboardList,
      accent: 'bg-teal-50 text-teal-600 border-teal-200/80 hover:border-teal-300 hover:bg-teal-50/90',
      show: true,
    },
    {
      id: 'supabase',
      label: 'Pengaturan Supabase',
      sub: 'Sinkron & update database',
      icon: Database,
      accent: 'bg-cyan-50 text-cyan-600 border-cyan-200/80 hover:border-cyan-300 hover:bg-cyan-50/90',
      show: currentUser.role === 'admin',
    },
  ].filter((item) => item.show);

  return (
    <div className="space-y-5 sm:space-y-6 min-w-0">
      {/* Colorful & Clean Hero Welcome Header */}
      <section className="rounded-2xl bg-gradient-to-r from-sky-600 via-blue-600 to-indigo-600 p-5 sm:p-6 text-white shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-sky-100 tabular-nums">
              <span>{data?.settings?.school_name || 'SMAN 1 Lumbung'}</span>
              <span aria-hidden="true">·</span>
              <span>Tanggal {data?.today || '-'}</span>
              <span aria-hidden="true">·</span>
              <span>Masuk ≤ {data?.settings?.check_in_limit || '07:15'} WIB</span>
              <span aria-hidden="true">·</span>
              <span>Pulang ≥ {data?.settings?.check_out_start || '14:00'} WIB</span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white [text-wrap:balance]">
              Ringkasan & Live Monitoring
            </h1>
            <p className="text-xs sm:text-[13px] text-sky-100/95 max-w-2xl leading-relaxed">
              Pantau kehadiran siswa secara langsung dari perangkat RFID, kelola absensi manual, dan cetak rekap sekolah dalam satu halaman.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {(() => {
              const checkOutStart = data?.settings?.check_out_start || '14:00';
              const serverHHMM = (data?.serverTime || '').slice(0, 5);
              const isCheckOutOpen = Boolean(serverHHMM && serverHHMM >= checkOutStart);
              return (
                <div className="inline-flex items-center gap-2 rounded-xl border border-white/25 bg-white/15 backdrop-blur-xs px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap tabular-nums">
                  <span
                    className={`h-2 w-2 rounded-full shrink-0 ${
                      isCheckOutOpen ? 'bg-emerald-300' : 'bg-sky-200'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {isCheckOutOpen
                      ? `Absen Pulang Dibuka (≥ ${checkOutStart})`
                      : `Absen Pulang Mulai ${checkOutStart} WIB`}
                  </span>
                </div>
              );
            })()}
            <div className="inline-flex items-center gap-2 rounded-xl border border-white/25 bg-white/15 backdrop-blur-xs px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap">
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${wsConnected ? 'bg-emerald-300' : 'bg-amber-300'}`}
                aria-hidden="true"
              />
              <span>{wsConnected ? 'Live Stream Aktif' : 'Menyambung Stream...'}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadDashboard(false, true)}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-white hover:bg-sky-50 px-4 py-2 text-xs font-bold text-sky-700 shadow-xs transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${logsLoading ? 'animate-spin' : ''}`} />
              <span>Muat Ulang</span>
            </button>
          </div>
        </div>
      </section>

      {data?.dayStatus?.isHoliday && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 sm:px-5 py-3.5 flex items-start sm:items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
            <CalendarOff className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-amber-950">
              Hari Libur ({data.dayStatus.reason}) — Tidak Perlu Lakukan Absensi
            </div>
            <p className="text-[11.5px] text-amber-800 mt-0.5 leading-relaxed">
              Berdasarkan jadwal Dapodik, hari ini bukan hari efektif sekolah. Mesin RFID dan Kiosk otomatis melewati pencatatan keterlambatan.
            </p>
          </div>
        </div>
      )}

      {/* 4 Colorful & Clean KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200/90 bg-white overflow-hidden">
          <div className="h-1 w-full bg-gradient-to-r from-sky-500 to-indigo-500" />
          <div className="p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">Total Siswa</span>
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
                <Users className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2.5 text-2xl sm:text-[26px] font-extrabold text-slate-900 tabular-nums">
              {kpis.totalStudents}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              Tersebar di {kpis.totalClasses} kelas aktif
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white overflow-hidden">
          <div className="h-1 w-full bg-gradient-to-r from-emerald-500 to-teal-500" />
          <div className="p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">Hadir Hari Ini</span>
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                <UserCheck className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2.5 flex items-baseline gap-2">
              <span className="text-2xl sm:text-[26px] font-extrabold text-emerald-700 tabular-nums">
                {kpis.hadirHariIni}
              </span>
              <span className="text-xs font-bold text-emerald-600 tabular-nums">{attendancePct}%</span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-emerald-100/80 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-300"
                style={{ width: `${attendancePct}%` }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 text-[11.5px] text-slate-500 tabular-nums">
              <span>
                Sudah Pulang:{' '}
                <strong className="font-semibold text-emerald-700">{kpis.sudahPulang ?? 0}</strong>
              </span>
              <span>
                Belum:{' '}
                <strong className="font-semibold text-slate-700">
                  {kpis.belumPulang ?? Math.max(0, kpis.hadirHariIni - (kpis.sudahPulang ?? 0))}
                </strong>
              </span>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white overflow-hidden">
          <div className="h-1 w-full bg-gradient-to-r from-amber-400 to-orange-500" />
          <div className="p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">Terlambat</span>
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                <Clock className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2.5 text-2xl sm:text-[26px] font-extrabold text-amber-700 tabular-nums">
              {kpis.terlambat}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              Melewati batas {data?.settings?.check_in_limit || '07:15'} WIB
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white overflow-hidden">
          <div className="h-1 w-full bg-gradient-to-r from-rose-500 to-pink-500" />
          <div className="p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">Belum Absen</span>
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                <UserX className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2.5 text-2xl sm:text-[26px] font-extrabold text-rose-700 tabular-nums">
              {kpis.belumAbsen}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
              <span>Izin/Sakit: {kpis.izinSakit} · Alpa: {kpis.alpa}</span>
              {onNavigate && canOperate && kpis.belumAbsen > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('manual')}
                  className="inline-flex items-center gap-1 font-semibold text-sky-600 hover:text-sky-700 whitespace-nowrap shrink-0"
                >
                  <span>Isi Manual</span>
                  <ArrowRight className="h-3 w-3 shrink-0" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Responsive Quick Shortcuts */}
      {onNavigate && quickShortcuts.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {quickShortcuts.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className="group flex items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-white px-4 py-3 text-left hover:border-sky-300 hover:bg-sky-50/30 transition-all min-w-0"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${item.accent}`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">{item.label}</div>
                    <div className="text-[11px] text-slate-500 truncate tabular-nums">{item.sub}</div>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-slate-400 group-hover:text-sky-600 group-hover:translate-x-0.5 transition-all" />
              </button>
            );
          })}
        </div>
      )}

      {/* Ringkasan Kemampuan Sistem (Khusus Dashboard Admin & Guru) */}
      <section aria-label="Fitur Utama Sistem" className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <div className="rounded-xl border border-slate-200/90 bg-white p-4 flex flex-col justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600 border border-sky-200/80">
              <CreditCard className="h-4 w-4 shrink-0" />
            </div>
            <div className="min-w-0">
              <h3 className="text-xs font-bold text-slate-900">Tap Kartu &amp; Pantau Live</h3>
              <p className="mt-1 text-[12px] text-slate-600 leading-relaxed">
                Hasil tap kartu tampil seketika di layar monitoring sekolah.
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end border-t border-slate-100 pt-2.5">
            <button
              type="button"
              onClick={() =>
                document
                  .getElementById('live-monitoring-section')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
              className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-sky-700 hover:text-sky-800 transition-colors whitespace-nowrap shrink-0"
            >
              <span>Lihat Live Monitoring</span>
              <ArrowRight className="h-3 w-3 shrink-0" />
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white p-4 flex flex-col justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-200/80">
              <Clock className="h-4 w-4 shrink-0" />
            </div>
            <div className="min-w-0">
              <h3 className="text-xs font-bold text-slate-900">Jadwal Dapodik &amp; Hari Libur</h3>
              <p className="mt-1 text-[12px] text-slate-600 leading-relaxed">
                Status hadir, terlambat, dan hari libur sekolah disesuaikan otomatis.
              </p>
            </div>
          </div>
          {onNavigate && (
            <div className="flex items-center justify-end border-t border-slate-100 pt-2.5">
              <button
                type="button"
                onClick={() =>
                  onNavigate(currentUser.role === 'admin' ? 'settings' : 'reports')
                }
                className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-emerald-700 hover:text-emerald-800 transition-colors whitespace-nowrap shrink-0"
              >
                <span>
                  {currentUser.role === 'admin' ? 'Atur Jadwal Dapodik' : 'Lihat Rekap Kehadiran'}
                </span>
                <ArrowRight className="h-3 w-3 shrink-0" />
              </button>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white p-4 flex flex-col justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 border border-amber-200/80">
              <FileSpreadsheet className="h-4 w-4 shrink-0" />
            </div>
            <div className="min-w-0">
              <h3 className="text-xs font-bold text-slate-900">Upload Masal &amp; Export Excel</h3>
              <p className="mt-1 text-[12px] text-slate-600 leading-relaxed">
                Unggah data siswa cepat via template CSV dan unduh rekap bulanan.
              </p>
            </div>
          </div>
          {onNavigate && (
            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-2.5">
              {canOperate && (
                <button
                  type="button"
                  onClick={() => onNavigate('students')}
                  className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-amber-700 hover:text-amber-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Kelola Data Siswa</span>
                  <ArrowRight className="h-3 w-3 shrink-0" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-teal-700 hover:text-teal-800 transition-colors whitespace-nowrap shrink-0"
              >
                <span>Unduh Rekap Excel</span>
                <ArrowRight className="h-3 w-3 shrink-0" />
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Main Split: Live Monitoring Feed + Hardware LCD Simulator (Admin & Guru Piket only) */}
      <div id="live-monitoring-section" className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
        {/* Live Tap Stream */}
        <section
          className={`${canOperate ? 'lg:col-span-8' : 'lg:col-span-12'} min-w-0 rounded-xl border border-slate-200/90 bg-white overflow-hidden`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 sm:px-5 py-4 border-b border-slate-100">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
                <Radio className="h-4 w-4" />
              </div>
              <h2 className="text-sm font-bold text-slate-900 truncate">Live Monitoring Tap Kartu</h2>
            </div>

            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 w-full sm:w-auto">
              {(
                [
                  { id: 'all', label: `Semua (${rawFeed.length})` },
                  { id: 'success', label: 'Berhasil' },
                  { id: 'issues', label: 'Ditolak / Asing' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFeedFilter(tab.id)}
                  className={`flex-1 sm:flex-none rounded-md px-3 py-1.5 text-[11.5px] font-semibold transition-colors whitespace-nowrap text-center ${
                    feedFilter === tab.id
                      ? 'bg-white text-sky-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {liveFeed.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <CreditCard className="h-8 w-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-700">Belum ada aktivitas tap yang cocok</p>
              <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
                Tempelkan kartu siswa pada perangkat RFID atau klik salah satu kartu uji coba di panel kanan.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/80 text-[11.5px] font-semibold text-slate-500">
                    <th className="py-2.5 px-3 w-12 text-center">No</th>
                    <th className="py-2.5 px-4">Waktu</th>
                    <th className="py-2.5 px-4">Siswa</th>
                    <th className="py-2.5 px-4">RFID UID</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Keterangan Reader</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[13px]">
                  {liveFeed.map((ev, idx) => (
                    <tr key={ev.id} className="hover:bg-sky-50/30 transition-colors">
                      <td className="py-3 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                        {idx + 1}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {ev.tap_time}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-[11px] font-bold text-indigo-700">
                            {getInitials(ev.student_name)}
                          </div>
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">{ev.student_name}</div>
                            <div className="text-[11.5px] text-slate-500">{ev.class_name}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {ev.rfid_uid}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {ev.attendance_status !== 'unknown' ? (
                          <StatusTag
                            status={ev.attendance_status}
                            lateDetail={
                              ev.attendance_status === 'terlambat' ? ev.late_detail : null
                            }
                          />
                        ) : (
                          <StatusTag status="Tidak Terdaftar" />
                        )}
                      </td>
                      <td
                        className={`py-3 px-4 text-xs font-medium ${
                          ev.status === 'success'
                            ? 'text-emerald-700'
                            : ev.status === 'rejected'
                              ? 'text-amber-700'
                              : 'text-rose-700'
                        }`}
                      >
                        {ev.message}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Hardware LCD Preview & Tap Simulator (Admin & Guru Piket only) */}
        {canOperate && (
        <section className="lg:col-span-4 min-w-0 rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <CreditCard className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900">Uji Coba Mesin RFID</h2>
              <p className="text-xs text-slate-500">
                Simulasikan tap kartu untuk melihat respon LCD (tidak masuk riwayat produksi).
              </p>
            </div>
          </div>

          {/* Dark Hardware LCD Screen */}
          <div className="rounded-xl bg-slate-950 border border-slate-800 p-4 font-mono text-xs text-emerald-300 space-y-2 shadow-inner">
            <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400 border-b border-slate-800 pb-1.5">
              <span className="truncate">LCD 16x4 · {data?.settings?.school_name || 'SMAN 1 Lumbung'}</span>
              <span className="tabular-nums shrink-0">{data?.serverTime}</span>
            </div>
            {simResult ? (
              <>
                <div className="text-[10px] font-semibold text-sky-300/90">
                  [SIMULASI] TIDAK DICATAT KE RIWAYAT PRODUKSI
                </div>
                <div className={`font-semibold break-words ${simResult.ok ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {simResult.ok ? '[OK] ' : '[INFO] '}
                  {simResult.message}
                </div>
                {simResult.student_name && (
                  <div className="text-white font-semibold truncate">{simResult.student_name}</div>
                )}
                <div className="text-slate-300 flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate">Kelas: {simResult.class_name || '-'}</span>
                  <span className="tabular-nums shrink-0">{simResult.time || '-'}</span>
                </div>
                {simResult.attendance_status && (
                  <div className="text-[11px] text-sky-300">
                    STATUS: {simResult.attendance_status.toUpperCase()}
                    {simResult.attendance_status === 'terlambat' && simResult.late_detail
                      ? ` (${simResult.late_detail})`
                      : ''}
                  </div>
                )}
              </>
            ) : (
              <div className="py-3 text-slate-400">
                <div className="text-emerald-300/90">MODE SIMULASI LCD RFID...</div>
                <div className="text-[11px] text-slate-500 mt-1">
                  Klik tombol uji cepat di bawah untuk preview respon alat tanpa masuk riwayat produksi.
                </div>
              </div>
            )}
          </div>

          {quickTestStudents.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-slate-500">Tap Cepat Kartu Uji</div>
              <div className="flex flex-wrap gap-1.5">
                {quickTestStudents.map((stu) => (
                  <button
                    key={stu.id}
                    type="button"
                    disabled={simLoading}
                    onClick={() => void triggerSimulateTap(stu.rfid_uid || '')}
                    className="max-w-full inline-flex items-center gap-1 rounded-lg border border-sky-200/80 bg-sky-50/50 hover:bg-sky-100/70 hover:border-sky-300 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-700 transition-colors"
                  >
                    <span className="truncate">{stu.full_name.split(' ')[0]}</span>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className="font-mono text-sky-700 shrink-0">{stu.rfid_uid}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleSimulateTap} className="space-y-2.5 pt-2 border-t border-slate-100">
            <label className="block text-[11px] font-semibold text-slate-600" htmlFor="sim-uid">
              {quickTestStudents.length > 0 ? 'atau Uji Nomor UID Lainnya' : 'Uji Nomor UID Kartu RFID'}
            </label>
            <div className="flex items-stretch gap-2">
              <input
                id="sim-uid"
                type="text"
                value={simUid}
                onChange={(e) => setSimUid(e.target.value.toUpperCase())}
                placeholder="Masukkan UID kartu RFID..."
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 uppercase focus:border-sky-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={simLoading}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white transition-all whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5 shrink-0" />
                <span>{simLoading ? '...' : 'Tap'}</span>
              </button>
            </div>
          </form>
        </section>
        )}
      </div>

      {/* Today's Attendance Summary Table (Paginated with Auto-Increment No) */}
      <section className="rounded-xl border border-slate-200/90 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-4 border-b border-slate-100">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <UserCheck className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-bold text-slate-900">Daftar Kehadiran Siswa Hari Ini</h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 tabular-nums">
            <span>{todayLogsPagination.total} siswa tercatat</span>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50/70 hover:bg-sky-100/80 px-3 py-1.5 font-semibold text-sky-700 transition-colors whitespace-nowrap shrink-0"
              >
                <span>Buka Rekap Lengkap</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" />
              </button>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/80 text-[11.5px] font-semibold text-slate-500">
                <th className="py-2.5 px-3 w-12 text-center">No</th>
                <th className="py-2.5 px-4">NISN</th>
                <th className="py-2.5 px-4">Nama Siswa</th>
                <th className="py-2.5 px-4">Kelas</th>
                <th className="py-2.5 px-4">Jam Masuk</th>
                <th className="py-2.5 px-4">Jam Pulang</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4">Keterangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {logsLoading ? (
                <TableSkeletonRows rows={5} columns={8} />
              ) : (data?.todayLogs ?? []).length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-xs text-slate-500">
                    Belum ada catatan absensi untuk tanggal {data?.today}.
                  </td>
                </tr>
              ) : (
                data?.todayLogs.map((log, idx) => (
                  <tr key={log.id} className="hover:bg-sky-50/30 transition-colors">
                    <td className="py-2.5 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                      {todayLogsOffset + idx + 1}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {log.nisn}
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-slate-900">{log.full_name}</td>
                    <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">{log.class_name}</td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {log.check_in_time || '-'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {log.check_out_time || '-'}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <StatusTag status={log.status} lateDetail={log.late_detail} />
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-500">
                      {formatAttendanceNotesWithLate(log.notes, log.status, log.late_detail)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <Pagination
          meta={todayLogsPagination}
          loading={logsLoading}
          onPageChange={setLogsPage}
          onLimitChange={(nextLimit) => {
            setLogsLimit(nextLimit);
            setLogsPage(1);
          }}
        />
      </section>

      {/* Daftar Siswa Belum Melakukan Absensi (Khusus Admin & Guru Piket / Operator) */}
      {canOperate && (
        <AbsentStudentsPanel
          schoolName={data?.settings?.school_name || 'SMAN 1 Lumbung'}
          todayDate={data?.today}
          dayStatus={data?.dayStatus}
          totalStudents={kpis.totalStudents}
          hadirHariIni={kpis.hadirHariIni}
          belumAbsenCount={kpis.belumAbsen}
          onNavigateManual={onNavigate ? () => onNavigate('manual') : undefined}
        />
      )}
    </div>
  );
}
