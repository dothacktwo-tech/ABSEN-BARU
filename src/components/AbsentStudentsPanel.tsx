import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarOff,
  Check,
  Copy,
  MessageCircle,
  Search,
  UserCheck,
  UserX,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { subscribeAttendanceRealtime, subscribeLiveTaps } from '../lib/supabaseService';
import { useSearchDebounce } from '../lib/useDebounce';
import type {
  ClassOption,
  DayScheduleStatus,
  KioskAbsentStudent,
  KioskHomeroomAbsentGroup,
  PaginationMeta,
} from '../types';
import { Pagination } from './Pagination';
import { TableSkeletonRows } from './Skeleton';

interface AbsentStudentsResponse {
  date: string;
  students: KioskAbsentStudent[];
  pagination: PaginationMeta;
  totalAbsentAll: number;
  homeroomGroups: KioskHomeroomAbsentGroup[];
  classes: ClassOption[];
}

interface AbsentStudentsPanelProps {
  schoolName: string;
  todayDate?: string;
  dayStatus?: DayScheduleStatus;
  totalStudents: number;
  hadirHariIni: number;
  belumAbsenCount: number;
  onNavigateManual?: () => void;
}

function getJakartaDateLabel(): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());
}

function normalizeWhatsAppDigits(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length < 8) return '';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

function buildHomeroomWhatsAppMessage(
  group: KioskHomeroomAbsentGroup,
  schoolName: string,
  dateLabel: string
): string {
  const teacherGreeting = group.homeroom_teacher_name
    ? `Bapak/Ibu ${group.homeroom_teacher_name} (Wali Kelas ${group.class_name})`
    : `Bapak/Ibu Wali Kelas ${group.class_name}`;

  const studentLines = group.students
    .map((s, idx) => `${idx + 1}. ${s.full_name} (NIS: ${s.nisn})`)
    .join('\n');

  return [
    `Assalamu'alaikum / Selamat pagi ${teacherGreeting},`,
    '',
    `Berikut daftar siswa binaan kelas ${group.class_name} (${schoolName}) yang belum melakukan absensi hari ini (${dateLabel}):`,
    '',
    studentLines,
    '',
    `Total: ${group.absent_count} siswa belum absen.`,
    'Mohon bantuannya untuk konfirmasi kehadiran siswa tersebut. Terima kasih.',
  ].join('\n');
}

function buildHomeroomWhatsAppUrl(
  group: KioskHomeroomAbsentGroup,
  schoolName: string,
  dateLabel: string
): string {
  const message = buildHomeroomWhatsAppMessage(group, schoolName, dateLabel);
  const waPhone = normalizeWhatsAppDigits(group.homeroom_teacher_phone || '');
  const encoded = encodeURIComponent(message);
  return waPhone ? `https://wa.me/${waPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function AbsentStudentsPanel({
  schoolName,
  todayDate,
  dayStatus,
  totalStudents,
  hadirHariIni,
  belumAbsenCount,
  onNavigateManual,
}: AbsentStudentsPanelProps) {
  const [absentStudents, setAbsentStudents] = useState<KioskAbsentStudent[]>([]);
  const [absentPagination, setAbsentPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
  });
  const [homeroomGroups, setHomeroomGroups] = useState<KioskHomeroomAbsentGroup[]>([]);
  const [absentClasses, setAbsentClasses] = useState<ClassOption[]>([]);
  const [absentPage, setAbsentPage] = useState(1);
  const [absentLimit, setAbsentLimit] = useState(10);
  const [absentClassFilter, setAbsentClassFilter] = useState('');
  const [absentSearch, setAbsentSearch] = useState('');
  const debouncedAbsentSearch = useSearchDebounce(absentSearch, 450, 3);
  const [absentLoading, setAbsentLoading] = useState(true);
  const [copiedGroupKey, setCopiedGroupKey] = useState<string | null>(null);

  const isHoliday = Boolean(dayStatus?.isHoliday);
  const dateLabel = useMemo(() => getJakartaDateLabel(), []);

  useEffect(() => {
    setAbsentPage(1);
  }, [debouncedAbsentSearch, absentClassFilter]);

  const loadAbsentStudents = useCallback(async () => {
    setAbsentLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(absentPage),
        limit: String(absentLimit),
      });
      if (absentClassFilter) params.set('class_id', absentClassFilter);
      if (debouncedAbsentSearch.trim()) params.set('search', debouncedAbsentSearch.trim());

      const json = await apiFetch<AbsentStudentsResponse>(`/api/kiosk/absent?${params.toString()}`);
      setAbsentStudents(json.students);
      setAbsentPagination(json.pagination);
      setHomeroomGroups(json.homeroomGroups);
      setAbsentClasses(json.classes);
    } catch (err) {
      console.error('Failed to load absent students:', err);
    } finally {
      setAbsentLoading(false);
    }
  }, [absentPage, absentLimit, absentClassFilter, debouncedAbsentSearch]);

  useEffect(() => {
    void loadAbsentStudents();
  }, [loadAbsentStudents]);

  // Keep absent list synchronized in real time when students tap in or attendance changes
  useEffect(() => {
    let realtimeTimer: number | undefined;
    const unsubTap = subscribeLiveTaps((tap) => {
      if (tap.action === 'check_in' && tap.status === 'success' && tap.student_id) {
        setAbsentStudents((prev) => prev.filter((s) => s.id !== tap.student_id));
      }
    });
    const unsubRealtime = subscribeAttendanceRealtime(() => {
      if (document.hidden) return;
      if (realtimeTimer) window.clearTimeout(realtimeTimer);
      realtimeTimer = window.setTimeout(() => {
        void loadAbsentStudents();
      }, 900);
    });
    return () => {
      if (realtimeTimer) window.clearTimeout(realtimeTimer);
      unsubTap();
      unsubRealtime();
    };
  }, [loadAbsentStudents]);

  const homeroomGroupMap = useMemo(() => {
    const map = new Map<string, KioskHomeroomAbsentGroup>();
    for (const group of homeroomGroups) {
      const key = group.class_id !== null ? String(group.class_id) : 'unassigned';
      map.set(key, group);
    }
    return map;
  }, [homeroomGroups]);

  const visibleHomeroomGroups = useMemo(() => {
    if (!absentClassFilter) return homeroomGroups;
    return homeroomGroups.filter((g) => String(g.class_id ?? '') === absentClassFilter);
  }, [homeroomGroups, absentClassFilter]);

  async function handleCopyWaMessage(group: KioskHomeroomAbsentGroup) {
    const key = group.class_id !== null ? String(group.class_id) : 'unassigned';
    const message = buildHomeroomWhatsAppMessage(group, schoolName, dateLabel);
    try {
      await navigator.clipboard.writeText(message);
      setCopiedGroupKey(key);
      window.setTimeout(() => {
        setCopiedGroupKey((prev) => (prev === key ? null : prev));
      }, 2200);
    } catch {
      // ignore clipboard restrictions
    }
  }

  return (
    <section className="rounded-xl border border-slate-200/90 bg-white overflow-hidden">
      {/* Section Header & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 sm:px-5 py-4 border-b border-slate-100">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600 border border-rose-100">
            <UserX className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-slate-900">
              Daftar Siswa Belum Melakukan Absensi
            </h2>
            <p className="text-xs text-slate-500 tabular-nums mt-0.5">
              {belumAbsenCount} dari {totalStudents} siswa aktif belum tercatat hadir hari ini
              {todayDate ? ` · ${todayDate}` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={absentSearch}
              onChange={(e) => setAbsentSearch(e.target.value)}
              placeholder="Cari nama / NIS..."
              className="w-44 sm:w-52 rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <select
            value={absentClassFilter}
            onChange={(e) => setAbsentClassFilter(e.target.value)}
            aria-label="Filter kelas belum absen"
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-sky-500 focus:outline-none"
          >
            <option value="">Semua Kelas</option>
            {absentClasses.map((cls) => (
              <option key={cls.id} value={cls.id}>
                {cls.class_name}
              </option>
            ))}
          </select>

          {onNavigateManual && belumAbsenCount > 0 && (
            <button
              type="button"
              onClick={onNavigateManual}
              className="rounded-lg border border-sky-200 bg-sky-50/70 hover:bg-sky-100/80 px-3 py-1.5 text-xs font-semibold text-sky-700 transition-colors whitespace-nowrap shrink-0"
            >
              Isi Absensi Manual
            </button>
          )}
        </div>
      </div>

      {/* Per-Class Homeroom Teacher WhatsApp Bar */}
      {!isHoliday && visibleHomeroomGroups.length > 0 && (
        <div className="px-4 sm:px-5 py-4 border-b border-slate-100 bg-emerald-50/40">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="text-xs font-semibold text-emerald-900">
              Konfirmasi Cepat ke Wali Kelas via WhatsApp
            </div>
            <div className="text-[11px] text-slate-500">
              Pesan otomatis memuat seluruh daftar siswa binaan di kelas yang belum absen hari ini
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {visibleHomeroomGroups.map((group) => {
              const groupKey = group.class_id !== null ? String(group.class_id) : 'unassigned';
              const waUrl = buildHomeroomWhatsAppUrl(group, schoolName, dateLabel);
              const hasPhone = Boolean(normalizeWhatsAppDigits(group.homeroom_teacher_phone || ''));
              const isCopied = copiedGroupKey === groupKey;

              return (
                <div
                  key={groupKey}
                  className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200/80 bg-white px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                      <span>{group.class_name}</span>
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span className="text-rose-600 tabular-nums">{group.absent_count} siswa</span>
                    </div>
                    <div className="text-[11px] text-slate-600 truncate mt-0.5">
                      {group.homeroom_teacher_name || 'Wali kelas belum ditetapkan'}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                      {hasPhone ? group.homeroom_teacher_phone : 'No. WA belum diatur'}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleCopyWaMessage(group)}
                      title="Salin isi pesan WhatsApp"
                      className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 p-2 text-slate-600 transition-colors"
                    >
                      {isCopied ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <a
                      href={waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      Hubungi WA
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Paginated Table of Absent Students */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/80 text-[11.5px] font-semibold text-slate-500">
              <th className="py-3 px-3 w-12 text-center">No</th>
              <th className="py-3 px-4">NIS / NISN</th>
              <th className="py-3 px-4">Nama Siswa</th>
              <th className="py-3 px-4">Kelas</th>
              <th className="py-3 px-4">Wali Kelas</th>
              <th className="py-3 px-5 text-right">Hubungi Wali Kelas</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px]">
            {absentLoading ? (
              <TableSkeletonRows rows={5} columns={6} />
            ) : isHoliday ? (
              <tr>
                <td colSpan={6} className="py-10 text-center">
                  <CalendarOff className="h-7 w-7 text-amber-400 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700">
                    Hari Libur ({dayStatus?.reason})
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Daftar siswa belum absen tidak diberlakukan pada hari libur.
                  </p>
                </td>
              </tr>
            ) : absentStudents.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-10 text-center">
                  <UserCheck className="h-7 w-7 text-emerald-500 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-800">
                    {absentSearch || absentClassFilter
                      ? 'Tidak ada siswa belum absen yang cocok dengan filter'
                      : 'Semua siswa aktif sudah melakukan absensi hari ini!'}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {absentSearch || absentClassFilter
                      ? 'Ubah kata kunci pencarian atau pilih semua kelas.'
                      : `Kehadiran tercatat ${hadirHariIni} dari ${totalStudents} siswa aktif.`}
                  </p>
                </td>
              </tr>
            ) : (
              absentStudents.map((student, idx) => {
                const groupKey = student.class_id !== null ? String(student.class_id) : 'unassigned';
                const group = homeroomGroupMap.get(groupKey) ?? {
                  class_id: student.class_id,
                  class_name: student.class_name,
                  homeroom_teacher_id: student.homeroom_teacher_id,
                  homeroom_teacher_name: student.homeroom_teacher_name,
                  homeroom_teacher_phone: student.homeroom_teacher_phone,
                  absent_count: 1,
                  students: [{ id: student.id, nisn: student.nisn, full_name: student.full_name }],
                };
                const waUrl = buildHomeroomWhatsAppUrl(group, schoolName, dateLabel);

                return (
                  <tr key={student.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                      {(absentPagination.page - 1) * absentPagination.limit + idx + 1}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {student.nisn}
                    </td>
                    <td className="py-3 px-4 font-semibold text-slate-900">{student.full_name}</td>
                    <td className="py-3 px-4 text-xs font-medium text-slate-700">{student.class_name}</td>
                    <td className="py-3 px-4">
                      <div className="text-xs font-medium text-slate-800">
                        {student.homeroom_teacher_name || (
                          <span className="text-slate-400">Belum ditetapkan</span>
                        )}
                      </div>
                      {student.homeroom_teacher_phone && (
                        <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                          {student.homeroom_teacher_phone}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-5 text-right">
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`Kirim WA ke ${group.homeroom_teacher_name || 'Wali Kelas'} berisi daftar ${group.absent_count} siswa kelas ${group.class_name} yang belum absen`}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition-colors whitespace-nowrap"
                      >
                        <MessageCircle className="h-3.5 w-3.5 text-emerald-600" />
                        Hubungi WA ({group.absent_count})
                      </a>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        meta={absentPagination}
        loading={absentLoading}
        onPageChange={setAbsentPage}
        onLimitChange={(nextLimit) => {
          setAbsentLimit(nextLimit);
          setAbsentPage(1);
        }}
        limitOptions={[5, 10, 20, 50]}
      />
    </section>
  );
}
