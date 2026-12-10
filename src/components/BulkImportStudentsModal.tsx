import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Download,
  FilePlus2,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  apiFetch,
  bulkImportStudents,
  downloadStudentsTemplate,
  type BulkImportProgress,
} from '../lib/api';
import type { BulkImportMode, BulkMatchBy } from '../lib/bulkStudentEngine';

interface ParsedStudentRow {
  nis: string;
  old_nis?: string;
  full_name: string;
  gender: string;
  class_name: string;
  username: string;
  password: string;
  rfid_uid: string;
}

interface ValidationItem {
  row: number;
  nisn: string;
  old_nisn?: string;
  full_name: string;
  gender: 'L' | 'P';
  class_name: string;
  username: string;
  has_custom_password: boolean;
  password_mode: 'default_nisn' | 'custom' | 'keep_existing';
  password_protected?: boolean;
  rfid_uid: string | null;
  action: 'create' | 'update' | 'skip' | 'error';
  existing_student_id?: number;
  existing_nisn?: string;
  existing_full_name?: string;
  match_by?: BulkMatchBy;
  is_nis_correction?: boolean;
  reason?: string;
  changes: string[];
}

interface ValidationSummary {
  total: number;
  toCreate: number;
  toUpdate: number;
  toSkip: number;
  invalid: number;
  existingMatched: number;
  nisCorrections: number;
  rfidAdditions: number;
  protectedPasswords?: number;
  newClasses: string[];
}

interface ValidationResponse {
  mode: BulkImportMode;
  summary: ValidationSummary;
  items: ValidationItem[];
}

interface BulkResult {
  created: number;
  updated: number;
  skipped: number;
  errors: Array<{ row: number; nisn: string; reason: string }>;
}

interface BulkImportStudentsModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (summaryMsg: string) => void;
}

type PreviewFilter = 'all' | 'ready' | 'errors';

function splitCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function normalizeHeader(cell: string): string {
  return cell
    .replace(/^['"]+/, '')
    .replace(/['"]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function parseStudentsCsv(rawText: string): ParsedStudentRow[] {
  const text = rawText.replace(/^\uFEFF/, '').trim();
  if (!text) return [];

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];

  // Detect comma vs semicolon (Excel Indonesia often exports semicolon)
  const headerLine = lines[0];
  const commaCount = (headerLine.match(/,/g) || []).length;
  const semiCount = (headerLine.match(/;/g) || []).length;
  const delimiter = semiCount > commaCount ? ';' : ',';

  const firstCells = splitCsvLine(headerLine, delimiter);
  const normalizedHeaders = firstCells.map(normalizeHeader);

  const hasHeader = normalizedHeaders.some(
    (h) =>
      h.includes('nis') ||
      h.includes('nama') ||
      h.includes('kelas') ||
      h.includes('rfid') ||
      h.includes('username')
  );

  let colMap = {
    nis: 0,
    old_nis: -1,
    full_name: 1,
    gender: 2,
    class_name: 3,
    username: 4,
    password: 5,
    rfid_uid: 6,
  };

  if (hasHeader) {
    const findIdx = (predicates: Array<(h: string) => boolean>): number =>
      normalizedHeaders.findIndex((h) => predicates.some((fn) => fn(h)));

    const oldNisIdx = findIdx([
      (h) => h === 'nislama' || h === 'nisnlama' || h === 'oldnis' || h === 'oldnisn',
    ]);
    const nisIdx = findIdx([
      (h) =>
        (h === 'nis' || h === 'nisn' || h === 'nisbaru' || h === 'nisnbaru') ||
        (h.includes('nis') && !h.includes('lama') && !h.includes('old')),
    ]);
    const nameIdx = findIdx([(h) => h.includes('nama') || h === 'name' || h === 'fullname']);
    const genderIdx = findIdx([
      (h) =>
        h.includes('jeniskelamin') ||
        h === 'jk' ||
        h === 'lp' ||
        h.includes('kelamin') ||
        h === 'gender',
    ]);
    const classIdx = findIdx([(h) => h.includes('kelas') || h === 'class' || h === 'classname']);
    const userIdx = findIdx([(h) => h.includes('username') || h === 'user' || h === 'akun']);
    const passIdx = findIdx([(h) => h.includes('password') || h === 'pass' || h === 'sandi']);
    const rfidIdx = findIdx([
      (h) => h.includes('rfid') || h.includes('kartu') || h === 'uid' || h === 'nomorrfid',
    ]);

    const isLegacyThreeCol =
      firstCells.length <= 3 &&
      oldNisIdx === -1 &&
      genderIdx === -1 &&
      userIdx === -1 &&
      passIdx === -1 &&
      rfidIdx === -1;

    if (isLegacyThreeCol) {
      colMap = {
        nis: nisIdx >= 0 ? nisIdx : 0,
        old_nis: -1,
        full_name: nameIdx >= 0 ? nameIdx : 1,
        gender: -1,
        class_name: classIdx >= 0 ? classIdx : 2,
        username: -1,
        password: -1,
        rfid_uid: -1,
      };
    } else {
      colMap = {
        nis: nisIdx >= 0 ? nisIdx : 0,
        old_nis: oldNisIdx,
        full_name: nameIdx >= 0 ? nameIdx : 1,
        gender: genderIdx,
        class_name: classIdx,
        username: userIdx,
        password: passIdx,
        rfid_uid: rfidIdx,
      };
    }
  } else if (firstCells.length <= 3) {
    colMap = {
      nis: 0,
      old_nis: -1,
      full_name: 1,
      gender: -1,
      class_name: 2,
      username: -1,
      password: -1,
      rfid_uid: -1,
    };
  }

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const clean = (val: string | undefined) => (val || '').replace(/^'/, '').trim();
  const readCol = (cols: string[], idx: number) => (idx >= 0 ? clean(cols[idx]) : '');

  return dataLines.map((line) => {
    const cols = splitCsvLine(line, delimiter);
    const oldNisVal = readCol(cols, colMap.old_nis);
    return {
      nis: readCol(cols, colMap.nis),
      ...(oldNisVal ? { old_nis: oldNisVal } : {}),
      full_name: readCol(cols, colMap.full_name),
      gender: readCol(cols, colMap.gender),
      class_name: readCol(cols, colMap.class_name),
      username: readCol(cols, colMap.username),
      password: readCol(cols, colMap.password),
      rfid_uid: readCol(cols, colMap.rfid_uid).toUpperCase(),
    };
  });
}

function formatMatchSource(matchBy?: BulkMatchBy): string {
  switch (matchBy) {
    case 'old_nis':
      return 'Cocok via NIS Lama';
    case 'rfid':
      return 'Cocok via RFID';
    case 'name_class':
      return 'Cocok via Nama & Kelas';
    case 'name':
      return 'Cocok via Nama';
    default:
      return '';
  }
}

export function BulkImportStudentsModal({
  open,
  onClose,
  onImported,
}: BulkImportStudentsModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<ParsedStudentRow[]>([]);
  // Primary upload mode: create_only (Upload Baru), fill_empty (Update Saja / Lengkapi Kosong), overwrite (Ubah Data Lama)
  const [importMode, setImportMode] = useState<BulkImportMode>('create_only');
  const [downloading, setDownloading] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('all');
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<BulkImportProgress | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<BulkResult | null>(null);

  const runServerValidation = useCallback(
    async (targetRows: ParsedStudentRow[], targetMode: BulkImportMode) => {
      if (targetRows.length === 0) {
        setValidation(null);
        return;
      }
      setValidating(true);
      setError('');
      try {
        const res = await apiFetch<ValidationResponse>('/api/students/bulk/validate', {
          method: 'POST',
          body: JSON.stringify({
            importMode: targetMode,
            resetBlankPassword: false,
            rows: targetRows,
          }),
        });
        setValidation(res);
      } catch (err) {
        setValidation(null);
        setError(err instanceof Error ? err.message : 'Gagal memeriksa data sebelum upload.');
      } finally {
        setValidating(false);
      }
    },
    []
  );

  // Re-validate automatically whenever file rows or import mode change
  useEffect(() => {
    if (!open || rows.length === 0 || result || importing) return;
    void runServerValidation(rows, importMode);
  }, [open, rows, importMode, result, importing, runServerValidation]);

  const filteredItems = useMemo(() => {
    if (!validation) return [];
    if (previewFilter === 'ready') {
      return validation.items.filter((it) => it.action === 'create' || it.action === 'update');
    }
    if (previewFilter === 'errors') {
      return validation.items.filter((it) => it.action === 'error' || it.action === 'skip');
    }
    return validation.items;
  }, [validation, previewFilter]);

  if (!open) return null;

  async function handleDownloadTemplate() {
    setDownloading(true);
    setError('');
    try {
      await downloadStudentsTemplate();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengunduh template.');
    } finally {
      setDownloading(false);
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setResult(null);
    setValidation(null);
    setPreviewFilter('all');
    setFileName(file.name);

    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      const parsed = parseStudentsCsv(content);
      if (parsed.length === 0) {
        setError('File CSV kosong atau format baris tidak terbaca.');
        setRows([]);
        return;
      }
      if (parsed.length > 1000) {
        setError(`Jumlah baris (${parsed.length}) melebihi batas maksimal 1.000 siswa per unggah.`);
        setRows([]);
        return;
      }
      setRows(parsed);
    };
    reader.onerror = () => {
      setError('Gagal membaca file dari perangkat Anda.');
    };
    reader.readAsText(file, 'UTF-8');
    e.target.value = '';
  }

  async function handleImport() {
    if (rows.length === 0 || !validation) return;
    const actionableCount = validation.summary.toCreate + validation.summary.toUpdate;
    if (actionableCount === 0) return;

    setImporting(true);
    setError('');
    setProgress({
      phase: 'preparing',
      label: `Menyiapkan proses untuk ${rows.length} baris data siswa...`,
      processed: 0,
      total: rows.length,
      percent: 2,
      created: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
    });
    try {
      const res = await bulkImportStudents(
        {
          importMode,
          rows: rows as unknown as Array<Record<string, unknown>>,
        },
        (nextProgress) => {
          setProgress(nextProgress);
        }
      );
      setResult(res);
      onImported(
        `Upload selesai: ${res.created} siswa baru ditambahkan, ${res.updated} diperbarui, ${res.skipped} dilewati.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengimport data siswa.');
    } finally {
      setImporting(false);
    }
  }

  function handleResetAndClose() {
    if (importing) return;
    setFileName('');
    setRows([]);
    setValidation(null);
    setPreviewFilter('all');
    setProgress(null);
    setResult(null);
    setError('');
    onClose();
  }

  const actionableCount = validation
    ? validation.summary.toCreate + validation.summary.toUpdate
    : 0;
  const isUpdateIntent = importMode !== 'create_only';

  function getSubmitLabel(): string {
    if (importing) return 'Memproses...';
    if (validating) return 'Memeriksa Data...';
    if (!validation) return 'Upload Siswa';
    if (validation.summary.toCreate > 0 && validation.summary.toUpdate > 0) {
      return `Proses ${validation.summary.toCreate} Baru & ${validation.summary.toUpdate} Update`;
    }
    if (validation.summary.toUpdate > 0) {
      return `Simpan ${validation.summary.toUpdate} Update Data`;
    }
    if (validation.summary.toCreate > 0) {
      return `Tambah ${validation.summary.toCreate} Siswa Baru`;
    }
    return 'Tidak Ada Perubahan';
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-3 sm:p-4">
      <div className="w-full max-w-5xl rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 bg-gradient-to-r from-sky-50/70 via-white to-indigo-50/50">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 leading-snug break-words">
              Upload Baru & Update Masal Data Siswa
            </h2>
            <p className="text-xs text-slate-600 mt-0.5 leading-relaxed break-words">
              Pilih mode Upload Baru atau Update Data. Seluruh riwayat absensi siswa tetap aman dan tidak pernah berubah maupun tertukar saat data diperbarui.
            </p>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={handleResetAndClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 shrink-0"
            aria-label="Tutup modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 sm:space-y-5">
          {/* Step 1: Choose Upload Intent (Upload Baru vs Update Data) */}
          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-900">
              1. Pilih Jenis Proses Upload
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={importing}
                onClick={() => setImportMode('create_only')}
                className={`text-left rounded-xl border p-3.5 transition-all ${
                  !isUpdateIntent
                    ? 'border-emerald-400 bg-emerald-50/70 ring-2 ring-emerald-500/20'
                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60'
                }`}
              >
                <div className="flex items-center gap-2">
                  <div
                    className={`flex h-7 w-7 items-center justify-center rounded-lg shrink-0 ${
                      !isUpdateIntent
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    <FilePlus2 className="h-4 w-4" />
                  </div>
                  <div className="text-xs font-bold text-slate-900">Upload Data Baru</div>
                </div>
                <p className="mt-1.5 text-[11.5px] text-slate-600 leading-relaxed">
                  Menambahkan siswa baru. Jika file berisi data siswa yang sudah ada, sistem akan menampilkan pilihan konfirmasi sebelum diproses.
                </p>
              </button>

              <button
                type="button"
                disabled={importing}
                onClick={() => {
                  if (!isUpdateIntent) setImportMode('fill_empty');
                }}
                className={`text-left rounded-xl border p-3.5 transition-all ${
                  isUpdateIntent
                    ? 'border-sky-400 bg-sky-50/70 ring-2 ring-sky-500/20'
                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60'
                }`}
              >
                <div className="flex items-center gap-2">
                  <div
                    className={`flex h-7 w-7 items-center justify-center rounded-lg shrink-0 ${
                      isUpdateIntent
                        ? 'bg-sky-600 text-white'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    <RefreshCw className="h-4 w-4" />
                  </div>
                  <div className="text-xs font-bold text-slate-900">Update Data Siswa</div>
                </div>
                <p className="mt-1.5 text-[11.5px] text-slate-600 leading-relaxed">
                  Melengkapi kolom yang masih kosong (misal Nomor RFID) atau mengoreksi data keliru (seperti NIS/Nama/Kelas) tanpa mengubah riwayat absensi.
                </p>
              </button>
            </div>
          </div>

          {/* Step 2: Download Template & Pick File */}
          <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/45 p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5">
            <div className="flex items-start gap-3 min-w-0 sm:flex-1">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-slate-900 break-words">
                  2. Unduh Template & Unggah File CSV (Excel)
                </div>
                <p className="mt-1 text-[11.5px] text-slate-600 leading-relaxed break-words">
                  Kolom standar:{' '}
                  <span className="font-mono font-semibold text-slate-800 break-words">
                    NIS, Nama, Jenis Kelamin, Kelas, Username, Password, Nomor RFID
                  </span>
                  . Untuk update sebagian (misal isi RFID), kolom lain boleh dikosongkan dan tidak akan menghapus data lama.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownloadTemplate()}
              className="inline-flex w-full sm:w-auto items-center justify-center gap-2 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-700 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span>{downloading ? 'Mengunduh...' : 'Download Template CSV'}</span>
            </button>
          </div>

          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
              className="w-full rounded-xl border-2 border-dashed border-slate-300 hover:border-sky-400 hover:bg-sky-50/40 disabled:opacity-60 disabled:cursor-not-allowed px-4 py-5 text-center transition-colors"
            >
              <Upload className="h-6 w-6 text-sky-600 mx-auto mb-1.5" />
              <div className="text-xs font-semibold text-slate-800">
                {fileName
                  ? `File terpilih: ${fileName} (Klik untuk ganti file)`
                  : 'Klik untuk memilih file .csv dari komputer Anda'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Mendukung pemisah koma (,) maupun titik koma (;) dari Microsoft Excel · Maks. 1.000 siswa
              </div>
            </button>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Live Upload / Update Progress Panel */}
          {importing && progress && (
            <div className="rounded-xl border border-sky-200 bg-gradient-to-br from-sky-50/90 via-white to-indigo-50/70 p-4 space-y-3 shadow-xs">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Loader2 className="h-4 w-4 text-sky-600 animate-spin shrink-0" />
                  <span className="text-xs font-bold text-slate-900 truncate">
                    {progress.label}
                  </span>
                </div>
                <span className="text-sm font-extrabold text-sky-700 tabular-nums shrink-0">
                  {progress.percent}%
                </span>
              </div>

              {/* Animated Progress Bar */}
              <div className="h-2.5 w-full rounded-full bg-slate-200/80 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-500 via-indigo-500 to-emerald-500 transition-all duration-200 ease-out"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>

              {/* Current Student & Live Counters */}
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[11.5px] tabular-nums">
                <div className="text-slate-600 truncate">
                  {progress.currentName ? (
                    <>
                      Sedang diproses:{' '}
                      <span className="font-semibold text-slate-900">
                        {progress.currentName}
                      </span>{' '}
                      <span className="font-mono text-slate-500">({progress.currentNisn})</span>
                    </>
                  ) : (
                    'Mohon tunggu, jangan tutup jendela ini hingga proses selesai...'
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <span className="text-slate-700">
                    Data: <strong>{progress.processed}/{progress.total}</strong>
                  </span>
                  <span className="text-emerald-700">
                    Baru: <strong>{progress.created}</strong>
                  </span>
                  <span className="text-sky-700">
                    Update: <strong>{progress.updated}</strong>
                  </span>
                  <span className="text-amber-700">
                    Lewati: <strong>{progress.skipped}</strong>
                  </span>
                  {progress.failed > 0 && (
                    <span className="text-rose-700">
                      Error: <strong>{progress.failed}</strong>
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Result summary after submit */}
          {result && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2">
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-900">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>Proses Upload & Update Siswa Selesai</span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-emerald-800 tabular-nums">
                <span>
                  Siswa baru: <strong>{result.created}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Diperbarui: <strong>{result.updated}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Dilewati: <strong>{result.skipped}</strong>
                </span>
              </div>
              <p className="text-[11.5px] text-emerald-800/90">
                Seluruh riwayat absensi siswa sebelumnya tetap terjaga utuh dan otomatis mengikuti data siswa terbaru.
              </p>
              {result.errors.length > 0 && (
                <div className="mt-2 max-h-32 overflow-y-auto rounded-lg border border-amber-200 bg-white p-2.5 text-[11.5px] text-amber-900 space-y-1">
                  {result.errors.map((e, i) => (
                    <div key={i}>
                      Baris {e.row} (NIS {e.nisn}): {e.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Step 3: Existing Data Confirmation + Validation Preview */}
          {rows.length > 0 && !result && (
            <div className="space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="h-4 w-4 text-sky-600 shrink-0" />
                  <span className="text-xs font-bold text-slate-900 break-words">
                    3. Pengecekan & Konfirmasi Data ({rows.length} baris)
                  </span>
                </div>
                <button
                  type="button"
                  disabled={validating || importing}
                  onClick={() => void runServerValidation(rows, importMode)}
                  className="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${validating ? 'animate-spin text-sky-600' : ''}`} />
                  <span>{validating ? 'Memeriksa...' : 'Cek Ulang Data'}</span>
                </button>
              </div>

              {validating && !importing && (
                <div className="rounded-xl border border-sky-200 bg-sky-50/60 px-4 py-3 flex items-center gap-2.5 text-xs text-sky-800">
                  <Loader2 className="h-4 w-4 text-sky-600 animate-spin shrink-0" />
                  <span>Memeriksa {rows.length} baris data siswa terhadap database...</span>
                </div>
              )}

              {/* Automatic Confirmation Panel whenever existing students are found (or when in Update mode) */}
              {validation && (validation.summary.existingMatched > 0 || isUpdateIntent) && (
                <div className="rounded-xl border border-amber-300/90 bg-amber-50/70 p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold text-amber-950">
                        {validation.summary.existingMatched > 0
                          ? `Konfirmasi: Ditemukan ${validation.summary.existingMatched} Data Siswa yang Sudah Terdaftar`
                          : 'Pengaturan Mode Update Data Siswa'}
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-amber-900/90 leading-relaxed">
                        Pilih apakah data yang sudah ada ingin dilewati, hanya dilengkapi kolom kosongnya (seperti Nomor RFID), atau diubah dengan data baru. Hanya kolom yang berbeda yang diperbarui, dan riwayat absensi siswa tetap aman.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => setImportMode('create_only')}
                      className={`text-left rounded-xl border p-3 transition-all ${
                        importMode === 'create_only'
                          ? 'border-amber-500 bg-white ring-2 ring-amber-400/35 shadow-xs'
                          : 'border-amber-200/80 bg-white/75 hover:bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900">
                          Lewati Data Lama
                        </span>
                        <span
                          className={`h-3.5 w-3.5 rounded-full border-2 shrink-0 ${
                            importMode === 'create_only'
                              ? 'border-amber-600 bg-amber-600'
                              : 'border-slate-300'
                          }`}
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                        Mode Upload Baru saja. Siswa yang sudah terdaftar dilewati, hanya siswa baru yang ditambahkan.
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => setImportMode('fill_empty')}
                      className={`text-left rounded-xl border p-3 transition-all ${
                        importMode === 'fill_empty'
                          ? 'border-sky-500 bg-white ring-2 ring-sky-400/35 shadow-xs'
                          : 'border-amber-200/80 bg-white/75 hover:bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900">
                          Update Saja (Isi Kosong)
                        </span>
                        <span
                          className={`h-3.5 w-3.5 rounded-full border-2 shrink-0 ${
                            importMode === 'fill_empty'
                              ? 'border-sky-600 bg-sky-600'
                              : 'border-slate-300'
                          }`}
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                        Hanya melengkapi kolom yang masih kosong (misal Nomor RFID belum terisi). Data lama yang sudah ada tidak diubah.
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => setImportMode('overwrite')}
                      className={`text-left rounded-xl border p-3 transition-all ${
                        importMode === 'overwrite'
                          ? 'border-indigo-500 bg-white ring-2 ring-indigo-400/35 shadow-xs'
                          : 'border-amber-200/80 bg-white/75 hover:bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900">
                          Ubah Data Lama
                        </span>
                        <span
                          className={`h-3.5 w-3.5 rounded-full border-2 shrink-0 ${
                            importMode === 'overwrite'
                              ? 'border-indigo-600 bg-indigo-600'
                              : 'border-slate-300'
                          }`}
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                        Mengoreksi/mengubah data yang keliru (NIS, Nama, Kelas, JK, RFID) dengan data baru. Riwayat absensi tetap utuh.
                      </p>
                    </button>
                  </div>

                  <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/80 px-3 py-2 text-[11.5px] text-emerald-900 flex items-start gap-2">
                    <Lock className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <span>
                      <strong>Perlindungan Password Aktif:</strong>{' '}
                      {validation.summary.protectedPasswords && validation.summary.protectedPasswords > 0
                        ? `${validation.summary.protectedPasswords} siswa yang sudah mengganti password default ke password baru otomatis dilindungi dan tidak akan direset kembali ke default saat update.`
                        : 'Siswa yang sudah mengganti password default ke password baru otomatis dilindungi dan tidak akan direset kembali ke default saat update.'}
                    </span>
                  </div>
                </div>
              )}

              {/* Validation Summary Strip */}
              {validation && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
                    <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-2.5">
                      <div className="text-[11px] font-semibold text-emerald-700">Siswa Baru</div>
                      <div className="mt-0.5 text-lg font-bold text-emerald-900">
                        {validation.summary.toCreate}
                      </div>
                    </div>
                    <div className="rounded-xl border border-sky-200/80 bg-sky-50/70 px-3.5 py-2.5">
                      <div className="text-[11px] font-semibold text-sky-700">Akan Diperbarui</div>
                      <div className="mt-0.5 text-lg font-bold text-sky-900">
                        {validation.summary.toUpdate}
                      </div>
                    </div>
                    <div className="rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5">
                      <div className="text-[11px] font-semibold text-amber-700">Dilewati</div>
                      <div className="mt-0.5 text-lg font-bold text-amber-900">
                        {validation.summary.toSkip}
                      </div>
                    </div>
                    <div className="rounded-xl border border-rose-200/80 bg-rose-50/70 px-3.5 py-2.5">
                      <div className="text-[11px] font-semibold text-rose-700">Error / Bentrok</div>
                      <div className="mt-0.5 text-lg font-bold text-rose-900">
                        {validation.summary.invalid}
                      </div>
                    </div>
                  </div>

                  {/* Attendance History Protection Callout for NIS Corrections / Swaps */}
                  {validation.summary.nisCorrections > 0 && (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900 flex items-start gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                      <span>
                        <strong>
                          Terdeteksi {validation.summary.nisCorrections} koreksi/pertukaran NIS — Riwayat Absensi Aman:
                        </strong>{' '}
                        Hanya nomor NIS dan kolom yang keliru yang diperbarui pada ID siswa yang sama. Data riwayat absensi masing-masing siswa tidak akan berubah maupun tertukar.
                      </span>
                    </div>
                  )}

                  {validation.summary.newClasses.length > 0 && (
                    <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/60 px-3.5 py-2.5 text-xs text-indigo-900 flex items-start gap-2">
                      <Sparkles className="h-4 w-4 text-indigo-600 shrink-0 mt-0.5" />
                      <span>
                        Kelas baru yang akan dibuat otomatis:{' '}
                        <strong>{validation.summary.newClasses.join(', ')}</strong>
                      </span>
                    </div>
                  )}

                  {/* Filter Tabs */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPreviewFilter('all')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                        previewFilter === 'all'
                          ? 'bg-slate-900 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                      }`}
                    >
                      Semua ({validation.summary.total})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewFilter('ready')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                        previewFilter === 'ready'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      }`}
                    >
                      Siap Diproses ({actionableCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewFilter('errors')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                        previewFilter === 'errors'
                          ? 'bg-rose-600 text-white'
                          : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                      }`}
                    >
                      Error / Dilewati ({validation.summary.invalid + validation.summary.toSkip})
                    </button>
                  </div>

                  {/* Preview Table */}
                  <div className="rounded-xl border border-slate-200 overflow-hidden">
                    <div className="overflow-x-auto max-h-64 overflow-y-auto">
                      <table className="w-full text-left border-collapse">
                        <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                          <tr>
                            <th className="py-2 px-2.5 text-center w-10">No</th>
                            <th className="py-2 px-3 whitespace-nowrap">NIS</th>
                            <th className="py-2 px-3 whitespace-nowrap">Nama</th>
                            <th className="py-2 px-2.5 whitespace-nowrap">L/P</th>
                            <th className="py-2 px-3 whitespace-nowrap">Kelas</th>
                            <th className="py-2 px-3 whitespace-nowrap">Username</th>
                            <th className="py-2 px-3 whitespace-nowrap">Password</th>
                            <th className="py-2 px-3 whitespace-nowrap">Nomor RFID</th>
                            <th className="py-2 px-3 whitespace-nowrap">Hasil Pengecekan</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {filteredItems.slice(0, 100).map((item) => {
                            const rowBg =
                              item.action === 'error'
                                ? 'bg-rose-50/55'
                                : item.action === 'update'
                                  ? 'bg-sky-50/35'
                                  : item.action === 'skip'
                                    ? 'bg-amber-50/40'
                                    : '';
                            const matchBadge = formatMatchSource(item.match_by);
                            return (
                              <tr key={item.row} className={rowBg}>
                                <td className="py-2 px-2.5 text-center font-mono text-slate-400 tabular-nums">
                                  {item.row}
                                </td>
                                <td className="py-2 px-3 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                                  {item.is_nis_correction && item.existing_nisn ? (
                                    <span className="inline-flex items-center gap-1">
                                      <span className="line-through text-slate-400">
                                        {item.existing_nisn}
                                      </span>
                                      <ArrowRight className="h-3 w-3 text-indigo-500 shrink-0" />
                                      <span className="font-bold text-indigo-700">
                                        {item.nisn}
                                      </span>
                                    </span>
                                  ) : (
                                    item.nisn || '-'
                                  )}
                                </td>
                                <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                                  {item.full_name || '-'}
                                </td>
                                <td className="py-2 px-2.5 text-slate-600 whitespace-nowrap">
                                  {item.gender}
                                </td>
                                <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                                  {item.class_name || '-'}
                                </td>
                                <td className="py-2 px-3 font-mono text-slate-700 whitespace-nowrap">
                                  {item.username || '-'}
                                </td>
                                <td className="py-2 px-3 whitespace-nowrap">
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium">
                                    {item.password_protected ? (
                                      <>
                                        <Lock className="h-3 w-3 text-emerald-600 shrink-0" />
                                        <span className="text-emerald-700 font-semibold">
                                          Terjaga (Password Baru)
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <KeyRound className="h-3 w-3 text-slate-400 shrink-0" />
                                        {item.password_mode === 'custom' ? (
                                          <span className="text-emerald-700">Kustom (••••)</span>
                                        ) : item.password_mode === 'keep_existing' ? (
                                          <span className="text-slate-500">Tetap</span>
                                        ) : (
                                          <span className="text-sky-700">Default (NISN)</span>
                                        )}
                                      </>
                                    )}
                                  </span>
                                </td>
                                <td className="py-2 px-3 font-mono text-[11.5px] whitespace-nowrap">
                                  {item.rfid_uid ? (
                                    <span className="inline-flex items-center gap-1 text-sky-800">
                                      <CreditCard className="h-3 w-3 text-sky-600 shrink-0" />
                                      {item.rfid_uid}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 font-sans">-</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 min-w-[230px]">
                                  {item.action === 'create' && (
                                    <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                      <span>Baru · {item.reason?.replace('Siswa baru · ', '')}</span>
                                    </span>
                                  )}
                                  {item.action === 'update' && (
                                    <div className="text-sky-800">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-semibold">
                                          {item.is_nis_correction ? 'Koreksi NIS' : 'Update'}
                                        </span>
                                        {matchBadge && (
                                          <span className="text-[10.5px] font-medium text-indigo-700">
                                            ({matchBadge})
                                          </span>
                                        )}
                                      </div>
                                      {item.reason && (
                                        <span className="text-[11px] text-sky-700 block">
                                          {item.reason}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                  {item.action === 'skip' && (
                                    <span className="text-amber-800 font-medium">
                                      Dilewati: {item.reason}
                                    </span>
                                  )}
                                  {item.action === 'error' && (
                                    <span className="inline-flex items-start gap-1 text-rose-700 font-medium">
                                      <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                                      <span>{item.reason}</span>
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  {filteredItems.length > 100 && (
                    <p className="text-[11px] text-slate-500">
                      Menampilkan 100 baris pertama dari {filteredItems.length} baris pada filter ini. Seluruh baris tetap diperiksa oleh sistem.
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 sm:px-6 py-3.5 sm:py-4 border-t border-slate-100 bg-slate-50/70">
          <div className="text-[11.5px] text-slate-500 leading-relaxed break-words">
            {validation && !result && validation.summary.invalid > 0
              ? `${validation.summary.invalid} baris error/bentrok akan dilewati otomatis saat proses berjalan.`
              : 'Riwayat absensi siswa terikat pada ID internal, sehingga tetap aman saat NIS atau data lain diperbarui.'}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              disabled={importing}
              onClick={handleResetAndClose}
              className="flex-1 sm:flex-none rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-slate-700 whitespace-nowrap"
            >
              {result ? 'Tutup' : 'Batal'}
            </button>
            {!result && (
              <button
                type="button"
                disabled={rows.length === 0 || validating || actionableCount === 0 || importing}
                onClick={() => void handleImport()}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all whitespace-nowrap"
              >
                {importing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                ) : (
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>
                  {importing && progress
                    ? `Memproses ${progress.percent}% (${progress.processed}/${progress.total})`
                    : getSubmitLabel()}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
