import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Calendar,
  CalendarOff,
  Check,
  CheckCircle2,
  ChevronUp,
  Clock,
  CreditCard,
  Crown,
  Eye,
  EyeOff,
  History,
  Home,
  KeyRound,
  Lock,
  LogOut,
  Medal,
  Megaphone,
  Menu,
  RefreshCw,
  ShieldAlert,
  Trophy,
  X,
} from 'lucide-react';
import heroFemaleImg from '../assets/images/hero_student_female_1796815360012.jpg';
import heroMaleImg from '../assets/images/hero_student_male_1796815358120.jpg';
import bannerPengumumanImg from '../assets/images/banner_pengumuman_sekolah_1796839919402.jpg';
import bannerPrestasiImg from '../assets/images/banner_prestasi_siswa_1796839918997.jpg';
import bannerKartuRfidImg from '../assets/images/banner_kartu_rfid_1796839919904.jpg';
import { apiFetch, apiFetchConditional } from '../lib/api';
import { formatPasswordDeadlineLabel } from '../lib/appVersion';
import { formatAttendanceNotesWithLate } from '../lib/attendanceFormat';
import {
  clearStudentDashboardCache,
  clearStudentSessionProfile,
  isStudentCacheFresh,
  readStudentDashboardCache,
  readStudentSessionProfile,
  saveStudentSessionProfile,
  touchStudentDashboardCache,
  updateCachedStudentPendingPassword,
  updateCachedStudentReactivation,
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

function getCurrentHHMMWIB(nowTimestampMs: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(nowTimestampMs));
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

function formatDeadlineWIB(isoString?: string | null): string {
  if (!isoString) return '-';
  const trimmed = isoString.trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}+07:00`
    : trimmed;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return isoString;
  return (
    new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Jakarta',
    }).format(parsed) + ' WIB'
  );
}

function formatCountdownDuration(remainingMs: number): {
  hours: number;
  minutes: number;
  seconds: number;
  compactText: string;
  longText: string;
} {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return {
    hours,
    minutes,
    seconds,
    compactText: `${hh}j : ${mm}m : ${ss}d`,
    longText: `${hours} jam ${minutes} menit ${seconds} detik`,
  };
}

const STUDENT_DASHBOARD_SECTIONS = [
  { id: 'sec-beranda', label: 'Beranda', Icon: Home },
  { id: 'sec-pengumuman', label: 'Pengumuman', Icon: Megaphone },
  { id: 'sec-wawasan', label: 'Kartu & Info', Icon: CreditCard },
  { id: 'sec-statistik', label: 'Statistik', Icon: BarChart3 },
  { id: 'sec-riwayat', label: 'Riwayat', Icon: History },
  { id: 'sec-peringkat', label: 'Peringkat', Icon: Trophy },
] as const;

function SectionHeader({
  title,
  subtitle,
  Icon,
  iconToneClass,
  rightContent,
}: {
  title: string;
  subtitle: string;
  Icon: React.ComponentType<{ className?: string }>;
  iconToneClass: string;
  rightContent?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2 pb-1">
      <div className="flex items-start gap-3 min-w-0">
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-black/5 ${iconToneClass}`}
        >
          <Icon className="h-4.5 w-4.5" />
        </div>
        <div className="min-w-0">
          <h2 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 leading-snug">
            {title}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{subtitle}</p>
        </div>
      </div>
      {rightContent && <div className="shrink-0">{rightContent}</div>}
    </div>
  );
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
  const [pengumumanImgFailed, setPengumumanImgFailed] = useState(false);
  const [kartuImgFailed, setKartuImgFailed] = useState(false);
  const [prestasiImgFailed, setPrestasiImgFailed] = useState(false);
  const [activeSection, setActiveSection] = useState<string>('sec-beranda');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Change password modal state (paired with 1x first-login RFID confirmation)
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [rfidInput, setRfidInput] = useState('');
  const [rfidEditMode, setRfidEditMode] = useState(false);
  const [rfidConfirmed, setRfidConfirmed] = useState(false);
  const [pwSaving, setPwSaving] = useState(false);
  const [pwError, setPwError] = useState('');

  // First-login password change notice modal (dismissible only by explicit Close button/tap)
  const [passwordNoticeOpen, setPasswordNoticeOpen] = useState(false);
  const [deactivatedMessage, setDeactivatedMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasShownPasswordNoticeRef = useRef(false);
  const hasTriggeredAutoExpireCheckRef = useRef(false);
  const hasTriggeredReactivationVerifyRef = useRef(false);
  const hasTriggeredPwVerifyRef = useRef(false);

  // Account reactivation request form state (shown when account is inactive)
  const [reactivationNote, setReactivationNote] = useState('');
  const [reactivationSubmitting, setReactivationSubmitting] = useState(false);
  const [reactivationError, setReactivationError] = useState('');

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
        const errInfo = err as Error & {
          status?: number;
          payload?: { accountDeactivated?: boolean; error?: string };
        };
        if (errInfo.status === 403 && errInfo.payload?.accountDeactivated) {
          clearStudentDashboardCache();
          setPasswordNoticeOpen(false);
          setPwModalOpen(false);
          setDeactivatedMessage(
            errInfo.payload.error ||
              errInfo.message ||
              'Akun Anda dinonaktifkan otomatis karena melewati batas waktu penggantian password awal. Hubungi Admin sekolah untuk mengaktifkan kembali.'
          );
          return;
        }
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

  const isStudentActive = data?.student.is_active !== false;
  const deactivatedReasonLabel =
    data?.student.deactivated_reason_label || 'Dinonaktifkan oleh Administrator sekolah';
  const reactivationRequestedAt = !isStudentActive
    ? (data?.student.reactivation_requested_at ?? null)
    : null;
  const reactivationAutoVerifyIso = !isStudentActive
    ? (data?.student.reactivation_auto_verify_at ?? null)
    : null;
  const reactivationAutoVerifyMs = reactivationAutoVerifyIso
    ? Date.parse(reactivationAutoVerifyIso)
    : NaN;
  const hasPendingReactivationAutoVerify =
    !isStudentActive && Boolean(reactivationRequestedAt) && Number.isFinite(reactivationAutoVerifyMs);
  const reactivationRemainingMs = hasPendingReactivationAutoVerify
    ? Math.max(0, reactivationAutoVerifyMs - nowMs)
    : 0;
  const reactivationCountdown = formatCountdownDuration(reactivationRemainingMs);

  const pendingPwAutoVerifyIso = data?.student.pending_password_change
    ? (data?.student.pending_password_auto_verify_at ?? null)
    : null;
  const pendingPwAutoVerifyMs = pendingPwAutoVerifyIso ? Date.parse(pendingPwAutoVerifyIso) : NaN;
  const hasPendingPwAutoVerify =
    Boolean(data?.student.pending_password_change) && Number.isFinite(pendingPwAutoVerifyMs);
  const pendingPwRemainingMs = hasPendingPwAutoVerify
    ? Math.max(0, pendingPwAutoVerifyMs - nowMs)
    : 0;
  const pendingPwCountdown = formatCountdownDuration(pendingPwRemainingMs);

  const passwordChangeRequired =
    isStudentActive &&
    Boolean(data?.student.password_change_required) &&
    !data?.student.pending_password_change;
  const deadlineIso = data?.student.password_change_deadline_at ?? null;
  const deadlineMs = deadlineIso ? Date.parse(deadlineIso) : NaN;
  const rawTotalDeadlineMs = Number(data?.student.password_change_total_ms ?? 48 * 60 * 60 * 1000);
  const totalDeadlineMs = Number.isFinite(rawTotalDeadlineMs) && rawTotalDeadlineMs > 0 ? rawTotalDeadlineMs : 0;
  const deadlineHours =
    typeof data?.student.password_change_deadline_hours === 'number'
      ? data.student.password_change_deadline_hours
      : totalDeadlineMs > 0
        ? Math.round(totalDeadlineMs / (60 * 60 * 1000))
        : 0;
  const deadlineLabel = formatPasswordDeadlineLabel(deadlineHours);
  const hasValidDeadline = passwordChangeRequired && totalDeadlineMs > 0 && !Number.isNaN(deadlineMs);
  const remainingMs = hasValidDeadline ? Math.max(0, deadlineMs - nowMs) : 0;
  const elapsedMs = hasValidDeadline
    ? Math.min(totalDeadlineMs, Math.max(0, totalDeadlineMs - remainingMs))
    : 0;
  const elapsedPercent = hasValidDeadline && totalDeadlineMs > 0
    ? Math.min(100, Math.max(0, (elapsedMs / totalDeadlineMs) * 100))
    : 0;
  const remainingPercent = hasValidDeadline
    ? Math.max(0, Math.min(100, 100 - elapsedPercent))
    : 0;
  const isDeadlineUrgent = hasValidDeadline && remainingMs <= 6 * 60 * 60 * 1000;
  const countdown = formatCountdownDuration(remainingMs);
  const needsLiveClockTick =
    hasValidDeadline || hasPendingReactivationAutoVerify || hasPendingPwAutoVerify;

  // Live 1-second tick for password deadline & 1x24h auto-verification countdowns
  useEffect(() => {
    if (!needsLiveClockTick || deactivatedMessage) return;
    setNowMs(Date.now());
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [needsLiveClockTick, deactivatedMessage]);

  // Reset expiry trigger when deadline changes or password is updated
  useEffect(() => {
    if (!hasValidDeadline || remainingMs > 0) {
      hasTriggeredAutoExpireCheckRef.current = false;
    }
  }, [hasValidDeadline, remainingMs, deadlineIso]);

  // Trigger server revalidation immediately once password deadline countdown hits 00:00:00
  useEffect(() => {
    if (!hasValidDeadline || deactivatedMessage || remainingMs > 0) return;
    if (hasTriggeredAutoExpireCheckRef.current) return;
    hasTriggeredAutoExpireCheckRef.current = true;
    void loadDashboard({ forceNetwork: true });
  }, [hasValidDeadline, deactivatedMessage, remainingMs, loadDashboard]);

  // Auto-revalidate once 1x24h reactivation countdown hits 00:00:00
  useEffect(() => {
    if (!hasPendingReactivationAutoVerify || reactivationRemainingMs > 0) {
      hasTriggeredReactivationVerifyRef.current = false;
      return;
    }
    if (hasTriggeredReactivationVerifyRef.current) return;
    hasTriggeredReactivationVerifyRef.current = true;
    void loadDashboard({ forceNetwork: true });
  }, [hasPendingReactivationAutoVerify, reactivationRemainingMs, loadDashboard]);

  // Auto-revalidate once 1x24h password auto-verify countdown hits 00:00:00
  useEffect(() => {
    if (!hasPendingPwAutoVerify || pendingPwRemainingMs > 0) {
      hasTriggeredPwVerifyRef.current = false;
      return;
    }
    if (hasTriggeredPwVerifyRef.current) return;
    hasTriggeredPwVerifyRef.current = true;
    void loadDashboard({ forceNetwork: true });
  }, [hasPendingPwAutoVerify, pendingPwRemainingMs, loadDashboard]);

  // Show mandatory first-login password + 1x RFID confirmation notice once per login (dismissible ONLY via Close button)
  useEffect(() => {
    if (initialLoading || deactivatedMessage || !passwordChangeRequired) return;
    if (hasShownPasswordNoticeRef.current) return;
    hasShownPasswordNoticeRef.current = true;
    setPasswordNoticeOpen(true);
  }, [initialLoading, deactivatedMessage, passwordChangeRequired]);

  const announcements = data?.announcements ?? [];
  const latestAnnouncement = announcements[0] ?? null;

  // Trigger announcement login toast once per student login session, after first-login password notice is dismissed
  useEffect(() => {
    if (initialLoading || deactivatedMessage) return;
    if (passwordNoticeOpen) return;
    if (passwordChangeRequired && !hasShownPasswordNoticeRef.current) return;
    if (hasTriggeredLoginToastRef.current) return;
    if (announcements.length === 0) return;

    hasTriggeredLoginToastRef.current = true;
    setAnnouncementPhase('toast');
    announcementAutoTimerRef.current = window.setTimeout(() => {
      dismissAnnouncementToast();
    }, 3000);
  }, [
    initialLoading,
    deactivatedMessage,
    passwordNoticeOpen,
    hasValidDeadline,
    announcements.length,
    dismissAnnouncementToast,
  ]);

  function handlePeriodChange(nextPeriod: StudentPeriodType) {
    setPeriod(nextPeriod);
    setPage(1);
  }

  function handleLogoutClick() {
    clearStudentSessionProfile();
    clearStudentDashboardCache();
    onLogout();
  }

  const scrollToSection = useCallback((sectionId: string) => {
    setActiveSection(sectionId);
    setMobileNavOpen(false);
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  useEffect(() => {
    if (initialLoading || deactivatedMessage || !data) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const sectionElements = STUDENT_DASHBOARD_SECTIONS.map((sec) => document.getElementById(sec.id)).filter(
      (el): el is HTMLElement => Boolean(el)
    );
    if (sectionElements.length === 0) return;

    const visibleRatios = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          visibleRatios.set(entry.target.id, entry.isIntersecting ? entry.intersectionRatio : 0);
        }
        let bestId = '';
        let bestRatio = 0;
        for (const sec of STUDENT_DASHBOARD_SECTIONS) {
          const ratio = visibleRatios.get(sec.id) ?? 0;
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestId = sec.id;
          }
        }
        if (bestId) {
          setActiveSection(bestId);
        }
      },
      {
        rootMargin: '-18% 0px -55% 0px',
        threshold: [0, 0.1, 0.25, 0.5, 0.75],
      }
    );

    for (const el of sectionElements) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [initialLoading, deactivatedMessage, data]);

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

  const gender = sessionProfile?.gender || data?.student.gender || user.gender || 'L';
  const isFemale = gender === 'P';
  const heroImageSrc = isFemale ? heroFemaleImg : heroMaleImg;
  const studentName = sessionProfile?.name || data?.student.full_name || user.name;
  const className = sessionProfile?.class_name || data?.student.class_name || user.class_name || 'Belum Ada Kelas';
  const nisn = sessionProfile?.nisn || data?.student.nisn || user.nisn || '-';
  const studentRfidUid = data?.student.rfid_uid ?? sessionProfile?.rfid_uid ?? user.rfid_uid ?? null;
  const schoolName = data?.schoolName || 'SMAN 1 Lumbung';

  // 1x First-login RFID card confirmation state (only active during initial password setup)
  const isFirstTimeRfidFlow = passwordChangeRequired;
  const hasExistingRfid = Boolean(studentRfidUid && studentRfidUid.trim().length > 0);
  const normalizedRfidInput = rfidInput.replace(/\s+/g, '').toUpperCase();
  const effectiveRfidUid =
    rfidEditMode || !hasExistingRfid
      ? normalizedRfidInput
      : (studentRfidUid || '').trim().toUpperCase();
  const rfidFormatValid =
    effectiveRfidUid.length >= 4 &&
    effectiveRfidUid.length <= 64 &&
    /^[A-Z0-9_-]+$/.test(effectiveRfidUid);
  const rfidStepReady = !isFirstTimeRfidFlow
    ? true
    : !hasExistingRfid
      ? rfidFormatValid
      : rfidFormatValid && rfidConfirmed;
  const passwordStepLocked = isFirstTimeRfidFlow && !hasExistingRfid && !rfidFormatValid;

  const openPasswordModal = useCallback(() => {
    const existingUid = (data?.student.rfid_uid ?? sessionProfile?.rfid_uid ?? user.rfid_uid ?? '')
      .trim()
      .toUpperCase();
    setPwError('');
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowNewPassword(false);
    setRfidInput(existingUid);
    setRfidEditMode(!existingUid);
    setRfidConfirmed(false);
    setPwModalOpen(true);
  }, [data?.student.rfid_uid, sessionProfile?.rfid_uid, user.rfid_uid]);

  async function handlePasswordUpdate(e: React.FormEvent) {
    e.preventDefault();
    setPwError('');

    if (isFirstTimeRfidFlow) {
      if (!effectiveRfidUid) {
        setPwError('Nomor kartu RFID masih kosong. Masukkan nomor kartu RFID Anda terlebih dahulu.');
        return;
      }
      if (!rfidFormatValid) {
        setPwError(
          'Nomor kartu RFID minimal 4 karakter dan hanya boleh berisi huruf, angka, atau tanda hubung.'
        );
        return;
      }
      if (hasExistingRfid && !rfidConfirmed) {
        setPwError('Harap centang konfirmasi kesesuaian nomor kartu RFID Anda terlebih dahulu.');
        return;
      }
    }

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
      const payload: {
        currentPassword: string;
        newPassword: string;
        rfidUid?: string;
        confirmRfid?: boolean;
      } = {
        currentPassword,
        newPassword,
      };
      if (isFirstTimeRfidFlow) {
        payload.rfidUid = effectiveRfidUid;
        payload.confirmRfid = !hasExistingRfid ? true : rfidConfirmed;
      }

      const res = await apiFetch<{
        pending: boolean;
        requestedAt: string;
        autoVerifyAt?: string | null;
        rfid_uid?: string | null;
        message: string;
      }>('/api/student/password', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });

      const savedRfidUid = isFirstTimeRfidFlow ? (res.rfid_uid ?? effectiveRfidUid) : undefined;
      const nextAutoVerifyAt =
        res.autoVerifyAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setRfidInput('');
      setRfidEditMode(false);
      setRfidConfirmed(false);
      setPwModalOpen(false);
      setPasswordNoticeOpen(false);

      updateCachedStudentPendingPassword(user.id, res.requestedAt, savedRfidUid, nextAutoVerifyAt);
      if (savedRfidUid !== undefined) {
        setSessionProfile((prev) => (prev ? { ...prev, rfid_uid: savedRfidUid } : prev));
      }
      setData((prev) =>
        prev
          ? {
              ...prev,
              student: {
                ...prev.student,
                ...(savedRfidUid !== undefined ? { rfid_uid: savedRfidUid } : {}),
                pending_password_change: true,
                pending_password_requested_at: res.requestedAt,
                pending_password_auto_verify_at: nextAutoVerifyAt,
                password_change_required: false,
              },
            }
          : prev
      );
      showToast(
        isFirstTimeRfidFlow ? 'Kartu RFID Dikonfirmasi & Password Diajukan' : 'Menunggu Verifikasi (Maks. 1x24 Jam)',
        isFirstTimeRfidFlow
          ? `Nomor kartu RFID (${savedRfidUid}) telah tersimpan. Password baru menunggu verifikasi Admin atau otomatis terverifikasi dalam 1x24 jam.`
          : 'Password baru menunggu verifikasi Admin, atau otomatis terverifikasi dalam 1x24 jam. Gunakan password lama sampai verifikasi selesai.'
      );
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Gagal mengajukan ganti password.');
    } finally {
      setPwSaving(false);
    }
  }

  async function handleRequestReactivation(e: React.FormEvent) {
    e.preventDefault();
    setReactivationError('');
    setReactivationSubmitting(true);
    try {
      const res = await apiFetch<{
        requested: boolean;
        requestedAt: string;
        autoVerifyAt: string | null;
        note: string;
        message: string;
      }>('/api/student/reactivation-request', {
        method: 'POST',
        body: JSON.stringify({ note: reactivationNote.trim() }),
      });
      const nextAutoVerifyAt =
        res.autoVerifyAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      setReactivationNote('');
      updateCachedStudentReactivation(user.id, res.requestedAt, nextAutoVerifyAt, res.note || '');
      setData((prev) =>
        prev
          ? {
              ...prev,
              student: {
                ...prev.student,
                reactivation_requested_at: res.requestedAt,
                reactivation_auto_verify_at: nextAutoVerifyAt,
                reactivation_note: res.note || '',
              },
            }
          : prev
      );
      showToast(
        'Pengajuan Pengaktifan Terkirim',
        res.message ||
          'Menunggu verifikasi Admin, atau akun akan otomatis terverifikasi dan aktif kembali dalam 1x24 jam.'
      );
    } catch (err) {
      setReactivationError(
        err instanceof Error ? err.message : 'Gagal mengirim pengajuan pengaktifan akun.'
      );
    } finally {
      setReactivationSubmitting(false);
    }
  }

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
  const isRankingAvailable = ranking?.available ?? true;
  const rankingMinDays = ranking?.minDays ?? 7;
  const rankingElapsedDays = Math.min(rankingMinDays, Math.max(0, ranking?.elapsedDays ?? 0));
  const rankingRemainingDays = Math.max(0, ranking?.remainingDays ?? rankingMinDays);
  const rankingUnlockDate = ranking?.unlockDate ?? null;
  const rankingProgressPct = Math.min(100, Math.round((rankingElapsedDays / rankingMinDays) * 100));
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
            {data && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  className={`inline-flex items-center gap-1.5 font-semibold whitespace-nowrap ${
                    isStudentActive ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      isStudentActive ? 'bg-emerald-500' : 'bg-rose-500'
                    }`}
                  />
                  {isStudentActive ? 'Akun Aktif' : 'Akun Nonaktif'}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={openPasswordModal}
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

      <main className="flex-1 max-w-[1320px] w-full mx-auto px-4 sm:px-8 py-6 lg:py-8 pb-24 space-y-8">
        {deactivatedMessage ? (
          <div className="max-w-lg mx-auto my-10 rounded-3xl border border-rose-200 bg-white p-6 sm:p-8 text-center shadow-sm space-y-4">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-100 text-rose-600">
              <Lock className="h-7 w-7" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-lg font-bold text-slate-900">Akun Dinonaktifkan Otomatis</h1>
              <p className="text-xs sm:text-[13px] text-slate-600 leading-relaxed">{deactivatedMessage}</p>
            </div>
            <div className="pt-1">
              <button
                type="button"
                onClick={handleLogoutClick}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600 hover:bg-rose-700 px-5 py-2.5 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="h-4 w-4" />
                <span>Keluar ke Halaman Login</span>
              </button>
            </div>
          </div>
        ) : initialLoading ? (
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
            {/* SECTION 1: BERANDA & STATUS KEHADIRAN HARI INI */}
            <section id="sec-beranda" aria-label="Beranda Kehadiran" className="scroll-mt-20 space-y-4">
              <SectionHeader
                title="Beranda & Status Hari Ini"
                subtitle="Ringkasan identitas siswa, status akun, pengingat keamanan, dan absensi masuk serta pulang hari ini."
                Icon={Home}
                iconToneClass={isFemale ? 'bg-rose-100 text-rose-700' : 'bg-sky-100 text-sky-700'}
                rightContent={
                  <div className="flex flex-wrap items-center gap-3">
                    {data && (
                      <div
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                          isStudentActive
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-rose-200 bg-rose-50 text-rose-800'
                        }`}
                      >
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${
                            isStudentActive ? 'bg-emerald-500' : 'bg-rose-600'
                          }`}
                        />
                        <span>Status Akun: {isStudentActive ? 'Aktif' : 'Nonaktif'}</span>
                      </div>
                    )}
                    {data?.serverDate && (
                      <span className="text-xs font-medium text-slate-500 tabular-nums">
                        Tanggal {formatDateID(data.serverDate)}
                      </span>
                    )}
                  </div>
                }
              />

              {/* Prominent Inactive Account Warning & Self-Service Reactivation Request */}
              {data && !isStudentActive && (
                <section
                  aria-label="Status Akun Nonaktif dan Pengajuan Pengaktifan"
                  className="rounded-2xl border border-rose-300 bg-gradient-to-r from-rose-50 via-white to-amber-50/40 p-5 shadow-2xs space-y-4"
                >
                  <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                    <div className="flex items-start gap-3.5 min-w-0 flex-1">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700">
                        <Lock className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-sm sm:text-base font-bold text-rose-950">
                            Akun Anda Sedang Nonaktif — Absensi RFID Tidak Dapat Digunakan
                          </h2>
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed">
                          <strong className="font-semibold text-rose-800">Alasan:</strong>{' '}
                          {deactivatedReasonLabel}.
                        </p>
                        <p className="text-xs text-slate-700 leading-relaxed">
                          Selama akun berstatus <strong className="font-semibold text-rose-800">Nonaktif</strong>, Anda tetap dapat masuk ke Portal Siswa ini untuk memantau riwayat kehadiran, namun{' '}
                          <strong className="font-semibold text-slate-900">
                            Anda tidak dapat melakukan absensi menggunakan kartu RFID di sekolah
                          </strong>
                          . Harap segera hubungi <strong className="font-semibold text-slate-900">Administrator sekolah</strong> atau ajukan pengaktifan akun di bawah ini.
                        </p>
                      </div>
                    </div>
                  </div>

                  {reactivationRequestedAt ? (
                    <div className="rounded-xl border border-sky-200 bg-sky-50/80 p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <Clock className="h-5 w-5 text-sky-700 shrink-0 mt-0.5" />
                        <div className="min-w-0 space-y-1">
                          <div className="text-xs font-bold text-sky-950">
                            Pengajuan Pengaktifan Akun Sedang Menunggu Verifikasi
                          </div>
                          <p className="text-xs text-sky-900 leading-relaxed">
                            Pengajuan Anda telah diterima
                            {reactivationRequestedAt
                              ? ` pada ${formatDeadlineWIB(reactivationRequestedAt)}`
                              : ''}
                            . Menunggu verifikasi Admin, atau akan{' '}
                            <strong className="font-semibold">otomatis terverifikasi dan aktif dalam 1x24 jam</strong>.
                          </p>
                          {data.student.reactivation_note && (
                            <p className="text-[11.5px] text-slate-600">
                              Catatan Anda: &ldquo;{data.student.reactivation_note}&rdquo;
                            </p>
                          )}
                        </div>
                      </div>

                      {hasPendingReactivationAutoVerify && reactivationAutoVerifyIso && (
                        <div className="rounded-xl border border-sky-200/90 bg-white px-3.5 py-2.5 shrink-0 lg:min-w-[260px]">
                          <div className="text-[11px] font-semibold text-slate-500">
                            Otomatis Aktif (1x24 Jam)
                          </div>
                          <div className="mt-0.5 font-mono text-sm font-extrabold text-sky-800 tabular-nums">
                            {reactivationCountdown.compactText}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Estimasi: {formatDeadlineWIB(reactivationAutoVerifyIso)}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <form
                      onSubmit={handleRequestReactivation}
                      className="rounded-xl border border-rose-200/80 bg-white p-4 space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row gap-2.5">
                        <input
                          type="text"
                          value={reactivationNote}
                          onChange={(e) => setReactivationNote(e.target.value)}
                          maxLength={240}
                          placeholder="Tambahkan catatan singkat untuk Admin (opsional), misal: Kartu sudah siap / mohon aktifkan kembali"
                          className="flex-1 rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs text-slate-900 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={reactivationSubmitting}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors whitespace-nowrap shrink-0"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {reactivationSubmitting ? 'Mengirim Pengajuan...' : 'Ajukan Pengaktifan Akun'}
                          </span>
                        </button>
                      </div>
                      {reactivationError && (
                        <p className="text-xs font-medium text-rose-700">{reactivationError}</p>
                      )}
                      <p className="text-[11.5px] text-slate-500 leading-relaxed">
                        Pengajuan akan diperiksa dan diverifikasi oleh Admin, atau akan{' '}
                        <strong className="font-semibold text-slate-700">
                          otomatis terverifikasi dan aktif kembali dalam 1x24 jam
                        </strong>{' '}
                        sejak diajukan.
                      </p>
                    </form>
                  )}
                </section>
              )}

              {/* Mandatory First-Login 2x24h Password Change Countdown & Progress Banner */}
              {hasValidDeadline && (
              <section
                aria-label="Batas Waktu Penggantian Password Baru"
                className={`rounded-2xl border p-4 sm:p-5 shadow-2xs transition-colors ${
                  isDeadlineUrgent
                    ? 'border-rose-300 bg-gradient-to-r from-rose-50 via-white to-amber-50/70'
                    : 'border-amber-200/90 bg-gradient-to-r from-amber-50/90 via-white to-sky-50/50'
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                        isDeadlineUrgent ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'
                      }`}
                    >
                      <AlertTriangle className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2
                          className={`text-sm font-bold ${
                            isDeadlineUrgent ? 'text-rose-950' : 'text-amber-950'
                          }`}
                        >
                          Wajib Ganti Password Default (Batas {deadlineLabel})
                        </h2>
                        <span
                          className={`font-mono text-xs font-bold tabular-nums ${
                            isDeadlineUrgent ? 'text-rose-700' : 'text-amber-800'
                          }`}
                        >
                          · Sisa {countdown.compactText}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700 leading-relaxed">
                        Anda masih menggunakan password awal (NISN). Segera konfirmasi nomor kartu RFID
                        {!hasExistingRfid ? ' (saat ini masih kosong — wajib diisi terlebih dahulu)' : ''} dan buat password baru sebelum{' '}
                        <strong className="font-semibold text-slate-900">
                          {formatDeadlineWIB(deadlineIso)}
                        </strong>{' '}
                        agar akun dan kartu RFID Anda tidak dinonaktifkan otomatis oleh sistem.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-3 shrink-0 lg:min-w-[340px]">
                    <div className="flex-1 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-600 tabular-nums">
                        <span>Sisa Waktu ({Math.round(remainingPercent)}%)</span>
                        <span
                          className={`font-mono font-bold ${
                            isDeadlineUrgent ? 'text-rose-700' : 'text-amber-700'
                          }`}
                        >
                          {countdown.longText}
                        </span>
                      </div>
                      <div
                        className={`mt-1.5 h-2 w-full rounded-full overflow-hidden ${
                          isDeadlineUrgent ? 'bg-rose-100' : 'bg-amber-100'
                        }`}
                      >
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${
                            isDeadlineUrgent
                              ? 'bg-gradient-to-r from-rose-600 to-amber-500'
                              : 'bg-gradient-to-r from-amber-500 to-emerald-500'
                          }`}
                          style={{ width: `${Math.max(2, remainingPercent)}%` }}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={openPasswordModal}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors whitespace-nowrap shrink-0 ${
                        isDeadlineUrgent
                          ? 'bg-rose-600 hover:bg-rose-700'
                          : 'bg-amber-600 hover:bg-amber-700'
                      }`}
                    >
                      <KeyRound className="h-3.5 w-3.5 shrink-0" />
                      <span>{hasExistingRfid ? 'Konfirmasi RFID & Ganti Password' : 'Isi RFID & Ganti Password'}</span>
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* Pending Password Verification Banner */}
            {data?.student.pending_password_change && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/90 px-5 py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                <div className="flex items-start gap-3">
                  <ShieldAlert className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-bold text-amber-950">
                      Permintaan Ganti Password Menunggu Verifikasi (Admin / Otomatis 1x24 Jam)
                    </div>
                    <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
                      Password baru Anda sedang menunggu verifikasi Admin, atau akan{' '}
                      <strong className="font-semibold text-amber-950">
                        otomatis terverifikasi dalam 1x24 jam
                      </strong>
                      {data.student.pending_password_requested_at
                        ? ` (diajukan ${formatDeadlineWIB(data.student.pending_password_requested_at)})`
                        : ''}
                      . Sebelum terverifikasi, gunakan password lama Anda untuk login.
                    </p>
                  </div>
                </div>
                {hasPendingPwAutoVerify && pendingPwAutoVerifyIso && (
                  <div className="rounded-xl border border-amber-200 bg-white px-3.5 py-2 shrink-0 lg:min-w-[230px]">
                    <div className="text-[11px] font-semibold text-slate-500">
                      Verifikasi Otomatis (1x24 Jam)
                    </div>
                    <div className="mt-0.5 font-mono text-xs font-extrabold text-amber-800 tabular-nums">
                      Sisa {pendingPwCountdown.compactText}
                    </div>
                    <div className="text-[10.5px] text-slate-500">
                      {formatDeadlineWIB(pendingPwAutoVerifyIso)}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Banner Status Absensi Masuk & Jadwal Absensi Pulang Hari Ini */}
            {(() => {
              const checkInLimit = data?.checkInLimit || '07:15';
              const checkOutStart = data?.checkOutStart || '14:00';
              const currentWibHHMM = getCurrentHHMMWIB(nowMs);
              const isCheckOutOpen = currentWibHHMM >= checkOutStart;

              if (todayStatus?.isHoliday) {
                return (
                  <section
                    aria-label="Informasi Hari Libur dan Jadwal Absensi"
                    className="rounded-2xl border border-amber-200 bg-gradient-to-r from-amber-50/90 via-white to-slate-50 px-5 py-4 shadow-2xs"
                  >
                    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                          <CalendarOff className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                          <h2 className="text-sm font-bold text-amber-950">
                            Hari Libur Sekolah — {todayStatus.reason}
                          </h2>
                          <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
                            Tidak ada kewajiban absensi masuk maupun absensi pulang pada hari ini.
                          </p>
                        </div>
                      </div>
                      <div className="rounded-xl border border-amber-200/80 bg-white px-3.5 py-2 text-xs text-slate-700 shrink-0">
                        <span className="font-medium text-slate-500">Jadwal Normal Pulang: </span>
                        <span className="font-mono font-bold text-slate-900">Mulai {checkOutStart} WIB</span>
                      </div>
                    </div>
                  </section>
                );
              }

              if (!todayLog) {
                if (!isStudentActive) {
                  return null;
                }
                return (
                  <section
                    aria-label="Pemberitahuan Belum Absensi Masuk dan Jadwal Absensi Pulang"
                    className="rounded-2xl border border-amber-300/90 bg-gradient-to-r from-amber-50 via-white to-sky-50/70 p-4 sm:p-5 shadow-2xs"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                      <div className="flex items-start gap-3.5 min-w-0 flex-1">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                          <AlertTriangle className="h-5 w-5" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <h2 className="text-sm font-bold text-amber-950">
                            Anda Belum Melakukan Absensi Masuk Hari Ini
                          </h2>
                          <p className="text-xs text-slate-700 leading-relaxed">
                            Data absensi masuk Anda hari ini belum tercatat. Segera lakukan tap kartu RFID di mesin presensi sekolah (batas tepat waktu pukul{' '}
                            <strong className="font-mono font-semibold text-slate-900">{checkInLimit} WIB</strong>) atau hubungi Guru Piket jika kartu tertinggal.
                          </p>
                        </div>
                      </div>

                      <div className="rounded-xl border border-sky-200 bg-white px-4 py-3 shadow-2xs shrink-0 lg:min-w-[290px]">
                        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-sky-700">
                          <Clock className="h-3.5 w-3.5 shrink-0" />
                          <span>Jadwal Absensi Pulang</span>
                        </div>
                        <div className="mt-1 text-xs font-bold text-slate-900">
                          Mulai pukul <span className="font-mono text-sky-700">{checkOutStart} WIB</span>
                        </div>
                        <p className="mt-0.5 text-[11.5px] text-slate-500 leading-snug">
                          Absensi pulang hanya dapat dilakukan mulai pukul {checkOutStart} WIB setelah Anda melakukan absensi masuk.
                        </p>
                      </div>
                    </div>
                  </section>
                );
              }

              const isCheckedInStatus = todayLog.status === 'hadir' || todayLog.status === 'terlambat';
              if (isCheckedInStatus && !todayLog.check_out_time) {
                return (
                  <section
                    aria-label="Status Absensi Masuk dan Jadwal Absensi Pulang"
                    className={`rounded-2xl border p-4 sm:p-5 shadow-2xs ${
                      isCheckOutOpen
                        ? 'border-emerald-300 bg-gradient-to-r from-emerald-50/90 via-white to-sky-50/60'
                        : 'border-sky-200 bg-gradient-to-r from-sky-50/80 via-white to-slate-50'
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                      <div className="flex items-start gap-3.5 min-w-0 flex-1">
                        <div
                          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                            isCheckOutOpen ? 'bg-emerald-100 text-emerald-700' : 'bg-sky-100 text-sky-700'
                          }`}
                        >
                          <CheckCircle2 className="h-5 w-5" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <h2 className="text-sm font-bold text-slate-900">
                            Absensi Masuk Tercatat Pukul{' '}
                            <span className="font-mono">{todayLog.check_in_time || '-'} WIB</span>
                            {todayLog.status === 'terlambat' && todayLog.late_detail ? (
                              <span className="ml-2 font-semibold text-amber-700">
                                · Terlambat {todayLog.late_detail}
                              </span>
                            ) : null}
                          </h2>
                          <p className="text-xs text-slate-700 leading-relaxed">
                            {isCheckOutOpen
                              ? `Waktu absensi pulang sudah dibuka (mulai pukul ${checkOutStart} WIB). Silakan lakukan tap kartu RFID sebelum meninggalkan sekolah.`
                              : `Anda belum melakukan absensi pulang hari ini. Tap kartu RFID untuk absensi pulang baru dapat dilakukan mulai pukul ${checkOutStart} WIB.`}
                          </p>
                        </div>
                      </div>

                      <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-2xs shrink-0 lg:min-w-[290px]">
                        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                          <Clock className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                          <span>Jadwal Absensi Pulang</span>
                        </div>
                        <div className="mt-1 text-xs font-bold text-slate-900">
                          {isCheckOutOpen ? (
                            <span className="text-emerald-700">
                              Sudah Dibuka · Sejak <span className="font-mono">{checkOutStart} WIB</span>
                            </span>
                          ) : (
                            <span>
                              Dibuka mulai pukul <span className="font-mono text-sky-700">{checkOutStart} WIB</span>
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11.5px] text-slate-500 leading-snug">
                          {isCheckOutOpen
                            ? 'Tap kartu RFID Anda 1x untuk mencatat jam pulang.'
                            : 'Tap kartu sebelum jam pulang tidak akan mengubah data.'}
                        </p>
                      </div>
                    </div>
                  </section>
                );
              }

              return (
                <section
                  aria-label="Ringkasan Absensi Hari Ini"
                  className="rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50/80 via-white to-slate-50 px-5 py-3.5 shadow-2xs"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                        <CheckCircle2 className="h-4.5 w-4.5" />
                      </div>
                      <div className="min-w-0 text-xs text-slate-700">
                        {todayLog.check_out_time ? (
                          <span>
                            <strong className="text-slate-900">Absensi hari ini lengkap:</strong> Masuk{' '}
                            <span className="font-mono font-semibold">{todayLog.check_in_time || '-'} WIB</span>
                            {todayLog.status === 'terlambat' && todayLog.late_detail ? (
                              <span className="font-semibold text-amber-700">
                                {' '}(Terlambat {todayLog.late_detail})
                              </span>
                            ) : null}{' '}
                            &amp; Pulang{' '}
                            <span className="font-mono font-semibold">{todayLog.check_out_time} WIB</span>.
                          </span>
                        ) : (
                          <span>
                            <strong className="text-slate-900">Status kehadiran hari ini:</strong>{' '}
                            <span className="font-semibold uppercase">{todayLog.status}</span>
                            {todayLog.notes ? ` (${todayLog.notes})` : ''}.
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-[11.5px] font-medium text-slate-600 shrink-0">
                      Jam pulang sekolah: <span className="font-mono font-bold text-slate-900">Mulai {checkOutStart} WIB</span>
                    </div>
                  </div>
                </section>
              );
            })()}

            {/* Gender-Matched Colorful Hero Banner */}
            <section
              className={`relative overflow-hidden rounded-3xl border ${theme.heroBorder} ${theme.heroFallbackBg} shadow-xs min-h-[240px] sm:min-h-[268px] flex items-stretch`}
            >
              {!heroImgFailed && (
                <img
                  src={heroImageSrc}
                  decoding="async"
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
                      <div className="mt-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <StatusTag status={todayLog.status} lateDetail={todayLog.late_detail} />
                          <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                            Masuk {todayLog.check_in_time || '-'}
                            {todayLog.check_out_time ? ` · Pulang ${todayLog.check_out_time}` : ''}
                          </span>
                        </div>
                        {(todayLog.status === 'hadir' || todayLog.status === 'terlambat') && !todayLog.check_out_time && (
                          <div className="text-[11px] font-medium text-sky-700">
                            Absen pulang mulai pukul <span className="font-mono font-bold">{data?.checkOutStart || '14:00'} WIB</span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="mt-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                          <Clock className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                          <span>Belum absen masuk (batas {data?.checkInLimit || '07:15'} WIB)</span>
                        </div>
                        <div className="text-[11px] font-medium text-slate-600 pl-5">
                          Absensi pulang mulai pukul <span className="font-mono font-semibold text-slate-900">{data?.checkOutStart || '14:00'} WIB</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {isRankingAvailable && myRank && (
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
            </section>

            {/* SECTION 2: PENGUMUMAN SEKOLAH (DENGAN HERO BANNER GAMBAR) */}
            <section
              id="sec-pengumuman"
              aria-label="Pengumuman Sekolah"
              className="scroll-mt-20 space-y-4"
            >
              <SectionHeader
                title="Pengumuman Sekolah"
                subtitle={`Informasi resmi, pengumuman agenda, dan pemberitahuan terkini dari ${schoolName}.`}
                Icon={Megaphone}
                iconToneClass="bg-sky-100 text-sky-700"
                rightContent={
                  announcements.length > 0 ? (
                    <span className="text-xs font-semibold text-sky-700 tabular-nums">
                      {announcements.length} pengumuman aktif
                    </span>
                  ) : null
                }
              />

              {/* Hero Banner Pengumuman Sekolah dengan Gambar */}
              <div className="relative overflow-hidden rounded-3xl border border-sky-200/80 bg-gradient-to-r from-sky-100 via-sky-50 to-indigo-100 shadow-xs min-h-[176px] sm:min-h-[200px] flex items-stretch">
                {!pengumumanImgFailed && (
                  <img
                    src={bannerPengumumanImg}
                    alt={`Suasana papan pengumuman dan koridor utama ${schoolName} yang cerah`}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => setPengumumanImgFailed(true)}
                    className="absolute inset-0 h-full w-full object-cover object-right select-none"
                  />
                )}
                <div
                  className="absolute inset-0 bg-gradient-to-r from-[#F4FAFF]/97 via-[#F7FBFF]/91 via-56% to-sky-950/10"
                  aria-hidden="true"
                />

                <div className="relative z-10 w-full lg:w-[68%] p-5 sm:p-7 flex flex-col justify-between gap-4">
                  <div>
                    <div className="text-xs font-semibold text-sky-700">
                      Papan Informasi Resmi · {schoolName}
                    </div>
                    <h3 className="mt-1.5 text-xl sm:text-2xl font-bold tracking-tight text-slate-900 leading-snug text-balance">
                      Pusat Pengumuman & Informasi Sekolah
                    </h3>
                    <p className="mt-1.5 text-xs sm:text-[13px] text-slate-700 leading-relaxed max-w-xl">
                      {announcementPhase === 'toast'
                        ? 'Notifikasi pengumuman terbaru sedang ditampilkan di pojok layar dan akan otomatis tersimpan pada daftar di bawah.'
                        : announcements.length > 0
                          ? `Saat ini tersedia ${announcements.length} pengumuman aktif. Pastikan Anda membaca informasi jadwal kegiatan, tata tertib, dan arahan sekolah secara berkala.`
                          : 'Belum ada pengumuman aktif saat ini. Setiap informasi penting dari sekolah akan tampil otomatis di bagian ini.'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {announcements.length > 2 ? (
                      <button
                        type="button"
                        onClick={() => setShowAllAnnouncements((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors whitespace-nowrap shrink-0"
                      >
                        <Megaphone className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {showAllAnnouncements
                            ? 'Tampilkan Ringkas'
                            : `Lihat Semua (${announcements.length})`}
                        </span>
                      </button>
                    ) : announcements.length > 0 ? (
                      <span className="text-xs font-semibold text-slate-600">
                        Menampilkan seluruh {announcements.length} pengumuman aktif terbaru
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>

              {/* Daftar Pengumuman */}
              <div
                className={`rounded-2xl border bg-white shadow-2xs overflow-hidden transition-all duration-300 ${
                  justDocked
                    ? 'border-sky-400 ring-2 ring-sky-200/80 animate-announcement-settle'
                    : 'border-slate-200/90'
                } ${announcementPhase === 'toast' ? 'opacity-70' : 'opacity-100'}`}
              >
                <div className="px-4 sm:px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-2 bg-slate-50/60">
                  <span className="text-xs font-bold text-slate-800">
                    Daftar Pengumuman Terkini
                  </span>
                  {announcements.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setShowAllAnnouncements((prev) => !prev)}
                      className="text-xs font-semibold text-sky-700 hover:text-sky-800 whitespace-nowrap shrink-0"
                    >
                      {showAllAnnouncements
                        ? 'Ringkas'
                        : `Lihat Semua (${announcements.length})`}
                    </button>
                  )}
                </div>

                {announcements.length === 0 ? (
                  <div className="px-5 py-8 text-center text-xs text-slate-500">
                    Belum ada pengumuman aktif dari administrator sekolah saat ini.
                  </div>
                ) : announcementPhase === 'toast' ? (
                  <div className="px-5 py-6 text-center text-xs text-slate-500">
                    Menunggu notifikasi pengumuman selesai tampil untuk masuk ke daftar...
                  </div>
                ) : (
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
              </div>
            </section>

            {/* SECTION 3: WAWASAN KAMPANYE & ATURAN KARTU RFID */}
            <section id="sec-wawasan" aria-label="Kampanye Karakter dan Aturan Kartu RFID" className="scroll-mt-20 space-y-4">
              <SectionHeader
                title="Wawasan Siswa & Aturan Kartu RFID"
                subtitle="Kampanye budaya positif sekolah serta pemantauan kedisiplinan membawa kartu presensi RFID."
                Icon={CreditCard}
                iconToneClass="bg-emerald-100 text-emerald-700"
              />

              {/* Hero Banner Auto Slider (Stop Bullying, Anti-Hoax, Disiplin & Peduli Sesama) */}
              <StudentCampaignSlider />

              {/* Informasi Aturan Kartu RFID & Catatan Kartu Ketinggalan Siswa */}
              {(() => {
                const missedCount = Math.min(3, Math.max(0, Number(data?.student.missed_card_count ?? 0)));
                const isDanger = missedCount >= 2;
                const isWarning = missedCount === 1;
                return (
                  <div
                    aria-label="Informasi Kartu RFID dan Batas Kartu Ketinggalan"
                    className={`rounded-2xl border overflow-hidden shadow-2xs transition-colors flex flex-col md:flex-row ${
                      isDanger
                        ? 'border-rose-200 bg-rose-50/75'
                        : isWarning
                          ? 'border-amber-200 bg-amber-50/75'
                          : 'border-sky-200/90 bg-white'
                    }`}
                  >
                    {!kartuImgFailed && (
                      <div className="relative h-32 md:h-auto md:w-48 lg:w-56 shrink-0 bg-gradient-to-br from-amber-50 to-sky-100 overflow-hidden">
                        <img
                          src={bannerKartuRfidImg}
                          alt="Ilustrasi kartu presensi RFID dan mesin pembaca kartu di meja sekolah"
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onError={() => setKartuImgFailed(true)}
                          className="h-full w-full object-cover object-center select-none"
                        />
                      </div>
                    )}

                    <div className="flex-1 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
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
                          <h3 className="text-sm font-bold text-slate-900 break-words">
                            Aturan Kehadiran Tanpa Kartu RFID
                          </h3>
                          <p className="text-xs text-slate-700 leading-relaxed break-words">
                            Untuk siswa yang hadir tanpa tap kartu RFID, laporkan ke Guru Piket untuk dicatat dengan keterangan{' '}
                            <span className="font-semibold text-slate-900">Kartu ketinggalan</span> atau{' '}
                            <span className="font-semibold text-slate-900">Kartu hilang</span>. Siswa yang tercatat{' '}
                            <span className="font-semibold text-rose-700">3x Kartu ketinggalan</span> akan{' '}
                            <span className="font-semibold text-rose-700">dinonaktifkan otomatis</span> oleh sistem dan wajib menghubungi Admin untuk aktivasi kembali.
                          </p>
                        </div>
                      </div>

                      <div className="rounded-xl border border-slate-200/90 bg-white px-4 py-3 shrink-0 lg:min-w-[215px]">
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
                  </div>
                );
              })()}
            </section>

            {/* SECTION 4: STATISTIK & RINGKASAN PERIODE */}
            <section id="sec-statistik" aria-label="Statistik Kehadiran" className="scroll-mt-20 space-y-4">
              <SectionHeader
                title="Statistik & Ringkasan Kehadiran"
                subtitle="Pantau persentase kehadiran, ketepatan waktu, dan rekap periode harian, mingguan, hingga bulanan."
                Icon={BarChart3}
                iconToneClass="bg-violet-100 text-violet-700"
              />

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
                    {isRankingAvailable ? <Trophy className="h-4.5 w-4.5" /> : <Clock className="h-4.5 w-4.5" />}
                  </div>
                </div>
                {isRankingAvailable ? (
                  <>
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
                  </>
                ) : (
                  <>
                    <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
                      <span className="text-lg font-extrabold text-slate-700">
                        Setelah 1 Minggu
                      </span>
                    </div>
                    <div className="mt-2 text-xs text-slate-500 leading-relaxed">
                      {rankingUnlockDate
                        ? `Tersedia dalam ${rankingRemainingDays} hari lagi (${formatDateID(rankingUnlockDate)}).`
                        : 'Peringkat muncul otomatis setelah 1 minggu absensi berjalan.'}
                    </div>
                  </>
                )}
              </div>
            </div>
            </section>

            {/* 2-Column Main Content: Kalender & Riwayat (Left 7) + Peringkat & Prestasi (Right 5) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column (7 cols): Kalender Kehadiran + Riwayat Kehadiran Saya */}
              <div className="lg:col-span-7 space-y-6">
                <div className="space-y-3">
                  <SectionHeader
                    title={`Kalender Kehadiran · ${data?.period.label}`}
                    subtitle="Visualisasi harian periode berjalan. Hari libur Dapodik tidak mewajibkan absensi."
                    Icon={Calendar}
                    iconToneClass="bg-emerald-100 text-emerald-700"
                  />

                  {/* Colorful Day-by-Day Running Period Strip */}
                  <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                      <span className="text-xs font-semibold text-slate-600">
                        Keterangan Status Harian
                      </span>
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
                </div>

                {/* SECTION 5: RIWAYAT KEHADIRAN SAYA (PAGINATED) */}
                <section id="sec-riwayat" aria-label="Riwayat Kehadiran Saya" className="scroll-mt-20 space-y-3">
                  <SectionHeader
                    title="Riwayat Kehadiran Saya"
                    subtitle={`Daftar catatan jam masuk, jam pulang, dan keterangan periode ${data?.period.label.toLowerCase()}.`}
                    Icon={History}
                    iconToneClass="bg-sky-100 text-sky-700"
                    rightContent={
                      <span className="text-xs font-medium text-slate-500 tabular-nums">
                        {localPagination.total} catatan
                      </span>
                    }
                  />

                  <div className="rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-2xs">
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
                                <StatusTag status={log.status} lateDetail={log.late_detail} />
                              </td>
                              <td className="py-3 px-4 text-xs text-slate-500">
                                {formatAttendanceNotesWithLate(log.notes, log.status, log.late_detail)}
                              </td>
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
                </section>
              </div>

              {/* SECTION 6: PERINGKAT & PRESTASI KEHADIRAN (Right 5 cols) */}
              <aside id="sec-peringkat" aria-label="Peringkat dan Prestasi Kehadiran" className="lg:col-span-5 scroll-mt-20 space-y-3">
                <SectionHeader
                  title="Peringkat & Prestasi"
                  subtitle={`Top 10 siswa dengan kedisiplinan terbaik periode ${data?.period.label.toLowerCase()}.`}
                  Icon={Trophy}
                  iconToneClass="bg-amber-100 text-amber-700"
                />

                <div className="rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-2xs">
                  {/* Achievement Hero Banner Strip */}
                  <div className="relative overflow-hidden border-b border-amber-200/70 bg-gradient-to-r from-amber-50 via-white to-amber-100/70 min-h-[124px] flex items-end">
                    {!prestasiImgFailed && (
                      <img
                        src={bannerPrestasiImg}
                        alt="Siswa berprestasi di depan lemari piala penghargaan sekolah"
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => setPrestasiImgFailed(true)}
                        className="absolute inset-0 h-full w-full object-cover object-center select-none"
                      />
                    )}
                    <div
                      className="absolute inset-0 bg-gradient-to-r from-[#FFFDF7]/97 via-[#FFFDF9]/90 via-62% to-amber-950/10"
                      aria-hidden="true"
                    />
                    <div className="relative z-10 w-full p-4 sm:p-5 flex items-center justify-between gap-3">
                      <div className="max-w-[78%]">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
                          Leaderboard Sekolah · {data?.period.label}
                        </div>
                        <h3 className="mt-0.5 text-base font-bold text-slate-900 leading-snug">
                          Top 10 Ranking Absensi Terbaik
                        </h3>
                        <p className="mt-0.5 text-[11.5px] text-slate-600 leading-snug">
                          Dinilai dari persentase kehadiran &amp; ketepatan waktu tap masuk.
                        </p>
                      </div>
                    </div>
                  </div>

                {!isRankingAvailable ? (
                  <div className="p-6 text-center space-y-4">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
                      <Clock className="h-6 w-6" />
                    </div>
                    <div className="space-y-1.5">
                      <h4 className="text-sm font-bold text-slate-900">
                        Peringkat Absensi Tersedia Setelah 1 Minggu
                      </h4>
                      <p className="text-xs text-slate-600 leading-relaxed max-w-sm mx-auto">
                        Leaderboard dan peringkat kehadiran siswa akan dimunculkan otomatis setelah 1 minggu ({rankingMinDays} hari) absensi berjalan agar penilaian lebih adil dan akurat.
                      </p>
                    </div>

                    <div className="rounded-2xl border border-slate-200/90 bg-slate-50/75 p-4 text-left space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-[11.5px] font-semibold text-slate-600 tabular-nums">
                        <span>Progres Periode Awal</span>
                        <span className="font-mono font-bold text-amber-700">
                          {rankingElapsedDays} / {rankingMinDays} hari
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-amber-100 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${theme.progressBar}`}
                          style={{ width: `${Math.max(4, rankingProgressPct)}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                        {rankingUnlockDate ? (
                          <>
                            <span>Sisa {rankingRemainingDays} hari lagi</span>
                            <span>
                              Mulai muncul: <strong className="text-slate-700">{formatDateID(rankingUnlockDate)}</strong>
                            </span>
                          </>
                        ) : (
                          <span>Menunggu hari pertama absensi dimulai.</span>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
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
                  </>
                )}
                </div>
              </aside>
            </div>
          </>
        )}
      </main>

      {/* Floating Section Navigation Menu (Desktop Dock & Mobile Popover Trigger) */}
      {!initialLoading && !deactivatedMessage && data && (
        <>
          {/* Desktop Floating Dock */}
          <nav
            aria-label="Navigasi cepat antar bagian dashboard siswa"
            className="hidden md:flex fixed bottom-5 left-1/2 -translate-x-1/2 z-40 items-center gap-1 rounded-2xl border border-slate-200/90 bg-white/95 backdrop-blur-md px-2 py-1.5 shadow-xl"
          >
            {STUDENT_DASHBOARD_SECTIONS.map(({ id, label, Icon }) => {
              const isActive = activeSection === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => scrollToSection(id)}
                  aria-current={isActive ? 'location' : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                    isActive
                      ? theme.activeTab
                      : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
            <span className="mx-0.5 h-5 w-px bg-slate-200 shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={() => {
                setActiveSection('sec-beranda');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              aria-label="Kembali ke paling atas"
              title="Kembali ke atas"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors shrink-0"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
          </nav>

          {/* Mobile Compact Floating Menu (< 15% sticky height when collapsed) */}
          <div className="md:hidden">
            {mobileNavOpen && (
              <div
                aria-hidden="true"
                onClick={() => setMobileNavOpen(false)}
                className="fixed inset-0 z-30 bg-slate-900/20 backdrop-blur-[1px]"
              />
            )}

            <div className="fixed bottom-4 right-4 z-40 flex flex-col items-end gap-2">
              {mobileNavOpen && (
                <nav
                  aria-label="Menu navigasi cepat bagian dashboard"
                  className="w-56 rounded-2xl border border-slate-200 bg-white/98 backdrop-blur-md p-2 shadow-2xl space-y-1"
                >
                  <div className="px-2.5 py-1 text-[11px] font-semibold text-slate-400">
                    Lompat ke Bagian
                  </div>
                  {STUDENT_DASHBOARD_SECTIONS.map(({ id, label, Icon }) => {
                    const isActive = activeSection === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => scrollToSection(id)}
                        aria-current={isActive ? 'location' : undefined}
                        className={`w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                          isActive
                            ? theme.activeTab
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                  <div className="pt-1 mt-1 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        setActiveSection('sec-beranda');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 whitespace-nowrap"
                    >
                      <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                      <span>Kembali ke Atas</span>
                    </button>
                  </div>
                </nav>
              )}

              <button
                type="button"
                onClick={() => setMobileNavOpen((prev) => !prev)}
                aria-expanded={mobileNavOpen}
                aria-label={mobileNavOpen ? 'Tutup menu navigasi seksi' : 'Buka menu navigasi seksi'}
                className={`inline-flex h-11 items-center gap-2 rounded-2xl px-4 text-xs font-bold shadow-lg border border-white/40 transition-all whitespace-nowrap shrink-0 ${theme.activeTab}`}
              >
                {mobileNavOpen ? <X className="h-4 w-4 shrink-0" /> : <Menu className="h-4 w-4 shrink-0" />}
                <span>
                  {STUDENT_DASHBOARD_SECTIONS.find((s) => s.id === activeSection)?.label || 'Menu'}
                </span>
              </button>
            </div>
          </div>
        </>
      )}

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

      {/* Change Password Modal (+ 1x First-Login RFID Card Confirmation) */}
      {pwModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {isFirstTimeRfidFlow
                    ? 'Konfirmasi Kartu RFID & Ganti Password'
                    : 'Ganti Password Siswa'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {isFirstTimeRfidFlow
                    ? `Aktivasi 1x saat awal masuk · Password default adalah NISN Anda (${nisn}).`
                    : `Password awal default adalah NISN Anda (${nisn}).`}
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
              Perubahan password akan diverifikasi oleh Admin, atau akan{' '}
              <strong>otomatis terverifikasi dalam 1x24 jam</strong> sejak pengajuan. Sebelum terverifikasi, gunakan password lama untuk login.
            </div>

            {pwError && (
              <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                {pwError}
              </div>
            )}

            <form onSubmit={handlePasswordUpdate} className="space-y-4">
              {/* Step 1: 1x First-Login RFID Card Confirmation (only shown on first account setup) */}
              {isFirstTimeRfidFlow && (
                <div
                  className={`rounded-2xl border p-4 space-y-3 ${
                    !hasExistingRfid
                      ? rfidFormatValid
                        ? 'border-emerald-200 bg-emerald-50/50'
                        : 'border-rose-200 bg-rose-50/60'
                      : rfidConfirmed && rfidFormatValid
                        ? 'border-emerald-200 bg-emerald-50/50'
                        : 'border-sky-200 bg-sky-50/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                          !hasExistingRfid
                            ? rfidFormatValid
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-rose-100 text-rose-700'
                            : 'bg-sky-100 text-sky-700'
                        }`}
                      >
                        <CreditCard className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-xs font-bold text-slate-900">
                          1. Konfirmasi Nomor Kartu RFID (1x Awal Masuk)
                        </div>
                        <p className="text-[11px] text-slate-600">
                          {!hasExistingRfid
                            ? 'Nomor kartu RFID masih kosong. Wajib diisi terlebih dahulu.'
                            : 'Pastikan nomor kartu RFID di bawah sesuai dengan kartu fisik Anda.'}
                        </p>
                      </div>
                    </div>

                    {hasExistingRfid && (
                      <button
                        type="button"
                        onClick={() => {
                          if (rfidEditMode) {
                            setRfidInput((studentRfidUid || '').trim().toUpperCase());
                            setRfidEditMode(false);
                          } else {
                            setRfidInput((studentRfidUid || '').trim().toUpperCase());
                            setRfidEditMode(true);
                          }
                        }}
                        className="text-[11px] font-semibold text-sky-700 hover:text-sky-900 underline underline-offset-2 whitespace-nowrap shrink-0"
                      >
                        {rfidEditMode ? 'Batal Ubah' : 'Ubah Nomor'}
                      </button>
                    )}
                  </div>

                  {!hasExistingRfid || rfidEditMode ? (
                    <div>
                      <label
                        className="block text-[11.5px] font-semibold text-slate-700 mb-1"
                        htmlFor="stu-rfid-uid"
                      >
                        {!hasExistingRfid ? 'Masukkan Nomor Kartu RFID Anda *' : 'Nomor Kartu RFID Baru *'}
                      </label>
                      <input
                        id="stu-rfid-uid"
                        type="text"
                        required
                        autoFocus={!hasExistingRfid}
                        value={rfidInput}
                        onChange={(e) => setRfidInput(e.target.value.replace(/\s+/g, '').toUpperCase())}
                        placeholder="Contoh: 0012345678 atau A1B2C3D4"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm font-semibold tracking-wider text-slate-900 uppercase focus:border-sky-500 focus:outline-none"
                      />
                      {effectiveRfidUid.length > 0 && !rfidFormatValid ? (
                        <p className="mt-1 text-[11px] font-medium text-rose-600">
                          Minimal 4 karakter, hanya huruf (A–Z), angka (0–9), atau tanda hubung (-).
                        </p>
                      ) : !hasExistingRfid && !rfidFormatValid ? (
                        <p className="mt-1 text-[11px] text-rose-700 font-medium">
                          Isi nomor kartu RFID terlebih dahulu untuk membuka kolom password di bawah.
                        </p>
                      ) : (
                        <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                          <Check className="h-3.5 w-3.5 shrink-0" />
                          <span>Nomor kartu RFID valid dan siap disimpan.</span>
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <span className="text-[11px] font-medium text-slate-500">Nomor Kartu Terdaftar</span>
                      <span className="font-mono text-sm font-extrabold tracking-wider text-slate-900">
                        {studentRfidUid}
                      </span>
                    </div>
                  )}

                  {hasExistingRfid && (
                    <label
                      htmlFor="stu-rfid-confirm"
                      className="flex items-start gap-2.5 cursor-pointer select-none pt-0.5"
                    >
                      <input
                        id="stu-rfid-confirm"
                        type="checkbox"
                        checked={rfidConfirmed}
                        onChange={(e) => setRfidConfirmed(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                      />
                      <span className="text-[11.5px] font-medium text-slate-700 leading-snug">
                        Saya mengonfirmasi bahwa nomor kartu RFID{' '}
                        <strong className="font-mono text-slate-900">{effectiveRfidUid || '-'}</strong>{' '}
                        sudah sesuai dengan kartu RFID fisik saya.
                      </span>
                    </label>
                  )}
                </div>
              )}

              <div className={`space-y-4 transition-opacity ${passwordStepLocked ? 'opacity-55' : ''}`}>
                {isFirstTimeRfidFlow && (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-xs font-bold text-slate-900">
                      2. Buat Password Baru
                    </span>
                    {passwordStepLocked && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600">
                        <Lock className="h-3 w-3 shrink-0" />
                        Isi nomor RFID dulu
                      </span>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="stu-cur-pw">
                    Password Lama / Saat Ini
                  </label>
                  <input
                    id="stu-cur-pw"
                    type="password"
                    required
                    disabled={passwordStepLocked}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Masukkan password saat ini atau NISN"
                    className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none disabled:bg-slate-100 disabled:cursor-not-allowed"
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
                      disabled={passwordStepLocked}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Contoh: Siswa@2026"
                      className="w-full rounded-xl border border-slate-200 pl-3.5 pr-10 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none disabled:bg-slate-100 disabled:cursor-not-allowed"
                    />
                    <button
                      type="button"
                      disabled={passwordStepLocked}
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:text-slate-700 disabled:opacity-40"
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
                    disabled={passwordStepLocked}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Ulangi password baru"
                    className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none disabled:bg-slate-100 disabled:cursor-not-allowed"
                  />
                  {confirmPassword.length > 0 && !pwMatches && (
                    <p className="mt-1 text-[11px] font-medium text-rose-600">
                      Konfirmasi password belum cocok.
                    </p>
                  )}
                </div>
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
                  disabled={pwSaving || !rfidStepReady || !pwPolicyValid || !pwMatches || !currentPassword}
                  className={`rounded-xl px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${theme.activeTab}`}
                >
                  {pwSaving
                    ? 'Mengirim...'
                    : isFirstTimeRfidFlow
                      ? 'Konfirmasi RFID & Ajukan Password'
                      : 'Ajukan Ganti Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Mandatory First-Login Password + 1x RFID Confirmation Notice Modal (ONLY dismissible by clicking/tapping Close) */}
      {passwordNoticeOpen && passwordChangeRequired && !deactivatedMessage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="first-login-pw-title"
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/55 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-3xl border border-amber-200 bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                    isDeadlineUrgent || !hasExistingRfid
                      ? 'bg-rose-100 text-rose-700'
                      : 'bg-amber-100 text-amber-700'
                  }`}
                >
                  <KeyRound className="h-5 w-5" />
                </div>
                <div>
                  <h2 id="first-login-pw-title" className="text-base font-bold text-slate-900 leading-snug">
                    Konfirmasi Kartu RFID &amp; Ganti Password
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Aktivasi Awal Akun Siswa (Hanya 1x saat Login Pertama)
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setPasswordNoticeOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors shrink-0"
                aria-label="Tutup notifikasi aktivasi awal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 1x RFID Status Box */}
            <div
              className={`rounded-2xl border p-4 space-y-1.5 text-xs leading-relaxed ${
                hasExistingRfid
                  ? 'border-sky-200/90 bg-sky-50/75 text-sky-950'
                  : 'border-rose-200/90 bg-rose-50/80 text-rose-950'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-bold">
                  <CreditCard className="h-4 w-4 shrink-0" />
                  <span>Status Nomor Kartu RFID</span>
                </span>
                <span
                  className={`font-mono text-xs font-extrabold ${
                    hasExistingRfid ? 'text-sky-800' : 'text-rose-700'
                  }`}
                >
                  {hasExistingRfid ? studentRfidUid : 'Belum Terdaftar'}
                </span>
              </div>
              <p className="text-[11.5px]">
                {hasExistingRfid
                  ? 'Periksa kesesuaian nomor kartu RFID Anda di atas. Konfirmasi dilakukan 1x bersamaan dengan penggantian password awal.'
                  : 'Nomor kartu RFID Anda masih kosong. Anda wajib memasukkan nomor kartu RFID terlebih dahulu bersamaan dengan penggantian password awal.'}
              </p>
            </div>

            <div className="rounded-2xl border border-amber-200/80 bg-amber-50/75 p-4 space-y-2.5 text-xs text-amber-950 leading-relaxed">
              {deadlineHours > 0 ? (
                <>
                  <p>
                    Selamat datang, <strong>{studentName}</strong>. Anda login menggunakan password awal bawaan (NISN). Demi keamanan akun, Anda wajib mengajukan perubahan password baru dalam waktu{' '}
                    <strong>{deadlineLabel}</strong>.
                  </p>
                  <p className="text-rose-800 font-semibold">
                    Jika melewati batas waktu tanpa melakukan penggantian password baru, sistem akan otomatis menonaktifkan akun Anda.
                  </p>
                </>
              ) : (
                <p>
                  Selamat datang, <strong>{studentName}</strong>. Anda masih menggunakan password awal bawaan (NISN). Demi keamanan akun, sangat disarankan untuk segera mengajukan penggantian password baru.
                </p>
              )}
            </div>

            {/* Countdown & Progress Indicator inside Modal */}
            {hasValidDeadline && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold text-slate-600">
                    Countdown Batas Waktu ({deadlineLabel})
                  </span>
                  <span
                    className={`font-mono text-sm font-extrabold tabular-nums ${
                      isDeadlineUrgent ? 'text-rose-700' : 'text-amber-700'
                    }`}
                  >
                    {countdown.compactText}
                  </span>
                </div>

                <div
                  className={`h-2.5 w-full rounded-full overflow-hidden ${
                    isDeadlineUrgent ? 'bg-rose-100' : 'bg-amber-100'
                  }`}
                >
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      isDeadlineUrgent
                        ? 'bg-gradient-to-r from-rose-600 to-amber-500'
                        : 'bg-gradient-to-r from-amber-500 to-emerald-500'
                    }`}
                    style={{ width: `${Math.max(2, remainingPercent)}%` }}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                  <span>Sisa waktu: {Math.round(remainingPercent)}%</span>
                  <span>Batas akhir: {formatDeadlineWIB(deadlineIso)}</span>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setPasswordNoticeOpen(false)}
                className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 transition-colors whitespace-nowrap shrink-0"
              >
                Tutup
              </button>
              <button
                type="button"
                onClick={() => {
                  setPasswordNoticeOpen(false);
                  openPasswordModal();
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors whitespace-nowrap shrink-0 ${theme.activeTab}`}
              >
                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                <span>{hasExistingRfid ? 'Konfirmasi RFID & Ganti Password' : 'Isi RFID & Ganti Password'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
