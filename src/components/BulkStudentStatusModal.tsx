import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Loader2,
  Power,
  Save,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { ClassOption, StudentItem } from '../types';

type BulkStatusScope = 'selected' | 'class' | 'all';
type ModalStep = 'configure' | 'saving' | 'done' | 'error';

interface BulkTargetsResponse {
  scope: 'all' | 'class';
  scopeLabel: string;
  totalInScope: number;
  matchingCount: number;
  alreadyTargetCount: number;
  ids: number[];
  sampleNames: string[];
}

interface BulkStudentStatusModalProps {
  open: boolean;
  classes: ClassOption[];
  selectedStudents: StudentItem[];
  initialScope?: BulkStatusScope;
  initialTargetActive?: boolean;
  onClose: () => void;
  onCompleted: (summary: { updated: number; isActive: boolean; scopeLabel: string }) => void;
}

const CHUNK_SIZE = 25;

export function BulkStudentStatusModal({
  open,
  classes,
  selectedStudents,
  initialScope,
  initialTargetActive = true,
  onClose,
  onCompleted,
}: BulkStudentStatusModalProps) {
  const hasSelected = selectedStudents.length > 0;
  const [scope, setScope] = useState<BulkStatusScope>(
    initialScope ?? (hasSelected ? 'selected' : 'class')
  );
  const [selectedClassId, setSelectedClassId] = useState<string>(classes[0] ? String(classes[0].id) : '');
  const [targetActive, setTargetActive] = useState<boolean>(initialTargetActive);
  const [reason, setReason] = useState('Dinonaktifkan secara masal oleh Administrator');

  const [loadingTargets, setLoadingTargets] = useState(false);
  const [targetsError, setTargetsError] = useState('');
  const [remoteTargets, setRemoteTargets] = useState<BulkTargetsResponse | null>(null);

  // Database Save Progress Popup State
  const [step, setStep] = useState<ModalStep>('configure');
  const [totalToProcess, setTotalToProcess] = useState(0);
  const [processedCount, setProcessedCount] = useState(0);
  const [updatedCount, setUpdatedCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [currentBatch, setCurrentBatch] = useState(0);
  const [totalBatches, setTotalBatches] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [saveError, setSaveError] = useState('');

  // Reset modal state whenever opened
  useEffect(() => {
    if (!open) return;
    const defaultScope: BulkStatusScope =
      initialScope ?? (selectedStudents.length > 0 ? 'selected' : classes.length > 0 ? 'class' : 'all');
    setScope(defaultScope);
    if (!selectedClassId && classes[0]) {
      setSelectedClassId(String(classes[0].id));
    }
    setTargetActive(initialTargetActive);
    setReason('Dinonaktifkan secara masal oleh Administrator');
    setTargetsError('');
    setStep('configure');
    setTotalToProcess(0);
    setProcessedCount(0);
    setUpdatedCount(0);
    setFailedCount(0);
    setCurrentBatch(0);
    setTotalBatches(0);
    setStatusText('');
    setSaveError('');
  }, [open, initialScope, initialTargetActive, selectedStudents.length, classes, selectedClassId]);

  // Load remote target preview whenever scope is 'all' or 'class'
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
      scope,
      target_active: String(targetActive),
    });
    if (scope === 'class' && selectedClassId) {
      params.set('class_id', selectedClassId);
    }

    apiFetch<BulkTargetsResponse>(`/api/students/bulk-status-targets?${params.toString()}`)
      .then((res) => {
        if (!cancelled) {
          setRemoteTargets(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setRemoteTargets(null);
          setTargetsError(err instanceof Error ? err.message : 'Gagal menghitung target siswa.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingTargets(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, step, scope, selectedClassId, targetActive]);

  const effectiveTarget = useMemo(() => {
    if (scope === 'selected') {
      const matching = selectedStudents.filter((s) => (s.is_active !== false) !== targetActive);
      return {
        scopeLabel: `${selectedStudents.length} Siswa Terpilih`,
        totalInScope: selectedStudents.length,
        matchingCount: matching.length,
        alreadyTargetCount: selectedStudents.length - matching.length,
        ids: matching.map((s) => s.id),
        sampleNames: matching.slice(0, 5).map((s) => `${s.full_name} (${s.class_name})`),
      };
    }
    if (!remoteTargets) {
      return {
        scopeLabel: scope === 'all' ? 'Semua Siswa' : 'Kelas Terpilih',
        totalInScope: 0,
        matchingCount: 0,
        alreadyTargetCount: 0,
        ids: [] as number[],
        sampleNames: [] as string[],
      };
    }
    return remoteTargets;
  }, [scope, selectedStudents, targetActive, remoteTargets]);

  if (!open) return null;

  const progressPercent =
    step === 'done'
      ? 100
      : totalToProcess > 0
        ? Math.min(99, Math.round((processedCount / totalToProcess) * 100))
        : 0;

  async function handleSaveToDatabase() {
    const ids = effectiveTarget.ids;
    if (ids.length === 0) return;

    const batches: number[][] = [];
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      batches.push(ids.slice(i, i + CHUNK_SIZE));
    }

    setStep('saving');
    setTotalToProcess(ids.length);
    setProcessedCount(0);
    setUpdatedCount(0);
    setFailedCount(0);
    setTotalBatches(batches.length);
    setCurrentBatch(1);
    setSaveError('');
    setStatusText(
      `Menghubungkan ke database untuk ${targetActive ? 'mengaktifkan' : 'menonaktifkan'} ${ids.length} siswa...`
    );

    let totalUpdated = 0;
    let totalFailed = 0;
    let processed = 0;

    // Brief initial frame so popup progress animation is clearly visible even on fast connections
    await new Promise((resolve) => window.setTimeout(resolve, 180));

    for (let idx = 0; idx < batches.length; idx++) {
      const chunk = batches[idx];
      setCurrentBatch(idx + 1);
      setStatusText(
        `Menyimpan batch ${idx + 1} dari ${batches.length} (${chunk.length} siswa) ke database...`
      );

      try {
        const res = await apiFetch<{ updated: number; is_active: boolean; message: string }>(
          '/api/students/bulk-status',
          {
            method: 'POST',
            body: JSON.stringify({
              ids: chunk,
              is_active: targetActive,
              reason: !targetActive ? reason.trim() : undefined,
            }),
          }
        );
        totalUpdated += Number(res.updated ?? chunk.length);
      } catch (err) {
        totalFailed += chunk.length;
        setSaveError(
          err instanceof Error
            ? err.message
            : 'Sebagian data gagal disimpan ke database. Silakan coba ulang.'
        );
      }

      processed += chunk.length;
      setProcessedCount(processed);
      setUpdatedCount(totalUpdated);
      setFailedCount(totalFailed);

      // Small yield between batches for smooth progress bar animation & UI responsiveness
      if (idx < batches.length - 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 100));
      }
    }

    if (totalFailed > 0 && totalUpdated === 0) {
      setStep('error');
      setStatusText('Penyimpanan ke database gagal.');
    } else {
      setStep('done');
      setStatusText(
        targetActive
          ? `${totalUpdated} akun siswa berhasil diaktifkan di database.`
          : `${totalUpdated} akun siswa berhasil dinonaktifkan di database.`
      );
      onCompleted({
        updated: totalUpdated,
        isActive: targetActive,
        scopeLabel: effectiveTarget.scopeLabel,
      });
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-status-modal-title"
    >
      {/* STEP 1: Configuration Modal */}
      {step === 'configure' && (
        <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <Power className="h-4 w-4" />
              </div>
              <div>
                <h2 id="bulk-status-modal-title" className="text-sm font-bold text-slate-900">
                  Pengaturan Aktif / Nonaktifkan Siswa Masal
                </h2>
                <p className="text-[11.5px] text-slate-500">
                  Ubah status aktif akun siswa secara serentak tanpa mengubah riwayat absensi &amp; password kustom.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              aria-label="Tutup modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-5 space-y-5 max-h-[75vh] overflow-y-auto">
            {/* 1. Scope selector */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-800">
                1. Pilih Cakupan Siswa
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {hasSelected && (
                  <button
                    type="button"
                    onClick={() => setScope('selected')}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-all ${
                      scope === 'selected'
                        ? 'border-sky-500 bg-sky-50/80 text-sky-900 ring-1 ring-sky-500/30'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-bold">Siswa Terpilih</div>
                    <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                      {selectedStudents.length} dicentang di tabel
                    </div>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setScope('class')}
                  className={`rounded-xl border px-3 py-2.5 text-left transition-all ${
                    scope === 'class'
                      ? 'border-sky-500 bg-sky-50/80 text-sky-900 ring-1 ring-sky-500/30'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-bold">Per Kelas</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Pilih satu rombel / kelas
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setScope('all')}
                  className={`rounded-xl border px-3 py-2.5 text-left transition-all ${
                    scope === 'all'
                      ? 'border-sky-500 bg-sky-50/80 text-sky-900 ring-1 ring-sky-500/30'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-bold">Semua Siswa</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Seluruh siswa di sekolah
                  </div>
                </button>
              </div>

              {scope === 'class' && (
                <div className="pt-1">
                  <select
                    value={selectedClassId}
                    onChange={(e) => setSelectedClassId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:outline-none"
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

            {/* 2. Target Status Selector */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-800">
                2. Pilih Status Baru yang Akan Diterapkan
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setTargetActive(true)}
                  className={`rounded-xl border p-3.5 text-left transition-all ${
                    targetActive
                      ? 'border-emerald-500 bg-emerald-50/80 ring-1 ring-emerald-500/30'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        targetActive ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    />
                    <span className="text-xs font-bold text-emerald-900">Aktifkan Masal</span>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-600 leading-relaxed">
                    Siswa dapat kembali tap kartu RFID &amp; login portal. Masa tenggang ganti password awal dibuka ulang bagi siswa ber-password default.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setTargetActive(false)}
                  className={`rounded-xl border p-3.5 text-left transition-all ${
                    !targetActive
                      ? 'border-rose-500 bg-rose-50/80 ring-1 ring-rose-500/30'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        !targetActive ? 'bg-rose-500' : 'bg-slate-300'
                      }`}
                    />
                    <span className="text-xs font-bold text-rose-900">Nonaktifkan Masal</span>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-600 leading-relaxed">
                    Siswa sementara tidak dapat tap kartu RFID maupun login portal. Riwayat absensi &amp; password kustom tetap terjaga.
                  </p>
                </button>
              </div>
            </div>

            {/* Optional deactivation reason */}
            {!targetActive && (
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700" htmlFor="bulk-deact-reason">
                  Alasan Penonaktifan (Ditampilkan saat siswa mencoba login)
                </label>
                <input
                  id="bulk-deact-reason"
                  type="text"
                  maxLength={200}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Contoh: Nonaktif sementara libur semester / kelulusan"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-rose-500 focus:outline-none"
                />
              </div>
            )}

            {/* 3. Live Target Summary Preview */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                  <Users className="h-3.5 w-3.5 text-slate-500" />
                  <span>Ringkasan Perubahan ({effectiveTarget.scopeLabel})</span>
                </div>
                {loadingTargets && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Menghitung...
                  </span>
                )}
              </div>

              {targetsError ? (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  {targetsError}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
                    <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                      <div className="text-[10.5px] text-slate-500">Total Cakupan</div>
                      <div className="text-base font-bold text-slate-900">{effectiveTarget.totalInScope}</div>
                    </div>
                    <div
                      className={`rounded-lg border p-2.5 ${
                        effectiveTarget.matchingCount > 0
                          ? targetActive
                            ? 'border-emerald-200 bg-emerald-50/70'
                            : 'border-rose-200 bg-rose-50/70'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="text-[10.5px] text-slate-600">Akan Diubah</div>
                      <div
                        className={`text-base font-extrabold ${
                          effectiveTarget.matchingCount > 0
                            ? targetActive
                              ? 'text-emerald-700'
                              : 'text-rose-700'
                            : 'text-slate-400'
                        }`}
                      >
                        {effectiveTarget.matchingCount}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                      <div className="text-[10.5px] text-slate-500">
                        Sudah {targetActive ? 'Aktif' : 'Nonaktif'}
                      </div>
                      <div className="text-base font-bold text-slate-600">
                        {effectiveTarget.alreadyTargetCount}
                      </div>
                    </div>
                  </div>

                  {effectiveTarget.matchingCount > 0 ? (
                    <div className="text-[11.5px] text-slate-600 leading-relaxed">
                      <span className="font-semibold text-slate-700">Contoh siswa terdampak:</span>{' '}
                      {effectiveTarget.sampleNames.join(', ')}
                      {effectiveTarget.matchingCount > effectiveTarget.sampleNames.length
                        ? `, dan ${effectiveTarget.matchingCount - effectiveTarget.sampleNames.length} siswa lainnya.`
                        : '.'}
                    </div>
                  ) : !loadingTargets ? (
                    <div className="text-[11.5px] font-medium text-slate-500">
                      Seluruh siswa dalam cakupan ini sudah berstatus{' '}
                      <strong>{targetActive ? 'Aktif' : 'Nonaktif'}</strong>. Tidak ada perubahan yang perlu disimpan.
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/70 px-5 py-3.5">
            <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
              <span>Password kustom &amp; absensi tidak berubah</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={loadingTargets || effectiveTarget.matchingCount === 0}
                onClick={() => void handleSaveToDatabase()}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors disabled:opacity-50 ${
                  targetActive
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                <Save className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Simpan Perubahan ({effectiveTarget.matchingCount} Siswa)
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2 & 3: Animated Database Save Progress Popup */}
      {step !== 'configure' && (
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl space-y-5">
          <div className="flex flex-col items-center text-center">
            {step === 'saving' && (
              <div className="relative flex h-16 w-16 items-center justify-center">
                <span className="absolute inset-0 rounded-full bg-sky-100 animate-ping opacity-60" />
                <span className="absolute inset-1 rounded-full border-2 border-sky-200 border-t-sky-600 animate-spin" />
                <div className="relative flex h-12 w-12 items-center justify-center rounded-full bg-sky-50 text-sky-600">
                  <Database className="h-5 w-5" />
                </div>
              </div>
            )}

            {step === 'done' && (
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600">
                <CheckCircle2 className="h-8 w-8" />
              </div>
            )}

            {step === 'error' && (
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-rose-50 border border-rose-200 text-rose-600">
                <AlertTriangle className="h-8 w-8" />
              </div>
            )}

            <h3 id="bulk-status-modal-title" className="mt-4 text-base font-bold text-slate-900">
              {step === 'saving'
                ? 'Menyimpan ke Database...'
                : step === 'done'
                  ? 'Perubahan Berhasil Disimpan'
                  : 'Penyimpanan Gagal'}
            </h3>
            <p className="mt-1 text-xs text-slate-600 leading-relaxed">{statusText}</p>
          </div>

          {/* Animated Progress Bar */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold tabular-nums">
              <span className="text-slate-600">
                {step === 'saving'
                  ? `Batch ${currentBatch} dari ${totalBatches}`
                  : step === 'done'
                    ? 'Sinkronisasi Selesai'
                    : 'Proses Terhenti'}
              </span>
              <span
                className={`font-mono font-bold ${
                  step === 'done'
                    ? 'text-emerald-700'
                    : step === 'error'
                      ? 'text-rose-700'
                      : 'text-sky-700'
                }`}
              >
                {progressPercent}%
              </span>
            </div>

            <div className="h-3 w-full rounded-full bg-slate-100 overflow-hidden border border-slate-200/80">
              <div
                className={`h-full rounded-full transition-all duration-300 ease-out ${
                  step === 'done'
                    ? 'bg-gradient-to-r from-emerald-500 to-teal-500'
                    : step === 'error'
                      ? 'bg-rose-500'
                      : 'bg-gradient-to-r from-sky-500 via-indigo-500 to-sky-500 animate-pulse'
                }`}
                style={{ width: `${Math.max(step === 'saving' ? 8 : 0, progressPercent)}%` }}
              />
            </div>

            <div className="flex items-center justify-between text-[11.5px] text-slate-500 tabular-nums">
              <span>
                Diproses: <strong className="text-slate-800">{processedCount}</strong> / {totalToProcess} siswa
              </span>
              <span>
                Berhasil: <strong className="text-emerald-700">{updatedCount}</strong>
                {failedCount > 0 && (
                  <>
                    {' · '}Gagal: <strong className="text-rose-700">{failedCount}</strong>
                  </>
                )}
              </span>
            </div>
          </div>

          {saveError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 leading-relaxed">
              {saveError}
            </div>
          )}

          {step === 'done' && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-[11.5px] text-emerald-900 leading-relaxed">
              Status <strong>{updatedCount} siswa</strong> telah diperbarui menjadi{' '}
              <strong>{targetActive ? 'Aktif' : 'Nonaktif'}</strong> di database. Riwayat absensi &amp; password kustom tetap aman.
            </div>
          )}

          {step === 'saving' ? (
            <div className="text-center text-[11px] text-slate-400">
              Mohon jangan menutup halaman selama proses penyimpanan berlangsung...
            </div>
          ) : (
            <div className="flex justify-end gap-2 pt-1">
              {step === 'error' && (
                <button
                  type="button"
                  onClick={() => setStep('configure')}
                  className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700"
                >
                  Kembali
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-slate-900 hover:bg-slate-800 px-5 py-2 text-xs font-semibold text-white transition-colors"
              >
                Selesai &amp; Tutup
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
