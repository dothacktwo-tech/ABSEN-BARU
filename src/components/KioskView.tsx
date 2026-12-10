import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarOff,
  CheckCircle2,
  CreditCard,
  LogOut,
  Moon,
  Radio,
  RotateCcw,
  ShieldCheck,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  initKioskVoice,
  playKioskTone,
  stopKioskVoice,
  triggerKioskAudioFeedback,
} from '../lib/kioskVoice';
import {
  processRfidTapDirect,
  subscribeAttendanceRealtime,
  subscribeLiveTaps,
} from '../lib/supabaseService';
import type {
  AuthUser,
  DayScheduleStatus,
  TapEvent,
} from '../types';
import { KioskSkeleton } from './Skeleton';
import { StatusTag } from './StatusTag';

interface KioskStatusResponse {
  schoolName: string;
  serverDate: string;
  serverTime: string;
  checkInLimit: string;
  checkOutStart: string;
  checkedOutCount?: number;
  dayStatus: DayScheduleStatus;
  summary: {
    totalStudents: number;
    checkedInCount: number;
    izinSakitCount?: number;
    recordedCount?: number;
    belumAbsen: number;
  };
  recentTaps: TapEvent[];
}

interface KioskViewProps {
  operator: AuthUser;
  onBackToDashboard: () => void;
  onLogout: () => void;
}

function getJakartaClockNow(): { dateLabel: string; timeLabel: string; greeting: string } {
  const now = new Date();
  const dateLabel = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);

  const timeLabel = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);

  const hourStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    hour12: false,
  }).format(now);
  const hour = Number(hourStr);
  const greeting =
    hour < 11 ? 'Selamat Pagi' : hour < 15 ? 'Selamat Siang' : hour < 18 ? 'Selamat Sore' : 'Selamat Malam';

  return { dateLabel, timeLabel, greeting };
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ID';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function KioskView({ operator, onBackToDashboard, onLogout }: KioskViewProps) {
  const [statusData, setStatusData] = useState<KioskStatusResponse | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [clock, setClock] = useState(getJakartaClockNow);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [lastFeedback, setLastFeedback] = useState<{
    status: string;
    message: string;
    student_name?: string;
    class_name?: string;
    time?: string;
    attendance_status?: string;
    rfid_uid?: string;
    late_detail?: string | null;
  } | null>(null);

  const [isStandby, setIsStandby] = useState(false);

  const clearFeedbackTimerRef = useRef<number | undefined>(undefined);
  const standbyTimerRef = useRef<number | undefined>(undefined);
  const lastInteractionAtRef = useRef(Date.now());
  const hidBufferRef = useRef('');
  const hidLastKeyTimeRef = useRef(0);
  const submittingRef = useRef(false);
  const soundEnabledRef = useRef(soundEnabled);
  const lastLocalTapRef = useRef<{ uid: string; at: number } | null>(null);

  const scheduleStandby = useCallback((forceReset = false) => {
    const now = Date.now();
    if (!forceReset && now - lastInteractionAtRef.current < 800) {
      return;
    }
    lastInteractionAtRef.current = now;
    setIsStandby(false);
    if (standbyTimerRef.current) {
      window.clearTimeout(standbyTimerRef.current);
    }
    standbyTimerRef.current = window.setTimeout(() => {
      setIsStandby(true);
    }, 60_000);
  }, []);

  useEffect(() => {
    scheduleStandby(true);
    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'pointerdown',
      'keydown',
      'touchstart',
      'wheel',
      'scroll',
    ];
    const onActivity = () => scheduleStandby(false);
    for (const evName of events) {
      window.addEventListener(evName, onActivity, { passive: true });
    }
    return () => {
      if (standbyTimerRef.current) {
        window.clearTimeout(standbyTimerRef.current);
      }
      for (const evName of events) {
        window.removeEventListener(evName, onActivity);
      }
    };
  }, [scheduleStandby]);

  // Static Supabase mode keeps session active in memory without unnecessary polling intervals

  useEffect(() => {
    initKioskVoice();
    return () => {
      stopKioskVoice();
    };
  }, []);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
    if (!soundEnabled) {
      stopKioskVoice();
    }
  }, [soundEnabled]);

  const loadKioskStatus = useCallback(async () => {
    try {
      const json = await apiFetch<KioskStatusResponse>('/api/kiosk/status');
      setStatusData(json);
    } catch (err) {
      console.error('Failed to load kiosk status:', err);
    } finally {
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadKioskStatus();
    const timer = window.setInterval(() => {
      setClock(getJakartaClockNow());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [loadKioskStatus]);

  useEffect(() => {
    return () => {
      if (clearFeedbackTimerRef.current) {
        window.clearTimeout(clearFeedbackTimerRef.current);
      }
    };
  }, []);

  const submitTap = useCallback(async (rawUid: string) => {
    const cleaned = rawUid.trim().toUpperCase();
    if (!cleaned || submittingRef.current) return;
    scheduleStandby(true);
    submittingRef.current = true;

    if (clearFeedbackTimerRef.current) {
      window.clearTimeout(clearFeedbackTimerRef.current);
    }

    try {
      lastLocalTapRef.current = { uid: cleaned, at: Date.now() };
      const json = await processRfidTapDirect(cleaned, { simulated: false });

      setLastFeedback({ ...json, rfid_uid: cleaned });

      if (soundEnabledRef.current) {
        triggerKioskAudioFeedback(json);
      }

      clearFeedbackTimerRef.current = window.setTimeout(() => {
        setLastFeedback(null);
      }, 9000);
    } catch (err) {
      setLastFeedback({
        status: 'error',
        message: err instanceof Error ? err.message : 'Koneksi ke database absensi terputus.',
      });
      if (soundEnabledRef.current) playKioskTone('error');
    } finally {
      submittingRef.current = false;
    }
  }, [scheduleStandby]);

  // Silent background HID listener so USB RFID readers work directly without any visible input box
  // Automatically ignores keystrokes while operator is typing inside the search/filter input
  useEffect(() => {
    function handleGlobalKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }

      const now = Date.now();
      if (now - hidLastKeyTimeRef.current > 250) {
        hidBufferRef.current = '';
      }
      hidLastKeyTimeRef.current = now;

      if (e.key === 'Enter') {
        const scanned = hidBufferRef.current.trim();
        hidBufferRef.current = '';
        if (scanned.length >= 4) {
          void submitTap(scanned);
        }
        return;
      }

      if (e.key.length === 1 && /^[a-zA-Z0-9]$/.test(e.key)) {
        hidBufferRef.current += e.key.toUpperCase();
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [submitTap]);

  // Realtime Supabase subscription + local tap emitter (zero polling & zero WebSocket 404 on static hosting)
  useEffect(() => {
    setWsConnected(true);
    let realtimeTimer: number | undefined;

    const unsubTap = subscribeLiveTaps((tap) => {
      scheduleStandby(true);
      setStatusData((prev) => {
        if (!prev) return prev;
        const deduped = [tap, ...prev.recentTaps.filter((item) => item.id !== tap.id)].slice(0, 15);
        const isNewCheckIn = tap.action === 'check_in' && tap.status === 'success';
        const isNewCheckOut = tap.action === 'check_out' && tap.status === 'success';
        const nextCheckedIn = isNewCheckIn
          ? Math.min(prev.summary.totalStudents, prev.summary.checkedInCount + 1)
          : prev.summary.checkedInCount;
        const nextBelumAbsen = isNewCheckIn
          ? Math.max(0, prev.summary.belumAbsen - 1)
          : prev.summary.belumAbsen;
        const nextCheckedOut = isNewCheckOut
          ? (prev.checkedOutCount ?? 0) + 1
          : prev.checkedOutCount;
        return {
          ...prev,
          checkedOutCount: nextCheckedOut,
          recentTaps: deduped,
          summary: {
            ...prev.summary,
            checkedInCount: nextCheckedIn,
            belumAbsen: nextBelumAbsen,
          },
        };
      });
    });

    const unsubRealtime = subscribeAttendanceRealtime(() => {
      if (document.hidden) return;
      if (realtimeTimer) window.clearTimeout(realtimeTimer);
      realtimeTimer = window.setTimeout(() => {
        void loadKioskStatus();
      }, 800);
    });

    return () => {
      setWsConnected(false);
      if (realtimeTimer) window.clearTimeout(realtimeTimer);
      unsubTap();
      unsubRealtime();
    };
  }, [loadKioskStatus, scheduleStandby]);

  const schoolName = statusData?.schoolName || 'SMAN 1 Lumbung';
  const dayStatus = statusData?.dayStatus;
  const isHoliday = Boolean(dayStatus?.isHoliday);
  const summary = statusData?.summary ?? { totalStudents: 0, checkedInCount: 0, belumAbsen: 0 };
  const attendancePct =
    summary.totalStudents > 0 ? Math.round((summary.checkedInCount / summary.totalStudents) * 100) : 0;

  return (
    <div className="min-h-screen bg-[#F4F7FB] text-slate-900 flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-slate-200/90 bg-white/95 backdrop-blur-sm sticky top-0 z-30">
        <div className="max-w-[1380px] mx-auto px-4 sm:px-8 py-3.5 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-600 text-white shadow-xs">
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
            <div className="min-w-0">
              <div className="truncate text-base font-bold tracking-tight text-slate-900">{schoolName}</div>
              <div className="truncate text-xs font-medium text-slate-500">
                Kiosk Absensi RFID Gerbang Sekolah
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden md:flex items-center gap-1.5 text-xs text-slate-600 pr-2 border-r border-slate-200">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
              <span className="font-semibold text-slate-800 max-w-[160px] truncate">{operator.name}</span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-500">
                {operator.role === 'admin' ? 'Administrator' : 'Guru Piket'}
              </span>
            </div>
            <button
              type="button"
              onClick={onBackToDashboard}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Kembali ke Dashboard
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-3 py-2 text-xs font-semibold text-rose-700 transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              Keluar
            </button>
          </div>
        </div>
      </header>

      {/* Main Bright Kiosk Terminal */}
      <main className="flex-1 max-w-[1380px] w-full mx-auto px-4 sm:px-8 py-6 lg:py-8 flex flex-col gap-6">
        {initialLoading ? (
          <KioskSkeleton />
        ) : (
          <>
            {/* Dapodik Holiday Banner */}
            {isHoliday && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 px-6 py-4 flex items-center gap-4">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                  <CalendarOff className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-sm font-bold text-amber-950">
                    Hari Libur ({dayStatus?.reason}) — Tidak Perlu Lakukan Absensi
                  </div>
                  <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
                    Jadwal Dapodik menandai hari ini sebagai hari non-efektif. Siswa tidak perlu menempelkan kartu absensi.
                  </p>
                </div>
              </div>
            )}

            {/* Primary 2-Column Kiosk Layout */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              {/* Left Focal Terminal Card (7 cols) */}
              <section className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 flex flex-col justify-between gap-6 shadow-xs">
                {/* Clock & Gate Schedule Header */}
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-6">
                  <div>
                    <div className="text-xs font-semibold text-sky-600">
                      {clock.greeting} · {clock.dateLabel}
                    </div>
                    <div className="mt-1.5 flex items-baseline gap-2.5">
                      <span className="text-4xl sm:text-5xl font-mono font-bold tracking-tight text-slate-900 tabular-nums">
                        {clock.timeLabel}
                      </span>
                      <span className="text-sm font-mono font-semibold text-slate-400">WIB</span>
                    </div>
                  </div>

                  <div className="flex flex-col items-end gap-2.5">
                    <div className="flex flex-wrap items-center justify-end gap-2 text-xs font-medium text-slate-600">
                      {(() => {
                        const checkOutStart = statusData?.checkOutStart || '14:00';
                        const currentHHMM = clock.timeLabel.replace(/\./g, ':').slice(0, 5);
                        const isCheckOutPhase = !isHoliday && currentHHMM >= checkOutStart;
                        return (
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
                              isHoliday
                                ? 'border-amber-200 bg-amber-50 text-amber-800'
                                : isCheckOutPhase
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                  : 'border-sky-200 bg-sky-50 text-sky-800'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                isHoliday
                                  ? 'bg-amber-500'
                                  : isCheckOutPhase
                                    ? 'bg-emerald-500'
                                    : 'bg-sky-500'
                              }`}
                              aria-hidden="true"
                            />
                            <span>
                              {isHoliday
                                ? 'Hari Libur'
                                : isCheckOutPhase
                                  ? 'Sesi Absen Pulang Dibuka'
                                  : 'Sesi Absen Masuk'}
                            </span>
                          </span>
                        );
                      })()}
                      <span
                        className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-emerald-500' : 'bg-amber-500'}`}
                        aria-hidden="true"
                      />
                      <span>{wsConnected ? 'Reader Terhubung' : 'Menyambungkan...'}</span>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-3 text-xs text-slate-500 tabular-nums">
                      <span>Masuk ≤ {statusData?.checkInLimit || '07:15'}</span>
                      <span aria-hidden="true">·</span>
                      <span>Pulang ≥ {statusData?.checkOutStart || '14:00'}</span>
                      {typeof statusData?.checkedOutCount === 'number' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-emerald-700">
                            Pulang: {statusData.checkedOutCount}
                          </span>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setSoundEnabled((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition-colors"
                        title={soundEnabled ? 'Matikan suara absensi' : 'Aktifkan suara absensi'}
                      >
                        {soundEnabled ? (
                          <Volume2 className="h-3.5 w-3.5 text-sky-600" />
                        ) : (
                          <VolumeX className="h-3.5 w-3.5 text-slate-400" />
                        )}
                        <span>{soundEnabled ? 'Suara Aktif' : 'Bisu'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Central Interactive RFID Reader Stage */}
                <div
                  className={`flex-1 flex items-center rounded-2xl border p-6 sm:p-10 transition-colors duration-200 ${
                    !lastFeedback
                      ? 'border-sky-100 bg-gradient-to-br from-sky-50/70 via-white to-violet-50/60'
                      : lastFeedback.status === 'success'
                        ? 'border-emerald-200 bg-emerald-50/70'
                        : lastFeedback.status === 'holiday' || lastFeedback.status === 'rejected'
                          ? 'border-amber-200 bg-amber-50/70'
                          : 'border-rose-200 bg-rose-50/70'
                  }`}
                >
                  {!lastFeedback ? (
                    <div className="flex flex-col sm:flex-row items-center gap-7 w-full">
                      <div className="relative flex h-28 w-28 shrink-0 items-center justify-center rounded-2xl bg-white border border-sky-200/80 text-sky-600 shadow-xs">
                        <svg viewBox="0 0 64 64" fill="none" className="h-16 w-16" aria-hidden="true">
                          <rect
                            x="8"
                            y="16"
                            width="34"
                            height="24"
                            rx="4"
                            fill="#EFF6FF"
                            stroke="#0EA5E9"
                            strokeWidth="2.5"
                          />
                          <path d="M14 25h10" stroke="#7C3AED" strokeWidth="2.5" strokeLinecap="round" />
                          <path d="M14 31h6" stroke="#0EA5E9" strokeWidth="2.5" strokeLinecap="round" />
                          <path
                            d="M46 21c3.5 3.5 3.5 10.5 0 14"
                            stroke="#0EA5E9"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                          />
                          <path
                            d="M51 16c6 6.5 6 17.5 0 24"
                            stroke="#0EA5E9"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeOpacity="0.6"
                          />
                          <path
                            d="M56 11c8.5 9.5 8.5 24.5 0 34"
                            stroke="#7C3AED"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeOpacity="0.35"
                          />
                        </svg>
                      </div>

                      {(() => {
                        const checkOutStart = statusData?.checkOutStart || '14:00';
                        const currentHHMM = clock.timeLabel.replace(/\./g, ':').slice(0, 5);
                        const isCheckOutPhase = !isHoliday && currentHHMM >= checkOutStart;
                        return (
                          <div className="text-center sm:text-left">
                            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance">
                              {isHoliday
                                ? 'Sekolah Sedang Libur'
                                : isCheckOutPhase
                                  ? 'Silakan Tap Kartu untuk Absen Pulang'
                                  : 'Tempelkan Kartu Pelajar Anda'}
                            </h1>
                            <p className="mt-2.5 text-sm text-slate-600 leading-relaxed max-w-lg">
                              {isHoliday
                                ? `Sesuai jadwal Dapodik (${dayStatus?.reason}), tidak perlu melakukan absensi hari ini.`
                                : isCheckOutPhase
                                  ? `Waktu absensi pulang sudah dibuka (mulai pukul ${checkOutStart} WIB). Tempelkan kartu RFID Anda sebelum meninggalkan sekolah.`
                                  : `Dekatkan kartu RFID ke pembaca gerbang untuk absen masuk. Absen pulang otomatis dibuka mulai pukul ${checkOutStart} WIB.`}
                            </p>
                          </div>
                        );
                      })()}
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5 w-full">
                      <div className="flex items-start sm:items-center gap-5">
                        <div
                          className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl text-lg font-bold border ${
                            lastFeedback.status === 'success'
                              ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                              : lastFeedback.status === 'holiday' || lastFeedback.status === 'rejected'
                                ? 'bg-amber-100 text-amber-800 border-amber-200'
                                : 'bg-rose-100 text-rose-800 border-rose-200'
                          }`}
                        >
                          {lastFeedback.student_name ? (
                            getInitials(lastFeedback.student_name)
                          ) : lastFeedback.status === 'holiday' ? (
                            <CalendarOff className="h-7 w-7" />
                          ) : (
                            <XCircle className="h-7 w-7" />
                          )}
                        </div>

                        <div>
                          <div className="flex items-center gap-2 text-xs font-bold">
                            {lastFeedback.status === 'success' ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                            ) : lastFeedback.status === 'holiday' ? (
                              <CalendarOff className="h-4 w-4 text-amber-600" />
                            ) : (
                              <XCircle className="h-4 w-4 text-rose-600" />
                            )}
                            <span
                              className={
                                lastFeedback.status === 'success'
                                  ? 'text-emerald-700'
                                  : lastFeedback.status === 'holiday' || lastFeedback.status === 'rejected'
                                    ? 'text-amber-800'
                                    : 'text-rose-700'
                              }
                            >
                              {lastFeedback.message}
                            </span>
                          </div>

                          <div className="mt-1.5 text-2xl font-bold text-slate-900 tracking-tight">
                            {lastFeedback.student_name || 'Kartu Tidak Terdaftar'}
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-2.5 text-xs text-slate-600 tabular-nums">
                            <span>Kelas: {lastFeedback.class_name || '-'}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono font-medium">
                              Pukul {lastFeedback.time || clock.timeLabel} WIB
                            </span>
                            {lastFeedback.rfid_uid && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-slate-500">UID {lastFeedback.rfid_uid}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 self-end sm:self-center shrink-0">
                        {lastFeedback.attendance_status &&
                          lastFeedback.attendance_status !== 'unknown' &&
                          lastFeedback.attendance_status !== 'libur' && (
                            <StatusTag
                              status={lastFeedback.attendance_status}
                              lateDetail={
                                lastFeedback.attendance_status === 'terlambat'
                                  ? lastFeedback.late_detail
                                  : null
                              }
                            />
                          )}
                        <button
                          type="button"
                          onClick={() => setLastFeedback(null)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reset
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* Right Attendance Summary & Live Feed Column (5 cols) */}
              <aside className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white flex flex-col overflow-hidden shadow-xs">
                {/* Clean Split Metrics Strip — reflects ALL active students */}
                <div className="grid grid-cols-2 border-b border-slate-100">
                  <div className="p-5 border-r border-slate-100">
                    <div className="text-xs font-semibold text-slate-500">Kehadiran Hari Ini</div>
                    <div className="mt-1.5 flex items-baseline gap-2 tabular-nums">
                      <span className="text-2xl font-bold text-slate-900">{summary.checkedInCount}</span>
                      <span className="text-xs text-slate-400">/ {summary.totalStudents} siswa</span>
                      <span className="text-xs font-bold text-emerald-600">{attendancePct}%</span>
                    </div>
                    <div className="mt-2.5 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                        style={{ width: `${attendancePct}%` }}
                      />
                    </div>
                  </div>

                  <div className="p-5">
                    <div className="text-xs font-semibold text-slate-500">Belum Absen Hari Ini</div>
                    <div
                      className={`mt-1.5 text-2xl font-bold tabular-nums ${
                        isHoliday ? 'text-amber-700' : summary.belumAbsen > 0 ? 'text-rose-600' : 'text-emerald-600'
                      }`}
                    >
                      {isHoliday ? 'Libur' : `${summary.belumAbsen} siswa`}
                    </div>
                    <div className="mt-1 text-xs text-slate-500 truncate">
                      {isHoliday
                        ? dayStatus?.reason
                        : `Jadwal: Hari Efektif · Total ${summary.totalStudents} siswa aktif`}
                    </div>
                  </div>
                </div>

                {/* Live Recent Tap Feed Header (Strictly max 15 latest) */}
                <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 bg-slate-50/70">
                  <div className="flex items-center gap-2">
                    <Radio className="h-4 w-4 text-sky-600" />
                    <h2 className="text-sm font-bold text-slate-900">Riwayat Absensi Terbaru</h2>
                  </div>
                  <span className="text-xs text-slate-500 tabular-nums">
                    Maks. 15 terbaru · <span className="font-mono">{statusData?.serverDate || '-'}</span>
                  </span>
                </div>

                {/* Live Feed List (Max 15 items) */}
                <div className="flex-1 divide-y divide-slate-100 overflow-y-auto max-h-[450px]">
                  {(statusData?.recentTaps ?? []).length === 0 ? (
                    <div className="px-6 py-14 text-center">
                      <CreditCard className="h-8 w-8 text-slate-300 mx-auto mb-2.5" />
                      <p className="text-sm font-semibold text-slate-700">Belum ada tap kartu hari ini</p>
                      <p className="mt-1 text-xs text-slate-500">
                        Maksimal 15 riwayat tap terbaru akan tampil di sini secara langsung.
                      </p>
                    </div>
                  ) : (
                    statusData?.recentTaps.slice(0, 15).map((ev) => (
                      <div
                        key={ev.id}
                        className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/80 transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-[11px] font-bold text-sky-700 border border-sky-100">
                            {getInitials(ev.student_name)}
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-slate-900 truncate">{ev.student_name}</div>
                            <div className="text-xs text-slate-500 truncate">
                              {ev.class_name} · {ev.message}
                            </div>
                          </div>
                        </div>

                        <div className="text-right shrink-0 flex flex-col items-end gap-1">
                          <span className="font-mono text-xs font-medium text-slate-600 tabular-nums">
                            {ev.tap_time}
                          </span>
                          {ev.attendance_status !== 'unknown' && ev.attendance_status !== 'libur' && (
                            <StatusTag
                              status={ev.attendance_status}
                              lateDetail={
                                ev.attendance_status === 'terlambat' ? ev.late_detail : null
                              }
                            />
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </aside>
            </div>
          </>
        )}
      </main>

      {/* Idle Standby Toast Notification */}
      {isStandby && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-4 left-4 sm:left-auto sm:max-w-sm z-40 print:hidden rounded-2xl border border-indigo-200 bg-white/95 backdrop-blur-sm shadow-lg px-4 py-3.5 flex items-start gap-3 transition-all duration-200"
        >
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-100">
            <Moon className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-bold text-slate-900">Mode Standby</div>
            <p className="mt-0.5 text-[11.5px] text-slate-600 leading-relaxed">
              Belum ada aktivitas terbaru. Kiosk tetap aktif dan siap menerima tap kartu RFID tanpa batas waktu sesi.
            </p>
          </div>
          <button
            type="button"
            onClick={() => scheduleStandby(true)}
            aria-label="Tutup notifikasi mode standby"
            className="shrink-0 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
