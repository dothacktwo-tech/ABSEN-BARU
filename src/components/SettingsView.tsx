import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarOff,
  Check,
  Clock,
  Copy,
  Download,
  HardDriveDownload,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, downloadBackupJson } from '../lib/api';
import { formatPasswordDeadlineLabel } from '../lib/appVersion';
import type { AppSettings, HolidayItem } from '../types';
import { ConfirmModal } from './ConfirmModal';
import { SettingsSkeleton } from './Skeleton';

export interface SchoolSettingsMeta {
  school_name: string;
  school_address?: string;
  created_by?: string;
  student_idle_timeout_minutes?: number;
}

interface SettingsViewProps {
  onSettingsUpdated: (meta: SchoolSettingsMeta) => void;
}

interface ParsedBackupPreview {
  filename: string;
  exportedAt: string;
  schoolName: string;
  appVersion: string;
  counts: {
    classes: number;
    students: number;
    attendance: number;
    holidays: number;
    announcements: number;
    hasSettings: boolean;
  };
  payload: Record<string, unknown>;
}

const IDLE_PRESETS = [5, 10, 15, 30, 60] as const;

const PW_DEADLINE_PRESETS: ReadonlyArray<{ hours: number; label: string }> = [
  { hours: 24, label: '24 Jam (1 Hari)' },
  { hours: 48, label: '48 Jam (2 Hari)' },
  { hours: 72, label: '72 Jam (3 Hari)' },
  { hours: 168, label: '7 Hari (168 Jam)' },
  { hours: 336, label: '14 Hari (336 Jam)' },
];

const WEEKDAYS: Array<{ day: number; label: string }> = [
  { day: 1, label: 'Senin' },
  { day: 2, label: 'Selasa' },
  { day: 3, label: 'Rabu' },
  { day: 4, label: 'Kamis' },
  { day: 5, label: 'Jumat' },
  { day: 6, label: 'Sabtu' },
  { day: 0, label: 'Minggu' },
];

const CATEGORY_LABEL: Record<HolidayItem['category'], string> = {
  dapodik: 'Jadwal Dapodik',
  nasional: 'Libur Nasional',
  sekolah: 'Libur Sekolah',
};

export function SettingsView({ onSettingsUpdated }: SettingsViewProps) {
  const [schoolName, setSchoolName] = useState('SMAN 1 Lumbung');
  const [schoolAddress, setSchoolAddress] = useState(
    'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258'
  );
  const [createdBy, setCreatedBy] = useState('Tim IT Sekolah');
  const [checkInLimit, setCheckInLimit] = useState('07:15');
  const [checkOutStart, setCheckOutStart] = useState('14:00');
  const [schoolDays, setSchoolDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [studentIdleEnabled, setStudentIdleEnabled] = useState(true);
  const [studentIdleMinutes, setStudentIdleMinutes] = useState(15);
  const [pwDeadlineEnabled, setPwDeadlineEnabled] = useState(true);
  const [pwDeadlineHours, setPwDeadlineHours] = useState(48);
  const [holidays, setHolidays] = useState<HolidayItem[]>([]);
  const [deviceToken, setDeviceToken] = useState('');
  const [tokenFromEnv, setTokenFromEnv] = useState(false);

  // Add Holiday form state
  const [holidayDate, setHolidayDate] = useState('');
  const [holidayName, setHolidayName] = useState('');
  const [holidayCategory, setHolidayCategory] = useState<HolidayItem['category']>('dapodik');
  const [addingHoliday, setAddingHoliday] = useState(false);

  // Delete Holiday confirm modal
  const [deleteTarget, setDeleteTarget] = useState<HolidayItem | null>(null);
  const [deletingHoliday, setDeletingHoliday] = useState(false);

  // Backup & Restore state
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [backupNotice, setBackupNotice] = useState('');
  const [backupError, setBackupError] = useState('');
  const [restorePreview, setRestorePreview] = useState<ParsedBackupPreview | null>(null);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<AppSettings>('/api/settings');
      setSchoolName(res.school_name);
      setSchoolAddress(
        res.school_address ??
          'Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258'
      );
      setCreatedBy(res.created_by ?? 'Tim IT Sekolah');
      setCheckInLimit(res.check_in_limit);
      setCheckOutStart(res.check_out_start);
      setSchoolDays(Array.isArray(res.school_days) ? res.school_days : [1, 2, 3, 4, 5]);
      const idleMin =
        typeof res.student_idle_timeout_minutes === 'number' &&
        Number.isFinite(res.student_idle_timeout_minutes)
          ? res.student_idle_timeout_minutes
          : 15;
      setStudentIdleEnabled(idleMin > 0);
      setStudentIdleMinutes(idleMin > 0 ? idleMin : 15);
      const pwHours =
        typeof res.password_change_deadline_hours === 'number' &&
        Number.isFinite(res.password_change_deadline_hours)
          ? res.password_change_deadline_hours
          : 48;
      setPwDeadlineEnabled(pwHours > 0);
      setPwDeadlineHours(pwHours > 0 ? pwHours : 48);
      setHolidays(Array.isArray(res.holidays) ? res.holidays : []);
      setDeviceToken(res.device_token || '');
      setTokenFromEnv(Boolean(res.token_from_env));
    } catch (err) {
      console.error('Failed to load settings:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  function toggleSchoolDay(day: number) {
    setSchoolDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
    );
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage('');
    setError('');
    const effectiveIdleMinutes = studentIdleEnabled
      ? Math.min(180, Math.max(1, Math.round(Number(studentIdleMinutes) || 15)))
      : 0;
    const effectivePwDeadlineHours = pwDeadlineEnabled
      ? Math.min(720, Math.max(1, Math.round(Number(pwDeadlineHours) || 48)))
      : 0;
    try {
      const res = await apiFetch<AppSettings>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          school_name: schoolName.trim(),
          school_address: schoolAddress.trim(),
          created_by: createdBy.trim(),
          check_in_limit: checkInLimit,
          check_out_start: checkOutStart,
          school_days: schoolDays,
          student_idle_timeout_minutes: effectiveIdleMinutes,
          password_change_deadline_hours: effectivePwDeadlineHours,
        }),
      });
      onSettingsUpdated({
        school_name: res.school_name,
        school_address: res.school_address,
        created_by: res.created_by,
        student_idle_timeout_minutes: res.student_idle_timeout_minutes ?? effectiveIdleMinutes,
      });
      setMessage(
        'Pengaturan identitas sekolah, jam absensi, jadwal Dapodik, batas sesi siswa, dan batas ganti password awal berhasil disimpan.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDownloadBackup() {
    setDownloadingBackup(true);
    setBackupNotice('');
    setBackupError('');
    try {
      const result = await downloadBackupJson();
      const c = result.counts;
      setBackupNotice(
        `Backup berhasil diunduh (${result.filename}) — ${c.classes ?? 0} kelas, ${c.students ?? 0} siswa, ${c.attendance ?? 0} absensi, ${c.holidays ?? 0} hari libur, ${c.announcements ?? 0} pengumuman.`
      );
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Gagal membuat file backup data.');
    } finally {
      setDownloadingBackup(false);
    }
  }

  async function handleBackupFilePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupError('');
    setBackupNotice('');
    if (file.size > 25 * 1024 * 1024) {
      setBackupError('Ukuran file backup melebihi batas 25 MB.');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const dataObj = parsed?.data as Record<string, unknown> | undefined;
      if (!dataObj || typeof dataObj !== 'object' || Array.isArray(dataObj)) {
        setBackupError('File JSON tidak sesuai format backup SiAbsen RFID.');
        return;
      }
      setRestorePreview({
        filename: file.name,
        exportedAt: typeof parsed.exported_at === 'string' ? parsed.exported_at : '-',
        schoolName: typeof parsed.school_name === 'string' ? parsed.school_name : '-',
        appVersion: typeof parsed.app_version === 'string' ? parsed.app_version : '-',
        counts: {
          classes: Array.isArray(dataObj.classes) ? dataObj.classes.length : 0,
          students: Array.isArray(dataObj.students) ? dataObj.students.length : 0,
          attendance: Array.isArray(dataObj.attendance) ? dataObj.attendance.length : 0,
          holidays: Array.isArray(dataObj.holidays) ? dataObj.holidays.length : 0,
          announcements: Array.isArray(dataObj.announcements) ? dataObj.announcements.length : 0,
          hasSettings: Boolean(dataObj.settings && typeof dataObj.settings === 'object'),
        },
        payload: parsed,
      });
    } catch {
      setBackupError('Gagal membaca file JSON. Pastikan file backup valid dan tidak rusak.');
    }
  }

  async function handleConfirmRestoreBackup() {
    if (!restorePreview) return;
    setRestoringBackup(true);
    setBackupError('');
    setBackupNotice('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        message: string;
        restored: {
          settings: number;
          classes: number;
          students: number;
          attendance: number;
          holidays: number;
          announcements: number;
        };
        warnings?: string[];
      }>('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify(restorePreview.payload),
      });
      setRestoreModalOpen(false);
      setRestorePreview(null);
      const r = res.restored;
      const warnSuffix =
        res.warnings && res.warnings.length > 0 ? ` Catatan: ${res.warnings.slice(0, 2).join('; ')}` : '';
      setBackupNotice(
        `${res.message} Dipulihkan: ${r.classes} kelas, ${r.students} siswa, ${r.attendance} absensi, ${r.holidays} hari libur, ${r.announcements} pengumuman.${warnSuffix}`
      );
      await loadSettings();
    } catch (err) {
      setRestoreModalOpen(false);
      setBackupError(err instanceof Error ? err.message : 'Gagal memulihkan data dari file backup.');
    } finally {
      setRestoringBackup(false);
    }
  }

  async function handleAddHoliday(e: React.FormEvent) {
    e.preventDefault();
    if (!holidayDate || !holidayName.trim()) return;
    setAddingHoliday(true);
    setMessage('');
    setError('');
    try {
      const created = await apiFetch<HolidayItem>('/api/holidays', {
        method: 'POST',
        body: JSON.stringify({
          date: holidayDate,
          name: holidayName.trim(),
          category: holidayCategory,
        }),
      });
      setHolidays((prev) => [...prev, created].sort((a, b) => a.date.localeCompare(b.date)));
      setHolidayDate('');
      setHolidayName('');
      setMessage(`Hari libur "${created.name}" berhasil ditambahkan ke kalender Dapodik.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambah hari libur.');
    } finally {
      setAddingHoliday(false);
    }
  }

  async function handleConfirmDeleteHoliday() {
    if (!deleteTarget) return;
    setDeletingHoliday(true);
    setError('');
    try {
      await apiFetch(`/api/holidays/${deleteTarget.id}`, { method: 'DELETE' });
      setHolidays((prev) => prev.filter((h) => h.id !== deleteTarget.id));
      setMessage(`Hari libur "${deleteTarget.name}" telah dihapus.`);
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus hari libur.');
    } finally {
      setDeletingHoliday(false);
    }
  }

  async function handleRotateToken() {
    try {
      const res = await apiFetch<{ device_token: string; token_from_env: boolean }>(
        '/api/settings/rotate-token',
        { method: 'POST' }
      );
      setDeviceToken(res.device_token);
      setTokenFromEnv(res.token_from_env);
      setMessage('Device token RFID berhasil diperbarui.');
    } catch (err) {
      console.error('Failed to rotate token:', err);
    }
  }

  const endpointUrl = `${window.location.origin}/api/rfid/tap`;
  const curlCommand = `curl -X POST "${endpointUrl}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"rfid_uid": "A1B2C3D4", "device_token": "${deviceToken || 'SECRET_KEY'}"}'`;

  async function copyCurl() {
    try {
      await navigator.clipboard.writeText(curlCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  if (loading) {
    return <SettingsSkeleton />;
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Pengaturan Absensi & Jadwal Dapodik</h1>
        <p className="mt-1 text-xs text-slate-500">
          Atur jam masuk/pulang, hari sekolah aktif Dapodik, daftar hari libur, dan integrasi API perangkat RFID.
        </p>
      </div>

      {message && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          {message}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {/* Time & Dapodik School Week Rules */}
      <form onSubmit={handleSave} className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
        <div className="space-y-4">
          <h2 className="text-sm font-bold text-slate-900">Aturan Waktu & Identitas Sekolah</h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="set-school">
                Nama Sekolah
              </label>
              <input
                id="set-school"
                type="text"
                required
                value={schoolName}
                onChange={(e) => setSchoolName(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="set-in">
                Batas Jam Masuk (WIB)
              </label>
              <input
                id="set-in"
                type="time"
                required
                value={checkInLimit}
                onChange={(e) => setCheckInLimit(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">Lewat jam ini otomatis tercatat Terlambat.</p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="set-out">
                Mulai Jam Pulang (WIB)
              </label>
              <input
                id="set-out"
                type="time"
                required
                value={checkOutStart}
                onChange={(e) => setCheckOutStart(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">Tap kedua setelah jam ini tercatat Jam Pulang.</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="set-address">
                Alamat Sekolah
              </label>
              <input
                id="set-address"
                type="text"
                maxLength={300}
                value={schoolAddress}
                onChange={(e) => setSchoolAddress(e.target.value)}
                placeholder="Jl. Raya Lumbung No. 251, Kec. Lumbung, Kab. Ciamis, Jawa Barat 46258"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">Ditampilkan pada judul dan footer halaman login.</p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="set-created-by">
                Footer Login (Created by)
              </label>
              <input
                id="set-created-by"
                type="text"
                maxLength={120}
                value={createdBy}
                onChange={(e) => setCreatedBy(e.target.value)}
                placeholder="Misal: Tim IT Sekolah"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Ditampilkan sebagai teks &ldquo;Created by ...&rdquo; pada footer halaman login.
              </p>
            </div>
          </div>
        </div>

        {/* Dapodik School Days Selector */}
        <div className="pt-5 border-t border-slate-100 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Jadwal Hari Sekolah Aktif (Dapodik)</h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Hari yang tidak dicentang dianggap libur rutin — siswa tidak perlu melakukan absensi.
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSchoolDays([1, 2, 3, 4, 5])}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  schoolDays.length === 5 && !schoolDays.includes(6) && !schoolDays.includes(0)
                    ? 'border-sky-500 bg-sky-50 text-sky-700'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                5 Hari (Senin–Jumat)
              </button>
              <button
                type="button"
                onClick={() => setSchoolDays([1, 2, 3, 4, 5, 6])}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  schoolDays.length === 6 && !schoolDays.includes(0)
                    ? 'border-sky-500 bg-sky-50 text-sky-700'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                6 Hari (Senin–Sabtu)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
            {WEEKDAYS.map((wd) => {
              const active = schoolDays.includes(wd.day);
              return (
                <button
                  key={wd.day}
                  type="button"
                  onClick={() => toggleSchoolDay(wd.day)}
                  className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${active ? 'bg-emerald-500' : 'bg-slate-300'}`}
                    aria-hidden="true"
                  />
                  {wd.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Student Idle Session Auto-Logout Setting */}
        <div className="pt-5 border-t border-slate-100 space-y-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 mt-0.5">
                <Clock className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Batas Waktu Sesi Login Siswa (Auto-Logout Tidak Aktif)
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                  Tutup sesi login siswa secara otomatis jika tidak ada aktivitas selama durasi tertentu agar akun tetap aman di perangkat bersama.
                </p>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={studentIdleEnabled}
                onChange={(e) => setStudentIdleEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>{studentIdleEnabled ? 'Aktif' : 'Nonaktif'}</span>
            </label>
          </div>

          {studentIdleEnabled ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-1.5">
                {IDLE_PRESETS.map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => setStudentIdleMinutes(mins)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                      studentIdleMinutes === mins
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {mins} Menit
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs font-semibold text-slate-700" htmlFor="set-idle-min">
                  Durasi Kustom:
                </label>
                <input
                  id="set-idle-min"
                  type="number"
                  min={1}
                  max={180}
                  value={studentIdleMinutes}
                  onChange={(e) =>
                    setStudentIdleMinutes(
                      Math.min(180, Math.max(1, Number.parseInt(e.target.value || '1', 10) || 1))
                    )
                  }
                  className="w-20 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-center font-mono text-xs font-bold text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
                <span className="text-xs text-slate-500">menit</span>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
              Auto-logout tidak aktif. Sesi siswa akan tetap terbuka sampai siswa menekan tombol Keluar.
            </div>
          )}
        </div>

        {/* Student Default-Password Change Deadline & Auto-Deactivation Setting */}
        <div className="pt-5 border-t border-slate-100 space-y-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 mt-0.5">
                <KeyRound className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Batas Waktu Ganti Password Awal &amp; Nonaktif Otomatis Siswa
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                  Atur batas waktu bagi siswa yang masih memakai password bawaan (NISN) sejak login pertama sebelum akun dinonaktifkan otomatis oleh sistem.
                </p>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={pwDeadlineEnabled}
                onChange={(e) => setPwDeadlineEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              <span>{pwDeadlineEnabled ? 'Aktif' : 'Nonaktif'}</span>
            </label>
          </div>

          {pwDeadlineEnabled ? (
            <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {PW_DEADLINE_PRESETS.map((preset) => (
                    <button
                      key={preset.hours}
                      type="button"
                      onClick={() => setPwDeadlineHours(preset.hours)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                        pwDeadlineHours === preset.hours
                          ? 'border-amber-500 bg-amber-100/80 text-amber-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <label className="text-xs font-semibold text-slate-700" htmlFor="set-pw-deadline-hrs">
                    Durasi Kustom:
                  </label>
                  <input
                    id="set-pw-deadline-hrs"
                    type="number"
                    min={1}
                    max={720}
                    value={pwDeadlineHours}
                    onChange={(e) =>
                      setPwDeadlineHours(
                        Math.min(720, Math.max(1, Number.parseInt(e.target.value || '1', 10) || 1))
                      )
                    }
                    className="w-20 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-center font-mono text-xs font-bold text-slate-900 focus:border-amber-500 focus:outline-none"
                  />
                  <span className="text-xs text-slate-500">jam</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-amber-200/60 text-[11.5px] text-amber-900">
                <span>
                  Batas aktif saat ini: <strong>{formatPasswordDeadlineLabel(pwDeadlineHours)}</strong> sejak login perdana siswa.
                </span>
                <span className="text-amber-700">Maksimal 720 jam (30 hari)</span>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
              Nonaktif otomatis dimatikan. Akun siswa yang belum mengganti password awal tidak akan dinonaktifkan otomatis oleh sistem.
            </div>
          )}
        </div>

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0EA5E9] hover:bg-sky-600 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white transition-colors"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Menyimpan...' : 'Simpan Pengaturan & Jadwal'}
          </button>
        </div>
      </form>

      {/* Dapodik Holidays Calendar */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
            <CalendarOff className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Daftar Hari Libur Kalender Pendidikan / Dapodik</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Pada tanggal libur yang terdaftar di bawah ini, sistem menonaktifkan pencatatan absensi RFID dan tidak menghitung siswa sebagai Alpa/Belum Absen.
            </p>
          </div>
        </div>

        <form onSubmit={handleAddHoliday} className="grid grid-cols-1 sm:grid-cols-12 gap-3 bg-slate-50/70 border border-slate-200 rounded-xl p-4">
          <div className="sm:col-span-3">
            <label className="block text-[11px] font-semibold text-slate-600 mb-1" htmlFor="hol-date">
              Tanggal Libur
            </label>
            <input
              id="hol-date"
              type="date"
              required
              value={holidayDate}
              onChange={(e) => setHolidayDate(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-4">
            <label className="block text-[11px] font-semibold text-slate-600 mb-1" htmlFor="hol-name">
              Nama / Keterangan Libur
            </label>
            <input
              id="hol-name"
              type="text"
              required
              value={holidayName}
              onChange={(e) => setHolidayName(e.target.value)}
              placeholder="Misal: Libur Semester Ganjil Dapodik"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="block text-[11px] font-semibold text-slate-600 mb-1" htmlFor="hol-cat">
              Kategori
            </label>
            <select
              id="hol-cat"
              value={holidayCategory}
              onChange={(e) => setHolidayCategory(e.target.value as HolidayItem['category'])}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
            >
              <option value="dapodik">Jadwal Dapodik</option>
              <option value="nasional">Libur Nasional</option>
              <option value="sekolah">Libur Sekolah</option>
            </select>
          </div>
          <div className="sm:col-span-2 flex items-end">
            <button
              type="submit"
              disabled={addingHoliday}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 px-3 py-2 text-xs font-semibold text-white transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              {addingHoliday ? '...' : 'Tambah'}
            </button>
          </div>
        </form>

        <div className="rounded-xl border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-semibold text-slate-500">
                <th className="py-2.5 px-3 w-12 text-center">No</th>
                <th className="py-2.5 px-4">Tanggal</th>
                <th className="py-2.5 px-4">Keterangan Hari Libur</th>
                <th className="py-2.5 px-4">Kategori</th>
                <th className="py-2.5 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {holidays.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-xs text-slate-500">
                    Belum ada tanggal hari libur khusus yang terdaftar.
                  </td>
                </tr>
              ) : (
                holidays.map((h, idx) => (
                  <tr key={h.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                      {idx + 1}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs font-semibold text-slate-800 tabular-nums whitespace-nowrap">
                      {h.date}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">{h.name}</td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <span className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                        {CATEGORY_LABEL[h.category] || h.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(h)}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 transition-colors whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                        <span>Hapus</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          </div>
        </div>
      </section>

      {/* Backup & Restore Full Data (Admin-Only) */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <HardDriveDownload className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Backup &amp; Pulihkan Data Aplikasi
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                Unduh cadangan lengkap (kelas, siswa, riwayat absensi, hari libur, pengumuman, dan pengaturan) dalam format <span className="font-mono">.json</span> atau pulihkan kembali dengan aman tanpa mereset password kustom siswa.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 shrink-0">
            <ShieldCheck className="h-3.5 w-3.5" />
            Password Siswa Aman
          </span>
        </div>

        {backupNotice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800 leading-relaxed">
            {backupNotice}
          </div>
        )}

        {backupError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700 leading-relaxed">
            {backupError}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Export Backup Card */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col justify-between gap-4">
            <div>
              <h3 className="text-xs font-bold text-slate-900">1. Unduh Backup Data Lengkap</h3>
              <p className="mt-1 text-[11.5px] text-slate-600 leading-relaxed">
                Menyimpan salinan seluruh data sekolah ke perangkat Anda. File backup tidak menyertakan hash kata sandi sehingga aman disimpan sebagai arsip.
              </p>
            </div>
            <button
              type="button"
              disabled={downloadingBackup}
              onClick={() => void handleDownloadBackup()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2.5 text-xs font-semibold text-white transition-colors"
            >
              {downloadingBackup ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Menyiapkan Backup...</span>
                </>
              ) : (
                <>
                  <Download className="h-4 w-4" />
                  <span>Unduh Backup (.json)</span>
                </>
              )}
            </button>
          </div>

          {/* Restore Backup Card */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col justify-between gap-4">
            <div>
              <h3 className="text-xs font-bold text-slate-900">2. Pulihkan dari File Backup</h3>
              <p className="mt-1 text-[11.5px] text-slate-600 leading-relaxed">
                Pilih file <span className="font-mono">.json</span> hasil backup untuk memulihkan kelas, siswa, absensi, hari libur, pengumuman, dan pengaturan.
              </p>
            </div>
            <input
              ref={restoreInputRef}
              type="file"
              accept="application/json,.json"
              onChange={(e) => void handleBackupFilePicked(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={restoringBackup}
              onClick={() => restoreInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-60 px-4 py-2.5 text-xs font-semibold text-slate-800 transition-colors"
            >
              <Upload className="h-4 w-4 text-sky-600" />
              <span>Pilih File Backup (.json)</span>
            </button>
          </div>
        </div>

        {restorePreview && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-amber-950">
                  Pratinjau File Backup: <span className="font-mono">{restorePreview.filename}</span>
                </div>
                <div className="text-[11px] text-amber-800 mt-0.5">
                  Sekolah: <strong>{restorePreview.schoolName}</strong> · Versi: <strong>v{restorePreview.appVersion}</strong>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRestorePreview(null)}
                className="text-xs font-semibold text-amber-800 hover:text-amber-950"
              >
                Batal Pilih
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 text-center">
              <div className="rounded-lg border border-amber-200/80 bg-white p-2">
                <div className="text-[10.5px] text-slate-500">Kelas</div>
                <div className="text-sm font-bold text-slate-900 tabular-nums">{restorePreview.counts.classes}</div>
              </div>
              <div className="rounded-lg border border-amber-200/80 bg-white p-2">
                <div className="text-[10.5px] text-slate-500">Siswa</div>
                <div className="text-sm font-bold text-slate-900 tabular-nums">{restorePreview.counts.students}</div>
              </div>
              <div className="rounded-lg border border-amber-200/80 bg-white p-2">
                <div className="text-[10.5px] text-slate-500">Absensi</div>
                <div className="text-sm font-bold text-slate-900 tabular-nums">{restorePreview.counts.attendance}</div>
              </div>
              <div className="rounded-lg border border-amber-200/80 bg-white p-2">
                <div className="text-[10.5px] text-slate-500">Hari Libur</div>
                <div className="text-sm font-bold text-slate-900 tabular-nums">{restorePreview.counts.holidays}</div>
              </div>
              <div className="rounded-lg border border-amber-200/80 bg-white p-2">
                <div className="text-[10.5px] text-slate-500">Pengumuman</div>
                <div className="text-sm font-bold text-slate-900 tabular-nums">{restorePreview.counts.announcements}</div>
              </div>
              <div className="rounded-lg border border-amber-200/80 bg-white p-2">
                <div className="text-[10.5px] text-slate-500">Pengaturan</div>
                <div className="text-sm font-bold text-slate-900">{restorePreview.counts.hasSettings ? 'Ada' : '-'}</div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={restoringBackup}
                onClick={() => setRestoreModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white transition-colors"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Pulihkan Data Backup Ini</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Hardware API Token & cURL Integration */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-bold text-slate-900">Integrasi API Perangkat RFID Reader</h2>
          </div>
          {!tokenFromEnv && (
            <button
              type="button"
              onClick={() => void handleRotateToken()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Regenerate Token
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="font-semibold text-slate-600 mb-1">Endpoint URL</div>
            <div className="font-mono text-slate-900 break-all">POST {endpointUrl}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="font-semibold text-slate-600 mb-1">Active Device Token</div>
            <div className="font-mono text-slate-900 break-all">{deviceToken}</div>
          </div>
        </div>

        <div className="relative">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-semibold text-slate-700">Contoh Pengujian cURL</span>
            <button
              type="button"
              onClick={() => void copyCurl()}
              className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:text-sky-700"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Tersalin' : 'Salin cURL'}
            </button>
          </div>
          <pre className="rounded-lg bg-slate-900 text-slate-100 p-4 text-xs font-mono overflow-x-auto leading-relaxed">
            {curlCommand}
          </pre>
        </div>
      </section>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Hapus Hari Libur?"
        description={
          deleteTarget
            ? `Tanggal ${deleteTarget.date} (${deleteTarget.name}) akan dihapus dari daftar libur dan kembali dihitung sebagai hari efektif jika termasuk jadwal sekolah.`
            : ''
        }
        confirmLabel="Ya, Hapus"
        loading={deletingHoliday}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDeleteHoliday()}
      />

      <ConfirmModal
        open={restoreModalOpen && Boolean(restorePreview)}
        tone="warning"
        title="Pulihkan Data dari File Backup?"
        description={
          restorePreview
            ? `Data dari "${restorePreview.filename}" akan digabungkan/diperbarui ke database. Password kustom siswa yang sudah berubah tidak akan di-reset.`
            : ''
        }
        details={
          restorePreview
            ? [
                `${restorePreview.counts.classes} data kelas & ${restorePreview.counts.students} data siswa`,
                `${restorePreview.counts.attendance} baris riwayat absensi`,
                `${restorePreview.counts.holidays} hari libur & ${restorePreview.counts.announcements} pengumuman`,
              ]
            : undefined
        }
        confirmLabel="Ya, Pulihkan Data"
        loadingLabel="Memulihkan Data..."
        loading={restoringBackup}
        onCancel={() => setRestoreModalOpen(false)}
        onConfirm={() => void handleConfirmRestoreBackup()}
      />
    </div>
  );
}
