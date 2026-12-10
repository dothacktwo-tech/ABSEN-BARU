import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CalendarCheck, CalendarOff, Check, CreditCard, Info, Search } from 'lucide-react';
import { apiFetch, fetchClassOptions } from '../lib/api';
import { useDebounce } from '../lib/useDebounce';
import type {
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
  student_id: number;
  date: string;
  status: string;
  card_issue_reason: CardIssueReason;
  notes: string;
  missed_card_count: number;
  is_active: boolean;
  auto_deactivated: boolean;
  deactivated_reason: string;
}

export function ManualAttendanceView() {
  const [date, setDate] = useState(getTodayJakarta);
  const [classId, setClassId] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 300);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);

  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [roster, setRoster] = useState<ManualRosterItem[]>([]);
  const [dayStatus, setDayStatus] = useState<DayScheduleStatus | null>(null);
  const [summary, setSummary] = useState({ total: 0, hadirCount: 0, izinSakitCount: 0, belumCount: 0 });
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
  });
  const [notesDraft, setNotesDraft] = useState<Record<number, string>>({});
  const [cardReasonDraft, setCardReasonDraft] = useState<Record<number, CardIssueReason>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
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
  }, [date, classId, debouncedSearch]);

  const loadRoster = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        date,
        page: String(page),
        limit: String(limit),
      });
      if (classId) params.set('classId', classId);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const rosterRes = await apiFetch<{
        date: string;
        dayStatus?: DayScheduleStatus;
        summary: { total: number; hadirCount: number; izinSakitCount: number; belumCount: number };
        roster: ManualRosterItem[];
        pagination: PaginationMeta;
      }>(`/api/attendance/roster?${params.toString()}`);

      setRoster(rosterRes.roster);
      setDayStatus(rosterRes.dayStatus ?? null);
      setSummary(rosterRes.summary);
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
  }, [date, classId, debouncedSearch, page, limit]);

  useEffect(() => {
    void loadRoster();
  }, [loadRoster]);

  async function updateStatus(
    student: ManualRosterItem,
    status: 'hadir' | 'terlambat' | 'izin' | 'sakit' | 'alpa',
    overrideReason?: CardIssueReason
  ) {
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
          notes: notesDraft[student.student_id] || 'Input Manual',
        }),
      });

      if (res.auto_deactivated) {
        setFeedback({
          tone: 'danger',
          message: `${student.full_name} telah mencapai 3x keterangan Kartu ketinggalan dan dinonaktifkan otomatis oleh sistem. Siswa harus menghubungi Admin untuk mengaktifkan kembali.`,
        });
      } else if (res.card_issue_reason === 'kartu_ketinggalan') {
        setFeedback({
          tone: 'warning',
          message: `Status ${student.full_name} diperbarui menjadi ${status.toUpperCase()} (Kartu ketinggalan: ${res.missed_card_count}/3). Pada pelanggaran ke-3, siswa akan dinonaktifkan otomatis.`,
        });
      } else if (res.card_issue_reason === 'kartu_hilang') {
        setFeedback({
          tone: 'success',
          message: `Status ${student.full_name} diperbarui menjadi ${status.toUpperCase()} dengan keterangan Kartu hilang.`,
        });
      } else {
        setFeedback({
          tone: 'success',
          message: `Status ${student.full_name} diperbarui menjadi ${status.toUpperCase()}.`,
        });
      }

      await loadRoster();
    } catch (err) {
      setFeedback({
        tone: 'danger',
        message: err instanceof Error ? err.message : 'Gagal memperbarui absensi siswa.',
      });
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Absensi Manual</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>Hadir/Terlambat: {summary.hadirCount}</span>
            <span aria-hidden="true">·</span>
            <span>Izin/Sakit: {summary.izinSakitCount}</span>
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

      {/* Policy Notice for Missing / Forgotten RFID Cards */}
      <div className="flex items-start gap-3 rounded-xl border border-sky-200 bg-sky-50/70 px-4 py-3 text-xs text-slate-700">
        <Info className="h-4 w-4 text-sky-600 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          Untuk siswa yang hadir tanpa tap kartu RFID, pilih keterangan{' '}
          <span className="font-semibold text-slate-900">Kartu ketinggalan</span> atau{' '}
          <span className="font-semibold text-slate-900">Kartu hilang</span> lalu klik status kehadiran.
          Siswa yang tercatat <span className="font-semibold text-rose-700">3x Kartu ketinggalan</span> akan{' '}
          <span className="font-semibold text-rose-700">dinonaktifkan otomatis</span> oleh sistem dan wajib menghubungi Admin untuk aktivasi kembali.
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
                <th className="py-3 px-4">Catatan Tambahan</th>
                <th className="py-3 px-4">Pilih Status (Klik Langsung)</th>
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
                  const hasPendingMetaEdit =
                    Boolean(item.status) &&
                    (selectedReason !== (item.card_issue_reason || '') ||
                      (notesDraft[item.student_id] ?? '') !== (item.notes || ''));

                  return (
                    <tr
                      key={item.student_id}
                      className={`hover:bg-slate-50/80 transition-colors ${!item.is_active ? 'bg-rose-50/30' : ''}`}
                    >
                      <td className="py-3 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                        {(pagination.page - 1) * pagination.limit + idx + 1}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{item.full_name}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                          <span className="font-mono text-slate-500">{item.nisn}</span>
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
                            <StatusTag status={item.status} />
                          ) : (
                            <span className="text-xs font-medium text-slate-400">Belum Absen</span>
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
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <select
                          aria-label={`Keterangan kartu RFID untuk ${item.full_name}`}
                          value={selectedReason}
                          onChange={(e) => {
                            const val = e.target.value as CardIssueReason;
                            setCardReasonDraft((prev) => ({ ...prev, [item.student_id]: val }));
                          }}
                          className={`w-48 rounded-lg border px-2.5 py-1.5 text-xs font-medium focus:border-sky-500 focus:outline-none ${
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
                          value={notesDraft[item.student_id] ?? ''}
                          onChange={(e) =>
                            setNotesDraft((prev) => ({ ...prev, [item.student_id]: e.target.value }))
                          }
                          placeholder="Catatan tambahan..."
                          className="w-40 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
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
                                disabled={savingId === item.student_id}
                                onClick={() => void updateStatus(item, opt.value)}
                                className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                                  isSelected
                                    ? opt.activeClass
                                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                          {hasPendingMetaEdit && item.status && (
                            <button
                              type="button"
                              disabled={savingId === item.student_id}
                              onClick={() => void updateStatus(item, item.status!)}
                              className="rounded-lg bg-sky-600 hover:bg-sky-700 px-2.5 py-1 text-[11.5px] font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                            >
                              Simpan
                            </button>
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
