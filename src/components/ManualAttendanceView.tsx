import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  CalendarOff,
  Check,
  Clock,
  CreditCard,
  Info,
  Lock,
  LogOut,
  Search,
  Unlock,
} from 'lucide-react';
import { apiFetch, fetchClassOptions } from '../lib/api';
import { useSearchDebounce } from '../lib/useDebounce';
import type {
  AuthUser,
  CardIssueReason,
  ClassOption,
  DayScheduleStatus,
  ManualRosterItem,
  PaginationMeta,
} from '../types';
import { Pagination } from './Pagination';
import { TableSkeletonRows } from './Skeleton';
import { StatusTag } from './StatusTag';

const STATUS_OPTIONS: Array<{
  value: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa';
  label: string;
  activeClass: string;
}> = [
  { value: 'hadir', label: 'Hadir', activeClass: 'bg-emerald-600 text-white border-emerald-600' },
  { value: 'terlambat', label: 'Terlambat', activeClass: 'bg-amber-600 text-white border-amber-600' },
  { value: 'izin', label: 'Izin', activeClass: 'bg-sky-600 text-white border-sky-600' },
  { value: 'sakit', label: 'Sakit', activeClass: 'bg-indigo-600 text-white border-indigo-600' },
  { value: 'alpa', label: 'Alpa', activeClass: 'bg-rose-600 text-white border-rose-600' },
];

const CARD_REASON_LABELS: Record<CardIssueReason, string> = {
  '': 'Normal / Tanpa keterangan',
  kartu_ketinggalan: 'Kartu ketinggalan',
  kartu_hilang: 'Kartu hilang',
};

function getTodayJakarta(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

interface ManualSaveResponse {
  saved: boolean;
  log_id?: number | null;
  student_id: number;
  date: string;
  status: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa';
  check_in_time?: string | null;
  check_out_time?: string | null;
  card_issue_reason: CardIssueReason;
  notes: string;
  is_locked: boolean;
  missed_card_count: number;
  is_active: boolean;
  auto_deactivated: boolean;
  deactivated_reason: string;
  late_minutes?: number | null;
  late_detail?: string | null;
}

interface ManualAttendanceViewProps {
  currentUser: AuthUser;
}

type RosterStatusFilter =
  | ''
  | 'belum'
  | 'sudah'
  | 'belum_pulang'
  | 'sudah_pulang'
  | 'hadir'
  | 'terlambat'
  | 'sakit'
  | 'izin'
  | 'alpa';

interface ManualSummary {
  total: number;
  hadirCount: number;
  izinSakitCount: number;
  belumCount: number;
  sudahCount: number;
  sudahPulangCount: number;
  belumPulangCount: number;
  byStatus: {
    hadir: number;
    terlambat: number;
    sakit: number;
    izin: number;
    alpa: number;
  };
}

export function ManualAttendanceView({ currentUser }: ManualAttendanceViewProps) {
  const isAdmin = currentUser.role === 'admin';
  const [date, setDate] = useState(getTodayJakarta);
  const [classId, setClassId] = useState('');
  const [statusFilter, setStatusFilter] = useState<RosterStatusFilter>('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useSearchDebounce(search, 450, 3);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);

  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [roster, setRoster] = useState<ManualRosterItem[]>([]);
  const [dayStatus, setDayStatus] = useState<DayScheduleStatus | null>(null);
  const [checkOutStart, setCheckOutStart] = useState('14:00');
  const [isCheckOutOpen, setIsCheckOutOpen] = useState(false);
  const [summary, setSummary] = useState<ManualSummary>({
    total: 0,
    hadirCount: 0,
    izinSakitCount: 0,
    belumCount: 0,
    sudahCount: 0,
    sudahPulangCount: 0,
    belumPulangCount: 0,
    byStatus: { hadir: 0, terlambat: 0, sakit: 0, izin: 0, alpa: 0 },
  });
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
  });
  const [notesDraft, setNotesDraft] = useState<Record<number, string>>({});
  const [cardReasonDraft, setCardReasonDraft] = useState<Record<number, CardIssueReason>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [checkingOutId, setCheckingOutId] = useState<number | null>(null);
  const [bulkCheckOutLoading, setBulkCheckOutLoading] = useState(false);
  const [confirmBulkCheckOut, setConfirmBulkCheckOut] = useState(false);
  const [togglingLockId, setTogglingLockId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger';
    message: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void fetchClassOptions()
      .then(setClasses)
      .catch((err) => console.error('Failed to load class options:', err));
  }, []);

  useEffect(() => {
    setPage(1);
  }, [date, classId, debouncedSearch, statusFilter]);

  const loadRoster = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        date,
        page: String(page),
        limit: String(limit),
      });
      if (classId) params.set('classId', classId);
      if (statusFilter) params.set('status', statusFilter);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const rosterRes = await apiFetch<{
        date: string;
        serverTime?: string;
        checkOutStart?: string;
        isCheckOutOpen?: boolean;
        dayStatus?: DayScheduleStatus;
        summary: ManualSummary;
        roster: ManualRosterItem[];
        pagination: PaginationMeta;
      }>(`/api/attendance/roster?${params.toString()}`);

      setRoster(rosterRes.roster);
      setDayStatus(rosterRes.dayStatus ?? null);
      if (rosterRes.checkOutStart) setCheckOutStart(rosterRes.checkOutStart);
      setIsCheckOutOpen(Boolean(rosterRes.isCheckOutOpen));
      setConfirmBulkCheckOut(false);
      setSummary({
        total: rosterRes.summary?.total ?? 0,
        hadirCount: rosterRes.summary?.hadirCount ?? 0,
        izinSakitCount: rosterRes.summary?.izinSakitCount ?? 0,
        belumCount: rosterRes.summary?.belumCount ?? 0,
        sudahCount: rosterRes.summary?.sudahCount ?? 0,
        sudahPulangCount: rosterRes.summary?.sudahPulangCount ?? 0,
        belumPulangCount: rosterRes.summary?.belumPulangCount ?? 0,
        byStatus: rosterRes.summary?.byStatus ?? {
          hadir: 0,
          terlambat: 0,
          sakit: 0,
          izin: 0,
          alpa: 0,
        },
      });
      setPagination(rosterRes.pagination);

      const nextNotes: Record<number, string> = {};
      const nextReasons: Record<number, CardIssueReason> = {};
      for (const item of rosterRes.roster) {
        nextNotes[item.student_id] = item.notes || '';
        nextReasons[item.student_id] = item.card_issue_reason || '';
      }
      setNotesDraft(nextNotes);
      setCardReasonDraft(nextReasons);
    } catch (err) {
      console.error('Failed to load manual roster:', err);
    } finally {
      setLoading(false);
    }
  }, [date, classId, statusFilter, debouncedSearch, page, limit]);

  useEffect(() => {
    void loadRoster();
  }, [loadRoster]);

  async function updateStatus(
    student: ManualRosterItem,
    status: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa',
    overrideReason?: CardIssueReason
  ) {
    if (student.log_id !== null && student.is_locked) {
      setFeedback({
        tone: 'warning',
        message: `Data absensi ${student.full_name} sudah terkunci. ${isAdmin ? 'Klik tombol Unlock terlebih dahulu jika perlu melakukan koreksi.' : 'Hubungi Administrator untuk membuka kunci jika terjadi kekeliruan.'}`,
      });
      return;
    }

    setSavingId(student.student_id);
    setFeedback(null);
    const selectedReason = overrideReason ?? cardReasonDraft[student.student_id] ?? '';
    try {
      const res = await apiFetch<ManualSaveResponse>('/api/attendance/manual', {
        method: 'POST',
        body: JSON.stringify({
          student_id: student.student_id,
          date,
          status,
          card_issue_reason: selectedReason,
          check_in_time: status === 'hadir' || status === 'terlambat' ? student.check_in_time : null,
          check_out_time: status === 'hadir' || status === 'terlambat' ? student.check_out_time : null,
          notes: (notesDraft[student.student_id] || '').trim(),
        }),
      });

      const lateSuffix =
        status === 'terlambat' && res.late_detail ? ` (${res.late_detail})` : '';

      if (res.auto_deactivated) {
        setFeedback({
          tone: 'danger',
          message: `${student.full_name} telah mencapai 3x keterangan Kartu ketinggalan dan dinonaktifkan otomatis oleh sistem. Siswa harus menghubungi Admin untuk mengaktifkan kembali.`,
        });
      } else if (res.card_issue_reason === 'kartu_ketinggalan') {
        setFeedback({
          tone: 'warning',
          message: `Status ${student.full_name} disimpan & dikunci sebagai ${status.toUpperCase()}${lateSuffix} (Kartu ketinggalan: ${res.missed_card_count}/3).`,
        });
      } else if (res.card_issue_reason === 'kartu_hilang') {
        setFeedback({
          tone: 'success',
          message: `Status ${student.full_name} disimpan & dikunci sebagai ${status.toUpperCase()}${lateSuffix} (Kartu hilang).`,
        });
      } else {
        setFeedback({
          tone: 'success',
          message: `Status ${student.full_name} disimpan & dikunci sebagai ${status.toUpperCase()}${lateSuffix}.`,
        });
      }

      // Update local React state directly from returned mutation response (saves full-table egress)
      setRoster((prev) =>
        prev.map((row) =>
          row.student_id === student.student_id
            ? {
                ...row,
                log_id: res.log_id ?? row.log_id ?? Date.now(),
                status: res.status,
                check_in_time: res.check_in_time ?? row.check_in_time,
                check_out_time: res.check_out_time ?? row.check_out_time,
                card_issue_reason: res.card_issue_reason,
                notes: res.notes,
                is_locked: res.is_locked,
                missed_card_count: res.missed_card_count,
                is_active: res.is_active,
                deactivated_reason: res.deactivated_reason,
                late_minutes: res.late_minutes ?? null,
                late_detail: res.late_detail ?? null,
              }
            : row
        )
      );
      if (student.status !== res.status) {
        setSummary((prev) => {
          const nextBy = { ...prev.byStatus };
          if (student.status) nextBy[student.status] = Math.max(0, nextBy[student.status] - 1);
          nextBy[res.status] = (nextBy[res.status] || 0) + 1;
          const nextSudah = student.status ? prev.sudahCount : prev.sudahCount + 1;
          const wasPresent = student.status === 'hadir' || student.status === 'terlambat';
          const isNowPresent = res.status === 'hadir' || res.status === 'terlambat';
          const hadCheckOut = Boolean(student.check_out_time);
          const hasCheckOutNow = Boolean(res.check_out_time);
          let nextSudahPulang = prev.sudahPulangCount;
          let nextBelumPulang = prev.belumPulangCount;
          if (wasPresent) {
            if (hadCheckOut) nextSudahPulang = Math.max(0, nextSudahPulang - 1);
            else nextBelumPulang = Math.max(0, nextBelumPulang - 1);
          }
          if (isNowPresent) {
            if (hasCheckOutNow) nextSudahPulang += 1;
            else nextBelumPulang += 1;
          }
          return {
            ...prev,
            sudahCount: nextSudah,
            belumCount: Math.max(0, prev.total - nextSudah),
            hadirCount: nextBy.hadir + nextBy.terlambat,
            izinSakitCount: nextBy.izin + nextBy.sakit,
            sudahPulangCount: nextSudahPulang,
            belumPulangCount: nextBelumPulang,
            byStatus: nextBy,
          };
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'danger',
        message: err instanceof Error ? err.message : 'Gagal memperbarui absensi siswa.',
      });
    } finally {
      setSavingId(null);
    }
  }

  async function toggleRowLock(student: ManualRosterItem, unlock: boolean) {
    if (!isAdmin) return;
    setTogglingLockId(student.student_id);
    setFeedback(null);
    try {
      await apiFetch(`/api/attendance/manual/${unlock ? 'unlock' : 'lock'}`, {
        method: 'POST',
        body: JSON.stringify({ student_id: student.student_id, date }),
      });
      setRoster((prev) =>
        prev.map((row) =>
          row.student_id === student.student_id ? { ...row, is_locked: !unlock } : row
        )
      );
      setFeedback({
        tone: unlock ? 'warning' : 'success',
        message: unlock
          ? `Kunci absensi ${student.full_name} dibuka. Silakan perbarui status atau catatan, lalu simpan agar terkunci kembali.`
          : `Absensi ${student.full_name} dikunci kembali.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        message: err instanceof Error ? err.message : 'Gagal mengubah status kunci absensi.',
      });
    } finally {
      setTogglingLockId(null);
    }
  }

  async function recordCheckOut(student: ManualRosterItem) {
    if (!isCheckOutOpen) {
      setFeedback({
        tone: 'warning',
        message: `Absen pulang baru dibuka mulai pukul ${checkOutStart} WIB.`,
      });
      return;
    }

    setCheckingOutId(student.student_id);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        saved: boolean;
        student_id: number;
        date: string;
        check_out_time: string;
      }>('/api/attendance/manual/checkout', {
        method: 'POST',
        body: JSON.stringify({
          student_id: student.student_id,
          date,
        }),
      });

      setRoster((prev) =>
        prev.map((row) =>
          row.student_id === student.student_id
            ? { ...row, check_out_time: res.check_out_time }
            : row
        )
      );
      setSummary((prev) => ({
        ...prev,
        sudahPulangCount: prev.sudahPulangCount + 1,
        belumPulangCount: Math.max(0, prev.belumPulangCount - 1),
      }));
      setFeedback({
        tone: 'success',
        message: `Absen pulang ${student.full_name} berhasil dicatat pada pukul ${res.check_out_time} WIB.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        message: err instanceof Error ? err.message : 'Gagal mencatat absen pulang.',
      });
    } finally {
      setCheckingOutId(null);
    }
  }

  async function handleBulkCheckOut() {
    if (!isCheckOutOpen) {
      setFeedback({
        tone: 'warning',
        message: `Absen pulang massal baru dibuka mulai pukul ${checkOutStart} WIB.`,
      });
      return;
    }

    setBulkCheckOutLoading(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        updated: number;
        check_out_time: string;
        message: string;
      }>('/api/attendance/manual/checkout-bulk', {
        method: 'POST',
        body: JSON.stringify({
          date,
          classId: classId || undefined,
        }),
      });
      setConfirmBulkCheckOut(false);
      setFeedback({
        tone: res.updated > 0 ? 'success' : 'warning',
        message: res.message,
      });
      if (res.updated > 0) {
        await loadRoster();
      }
    } catch (err) {
      setFeedback({
        tone: 'danger',
        message: err instanceof Error ? err.message : 'Gagal mencatat absen pulang massal.',
      });
    } finally {
      setBulkCheckOutLoading(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Absensi Manual (Masuk & Pulang)</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>Hadir/Terlambat: {summary.hadirCount}</span>
            <span aria-hidden="true">·</span>
            <span>Sudah Pulang: {summary.sudahPulangCount}</span>
            <span aria-hidden="true">·</span>
            <span>Belum Pulang: {summary.belumPulangCount}</span>
            <span aria-hidden="true">·</span>
            <span>Belum Absen: {summary.belumCount}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari siswa..."
              className="w-44 rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-2 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-sky-500 focus:outline-none"
          />
          <select
            value={classId}
            onChange={(e) => setClassId(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-sky-500 focus:outline-none"
          >
            <option value="">Semua Kelas</option>
            {classes.map((cls) => (
              <option key={cls.id} value={cls.id}>
                {cls.class_name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Check-Out Window Banner based on mulai_jam_pulang */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
          isCheckOutOpen
            ? 'border-emerald-200 bg-emerald-50/75 text-emerald-950'
            : 'border-slate-200 bg-white text-slate-700'
        }`}
      >
        <div className="flex items-start sm:items-center gap-2.5 min-w-0">
          <div
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
              isCheckOutOpen ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'
            }`}
          >
            <Clock className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="font-bold flex flex-wrap items-center gap-2">
              <span>
                {isCheckOutOpen
                  ? `Sesi Absen Pulang Dibuka (Mulai ${checkOutStart} WIB)`
                  : `Absen Pulang Belum Dibuka (Mulai ${checkOutStart} WIB)`}
              </span>
              <span className="font-mono text-[11px] font-semibold text-slate-500 tabular-nums">
                · Sudah Pulang {summary.sudahPulangCount}/{summary.hadirCount}
              </span>
            </div>
            <p className="mt-0.5 text-[11.5px] opacity-85 leading-relaxed">
              {isCheckOutOpen
                ? 'Siswa yang sudah absen masuk (Hadir/Terlambat) dapat melakukan tap kartu RFID atau dicatat pulang secara manual.'
                : `Pencatatan absen pulang (RFID maupun manual) baru diizinkan mulai pukul ${checkOutStart} WIB sesuai pengaturan sekolah.`}
            </p>
          </div>
        </div>

        {summary.belumPulangCount > 0 && (
          <div className="flex items-center gap-2 shrink-0">
            {confirmBulkCheckOut ? (
              <>
                <span className="text-[11.5px] font-semibold text-emerald-900">
                  Catat pulang {summary.belumPulangCount} siswa?
                </span>
                <button
                  type="button"
                  disabled={bulkCheckOutLoading}
                  onClick={() => void handleBulkCheckOut()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-3 py-1.5 text-xs font-semibold text-white transition-colors whitespace-nowrap"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{bulkCheckOutLoading ? 'Memproses...' : 'Ya, Catat Pulang'}</span>
                </button>
                <button
                  type="button"
                  disabled={bulkCheckOutLoading}
                  onClick={() => setConfirmBulkCheckOut(false)}
                  className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-600"
                >
                  Batal
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={!isCheckOutOpen || bulkCheckOutLoading}
                onClick={() => setConfirmBulkCheckOut(true)}
                title={
                  isCheckOutOpen
                    ? 'Catat absen pulang untuk seluruh siswa hadir yang belum pulang'
                    : `Baru dibuka mulai pukul ${checkOutStart} WIB`
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed px-3 py-1.5 text-xs font-semibold text-white transition-colors whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Pulang Massal ({summary.belumPulangCount})</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Policy Notice for Locked Attendance & Missing/Forgotten RFID Cards */}
      <div className="flex items-start gap-3 rounded-xl border border-sky-200 bg-sky-50/70 px-4 py-3 text-xs text-slate-700">
        <Info className="h-4 w-4 text-sky-600 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          Siswa yang sudah memiliki catatan absensi masuk otomatis <span className="font-semibold text-slate-900">dikunci (Lock)</span> agar status masuk tidak berubah secara tidak sengaja, namun <span className="font-semibold text-slate-900">Absen Pulang</span> tetap dapat dicatat mulai pukul <span className="font-mono font-semibold text-slate-900">{checkOutStart} WIB</span>.
          {isAdmin
            ? ' Sebagai Administrator, klik tombol Unlock pada baris siswa bila perlu mengoreksi status masuk.'
            : ' Hubungi Administrator untuk membuka kunci (Unlock) apabila perlu koreksi status masuk.'}{' '}
          Untuk siswa tanpa kartu RFID, pilih keterangan{' '}
          <span className="font-semibold text-slate-900">Kartu ketinggalan</span> atau{' '}
          <span className="font-semibold text-slate-900">Kartu hilang</span> (3x ketinggalan menonaktifkan akun otomatis).
        </p>
      </div>

      {dayStatus?.isHoliday && (
        <div className="flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <CalendarOff className="h-4 w-4 text-amber-700 shrink-0" />
          <div>
            <span className="font-bold">Hari Libur ({dayStatus.reason})</span> — Pada tanggal ini siswa tidak perlu melakukan absensi sesuai jadwal Dapodik.
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.tone === 'danger'
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : feedback.tone === 'warning'
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}
        >
          {feedback.tone === 'success' ? (
            <Check className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* Status Filter Bar — Belum Absen & Absen Pulang Filters */}
      <div className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter status absensi siswa">
          {(
            [
              { id: '', label: 'Semua', count: summary.total, active: 'bg-slate-900 text-white border-slate-900' },
              { id: 'belum', label: 'Belum Absen', count: summary.belumCount, active: 'bg-amber-600 text-white border-amber-600' },
              { id: 'belum_pulang', label: 'Belum Pulang', count: summary.belumPulangCount, active: 'bg-teal-600 text-white border-teal-600' },
              { id: 'sudah_pulang', label: 'Sudah Pulang', count: summary.sudahPulangCount, active: 'bg-emerald-700 text-white border-emerald-700' },
              { id: 'sudah', label: 'Sudah Absen', count: summary.sudahCount, active: 'bg-sky-600 text-white border-sky-600' },
              { id: 'hadir', label: 'Hadir', count: summary.byStatus.hadir, active: 'bg-emerald-600 text-white border-emerald-600' },
              { id: 'terlambat', label: 'Terlambat', count: summary.byStatus.terlambat, active: 'bg-orange-600 text-white border-orange-600' },
              { id: 'sakit', label: 'Sakit', count: summary.byStatus.sakit, active: 'bg-indigo-600 text-white border-indigo-600' },
              { id: 'izin', label: 'Izin', count: summary.byStatus.izin, active: 'bg-cyan-600 text-white border-cyan-600' },
              { id: 'alpa', label: 'Alpa', count: summary.byStatus.alpa, active: 'bg-rose-600 text-white border-rose-600' },
            ] as const
          ).map((tab) => {
            const isSelected = statusFilter === tab.id;
            return (
              <button
                key={tab.id || 'all'}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  isSelected
                    ? tab.active
                    : 'border-slate-200 bg-slate-50/70 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span>{tab.label}</span>
                <span className={isSelected ? 'opacity-85' : 'text-slate-400'}>{tab.count}</span>
              </button>
            );
          })}
        </div>
        <span className="text-[11.5px] text-slate-500 whitespace-nowrap tabular-nums">
          Jam pulang mulai: <strong className="font-mono font-semibold text-slate-700">{checkOutStart} WIB</strong>
        </span>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-semibold text-slate-500">
                <th className="py-3 px-3 w-12 text-center">No</th>
                <th className="py-3 px-4">Siswa</th>
                <th className="py-3 px-4">Kelas</th>
                <th className="py-3 px-4">Status Saat Ini</th>
                <th className="py-3 px-4">Keterangan Tidak Tap RFID</th>
                <th className="py-3 px-4">Catatan Tambahan (Opsional)</th>
                <th className="py-3 px-4">Pilih Status & Kunci</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {loading ? (
                <TableSkeletonRows rows={6} columns={7} />
              ) : roster.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center">
                    <CalendarCheck className="h-7 w-7 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm font-medium text-slate-700">Tidak ada siswa yang sesuai</p>
                  </td>
                </tr>
              ) : (
                roster.map((item, idx) => {
                  const selectedReason = cardReasonDraft[item.student_id] ?? '';
                  const isAutoDeactivated = !item.is_active && item.deactivated_reason === 'auto_missed_card';
                  const hasExistingAttendance = item.log_id !== null;
                  const isLocked = hasExistingAttendance && item.is_locked;
                  const isPresent = item.status === 'hadir' || item.status === 'terlambat';
                  const canRecordCheckOut = isPresent && !item.check_out_time;
                  const isRowBusy =
                    savingId === item.student_id ||
                    togglingLockId === item.student_id ||
                    checkingOutId === item.student_id;
                  const hasPendingMetaEdit =
                    !isLocked &&
                    Boolean(item.status) &&
                    (selectedReason !== (item.card_issue_reason || '') ||
                      (notesDraft[item.student_id] ?? '') !== (item.notes || ''));

                  return (
                    <tr
                      key={item.student_id}
                      className={`transition-colors ${
                        !item.is_active
                          ? 'bg-rose-50/30 hover:bg-rose-50/50'
                          : isLocked
                            ? 'bg-slate-50/60 hover:bg-slate-100/50'
                            : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="py-3 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                        {(pagination.page - 1) * pagination.limit + idx + 1}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                          <span>{item.full_name}</span>
                          {isLocked && (
                            <Lock
                              className="h-3.5 w-3.5 text-slate-400 shrink-0"
                              aria-label="Absensi terkunci"
                            />
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                          <span className="font-mono text-slate-500">{item.nisn}</span>
                          {item.check_in_time && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="font-mono text-slate-500">Masuk {item.check_in_time}</span>
                            </>
                          )}
                          {item.check_out_time && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="font-mono font-semibold text-emerald-700">
                                Pulang {item.check_out_time}
                              </span>
                            </>
                          )}
                          {!item.is_active ? (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="font-semibold text-rose-600">
                                {isAutoDeactivated
                                  ? 'Nonaktif otomatis (3/3 kartu ketinggalan) · Hubungi admin'
                                  : 'Nonaktif (oleh admin)'}
                              </span>
                            </>
                          ) : item.missed_card_count > 0 ? (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="font-semibold text-amber-700">
                                Ketinggalan kartu: {item.missed_card_count}/3
                              </span>
                            </>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{item.class_name}</td>
                      <td className="py-3 px-4">
                        <div className="space-y-0.5">
                          {item.status ? (
                            <StatusTag status={item.status} lateDetail={item.late_detail} />
                          ) : (
                            <span className="text-xs font-medium text-slate-400">Belum Absen</span>
                          )}
                          {isPresent && (
                            <div
                              className={`text-[11px] font-medium flex items-center gap-1 tabular-nums ${
                                item.check_out_time ? 'text-emerald-700' : 'text-slate-500'
                              }`}
                            >
                              <LogOut className="h-3 w-3 shrink-0" />
                              <span>
                                {item.check_out_time
                                  ? `Pulang ${item.check_out_time}`
                                  : `Belum pulang (≥ ${checkOutStart})`}
                              </span>
                            </div>
                          )}
                          {item.card_issue_reason && (
                            <div
                              className={`text-[11px] font-medium flex items-center gap-1 ${
                                item.card_issue_reason === 'kartu_ketinggalan'
                                  ? 'text-amber-700'
                                  : 'text-rose-700'
                              }`}
                            >
                              <CreditCard className="h-3 w-3 shrink-0" />
                              <span>{CARD_REASON_LABELS[item.card_issue_reason]}</span>
                            </div>
                          )}
                          {hasExistingAttendance && (
                            <div
                              className={`text-[11px] font-medium flex items-center gap-1 ${
                                isLocked ? 'text-slate-500' : 'text-amber-700'
                              }`}
                            >
                              {isLocked ? (
                                <>
                                  <Lock className="h-3 w-3 shrink-0" />
                                  <span>Terkunci</span>
                                </>
                              ) : (
                                <>
                                  <Unlock className="h-3 w-3 shrink-0" />
                                  <span>Terbuka untuk koreksi</span>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <select
                          aria-label={`Keterangan kartu RFID untuk ${item.full_name}`}
                          disabled={isLocked || isRowBusy}
                          value={selectedReason}
                          onChange={(e) => {
                            const val = e.target.value as CardIssueReason;
                            setCardReasonDraft((prev) => ({ ...prev, [item.student_id]: val }));
                          }}
                          className={`w-48 rounded-lg border px-2.5 py-1.5 text-xs font-medium focus:border-sky-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 ${
                            selectedReason === 'kartu_ketinggalan'
                              ? 'border-amber-300 bg-amber-50/70 text-amber-900'
                              : selectedReason === 'kartu_hilang'
                                ? 'border-rose-300 bg-rose-50/70 text-rose-900'
                                : 'border-slate-200 bg-white text-slate-700'
                          }`}
                        >
                          <option value="">Normal / Tanpa keterangan</option>
                          <option value="kartu_ketinggalan">Kartu ketinggalan</option>
                          <option value="kartu_hilang">Kartu hilang</option>
                        </select>
                      </td>
                      <td className="py-3 px-4">
                        <input
                          type="text"
                          disabled={isLocked || isRowBusy}
                          value={notesDraft[item.student_id] ?? ''}
                          onChange={(e) =>
                            setNotesDraft((prev) => ({ ...prev, [item.student_id]: e.target.value }))
                          }
                          placeholder="Opsional (isi manual)..."
                          className="w-44 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-70"
                        />
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {STATUS_OPTIONS.map((opt) => {
                            const isSelected = item.status === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                disabled={isLocked || isRowBusy}
                                onClick={() => void updateStatus(item, opt.value)}
                                className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors whitespace-nowrap shrink-0 disabled:cursor-not-allowed ${
                                  isSelected
                                    ? `${opt.activeClass} disabled:opacity-85`
                                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-45 disabled:hover:bg-white'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                          {canRecordCheckOut && (
                            <button
                              type="button"
                              disabled={!isCheckOutOpen || isRowBusy}
                              onClick={() => void recordCheckOut(item)}
                              title={
                                isCheckOutOpen
                                  ? `Catat absen pulang untuk ${item.full_name}`
                                  : `Absen pulang baru dibuka mulai pukul ${checkOutStart} WIB`
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-teal-300 bg-teal-50 hover:bg-teal-100 disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed px-2.5 py-1 text-[11.5px] font-semibold text-teal-800 transition-colors whitespace-nowrap shrink-0"
                            >
                              <LogOut className="h-3 w-3 shrink-0" />
                              <span>
                                {checkingOutId === item.student_id
                                  ? '...'
                                  : isCheckOutOpen
                                    ? 'Absen Pulang'
                                    : `Pulang ≥ ${checkOutStart}`}
                              </span>
                            </button>
                          )}
                          {hasPendingMetaEdit && item.status && (
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => void updateStatus(item, item.status!)}
                              className="rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 px-2.5 py-1 text-[11.5px] font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                            >
                              Simpan
                            </button>
                          )}
                          {hasExistingAttendance && isLocked && isAdmin && (
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => void toggleRowLock(item, true)}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 px-2.5 py-1 text-[11.5px] font-semibold text-amber-800 transition-colors whitespace-nowrap shrink-0"
                              title="Buka kunci agar Admin dapat mengoreksi absensi siswa ini"
                            >
                              <Unlock className="h-3 w-3 shrink-0" />
                              <span>{togglingLockId === item.student_id ? '...' : 'Unlock'}</span>
                            </button>
                          )}
                          {hasExistingAttendance && !isLocked && isAdmin && (
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => void toggleRowLock(item, false)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 px-2.5 py-1 text-[11.5px] font-semibold text-slate-700 transition-colors whitespace-nowrap shrink-0"
                              title="Kunci kembali baris absensi ini"
                            >
                              <Lock className="h-3 w-3 shrink-0" />
                              <span>Kunci</span>
                            </button>
                          )}
                          {hasExistingAttendance && isLocked && !isAdmin && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 whitespace-nowrap shrink-0">
                              <Lock className="h-3 w-3 shrink-0" />
                              <span>Khusus Admin</span>
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <Pagination
          meta={pagination}
          loading={loading}
          onPageChange={setPage}
          onLimitChange={(nextLimit) => {
            setLimit(nextLimit);
            setPage(1);
          }}
        />
      </div>
    </div>
  );
}
