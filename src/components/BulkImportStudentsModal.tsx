import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Download,
  FileSpreadsheet,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, downloadStudentsTemplate } from '../lib/api';

interface ParsedStudentRow {
  nis: string;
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
  full_name: string;
  gender: 'L' | 'P';
  class_name: string;
  username: string;
  has_custom_password: boolean;
  password_mode: 'default_nisn' | 'custom' | 'keep_existing';
  rfid_uid: string | null;
  action: 'create' | 'update' | 'skip' | 'error';
  existing_student_id?: number;
  reason?: string;
  changes: string[];
}

interface ValidationSummary {
  total: number;
  toCreate: number;
  toUpdate: number;
  toSkip: number;
  invalid: number;
  newClasses: string[];
}

interface ValidationResponse {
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

  // Header index mapping (falls back to standard 7-col or legacy 3-col positional order)
  let colMap = {
    nis: 0,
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

    const nisIdx = findIdx([(h) => h === 'nis' || h === 'nisn' || h.includes('nis')]);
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
      firstCells.length <= 3 && genderIdx === -1 && userIdx === -1 && passIdx === -1 && rfidIdx === -1;

    if (isLegacyThreeCol) {
      colMap = {
        nis: nisIdx >= 0 ? nisIdx : 0,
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
        full_name: nameIdx >= 0 ? nameIdx : 1,
        gender: genderIdx,
        class_name: classIdx >= 0 ? classIdx : genderIdx >= 0 ? 3 : 2,
        username: userIdx,
        password: passIdx,
        rfid_uid: rfidIdx,
      };
    }
  } else if (firstCells.length <= 3) {
    // Legacy headerless 3-column CSV: NIS, Nama, Kelas
    colMap = {
      nis: 0,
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
    return {
      nis: readCol(cols, colMap.nis),
      full_name: readCol(cols, colMap.full_name),
      gender: readCol(cols, colMap.gender),
      class_name: readCol(cols, colMap.class_name),
      username: readCol(cols, colMap.username),
      password: readCol(cols, colMap.password),
      rfid_uid: readCol(cols, colMap.rfid_uid).toUpperCase(),
    };
  });
}

export function BulkImportStudentsModal({
  open,
  onClose,
  onImported,
}: BulkImportStudentsModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<ParsedStudentRow[]>([]);
  const [updateExisting, setUpdateExisting] = useState(true);
  const [resetBlankPassword, setResetBlankPassword] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('all');
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<BulkResult | null>(null);

  const runServerValidation = useCallback(
    async (
      targetRows: ParsedStudentRow[],
      shouldUpdateExisting: boolean,
      shouldResetBlankPassword: boolean
    ) => {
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
            updateExisting: shouldUpdateExisting,
            resetBlankPassword: shouldResetBlankPassword,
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

  // Re-validate automatically whenever file rows or update options change
  useEffect(() => {
    if (!open || rows.length === 0 || result) return;
    void runServerValidation(rows, updateExisting, resetBlankPassword);
  }, [open, rows, updateExisting, resetBlankPassword, result, runServerValidation]);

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
    // Allow selecting the same file again after edits
    e.target.value = '';
  }

  async function handleImport() {
    if (rows.length === 0 || !validation) return;
    const actionableCount = validation.summary.toCreate + validation.summary.toUpdate;
    if (actionableCount === 0) return;

    setImporting(true);
    setError('');
    try {
      const res = await apiFetch<BulkResult>('/api/students/bulk', {
        method: 'POST',
        body: JSON.stringify({
          updateExisting,
          resetBlankPassword,
          rows,
        }),
      });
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
    setFileName('');
    setRows([]);
    setValidation(null);
    setPreviewFilter('all');
    setResult(null);
    setError('');
    onClose();
  }

  const actionableCount = validation
    ? validation.summary.toCreate + validation.summary.toUpdate
    : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-3 sm:p-4">
      <div className="w-full max-w-5xl rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-100 bg-gradient-to-r from-sky-50/70 via-white to-indigo-50/50">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 leading-snug break-words">
              Upload & Update Masal Data Siswa (7 Kolom)
            </h2>
            <p className="text-xs text-slate-600 mt-0.5 leading-relaxed break-words">
              Format lengkap: NIS, Nama, Jenis Kelamin, Kelas, Username, Password (kosong = default NISN), dan Nomor RFID — dengan pengecekan otomatis sebelum diproses.
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetAndClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0"
            aria-label="Tutup modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 sm:space-y-5">
          {/* Step 1: Download Template */}
          <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5">
            <div className="flex items-start gap-3 min-w-0 sm:flex-1">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-slate-900 break-words">
                  1. Unduh Template Resmi (7 Kolom)
                </div>
                <p className="mt-1 text-[11.5px] text-slate-600 leading-relaxed break-words">
                  Urutan kolom:{' '}
                  <span className="font-mono font-semibold text-slate-800 break-words">
                    NIS, Nama, Jenis Kelamin, Kelas, Username, Password, Nomor RFID
                  </span>
                  . Jika <span className="font-semibold">Username</span> atau{' '}
                  <span className="font-semibold">Password</span> dikosongkan, sistem otomatis mengisi default menggunakan{' '}
                  <span className="font-semibold text-emerald-800">NISN</span>.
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

          {/* Step 2: Upload File */}
          <div>
            <div className="text-xs font-bold text-slate-900 mb-2">
              2. Pilih File CSV / Excel (CSV UTF-8) yang Sudah Diisi
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full rounded-xl border-2 border-dashed border-slate-300 hover:border-sky-400 hover:bg-sky-50/40 px-4 py-5 text-center transition-colors"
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

          {/* Step 3: Server Pre-Check & Preview */}
          {rows.length > 0 && !result && (
            <div className="space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="h-4 w-4 text-sky-600 shrink-0" />
                  <span className="text-xs font-bold text-slate-900 break-words">
                    3. Hasil Pengecekan Data Sebelum Upload / Update ({rows.length} baris)
                  </span>
                </div>
                <button
                  type="button"
                  disabled={validating}
                  onClick={() => void runServerValidation(rows, updateExisting, resetBlankPassword)}
                  className="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${validating ? 'animate-spin text-sky-600' : ''}`} />
                  <span>{validating ? 'Memeriksa...' : 'Cek Ulang Data'}</span>
                </button>
              </div>

              {/* Options */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 flex flex-col sm:flex-row sm:flex-wrap gap-3 sm:items-center sm:justify-between">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={updateExisting}
                    onChange={(e) => setUpdateExisting(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span>Perbarui data siswa jika NIS sudah terdaftar</span>
                </label>

                {updateExisting && (
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={resetBlankPassword}
                      onChange={(e) => setResetBlankPassword(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                    />
                    <span>Reset password ke default (NISN) jika kolom Password dikosongkan saat update</span>
                  </label>
                )}
              </div>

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
                            return (
                              <tr key={item.row} className={rowBg}>
                                <td className="py-2 px-2.5 text-center font-mono text-slate-400 tabular-nums">
                                  {item.row}
                                </td>
                                <td className="py-2 px-3 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                                  {item.nisn || '-'}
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
                                    <KeyRound className="h-3 w-3 text-slate-400 shrink-0" />
                                    {item.password_mode === 'custom' ? (
                                      <span className="text-emerald-700">Kustom (••••)</span>
                                    ) : item.password_mode === 'keep_existing' ? (
                                      <span className="text-slate-500">Tetap</span>
                                    ) : (
                                      <span className="text-sky-700">Default (NISN)</span>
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
                                <td className="py-2 px-3 min-w-[210px]">
                                  {item.action === 'create' && (
                                    <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                      <span>Baru · {item.reason?.replace('Siswa baru · ', '')}</span>
                                    </span>
                                  )}
                                  {item.action === 'update' && (
                                    <div className="text-sky-800">
                                      <span className="font-semibold">Update</span>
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
                      Menampilkan 100 baris pertama dari {filteredItems.length} baris pada filter ini. Seluruh baris tetap diperiksa oleh server.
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
              : 'Password yang dikosongkan otomatis menggunakan NISN siswa.'}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleResetAndClose}
              className="flex-1 sm:flex-none rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 whitespace-nowrap"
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
                <Upload className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {importing
                    ? 'Memproses...'
                    : validating
                      ? 'Memeriksa Data...'
                      : validation
                        ? `Proses ${validation.summary.toCreate} Baru & ${validation.summary.toUpdate} Update`
                        : 'Upload Siswa'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
