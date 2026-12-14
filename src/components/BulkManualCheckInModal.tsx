import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  CheckCircle2,
  Clock,
  CreditCard,
  Database,
  Loader2,
  Save,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AttendanceStatus, CardIssueReason, ClassOption, ManualRosterItem } from '../types';

type BulkCheckInScope = 'selected' | 'class' | 'all';
type ModalStep = 'configure' | 'saving' | 'done' | 'error';

interface BulkCheckInTargetsResponse {
  date: string;
  scope: 'all' | 'class';
  scopeLabel: string;
  checkInLimit: string;
  defaultCheckInTime: string;
  totalInScope: number;
  matchingCount: number;
  alreadyCheckedInCount: number;
  inactiveSkippedCount: number;
  ids: number[];
  sampleNames: string[];
}

interface BulkManualCheckInModalProps {
  open: boolean;
  date: string;
  classes: ClassOption[];
  initialClassId?: string;
  selectedStudents: ManualRosterItem[];
  onClose: () => void;
  onCompleted: (summary: {
    saved: number;
    skipped: number;
    status: AttendanceStatus;
    scopeLabel: string;
    autoDeactivated: number;
  }) => void;
}

const CHUNK_SIZE = 25;

const STATUS_CHOICES: Array<{
  value: AttendanceStatus;
  label: string;
  activeClass: string;
}> = [
  { value: 'hadir', label: 'Hadir', activeClass: 'border-emerald-600 bg-emerald-600 text-white' },
  { value: 'terlambat', label: 'Terlambat', activeClass: 'border-amber-600 bg-amber-600 text-white' },
  { value: 'izin', label: 'Izin', activeClass: 'border-sky-600 bg-sky-600 text-white' },
  { value: 'sakit', label: 'Sakit', activeClass: 'border-indigo-600 bg-indigo-600 text-white' },
  { value: 'alpa', label: 'Alpa', activeClass: 'border-rose-600 bg-rose-600 text-white' },
];

function getCurrentTimeJakartaHHMM(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hh = map.hour === '24' ? '00' : map.hour || '07';
  const mm = map.minute || '00';
  return `${hh}:${mm}`;
}

function formatDateID(dateStr: string): string {
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
}

export function BulkManualCheckInModal({
  open,
  date,
  classes,
  initialClassId = '',
  selectedStudents,
  onClose,
  onCompleted,
}: BulkManualCheckInModalProps) {
  const hasSelected = selectedStudents.length > 0;
  const [scope, setScope] = useState<BulkCheckInScope>(
    hasSelected ? 'selected' : initialClassId ? 'class' : 'all'
  );
  const [selectedClassId, setSelectedClassId] = useState<string>(
    initialClassId || (classes[0] ? String(classes[0].id) : '')
  );
  const [status, setStatus] = useState<AttendanceStatus>('hadir');
  const [checkInTime, setCheckInTime] = useState<string>(getCurrentTimeJakartaHHMM);
  const [cardReason, setCardReason] = useState<CardIssueReason>('');
  const [notes, setNotes] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);

  const [loadingTargets, setLoadingTargets] = useState(false);
  const [targetsError, setTargetsError] = useState('');
  const [remoteTargets, setRemoteTargets] = useState<BulkCheckInTargetsResponse | null>(null);
  const [checkInLimit, setCheckInLimit] = useState('07:15');

  // Database Save Progress Popup State
  const [step, setStep] = useState<ModalStep>('configure');
  const [totalToProcess, setTotalToProcess] = useState(0);
  const [processedCount, setProcessedCount] = useState(0);
  const [savedCount, setSavedCount] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [autoDeactivatedCount, setAutoDeactivatedCount] = useState(0);
  const [currentBatch, setCurrentBatch] = useState(0);
  const [totalBatches, setTotalBatches] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    if (!open) return;
    const defaultScope: BulkCheckInScope =
      selectedStudents.length > 0 ? 'selected' : initialClassId ? 'class' : 'all';
    setScope(defaultScope);
    if (initialClassId) {
      setSelectedClassId(initialClassId);
    } else if (!selectedClassId && classes[0]) {
      setSelectedClassId(String(classes[0].id));
    }
    setStatus('hadir');
    setCheckInTime(getCurrentTimeJakartaHHMM());
    setCardReason('');
    setNotes('');
    setIncludeInactive(false);
    setTargetsError('');
    setStep('configure');
    setTotalToProcess(0);
    setProcessedCount(0);
    setSavedCount(0);
    setSkippedCount(0);
    setFailedCount(0);
    setAutoDeactivatedCount(0);
    setCurrentBatch(0);
    setTotalBatches(0);
    setStatusText('');
    setSaveError('');
  }, [open, initialClassId, selectedStudents.length, classes, selectedClassId]);

  useEffect(() => {
    if (!open || step !== 'configure' || scope === 'selected') {
      return;
    }
    if (scope === 'class' && !selectedClassId) {
      setRemoteTargets(null);
      return;
    }

    let cancelled = false;
    setLoadingTargets(true);
    setTargetsError('');

    const params = new URLSearchParams({
      date,
      scope,
      include_inactive: String(includeInactive),
    });
    if (scope === 'class' && selectedClassId) {
      params.set('class_id', selectedClassId);
    }

    apiFetch<BulkCheckInTargetsResponse>(
      `/api/attendance/manual/checkin-bulk-targets?${params.toString()}`
    )
      .then((res) => {
        if (cancelled) return;
        setRemoteTargets(res);
        if (res.checkInLimit) setCheckInLimit(res.checkInLimit);
        if (res.defaultCheckInTime) setCheckInTime(res.defaultCheckInTime);
      })
      .catch((err) => {
        if (cancelled) return;
        setRemoteTargets(null);
        setTargetsError(err instanceof Error ? err.message : 'Gagal menghitung daftar target siswa.');
      })
      .finally(() => {
        if (!cancelled) setLoadingTargets(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, step, scope, selectedClassId, date, includeInactive]);

  const effectiveTarget = useMemo(() => {
    if (scope === 'selected') {
      let alreadyCheckedInCount = 0;
      let inactiveSkippedCount = 0;
      const eligible: ManualRosterItem[] = [];
      for (const s of selectedStudents) {
        if (s.log_id !== null) {
          alreadyCheckedInCount += 1;
          continue;
        }
        if (!includeInactive && !s.is_active) {
          inactiveSkippedCount += 1;
          continue;
        }
        eligible.push(s);
      }
      return {
        scopeLabel: `${selectedStudents.length} Siswa Terpilih`,
        totalInScope: selectedStudents.length,
        matchingCount: eligible.length,
        alreadyCheckedInCount,
        inactiveSkippedCount,
        ids: eligible.map((s) => s.student_id),
        sampleNames: eligible.slice(0, 5).map((s) => `${s.full_name} (${s.class_name})`),
      };
    }
    if (!remoteTargets) {
      return {
        scopeLabel: scope === 'all' ? 'Semua Siswa' : 'Kelas Terpilih',
        totalInScope: 0,
        matchingCount: 0,
        alreadyCheckedInCount: 0,
        inactiveSkippedCount: 0,
        ids: [] as number[],
        sampleNames: [] as string[],
      };
    }
    return remoteTargets;
  }, [scope, selectedStudents, includeInactive, remoteTargets]);

  if (!open) return null;

  const needsCheckInTime = status === 'hadir' || status === 'terlambat';
  const progressPercent =
    step === 'done'
      ? 100
      : totalToProcess > 0
        ? Math.min(99, Math.round((processedCount / totalToProcess) * 100))
        : 0;

  async function handleSaveBulkCheckIn() {
    const ids = effectiveTarget.ids;
    if (ids.length === 0) return;

    const batches: number[][] = [];
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      batches.push(ids.slice(i, i + CHUNK_SIZE));
    }

    setStep('saving');
    setTotalToProcess(ids.length);
    setProcessedCount(0);
    setSavedCount(0);
    setSkippedCount(0);
    setFailedCount(0);
    setAutoDeactivatedCount(0);
    setTotalBatches(batches.length);
    setCurrentBatch(1);
    setSaveError('');
    setStatusText(
      `Menyiapkan pencatatan absen masuk (${status.toUpperCase()}) untuk ${ids.length} siswa...`
    );

    let totalSaved = 0;
    let totalSkipped = 0;
    let totalFailed = 0;
    let totalAutoDeact = 0;
    let processed = 0;

    await new Promise((resolve) => window.setTimeout(resolve, 160));

    for (let idx = 0; idx < batches.length; idx++) {
      const chunk = batches[idx];
      setCurrentBatch(idx + 1);
      setStatusText(
        `Menyimpan batch ${idx + 1} dari ${batches.length} (${chunk.length} siswa) ke database...`
      );

      try {
        const res = await apiFetch<{
          saved: number;
          skipped: number;
          autoDeactivated?: number;
          message: string;
        }>('/api/attendance/manual/checkin-bulk', {
          method: 'POST',
          body: JSON.stringify({
            date,
            ids: chunk,
            status,
            check_in_time: needsCheckInTime ? checkInTime : null,
            card_issue_reason: cardReason,
            notes: notes.trim(),
          }),
        });
        totalSaved += Number(res.saved ?? 0);
        totalSkipped += Number(res.skipped ?? 0);
        totalAutoDeact += Number(res.autoDeactivated ?? 0);
      } catch (err) {
        totalFailed += chunk.length;
        setSaveError(
          err instanceof Error
            ? err.message
            : 'Sebagian data absen masuk gagal disimpan ke database.'
        );
      }

      processed += chunk.length;
      setProcessedCount(processed);
      setSavedCount(totalSaved);
      setSkippedCount(totalSkipped);
      setFailedCount(totalFailed);
      setAutoDeactivatedCount(totalAutoDeact);

      if (idx < batches.length - 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 90));
      }
    }

    if (totalFailed > 0 && totalSaved === 0) {
      setStep('error');
      setStatusText('Penyimpanan bulk absen masuk gagal.');
    } else {
      setStep('done');
      setStatusText(
        `Berhasil mencatat absen masuk (${status.toUpperCase()}) untuk ${totalSaved} siswa di database.`
      );
    }
  }

  function handleCloseFinal() {
    if (step === 'saving') return;
    if (step === 'done') {
      onCompleted({
        saved: savedCount,
        skipped: skippedCount,
        status,
        scopeLabel: effectiveTarget.scopeLabel,
        autoDeactivated: autoDeactivatedCount,
      });
    }
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-checkin-title"
        className="w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-6 py-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-700 border border-sky-200/80">
              <CalendarCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 id="bulk-checkin-title" className="text-base font-bold text-slate-900">
                Pengaturan Bulk Absen Masuk
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Catat absen masuk massal untuk siswa yang belum absen pada{' '}
                <strong className="font-semibold text-slate-700">{formatDateID(date)}</strong>.
              </p>
            </div>
          </div>
          {step !== 'saving' && (
            <button
              type="button"
              onClick={handleCloseFinal}
              aria-label="Tutup modal bulk absen masuk"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-6">
          {step === 'configure' ? (
            <div className="space-y-5">
              {/* 1. Cakupan Siswa */}
              <div className="space-y-2">
                <label className="block text-xs font-bold uppercase tracking-wide text-slate-600">
                  1. Pilih Cakupan Siswa
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={!hasSelected}
                    onClick={() => setScope('selected')}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                      scope === 'selected'
                        ? 'border-sky-500 bg-sky-50/80 text-sky-950 ring-1 ring-sky-500/30'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-bold">Siswa Terpilih</div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      {hasSelected ? `${selectedStudents.length} dicentang` : 'Belum ada centang'}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setScope('class')}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                      scope === 'class'
                        ? 'border-sky-500 bg-sky-50/80 text-sky-950 ring-1 ring-sky-500/30'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-bold">Per Kelas</div>
                    <div className="mt-0.5 text-[11px] text-slate-500">1 rombel tertentu</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setScope('all')}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                      scope === 'all'
                        ? 'border-sky-500 bg-sky-50/80 text-sky-950 ring-1 ring-sky-500/30'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-bold">Semua Siswa</div>
                    <div className="mt-0.5 text-[11px] text-slate-500">Seluruh kelas</div>
                  </button>
                </div>

                {scope === 'class' && (
                  <div className="pt-1">
                    <select
                      value={selectedClassId}
                      onChange={(e) => setSelectedClassId(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:outline-none"
                    >
                      {classes.length === 0 ? (
                        <option value="">Belum ada data kelas</option>
                      ) : (
                        classes.map((cls) => (
                          <option key={cls.id} value={cls.id}>
                            {cls.class_name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                )}
              </div>

              {/* 2. Status Absensi & Jam Masuk */}
              <div className="space-y-2.5">
                <label className="block text-xs font-bold uppercase tracking-wide text-slate-600">
                  2. Status &amp; Jam Absen Masuk
                </label>
                <div className="flex flex-wrap gap-2">
                  {STATUS_CHOICES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setStatus(opt.value)}
                      className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors ${
                        status === opt.value
                          ? opt.activeClass
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {needsCheckInTime && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label
                        htmlFor="bulk-checkin-time"
                        className="block text-[11.5px] font-semibold text-slate-600 mb-1"
                      >
                        Jam Masuk (WIB)
                      </label>
                      <div className="relative">
                        <Clock className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          id="bulk-checkin-time"
                          type="time"
                          value={checkInTime}
                          onChange={(e) => setCheckInTime(e.target.value)}
                          className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs font-mono font-semibold text-slate-800 focus:border-sky-500 focus:outline-none"
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">
                        Batas jam masuk sekolah: <strong className="font-mono">{checkInLimit} WIB</strong>
                      </p>
                    </div>

                    <div>
                      <label
                        htmlFor="bulk-checkin-reason"
                        className="block text-[11.5px] font-semibold text-slate-600 mb-1"
                      >
                        Keterangan Tidak Tap RFID
                      </label>
                      <div className="relative">
                        <CreditCard className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <select
                          id="bulk-checkin-reason"
                          value={cardReason}
                          onChange={(e) => setCardReason(e.target.value as CardIssueReason)}
                          className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs font-medium text-slate-800 focus:border-sky-500 focus:outline-none"
                        >
                          <option value="">Normal / Tanpa keterangan</option>
                          <option value="kartu_ketinggalan">Kartu ketinggalan (+1 hitungan)</option>
                          <option value="kartu_hilang">Kartu hilang</option>
                        </select>
                      </div>
                      {cardReason === 'kartu_ketinggalan' && (
                        <p className="mt-1 text-[11px] text-amber-700 font-medium">
                          Perhatian: 3x kartu ketinggalan menonaktifkan akun siswa otomatis.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="bulk-checkin-notes"
                    className="block text-[11.5px] font-semibold text-slate-600 mb-1"
                  >
                    Catatan Tambahan (Opsional)
                  </label>
                  <input
                    id="bulk-checkin-notes"
                    type="text"
                    maxLength={200}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Contoh: Absen masuk masal (kegiatan sekolah / mesin RFID maintenance)"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
                  />
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none pt-1">
                  <input
                    type="checkbox"
                    checked={includeInactive}
                    onChange={(e) => setIncludeInactive(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span>Sertakan siswa berstatus akun Nonaktif</span>
                </label>
              </div>

              {/* 3. Live Target Preview */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/75 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-800">
                    <Users className="h-4 w-4 text-sky-600" />
                    <span>Ringkasan Target ({effectiveTarget.scopeLabel})</span>
                  </div>
                  {loadingTargets && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Menghitung...
                    </span>
                  )}
                </div>

                {targetsError ? (
                  <p className="text-xs font-medium text-rose-700">{targetsError}</p>
                ) : (
                  <>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-2">
                        <div className="text-base font-extrabold text-emerald-700 tabular-nums">
                          {effectiveTarget.matchingCount}
                        </div>
                        <div className="text-[11px] font-medium text-emerald-900">Akan Dicatat</div>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                        <div className="text-base font-extrabold text-slate-700 tabular-nums">
                          {effectiveTarget.alreadyCheckedInCount}
                        </div>
                        <div className="text-[11px] font-medium text-slate-500">Sudah Absen (Lewati)</div>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                        <div className="text-base font-extrabold text-slate-700 tabular-nums">
                          {effectiveTarget.inactiveSkippedCount}
                        </div>
                        <div className="text-[11px] font-medium text-slate-500">Nonaktif (Lewati)</div>
                      </div>
                    </div>

                    {effectiveTarget.sampleNames.length > 0 && (
                      <p className="text-[11.5px] text-slate-600 leading-relaxed">
                        <span className="font-semibold text-slate-700">Contoh siswa:</span>{' '}
                        {effectiveTarget.sampleNames.join(', ')}
                        {effectiveTarget.matchingCount > effectiveTarget.sampleNames.length
                          ? ` dan ${effectiveTarget.matchingCount - effectiveTarget.sampleNames.length} siswa lainnya.`
                          : '.'}
                      </p>
                    )}

                    <div className="flex items-start gap-2 rounded-lg border border-sky-200/80 bg-sky-50/70 px-3 py-2 text-[11px] text-sky-900">
                      <ShieldCheck className="h-3.5 w-3.5 text-sky-600 shrink-0 mt-0.5" />
                      <span>
                        Riwayat siswa yang sudah melakukan absen masuk (RFID maupun manual) pada tanggal ini <strong>tidak akan tertimpa</strong> dan otomatis dilewati.
                      </span>
                    </div>
                  </>
                )}
              </div>

              {/* Footer Actions */}
              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-700 transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={loadingTargets || effectiveTarget.matchingCount === 0}
                  onClick={() => void handleSaveBulkCheckIn()}
                  className="inline-flex items-center gap-2 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed px-5 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors"
                >
                  <Save className="h-4 w-4 shrink-0" />
                  <span>
                    Simpan Bulk Absen Masuk ({effectiveTarget.matchingCount} Siswa)
                  </span>
                </button>
              </div>
            </div>
          ) : (
            /* Animated Database Save Progress Popup */
            <div className="py-4 space-y-5 text-center">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-slate-200 bg-slate-50">
                {step === 'saving' ? (
                  <div className="relative flex items-center justify-center">
                    <Database className="h-7 w-7 text-sky-600" />
                    <Loader2 className="h-12 w-12 text-sky-500 animate-spin absolute" />
                  </div>
                ) : step === 'done' ? (
                  <CheckCircle2 className="h-9 w-9 text-emerald-600" />
                ) : (
                  <AlertTriangle className="h-9 w-9 text-rose-600" />
                )}
              </div>

              <div className="space-y-1">
                <h3 className="text-base font-bold text-slate-900">
                  {step === 'saving'
                    ? 'Menyimpan Bulk Absen Masuk ke Database...'
                    : step === 'done'
                      ? 'Penyimpanan Bulk Absen Masuk Selesai'
                      : 'Penyimpanan Gagal'}
                </h3>
                <p className="text-xs text-slate-600 max-w-md mx-auto leading-relaxed">
                  {statusText}
                </p>
              </div>

              {/* Progress Bar */}
              <div className="max-w-md mx-auto space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold tabular-nums">
                  <span className="text-slate-600">
                    Batch {currentBatch} / {Math.max(1, totalBatches)}
                  </span>
                  <span className="font-mono text-sky-700">{progressPercent}%</span>
                </div>
                <div className="h-3 w-full rounded-full bg-slate-100 overflow-hidden border border-slate-200/80">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      step === 'error'
                        ? 'bg-rose-500'
                        : step === 'done'
                          ? 'bg-emerald-500'
                          : 'bg-gradient-to-r from-sky-500 via-blue-500 to-emerald-500 animate-pulse'
                    }`}
                    style={{ width: `${Math.max(4, progressPercent)}%` }}
                  />
                </div>
              </div>

              {/* Counters */}
              <div className="grid grid-cols-3 gap-2.5 max-w-md mx-auto text-center">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2.5">
                  <div className="text-lg font-extrabold text-emerald-700 tabular-nums">
                    {savedCount}
                  </div>
                  <div className="text-[11px] font-semibold text-emerald-900">Tersimpan</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
                  <div className="text-lg font-extrabold text-slate-700 tabular-nums">
                    {skippedCount}
                  </div>
                  <div className="text-[11px] font-semibold text-slate-600">Dilewati</div>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2.5">
                  <div className="text-lg font-extrabold text-rose-700 tabular-nums">
                    {failedCount}
                  </div>
                  <div className="text-[11px] font-semibold text-rose-900">Gagal</div>
                </div>
              </div>

              {autoDeactivatedCount > 0 && (
                <div className="max-w-md mx-auto rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                  <strong>{autoDeactivatedCount} siswa</strong> dinonaktifkan otomatis karena mencapai 3x keterangan kartu ketinggalan.
                </div>
              )}

              {saveError && (
                <div className="max-w-md mx-auto rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
                  {saveError}
                </div>
              )}

              {step !== 'saving' && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={handleCloseFinal}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 hover:bg-slate-800 px-6 py-2.5 text-xs font-semibold text-white transition-colors"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    <span>{step === 'done' ? 'Selesai & Muat Ulang Daftar' : 'Tutup'}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
