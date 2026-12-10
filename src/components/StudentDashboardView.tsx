import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  Calendar,
  CalendarOff,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Crown,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  Medal,
  Megaphone,
  RefreshCw,
  ShieldAlert,
  Trophy,
  X,
} from 'lucide-react';
import heroFemaleImg from '../assets/images/hero_student_female_1796815360012.jpg';
import heroMaleImg from '../assets/images/hero_student_male_1796815358120.jpg';
import { apiFetch, apiFetchConditional } from '../lib/api';
import {
  clearStudentDashboardCache,
  clearStudentSessionProfile,
  isStudentCacheFresh,
  readStudentDashboardCache,
  readStudentSessionProfile,
  saveStudentSessionProfile,
  touchStudentDashboardCache,
  updateCachedStudentPendingPassword,
  writeStudentDashboardCache,
  type StudentSessionProfile,
} from '../lib/studentCache';
import type {
  AnnouncementCategory,
  AuthUser,
  PaginationMeta,
  StudentDashboardResponse,
  StudentPeriodType,
} from '../types';
import { Pagination } from './Pagination';
import { StudentDashboardSkeleton, TableSkeletonRows } from './Skeleton';
import { StatusTag } from './StatusTag';
import { StudentCampaignSlider } from './StudentCampaignSlider';

interface StudentDashboardViewProps {
  user: AuthUser;
  onLogout: () => void;
}

function formatDateID(dateStr: string): string {
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
}

function formatShortDay(dateStr: string): { dayName: string; dayNum: string } {
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return { dayName: '-', dayNum: dateStr.slice(-2) };
  const dayName = new Intl.DateTimeFormat('id-ID', {
    weekday: 'short',
    timeZone: 'UTC',
  }).format(parsed);
  return { dayName, dayNum: dateStr.slice(-2) };
}

function getGreetingWIB(): string {
  const hourStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    hour12: false,
  }).format(new Date());
  const h = Number(hourStr);
  if (h < 11) return 'Selamat Pagi';
  if (h < 15) return 'Selamat Siang';
  if (h < 18) return 'Selamat Sore';
  return 'Selamat Malam';
}

const ANNOUNCEMENT_CATEGORY_LABELS: Record<AnnouncementCategory, string> = {
  penting: 'Penting',
  akademik: 'Akademik',
  kegiatan: 'Kegiatan',
  umum: 'Umum',
};

const ANNOUNCEMENT_CATEGORY_CLASS: Record<AnnouncementCategory, string> = {
  penting: 'text-rose-700 font-semibold',
  akademik: 'text-sky-700 font-semibold',
  kegiatan: 'text-emerald-700 font-semibold',
  umum: 'text-slate-600 font-semibold',
};

function formatAnnouncementTime(raw: string): string {
  if (!raw) return '';
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const [datePart, timePartRaw] = normalized.split('T');
  const formattedDate = formatDateID(datePart);
  const timePart = timePartRaw ? timePartRaw.replace(/Z.*$/, '').slice(0, 5) : '';
  return timePart ? `${formattedDate} · ${timePart} WIB` : formattedDate;
}

export function StudentDashboardView({ user, onLogout }: StudentDashboardViewProps) {
  const [period, setPeriod] = useState<StudentPeriodType>('monthly');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [sessionProfile, setSessionProfile] = useState<StudentSessionProfile | null>(() => {
    const existing = readStudentSessionProfile(user.id);
    if (existing) return existing;
    saveStudentSessionProfile(user);
    return readStudentSessionProfile(user.id);
  });
  const [data, setData] = useState<StudentDashboardResponse | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  // Change password modal state
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [pwSaving, setPwSaving] = useState(false);
  const [pwError, setPwError] = useState('');

  // Floating toast notification (password change feedback)
  const [toast, setToast] = useState<{ title: string; message: string } | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);

  // Login announcement toast (3s auto-close or manual close -> docks into Area Pengumuman)
  const [announcementPhase, setAnnouncementPhase] = useState<'idle' | 'toast' | 'docking' | 'docked'>('idle');
  const [justDocked, setJustDocked] = useState(false);
  const [showAllAnnouncements, setShowAllAnnouncements] = useState(false);
  const hasTriggeredLoginToastRef = useRef(false);
  const announcementAutoTimerRef = useRef<number | undefined>(undefined);
  const announcementDockTimerRef = useRef<number | undefined>(undefined);
  const announcementHighlightTimerRef = useRef<number | undefined>(undefined);

  const dismissAnnouncementToast = useCallback(() => {
    if (announcementAutoTimerRef.current) {
      window.clearTimeout(announcementAutoTimerRef.current);
      announcementAutoTimerRef.current = undefined;
    }
    setAnnouncementPhase((current) => {
      if (current !== 'toast') return current;
      return 'docking';
    });
    if (announcementDockTimerRef.current) window.clearTimeout(announcementDockTimerRef.current);
    announcementDockTimerRef.current = window.setTimeout(() => {
      setAnnouncementPhase('docked');
      setJustDocked(true);
      if (announcementHighlightTimerRef.current) window.clearTimeout(announcementHighlightTimerRef.current);
      announcementHighlightTimerRef.current = window.setTimeout(() => {
        setJustDocked(false);
      }, 1600);
    }, 260);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (announcementAutoTimerRef.current) window.clearTimeout(announcementAutoTimerRef.current);
      if (announcementDockTimerRef.current) window.clearTimeout(announcementDockTimerRef.current);
      if (announcementHighlightTimerRef.current) window.clearTimeout(announcementHighlightTimerRef.current);
    };
  }, []);

  const showToast = useCallback((title: string, message: string) => {
    setToast({ title, message });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 8000);
  }, []);

  const pwRules = {
    minLength: newPassword.length >= 8,
    hasUpper: /[A-Z]/.test(newPassword),
    hasDigit: /[0-9]/.test(newPassword),
    hasSymbol: /[^A-Za-z0-9\s]/.test(newPassword),
  };
  const pwPolicyValid = pwRules.minLength && pwRules.hasUpper && pwRules.hasDigit && pwRules.hasSymbol;
  const pwMatches = confirmPassword.length > 0 && newPassword === confirmPassword;

  const hasRevalidatedMountRef = useRef(false);

  const loadDashboard = useCallback(
    async (options: { forceNetwork?: boolean } = {}) => {
      const { forceNetwork = false } = options;
      const cached = readStudentDashboardCache(user.id, period);

      // 1. Always render from localStorage immediately if available (0 latency, 0 bytes)
      if (cached) {
        setData(cached.data);
        setInitialLoading(false);
        setError('');
      }

      // 2. Skip network request only on quick in-session tab switches if mount has already checked ETag
      const shouldSkipNetwork =
        !forceNetwork && hasRevalidatedMountRef.current && isStudentCacheFresh(cached, period);
      if (shouldSkipNetwork) {
        setRefreshing(false);
        return;
      }
      hasRevalidatedMountRef.current = true;

      // 3. Revalidate conditionally via ETag (returns 304 = 0 bytes if unchanged on server)
      setRefreshing(true);
      if (!cached) {
        setError('');
      }
      try {
        const params = new URLSearchParams({
          period,
          all: '1',
        });
        const result = await apiFetchConditional<StudentDashboardResponse>(
          `/api/student/dashboard?${params.toString()}`,
          cached?.etag
        );

        if (result.notModified) {
          touchStudentDashboardCache(user.id, period, result.etag);
        } else {
          setData(result.data);
          writeStudentDashboardCache(user.id, period, result.etag, result.data);
          saveStudentSessionProfile({
            id: result.data.student.id,
            name: result.data.student.full_name,
            nisn: result.data.student.nisn,
            username: user.username,
            class_id: user.class_id ?? null,
            class_name: result.data.student.class_name,
            gender: result.data.student.gender,
            rfid_uid: result.data.student.rfid_uid,
          });
          setSessionProfile(readStudentSessionProfile(user.id));
        }
      } catch (err) {
        // Keep cached data visible if network fails transiently
        if (!cached) {
          setError(err instanceof Error ? err.message : 'Gagal memuat data kehadiran Anda.');
        }
      } finally {
        setInitialLoading(false);
        setRefreshing(false);
      }
    },
    [user.id, user.username, user.class_id, period]
  );

  // Check conditional ETag on mount so new/edited announcements appear immediately without stale waits
  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const announcements = data?.announcements ?? [];
  const latestAnnouncement = announcements[0] ?? null;

  // Trigger announcement login toast once per student login session, auto-closing after 3 seconds
  useEffect(() => {
    if (initialLoading) return;
    if (hasTriggeredLoginToastRef.current) return;
    if (announcements.length === 0) return;

    hasTriggeredLoginToastRef.current = true;
    setAnnouncementPhase('toast');
    announcementAutoTimerRef.current = window.setTimeout(() => {
      dismissAnnouncementToast();
    }, 3000);
  }, [initialLoading, announcements.length, dismissAnnouncementToast]);

  function handlePeriodChange(nextPeriod: StudentPeriodType) {
    setPeriod(nextPeriod);
    setPage(1);
  }

  function handleLogoutClick() {
    clearStudentSessionProfile();
    clearStudentDashboardCache();
    onLogout();
  }

  // Zero-bandwidth client-side pagination over the cached running-period logs
  const { paginatedLogs, localPagination } = useMemo(() => {
    const allLogs = data?.logs ?? [];
    const total = allLogs.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * limit;
    const meta: PaginationMeta = {
      page: safePage,
      limit,
      total,
      totalPages,
    };
    return {
      paginatedLogs: allLogs.slice(start, start + limit),
      localPagination: meta,
    };
  }, [data?.logs, page, limit]);

  async function handlePasswordUpdate(e: React.FormEvent) {
    e.preventDefault();
    setPwError('');

    if (!pwPolicyValid) {
      setPwError('Password baru wajib minimal 8 karakter, mengandung 1 huruf besar, angka, dan simbol.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('Konfirmasi password baru tidak sama.');
      return;
    }

    setPwSaving(true);
    try {
      const res = await apiFetch<{ pending: boolean; requestedAt: string; message: string }>(
        '/api/student/password',
        {
          method: 'PUT',
          body: JSON.stringify({ currentPassword, newPassword }),
        }
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwModalOpen(false);
      updateCachedStudentPendingPassword(user.id, res.requestedAt);
      setData((prev) =>
        prev
          ? {
              ...prev,
              student: {
                ...prev.student,
                pending_password_change: true,
                pending_password_requested_at: res.requestedAt,
              },
            }
          : prev
      );
      showToast(
        'Menunggu Verifikasi Admin',
        'Password baru Anda akan diverifikasi oleh admin maksimal 1 hari kerja. Gunakan password lama sampai verifikasi selesai.'
      );
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Gagal mengajukan ganti password.');
    } finally {
      setPwSaving(false);
    }
  }

  const gender = sessionProfile?.gender || data?.student.gender || user.gender || 'L';
  const isFemale = gender === 'P';
  const heroImageSrc = isFemale ? heroFemaleImg : heroMaleImg;
  const studentName = sessionProfile?.name || data?.student.full_name || user.name;
  const className = sessionProfile?.class_name || data?.student.class_name || user.class_name || 'Belum Ada Kelas';
  const nisn = sessionProfile?.nisn || data?.student.nisn || user.nisn || '-';
  const studentRfidUid = sessionProfile?.rfid_uid ?? data?.student.rfid_uid ?? user.rfid_uid ?? null;
  const schoolName = data?.schoolName || 'SMAN 1 Lumbung';

  // Vibrant gender-harmonized light color system (strictly bright, colorful, high contrast)
  const theme = isFemale
    ? {
        pageBg: 'bg-gradient-to-br from-[#FFF5F9] via-[#F9F6FF] to-[#F0FDFA]',
        heroBorder: 'border-rose-200/80',
        heroFallbackBg: 'bg-gradient-to-r from-rose-100 via-fuchsia-100 to-teal-100',
        heroScrim:
          'bg-gradient-to-r from-[#FFF1F5]/95 via-[#FAF0FF]/88 via-55% to-transparent',
        accentText: 'text-rose-700',
        accentStrong: 'text-fuchsia-700',
        activeTab: 'bg-gradient-to-r from-rose-500 to-fuchsia-600 text-white shadow-xs',
        rankHighlightRow: 'bg-gradient-to-r from-rose-50 via-fuchsia-50/70 to-white ring-1 ring-inset ring-rose-300',
        myRankCard: 'bg-gradient-to-r from-rose-500 via-fuchsia-500 to-violet-600 text-white',
        progressBar: 'bg-gradient-to-r from-rose-500 to-fuchsia-500',
        avatarBg: 'bg-rose-100 text-rose-700 border-rose-200',
      }
    : {
        pageBg: 'bg-gradient-to-br from-[#F0F9FF] via-[#F5F7FF] to-[#ECFDF5]',
        heroBorder: 'border-sky-200/80',
        heroFallbackBg: 'bg-gradient-to-r from-sky-100 via-blue-100 to-emerald-100',
        heroScrim:
          'bg-gradient-to-r from-[#EEF8FF]/95 via-[#EFF5FF]/88 via-55% to-transparent',
        accentText: 'text-sky-700',
        accentStrong: 'text-blue-700',
        activeTab: 'bg-gradient-to-r from-sky-500 to-blue-600 text-white shadow-xs',
        rankHighlightRow: 'bg-gradient-to-r from-sky-50 via-blue-50/70 to-white ring-1 ring-inset ring-sky-300',
        myRankCard: 'bg-gradient-to-r from-sky-500 via-blue-600 to-indigo-600 text-white',
        progressBar: 'bg-gradient-to-r from-sky-500 to-emerald-500',
        avatarBg: 'bg-sky-100 text-sky-700 border-sky-200',
      };

  const summary = data?.summary;
  const ranking = data?.ranking;
  const myRank = ranking?.myRank;
  const todayStatus = data?.todayStatus;
  const todayLog = data?.todayLog;

  return (
    <div className={`min-h-screen ${theme.pageBg} text-slate-900 flex flex-col`}>
      {/* Clean 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-md border-b border-slate-200/80">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-8 py-3.5 flex items-center justify-between gap-6">
          <div className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            {schoolName}
          </div>

          <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 truncate">
            <span className="font-semibold text-slate-800 truncate">{studentName}</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">{className}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums whitespace-nowrap">NISN {nisn}</span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setPwError('');
                setCurrentPassword('');
                setNewPassword('');
                setConfirmPassword('');
                setShowNewPassword(false);
                setPwModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors whitespace-nowrap shrink-0"
            >
              <KeyRound className="h-3.5 w-3.5 text-slate-500" />
              <span className="hidden sm:inline">Ganti Password</span>
            </button>
            <button
              type="button"
              onClick={handleLogoutClick}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              Keluar
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1320px] w-full mx-auto px-4 sm:px-8 py-6 lg:py-8 space-y-6">
        {initialLoading ? (
          <StudentDashboardSkeleton />
        ) : error && !data ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center space-y-3">
            <p className="text-sm font-semibold text-rose-800">{error}</p>
            <button
              type="button"
              onClick={() => void loadDashboard({ forceNetwork: true })}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 px-4 py-2 text-xs font-semibold text-white"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Coba Lagi
            </button>
          </div>
        ) : (
          <>
            {/* Pending Password Verification Banner */}
            {data?.student.pending_password_change && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/90 px-5 py-3.5 flex items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <ShieldAlert className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-bold text-amber-950">
                      Permintaan Ganti Password Sedang Menunggu Verifikasi Admin
                    </div>
                    <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
                      Password baru Anda akan diverifikasi oleh admin maksimal 1 hari kerja
                      {data.student.pending_password_requested_at
                        ? ` (diajukan ${data.student.pending_password_requested_at} WIB)`
                        : ''}
                      . Sebelum diverifikasi, gunakan password lama Anda untuk login.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Gender-Matched Colorful Hero Banner */}
            <section
              className={`relative overflow-hidden rounded-3xl border ${theme.heroBorder} ${theme.heroFallbackBg} shadow-xs min-h-[240px] sm:min-h-[268px] flex items-stretch`}
            >
              {!heroImgFailed && (
                <img
                  src={heroImageSrc}
                  alt={
                    isFemale
                      ? 'Ilustrasi siswi SMA berhijab mengenakan seragam putih abu-abu di lingkungan sekolah'
                      : 'Ilustrasi siswa SMA laki-laki mengenakan seragam putih abu-abu di lingkungan sekolah'
                  }
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="absolute inset-0 h-full w-full object-cover object-right select-none"
                />
              )}

              {/* Measured light scrim on left side so typography stays super crisp (>10:1 contrast) */}
              <div className={`absolute inset-0 ${theme.heroScrim}`} aria-hidden="true" />

              <div className="relative z-10 w-full lg:w-[64%] p-6 sm:p-8 flex flex-col justify-between gap-5">
                <div>
                  <div className={`flex flex-wrap items-center gap-2 text-xs font-semibold ${theme.accentText}`}>
                    <span>{getGreetingWIB()}</span>
                    <span aria-hidden="true">·</span>
                    <span>Portal Kehadiran Siswa</span>
                    <span aria-hidden="true">·</span>
                    <span>{isFemale ? 'Siswi SMA' : 'Siswa SMA'}</span>
                  </div>

                  <h1 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 leading-tight text-balance">
                    Halo, {studentName}
                  </h1>

                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600 tabular-nums">
                    <span>Kelas {className}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">NISN {nisn}</span>
                    {studentRfidUid && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">Kartu {studentRfidUid}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Today Status + Quick Rank Strip inside Hero */}
                <div className="flex flex-wrap items-stretch gap-3">
                  <div className="rounded-2xl bg-white/92 backdrop-blur-xs border border-white/90 px-4 py-3 shadow-2xs min-w-[220px]">
                    <div className="text-[11px] font-semibold text-slate-500">Status Absensi Hari Ini</div>
                    {todayStatus?.isHoliday ? (
                      <div className="mt-1 flex items-center gap-2 text-xs font-bold text-amber-700">
                        <CalendarOff className="h-4 w-4 shrink-0" />
                        <span>Libur · {todayStatus.reason}</span>
                      </div>
                    ) : todayLog ? (
                      <div className="mt-1 flex items-center gap-2.5">
                        <StatusTag status={todayLog.status} />
                        <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                          Masuk {todayLog.check_in_time || '-'}
                          {todayLog.check_out_time ? ` · Pulang ${todayLog.check_out_time}` : ''}
                        </span>
                      </div>
                    ) : (
                      <div className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                        <Clock className="h-3.5 w-3.5 text-amber-500" />
                        <span>Belum tap kartu hari ini (batas {data?.checkInLimit || '07:15'} WIB)</span>
                      </div>
                    )}
                  </div>

                  {myRank && (
                    <div className="rounded-2xl bg-white/92 backdrop-blur-xs border border-white/90 px-4 py-3 shadow-2xs min-w-[210px]">
                      <div className="text-[11px] font-semibold text-slate-500">
                        Peringkat Kamu ({data?.period.label})
                      </div>
                      <div className="mt-1 flex items-baseline gap-2 tabular-nums">
                        <span className={`text-lg font-extrabold ${theme.accentStrong}`}>
                          #{myRank.rank}
                        </span>
                        <span className="text-xs font-medium text-slate-500">
                          dari {ranking.totalStudents} siswa
                        </span>
                        <span className="text-xs font-bold text-emerald-600">
                          · {myRank.percentage}%
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Area Pengumuman Sekolah — Wajib paling atas tepat setelah profil siswa */}
            {announcements.length > 0 && (
              <section
                aria-label="Pengumuman Sekolah"
                className={`rounded-2xl border bg-white shadow-2xs overflow-hidden transition-all duration-300 ${
                  justDocked
                    ? 'border-sky-400 ring-2 ring-sky-200/80 animate-announcement-settle'
                    : 'border-slate-200/90'
                } ${announcementPhase === 'toast' ? 'opacity-65' : 'opacity-100'}`}
              >
                <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 bg-gradient-to-r from-sky-50/70 via-white to-white">
                  <div className="flex items-start sm:items-center gap-2.5 min-w-0 sm:flex-1">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
                      <Megaphone className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h2 className="text-sm font-bold text-slate-900 break-words">Pengumuman Sekolah</h2>
                      <p className="text-[11.5px] text-slate-500 leading-relaxed break-words">
                        {announcementPhase === 'toast'
                          ? 'Notifikasi pengumuman baru tampil di pojok layar, segera dipindahkan ke sini...'
                          : `${announcements.length} informasi aktif dari Administrator ${schoolName}`}
                      </p>
                    </div>
                  </div>

                  {announcements.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setShowAllAnnouncements((prev) => !prev)}
                      className="self-start sm:self-auto text-xs font-semibold text-sky-700 hover:text-sky-800 whitespace-nowrap shrink-0"
                    >
                      {showAllAnnouncements
                        ? 'Tampilkan Ringkas'
                        : `Lihat Semua (${announcements.length})`}
                    </button>
                  )}
                </div>

                {announcementPhase !== 'toast' && (
                  <div className="divide-y divide-slate-100">
                    {(showAllAnnouncements ? announcements : announcements.slice(0, 2)).map((item) => (
                      <article key={item.id} className="px-4 sm:px-5 py-3.5 hover:bg-slate-50/60 transition-colors">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-slate-500 tabular-nums">
                          <span className={ANNOUNCEMENT_CATEGORY_CLASS[item.category]}>
                            {ANNOUNCEMENT_CATEGORY_LABELS[item.category]}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatAnnouncementTime(item.updated_at || item.created_at)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="break-words [overflow-wrap:anywhere]">
                            {item.created_by_name}
                          </span>
                        </div>
                        <h3 className="mt-1 text-[13.5px] font-bold text-slate-900 leading-snug break-words [overflow-wrap:anywhere]">
                          {item.title}
                        </h3>
                        <p className="mt-1 text-xs text-slate-600 leading-relaxed whitespace-pre-line break-words [overflow-wrap:anywhere]">
                          {item.content}
                        </p>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Hero Banner Auto Slider (Stop Bullying, Anti-Hoax, Disiplin & Peduli Sesama) */}
            <StudentCampaignSlider />

            {/* Informasi Aturan Kartu RFID & Catatan Kartu Ketinggalan Siswa */}
            {(() => {
              const missedCount = Math.min(3, Math.max(0, Number(data?.student.missed_card_count ?? 0)));
              const isDanger = missedCount >= 2;
              const isWarning = missedCount === 1;
              return (
                <section
                  aria-label="Informasi Kartu RFID dan Batas Kartu Ketinggalan"
                  className={`rounded-2xl border p-4 sm:p-5 shadow-2xs transition-colors ${
                    isDanger
                      ? 'border-rose-200 bg-rose-50/75'
                      : isWarning
                        ? 'border-amber-200 bg-amber-50/75'
                        : 'border-sky-200/90 bg-white'
                  }`}
                >
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                          isDanger
                            ? 'bg-rose-100 text-rose-700'
                            : isWarning
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-sky-100 text-sky-700'
                        }`}
                      >
                        <CreditCard className="h-4.5 w-4.5" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <h2 className="text-sm font-bold text-slate-900 break-words">
                          Aturan Kehadiran Tanpa Kartu RFID
                        </h2>
                        <p className="text-xs text-slate-700 leading-relaxed break-words">
                          Untuk siswa yang hadir tanpa tap kartu RFID, laporkan ke Guru Piket untuk dicatat dengan keterangan{' '}
                          <span className="font-semibold text-slate-900">Kartu ketinggalan</span> atau{' '}
                          <span className="font-semibold text-slate-900">Kartu hilang</span>. Siswa yang tercatat{' '}
                          <span className="font-semibold text-rose-700">3x Kartu ketinggalan</span> akan{' '}
                          <span className="font-semibold text-rose-700">dinonaktifkan otomatis</span> oleh sistem dan wajib menghubungi Admin untuk aktivasi kembali.
                        </p>
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200/90 bg-white px-4 py-3 shrink-0 md:min-w-[215px]">
                      <div className="flex items-center justify-between gap-3 text-[11px] font-semibold text-slate-500">
                        <span>Catatan Kartu Ketinggalan</span>
                        <span
                          className={`font-bold tabular-nums ${
                            isDanger
                              ? 'text-rose-700'
                              : isWarning
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {missedCount} / 3
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-3 gap-1.5" aria-hidden="true">
                        {[1, 2, 3].map((step) => (
                          <div
                            key={step}
                            className={`h-1.5 rounded-full ${
                              step <= missedCount
                                ? isDanger
                                  ? 'bg-rose-500'
                                  : 'bg-amber-500'
                                : 'bg-slate-200'
                            }`}
                          />
                        ))}
                      </div>
                      <div className="mt-1.5 text-[11px] leading-snug text-slate-600">
                        {isDanger
                          ? 'Perhatian: 1x lagi akun & kartu akan dinonaktifkan otomatis.'
                          : isWarning
                            ? 'Sisa toleransi 2x lagi. Pastikan selalu membawa kartu RFID.'
                            : 'Status kartu aman. Selalu bawa kartu RFID setiap hari sekolah.'}
                      </div>
                    </div>
                  </div>
                </section>
              );
            })()}

            {/* Period Switcher Toolbar (Periode Berjalan: Harian / Mingguan / Bulanan) */}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="inline-flex items-center gap-1 rounded-2xl bg-white p-1.5 border border-slate-200/90 shadow-2xs">
                {(
                  [
                    { id: 'daily', label: 'Harian (Hari Ini)' },
                    { id: 'weekly', label: 'Mingguan' },
                    { id: 'monthly', label: 'Bulanan' },
                  ] as Array<{ id: StudentPeriodType; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handlePeriodChange(tab.id)}
                    className={`rounded-xl px-4 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                      period === tab.id
                        ? theme.activeTab
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-600 tabular-nums">
                <Calendar className="h-4 w-4 text-slate-400" />
                <span className="font-semibold text-slate-800">{data?.period.label}:</span>
                <span>
                  {data?.period.startDate === data?.period.endDate
                    ? formatDateID(data?.period.startDate || '')
                    : `${formatDateID(data?.period.startDate || '')} – ${formatDateID(data?.period.endDate || '')}`}
                </span>
                <span aria-hidden="true">·</span>
                <span>{data?.period.effectiveDays ?? 0} hari efektif Dapodik</span>
                <button
                  type="button"
                  onClick={() => void loadDashboard({ forceNetwork: true })}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition-colors"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
                  Segarkan
                </button>
              </div>
            </div>

            {/* 4 Colorful KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              {/* Card 1: Tingkat Kehadiran */}
              <div className="rounded-2xl border border-emerald-200/80 bg-white p-5 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500">Tingkat Kehadiran</span>
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                    <CheckCircle2 className="h-4.5 w-4.5" />
                  </div>
                </div>
                <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
                  <span className="text-3xl font-extrabold text-emerald-700">
                    {summary?.percentage ?? 0}%
                  </span>
                  <span className="text-xs font-medium text-slate-500">
                    ({summary?.total_masuk ?? 0} / {summary?.effective_days ?? 0} hari)
                  </span>
                </div>
                <div className="mt-3 h-2 w-full rounded-full bg-emerald-100 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${theme.progressBar} transition-all duration-300`}
                    style={{ width: `${summary?.percentage ?? 0}%` }}
                  />
                </div>
              </div>

              {/* Card 2: Hadir Tepat Waktu */}
              <div className="rounded-2xl border border-sky-200/80 bg-white p-5 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500">Hadir Tepat Waktu</span>
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
                    <Award className="h-4.5 w-4.5" />
                  </div>
                </div>
                <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
                  <span className="text-3xl font-extrabold text-sky-700">{summary?.hadir ?? 0}</span>
                  <span className="text-xs font-medium text-slate-500">hari tepat waktu</span>
                </div>
                <div className="mt-2.5 text-xs text-slate-500 tabular-nums">
                  Rata-rata masuk: <strong className="font-mono text-slate-700">{myRank?.avg_check_in || '-'}</strong> WIB
                </div>
              </div>

              {/* Card 3: Terlambat & Ketidakhadiran */}
              <div className="rounded-2xl border border-amber-200/80 bg-white p-5 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500">Terlambat & Izin/Sakit</span>
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                    <Clock className="h-4.5 w-4.5" />
                  </div>
                </div>
                <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
                  <span className="text-3xl font-extrabold text-amber-600">{summary?.terlambat ?? 0}</span>
                  <span className="text-xs font-medium text-slate-500">kali terlambat</span>
                </div>
                <div className="mt-2.5 flex items-center gap-2 text-xs text-slate-500 tabular-nums">
                  <span>Izin: <strong className="text-slate-700">{summary?.izin ?? 0}</strong></span>
                  <span aria-hidden="true">·</span>
                  <span>Sakit: <strong className="text-slate-700">{summary?.sakit ?? 0}</strong></span>
                  <span aria-hidden="true">·</span>
                  <span>Alpa: <strong className="text-rose-600">{summary?.alpa ?? 0}</strong></span>
                </div>
              </div>

              {/* Card 4: Peringkat Kehadiran Saya */}
              <div className="rounded-2xl border border-violet-200/80 bg-white p-5 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500">Peringkat Kehadiran Saya</span>
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
                    <Trophy className="h-4.5 w-4.5" />
                  </div>
                </div>
                <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
                  <span className="text-3xl font-extrabold text-violet-700">
                    #{myRank?.rank ?? '-'}
                  </span>
                  <span className="text-xs font-medium text-slate-500">
                    dari {ranking?.totalStudents ?? 0} siswa
                  </span>
                </div>
                <div className="mt-2.5 text-xs font-medium text-violet-700">
                  {myRank?.inTopTen
                    ? myRank.rank <= 3
                      ? 'Luar biasa! Kamu masuk 3 besar terbaik.'
                      : 'Hebat! Kamu masuk daftar Top 10 sekolah.'
                    : 'Ayo hadir tepat waktu agar masuk Top 10!'}
                </div>
              </div>
            </div>

            {/* 2-Column Main Content: Personal Attendance (Left 7) + Top 10 Ranking & My Rank (Right 5) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column (7 cols): Visual Timeline + Paginated Personal History */}
              <div className="lg:col-span-7 space-y-6">
                {/* Colorful Day-by-Day Running Period Strip */}
                <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">
                        Kalender Kehadiran · {data?.period.label}
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Hari libur sesuai jadwal Dapodik tidak mewajibkan absensi.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-slate-500">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" aria-hidden="true" />
                        Hadir
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-xs bg-amber-400" aria-hidden="true" />
                        Terlambat
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-xs bg-sky-400" aria-hidden="true" />
                        Izin/Sakit
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-xs bg-slate-200" aria-hidden="true" />
                        Libur
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
                    {(data?.timeline ?? []).map((item) => {
                      const { dayName, dayNum } = formatShortDay(item.date);
                      let tileClass = 'border-slate-200 bg-slate-50/70 text-slate-500';
                      let statusLabel = 'Belum';
                      if (item.isHoliday) {
                        tileClass = 'border-slate-200/70 bg-slate-100/70 text-slate-400';
                        statusLabel = 'Libur';
                      } else if (item.status === 'hadir') {
                        tileClass = 'border-emerald-200 bg-emerald-50 text-emerald-800';
                        statusLabel = 'Hadir';
                      } else if (item.status === 'terlambat') {
                        tileClass = 'border-amber-200 bg-amber-50 text-amber-800';
                        statusLabel = 'Telat';
                      } else if (item.status === 'izin' || item.status === 'sakit') {
                        tileClass = 'border-sky-200 bg-sky-50 text-sky-800';
                        statusLabel = item.status === 'izin' ? 'Izin' : 'Sakit';
                      } else if (item.status === 'alpa') {
                        tileClass = 'border-rose-200 bg-rose-50 text-rose-800';
                        statusLabel = 'Alpa';
                      }

                      return (
                        <div
                          key={item.date}
                          title={
                            item.isHoliday
                              ? `${item.date} · ${item.holidayReason}`
                              : `${item.date} · ${statusLabel}${item.check_in_time ? ` (${item.check_in_time})` : ''}`
                          }
                          className={`rounded-xl border px-2 py-2.5 text-center transition-transform hover:-translate-y-0.5 ${tileClass}`}
                        >
                          <div className="text-[10.5px] font-medium opacity-75">{dayName}</div>
                          <div className="mt-0.5 font-mono text-sm font-bold tabular-nums">{dayNum}</div>
                          <div className="mt-0.5 text-[10.5px] font-semibold truncate">{statusLabel}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Personal Attendance Log Table (Paginated) */}
                <div className="rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-2xs">
                  <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">Riwayat Kehadiran Saya</h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Menampilkan catatan absensi pribadi Anda pada periode {data?.period.label.toLowerCase()}.
                      </p>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-semibold text-slate-500">
                          <th className="py-3 px-3 w-12 text-center">No</th>
                          <th className="py-3 px-4">Tanggal</th>
                          <th className="py-3 px-4">Jam Masuk</th>
                          <th className="py-3 px-4">Jam Pulang</th>
                          <th className="py-3 px-4">Status</th>
                          <th className="py-3 px-4">Keterangan</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-[13px]">
                        {refreshing && !data ? (
                          <TableSkeletonRows rows={5} columns={6} />
                        ) : paginatedLogs.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-10 text-center text-xs text-slate-500">
                              Belum ada catatan absensi Anda pada periode ini.
                            </td>
                          </tr>
                        ) : (
                          paginatedLogs.map((log, idx) => (
                            <tr key={log.id} className="hover:bg-slate-50/70 transition-colors">
                              <td className="py-3 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                                {(localPagination.page - 1) * localPagination.limit + idx + 1}
                              </td>
                              <td className="py-3 px-4 font-mono text-xs font-medium text-slate-700 tabular-nums whitespace-nowrap">
                                {formatDateID(log.date)}
                              </td>
                              <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                                {log.check_in_time || '-'}
                              </td>
                              <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                                {log.check_out_time || '-'}
                              </td>
                              <td className="py-3 px-4 whitespace-nowrap">
                                <StatusTag status={log.status} />
                              </td>
                              <td className="py-3 px-4 text-xs text-slate-500">{log.notes || '-'}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {data && (
                    <Pagination
                      meta={localPagination}
                      loading={false}
                      onPageChange={setPage}
                      onLimitChange={(nextLimit) => {
                        setLimit(nextLimit);
                        setPage(1);
                      }}
                    />
                  )}
                </div>
              </div>

              {/* Right Column (5 cols): Top 10 Attendance Ranking + Logged-in Student's Own Rank */}
              <aside className="lg:col-span-5 rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-2xs">
                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100 text-amber-600">
                      <Trophy className="h-4 w-4" />
                    </div>
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">
                        Top 10 Ranking Absensi Terbaik
                      </h2>
                      <p className="text-[11.5px] text-slate-500">
                        Periode {data?.period.label} · Dinilai dari kehadiran & ketepatan waktu
                      </p>
                    </div>
                  </div>
                </div>

                {/* Pinned Personal Ranking Card (ALWAYS visible for the logged-in student) */}
                {myRank && (
                  <div className="p-4 border-b border-slate-100 bg-slate-50/50">
                    <div className={`rounded-2xl p-4 shadow-xs ${theme.myRankCard}`}>
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <div className="text-[11px] font-semibold text-white/85">
                            Posisi Ranking Kamu Saat Ini
                          </div>
                          <div className="mt-1 flex items-baseline gap-2 tabular-nums">
                            <span className="text-2xl font-extrabold text-white">
                              Peringkat #{myRank.rank}
                            </span>
                            <span className="text-xs font-medium text-white/85">
                              dari {ranking?.totalStudents ?? 0} siswa
                            </span>
                          </div>
                        </div>
                        <div className="text-right tabular-nums">
                          <div className="text-xl font-extrabold text-white">{myRank.percentage}%</div>
                          <div className="text-[11px] text-white/85">
                            {myRank.hadir} tepat waktu · {myRank.terlambat} telat
                          </div>
                        </div>
                      </div>
                      <div className="mt-2.5 pt-2.5 border-t border-white/20 flex items-center justify-between text-[11.5px] text-white/90 tabular-nums">
                        <span className="truncate font-semibold">{studentName} ({className})</span>
                        <span className="font-mono shrink-0">
                          Rata-rata {myRank.avg_check_in || '-'} WIB
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Top 10 Leaderboard List */}
                <div className="divide-y divide-slate-100">
                  {(ranking?.topTen ?? []).length === 0 ? (
                    <div className="px-5 py-10 text-center text-xs text-slate-500">
                      Belum ada data peringkat absensi untuk periode ini.
                    </div>
                  ) : (
                    ranking?.topTen.map((item) => {
                      const isTop1 = item.rank === 1;
                      const isTop2 = item.rank === 2;
                      const isTop3 = item.rank === 3;

                      return (
                        <div
                          key={`${item.rank}-${item.full_name}`}
                          className={`px-5 py-3.5 flex items-center justify-between gap-3 transition-colors ${
                            item.isCurrentStudent ? theme.rankHighlightRow : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold tabular-nums ${
                                isTop1
                                  ? 'bg-amber-100 text-amber-700 border border-amber-300'
                                  : isTop2
                                    ? 'bg-slate-200/80 text-slate-700 border border-slate-300'
                                    : isTop3
                                      ? 'bg-orange-100 text-orange-700 border border-orange-200'
                                      : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {isTop1 ? (
                                <Crown className="h-4 w-4 text-amber-600" />
                              ) : isTop2 || isTop3 ? (
                                <Medal className="h-4 w-4" />
                              ) : (
                                item.rank
                              )}
                            </div>

                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[13px] font-bold text-slate-900 truncate">
                                  {item.full_name}
                                </span>
                                {item.isCurrentStudent && (
                                  <span className={`text-[11px] font-bold shrink-0 ${theme.accentStrong}`}>
                                    (Kamu)
                                  </span>
                                )}
                              </div>
                              <div className="text-[11.5px] text-slate-500 flex items-center gap-1.5 tabular-nums">
                                <span>{item.class_name}</span>
                                <span aria-hidden="true">·</span>
                                <span>{item.hadir} tepat waktu</span>
                                {item.avg_check_in && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono">{item.avg_check_in}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="text-right shrink-0 w-16 tabular-nums">
                            <div className="text-xs font-extrabold text-slate-900">
                              {item.percentage}%
                            </div>
                            <div className="mt-1 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  isTop1
                                    ? 'bg-amber-500'
                                    : item.percentage >= 90
                                      ? 'bg-emerald-500'
                                      : item.percentage >= 75
                                        ? 'bg-sky-500'
                                        : 'bg-amber-400'
                                }`}
                                style={{ width: `${item.percentage}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}

                  {/* If current student is ranked outside Top 10 (#11+), show their row cleanly below divider */}
                  {myRank && !myRank.inTopTen && (
                    <>
                      <div className="px-5 py-2 bg-slate-50/80 text-center text-[11px] font-medium text-slate-400">
                        ··· Posisi Peringkat Kamu ···
                      </div>
                      <div className={`px-5 py-3.5 flex items-center justify-between gap-3 ${theme.rankHighlightRow}`}>
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border text-xs font-extrabold tabular-nums ${theme.avatarBg}`}
                          >
                            #{myRank.rank}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-[13px] font-bold text-slate-900 truncate">
                                {studentName}
                              </span>
                              <span className={`text-[11px] font-bold shrink-0 ${theme.accentStrong}`}>
                                (Kamu)
                              </span>
                            </div>
                            <div className="text-[11.5px] text-slate-500 tabular-nums">
                              {className} · {myRank.hadir} tepat waktu
                              {myRank.avg_check_in ? ` · ${myRank.avg_check_in}` : ''}
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0 w-16 tabular-nums">
                          <div className="text-xs font-extrabold text-slate-900">{myRank.percentage}%</div>
                          <div className="mt-1 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${theme.progressBar}`}
                              style={{ width: `${myRank.percentage}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </aside>
            </div>
          </>
        )}
      </main>

      {/* Login Announcement Toast (3-second auto-close or manual close -> docks into Area Pengumuman) */}
      {(announcementPhase === 'toast' || announcementPhase === 'docking') && latestAnnouncement && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed top-4 left-4 right-4 sm:top-5 sm:left-auto sm:right-5 sm:w-full sm:max-w-md z-[65] rounded-2xl border border-sky-200 bg-white shadow-xl overflow-hidden transition-all duration-250 ${
            announcementPhase === 'docking'
              ? 'opacity-0 translate-y-6 -translate-x-4 scale-95 pointer-events-none'
              : 'opacity-100 translate-y-0 translate-x-0 scale-100'
          }`}
        >
          <div className="p-3.5 sm:p-4 max-h-[70vh] overflow-y-auto flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <Megaphone className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500">
                <span className={ANNOUNCEMENT_CATEGORY_CLASS[latestAnnouncement.category]}>
                  Pengumuman {ANNOUNCEMENT_CATEGORY_LABELS[latestAnnouncement.category]}
                </span>
                {announcements.length > 1 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>+{announcements.length - 1} lainnya</span>
                  </>
                )}
              </div>
              <div className="mt-0.5 text-xs font-bold text-slate-900 leading-snug break-words [overflow-wrap:anywhere]">
                {latestAnnouncement.title}
              </div>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed whitespace-pre-line break-words [overflow-wrap:anywhere]">
                {latestAnnouncement.content}
              </p>
            </div>
            <button
              type="button"
              onClick={dismissAnnouncementToast}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0"
              aria-label="Tutup notifikasi pengumuman"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {/* Smooth 3-second countdown bar (compositor scaleX) */}
          <div className="h-1 w-full bg-sky-100 overflow-hidden">
            <div className="h-full w-full bg-sky-500 animate-toast-countdown" />
          </div>
        </div>
      )}

      {/* Floating Toast Notification (Password Change) */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-5 right-5 z-[60] max-w-sm w-[calc(100vw-2.5rem)] rounded-2xl border border-emerald-200 bg-white p-4 shadow-xl flex items-start gap-3"
        >
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
            <CheckCircle2 className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-bold text-slate-900">{toast.title}</div>
            <p className="mt-1 text-xs text-slate-600 leading-relaxed">{toast.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0"
            aria-label="Tutup notifikasi"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Change Password Modal with Strong Policy & Admin Verification Flow */}
      {pwModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">Ganti Password Siswa</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Password awal default adalah NISN Anda ({nisn}).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPwModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Tutup modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900 leading-relaxed">
              Perubahan password akan diverifikasi oleh admin <strong>maksimal 1 hari kerja</strong>. Password baru dapat digunakan untuk login setelah diverifikasi admin.
            </div>

            {pwError && (
              <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                {pwError}
              </div>
            )}

            <form onSubmit={handlePasswordUpdate} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="stu-cur-pw">
                  Password Lama / Saat Ini
                </label>
                <input
                  id="stu-cur-pw"
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Masukkan password saat ini atau NISN"
                  className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="stu-new-pw">
                  Password Baru
                </label>
                <div className="relative">
                  <input
                    id="stu-new-pw"
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Contoh: Siswa@2026"
                    className="w-full rounded-xl border border-slate-200 pl-3.5 pr-10 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:text-slate-700"
                    aria-label={showNewPassword ? 'Sembunyikan password baru' : 'Lihat password baru'}
                  >
                    {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                {/* Live 4-rule password complexity checklist */}
                <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-[11.5px]">
                  {[
                    { ok: pwRules.minLength, label: 'Minimal 8 karakter' },
                    { ok: pwRules.hasUpper, label: '1 huruf besar (A–Z)' },
                    { ok: pwRules.hasDigit, label: 'Minimal 1 angka (0–9)' },
                    { ok: pwRules.hasSymbol, label: 'Minimal 1 simbol (!@#)' },
                  ].map((rule) => (
                    <div
                      key={rule.label}
                      className={`flex items-center gap-1.5 font-medium ${
                        rule.ok ? 'text-emerald-700' : 'text-slate-400'
                      }`}
                    >
                      <Check className={`h-3.5 w-3.5 shrink-0 ${rule.ok ? 'text-emerald-600' : 'text-slate-300'}`} />
                      <span>{rule.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="stu-confirm-pw">
                  Konfirmasi Password Baru
                </label>
                <input
                  id="stu-confirm-pw"
                  type={showNewPassword ? 'text' : 'password'}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Ulangi password baru"
                  className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                />
                {confirmPassword.length > 0 && !pwMatches && (
                  <p className="mt-1 text-[11px] font-medium text-rose-600">
                    Konfirmasi password belum cocok.
                  </p>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPwModalOpen(false)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={pwSaving || !pwPolicyValid || !pwMatches || !currentPassword}
                  className={`rounded-xl px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${theme.activeTab}`}
                >
                  {pwSaving ? 'Mengirim...' : 'Ajukan Ganti Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
