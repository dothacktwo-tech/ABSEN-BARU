import { useCallback, useEffect, useState } from 'react';
import { CalendarOff, Check, Copy, Plus, RefreshCw, Save, Terminal, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AppSettings, HolidayItem } from '../types';
import { ConfirmModal } from './ConfirmModal';
import { SettingsSkeleton } from './Skeleton';

export interface SchoolSettingsMeta {
  school_name: string;
  school_address?: string;
  created_by?: string;
}

interface SettingsViewProps {
  onSettingsUpdated: (meta: SchoolSettingsMeta) => void;
}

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
        }),
      });
      onSettingsUpdated({
        school_name: res.school_name,
        school_address: res.school_address,
        created_by: res.created_by,
      });
      setMessage('Pengaturan identitas sekolah, jam absensi, dan jadwal Dapodik berhasil disimpan.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.');
    } finally {
      setSaving(false);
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
    </div>
  );
}
