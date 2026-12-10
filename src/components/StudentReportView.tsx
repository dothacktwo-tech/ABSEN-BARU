import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileDown,
  FileText,
  KeyRound,
  Loader2,
  Printer,
  RotateCcw,
  Search,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, downloadStudentReportCsv, fetchClassOptions } from '../lib/api';
import { useSearchDebounce } from '../lib/useDebounce';
import type {
  ClassOption,
  PaginationMeta,
  StudentReportRow,
  StudentReportStats,
} from '../types';
import { ConfirmModal } from './ConfirmModal';
import { Pagination } from './Pagination';
import { TableSkeletonRows } from './Skeleton';

interface StudentReportApiResponse {
  stats: StudentReportStats;
  students: StudentReportRow[];
  pagination: PaginationMeta;
}

interface StudentReportPrintPayload {
  stats: StudentReportStats;
  rows: StudentReportRow[];
  classLabel: string;
  statusLabel: string;
  passwordFilterLabel: string;
  printedAt: string;
  todayLong: string;
  dateSlug: string;
}

function escapeHtml(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPrintTimestampJakarta(): string {
  return (
    new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date()) + ' WIB'
  );
}

function formatTodayLongJakarta(): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());
}

function getDateSlugJakarta(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function buildStudentReportPrintHtml(
  schoolName: string,
  payload: StudentReportPrintPayload,
  orientation: 'landscape' | 'portrait',
  includeCredentials: boolean,
  includeSignature: boolean
): string {
  const title = includeCredentials
    ? 'Laporan Data Siswa & Akun Login Portal'
    : 'Laporan Data Induk Siswa';

  const metaCardsHtml = `
    <div class="meta-grid">
      <div class="meta-card">
        <div class="meta-label">Kelas</div>
        <div class="meta-value">${escapeHtml(payload.classLabel)}</div>
      </div>
      <div class="meta-card">
        <div class="meta-label">Filter Akun</div>
        <div class="meta-value">${escapeHtml(payload.statusLabel)} · ${escapeHtml(payload.passwordFilterLabel)}</div>
      </div>
      <div class="meta-card">
        <div class="meta-label">Jumlah Siswa</div>
        <div class="meta-value num">${payload.rows.length} siswa (${payload.stats.activeCount} aktif)</div>
      </div>
      <div class="meta-card">
        <div class="meta-label">Status Password</div>
        <div class="meta-value num">${payload.stats.defaultPasswordCount} default NISN · ${payload.stats.customPasswordCount} kustom</div>
      </div>
    </div>
  `;

  const bodyRowsHtml =
    payload.rows.length === 0
      ? `<tr><td colspan="${includeCredentials ? 9 : 8}" class="empty">Tidak ada data siswa yang sesuai dengan filter.</td></tr>`
      : payload.rows
          .map((row, idx) => {
            const passwordDisplay =
              row.password_type === 'default_nisn'
                ? escapeHtml(row.account_password || row.nisn)
                : '<span class="muted italic">Password Kustom (Terenkripsi)</span>';

            return `
              <tr>
                <td class="center num">${idx + 1}</td>
                <td class="mono num nowrap">${escapeHtml(row.nisn)}</td>
                <td class="bold">${escapeHtml(row.full_name)}</td>
                <td class="center">${escapeHtml(row.gender)}</td>
                <td class="nowrap">${escapeHtml(row.class_name)}</td>
                <td class="mono nowrap">${escapeHtml(row.rfid_uid || '-')}</td>
                ${
                  includeCredentials
                    ? `<td class="mono nowrap">${escapeHtml(row.username || row.nisn)}</td>
                       <td class="mono nowrap">${passwordDisplay}</td>`
                    : `<td class="mono nowrap">${escapeHtml(row.parent_phone || '-')}</td>`
                }
                <td class="center nowrap ${row.is_active ? 'green' : 'red'}">${row.is_active ? 'Aktif' : 'Nonaktif'}</td>
              </tr>
            `;
          })
          .join('');

  const tableHtml = `
    <table>
      <thead>
        <tr>
          <th class="center" style="width:32px">No</th>
          <th>NISN</th>
          <th>Nama Siswa</th>
          <th class="center" style="width:34px">JK</th>
          <th>Kelas</th>
          <th>Nomor RFID</th>
          ${
            includeCredentials
              ? '<th>Username Login</th><th>Password Login</th>'
              : '<th>No. HP Orang Tua</th>'
          }
          <th class="center">Status</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRowsHtml}
      </tbody>
    </table>
  `;

  const securityNoteHtml = includeCredentials
    ? `<div class="conf-note">Dokumen Rahasia: Berisi data username dan password login portal siswa. Simpan dan distribusikan hanya kepada siswa/wali yang berhak.</div>`
    : '';

  const signatureHtml = includeSignature
    ? `
      <div class="sig-block">
        <div class="sig-col">
          <div>Mengetahui,</div>
          <div>Kepala ${escapeHtml(schoolName)}</div>
          <div class="sig-space"></div>
          <div class="sig-line">( ........................................ )</div>
          <div class="sig-nip">NIP. ....................................</div>
        </div>
        <div class="sig-col">
          <div>Lumbung, ${escapeHtml(payload.todayLong)}</div>
          <div>Administrator / Tata Usaha</div>
          <div class="sig-space"></div>
          <div class="sig-line">( ........................................ )</div>
          <div class="sig-nip">NIP. ....................................</div>
        </div>
      </div>
    `
    : '';

  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)} - ${escapeHtml(schoolName)}</title>
  <style>
    @page {
      size: A4 ${orientation};
      margin: 12mm;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      font-size: 11px;
      line-height: 1.4;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .doc { width: 100%; }
    .kop {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      border-bottom: 2.5px solid #0f172a;
      padding-bottom: 8px;
      margin-bottom: 10px;
    }
    .kop-school {
      font-size: 17px;
      font-weight: 800;
      letter-spacing: -0.02em;
      text-transform: uppercase;
      color: #0f172a;
      margin: 0;
    }
    .kop-title {
      font-size: 12px;
      font-weight: 700;
      color: #1e293b;
      margin-top: 2px;
    }
    .kop-sub {
      text-align: right;
      font-size: 10px;
      color: #475569;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      margin-bottom: 10px;
    }
    .meta-card {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 6px 9px;
      background: #f8fafc;
    }
    .meta-label {
      font-size: 9px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #64748b;
    }
    .meta-value {
      font-size: 11px;
      font-weight: 700;
      color: #0f172a;
      margin-top: 2px;
    }
    .conf-note {
      margin-bottom: 10px;
      padding: 6px 10px;
      border: 1px solid #fde68a;
      border-radius: 6px;
      background: #fffbeb;
      color: #92400e;
      font-size: 10px;
      font-weight: 600;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: ${orientation === 'landscape' ? '10.5px' : '9.5px'};
    }
    th {
      background: #f1f5f9;
      color: #0f172a;
      font-weight: 700;
      text-align: left;
      padding: 6px 6px;
      border: 1px solid #cbd5e1;
      font-size: 10px;
    }
    td {
      padding: 5px 6px;
      border: 1px solid #cbd5e1;
      vertical-align: middle;
      color: #1e293b;
    }
    tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    tbody tr:nth-child(even) {
      background: #f8fafc;
    }
    .center { text-align: center; }
    .bold { font-weight: 700; }
    .nowrap { white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; }
    .num { font-variant-numeric: tabular-nums; }
    .green { color: #047857; font-weight: 600; }
    .red { color: #be123c; font-weight: 600; }
    .muted { color: #64748b; }
    .italic { font-style: italic; font-family: inherit; }
    .empty { text-align: center; padding: 20px; color: #64748b; }
    .sig-block {
      margin-top: 22px;
      display: flex;
      justify-content: space-between;
      gap: 32px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .sig-col {
      width: 240px;
      text-align: center;
      font-size: 10.5px;
      color: #1e293b;
    }
    .sig-space { height: 54px; }
    .sig-line { font-weight: 700; }
    .sig-nip { font-size: 10px; color: #475569; margin-top: 2px; }
    @media screen {
      body { padding: 20px; background: #f1f5f9; }
      .doc {
        max-width: ${orientation === 'landscape' ? '1060px' : '780px'};
        margin: 0 auto;
        background: #ffffff;
        padding: 24px;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
      }
    }
  </style>
</head>
<body>
  <div class="doc">
    <div class="kop">
      <div>
        <h1 class="kop-school">${escapeHtml(schoolName)}</h1>
        <div class="kop-title">${escapeHtml(title)}</div>
      </div>
      <div class="kop-sub">
        <div>Sistem Absensi RFID · Dokumen Admin</div>
        <div>Dicetak: ${escapeHtml(payload.printedAt)}</div>
      </div>
    </div>
    ${metaCardsHtml}
    ${securityNoteHtml}
    ${tableHtml}
    ${signatureHtml}
  </div>
</body>
</html>`;
}

interface StudentReportViewProps {
  schoolName?: string;
}

export function StudentReportView({ schoolName = 'SMAN 1 Lumbung' }: StudentReportViewProps) {
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [classId, setClassId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [passwordFilter, setPasswordFilter] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useSearchDebounce(search, 450, 3);

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(15);
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<StudentReportRow[]>([]);
  const [stats, setStats] = useState<StudentReportStats>({
    total: 0,
    activeCount: 0,
    inactiveCount: 0,
    defaultPasswordCount: 0,
    customPasswordCount: 0,
    registeredRfidCount: 0,
  });
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 15,
    total: 0,
    totalPages: 1,
  });

  // Credential display & export controls
  const [showPasswordsOnScreen, setShowPasswordsOnScreen] = useState(false);
  const [includeCredentialsInPrint, setIncludeCredentialsInPrint] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [preparingPrint, setPreparingPrint] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [feedbackMsg, setFeedbackMsg] = useState('');

  // Reset password modals
  const [bulkResetConfirmOpen, setBulkResetConfirmOpen] = useState(false);
  const [singleResetTarget, setSingleResetTarget] = useState<StudentReportRow | null>(null);
  const [resetting, setResetting] = useState(false);

  // Print preview modal state
  const previewIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [printPayload, setPrintPayload] = useState<StudentReportPrintPayload | null>(null);
  const [printOrientation, setPrintOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const [includeSignature, setIncludeSignature] = useState(true);
  const [printingNow, setPrintingNow] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfNotice, setPdfNotice] = useState('');

  useEffect(() => {
    void fetchClassOptions()
      .then(setClasses)
      .catch((err) => console.error('Failed to load class options:', err));
  }, []);

  useEffect(() => {
    setPage(1);
  }, [classId, statusFilter, passwordFilter, debouncedSearch]);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
      });
      if (classId) params.set('classId', classId);
      if (statusFilter) params.set('status', statusFilter);
      if (passwordFilter) params.set('passwordStatus', passwordFilter);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const res = await apiFetch<StudentReportApiResponse>(`/api/reports/students?${params.toString()}`);
      setRows(res.students);
      setStats(res.stats);
      setPagination(res.pagination);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat laporan data siswa.');
    } finally {
      setLoading(false);
    }
  }, [page, limit, classId, statusFilter, passwordFilter, debouncedSearch]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  function getFilterLabels() {
    const classLabel = classId
      ? classes.find((c) => String(c.id) === classId)?.class_name || 'Kelas Terpilih'
      : 'Semua Kelas';
    const statusLabel =
      statusFilter === 'active' ? 'Aktif' : statusFilter === 'inactive' ? 'Nonaktif' : 'Semua Status';
    const passwordFilterLabel =
      passwordFilter === 'default'
        ? 'Password Default (NISN)'
        : passwordFilter === 'custom'
          ? 'Password Kustom'
          : 'Semua Password';
    return { classLabel, statusLabel, passwordFilterLabel };
  }

  async function handleExportCsv() {
    setExportingCsv(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams({
        includeCredentials: includeCredentialsInPrint ? '1' : '0',
      });
      if (classId) params.set('classId', classId);
      if (statusFilter) params.set('status', statusFilter);
      if (passwordFilter) params.set('passwordStatus', passwordFilter);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      await downloadStudentReportCsv(params);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mengunduh file CSV.');
    } finally {
      setExportingCsv(false);
    }
  }

  async function handleOpenPrintPreview() {
    setPreparingPrint(true);
    setErrorMsg('');
    setPdfNotice('');
    try {
      const params = new URLSearchParams({ printAll: '1' });
      if (classId) params.set('classId', classId);
      if (statusFilter) params.set('status', statusFilter);
      if (passwordFilter) params.set('passwordStatus', passwordFilter);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const res = await apiFetch<StudentReportApiResponse>(`/api/reports/students?${params.toString()}`);
      const labels = getFilterLabels();

      setPrintPayload({
        stats: res.stats,
        rows: res.students,
        classLabel: labels.classLabel,
        statusLabel: labels.statusLabel,
        passwordFilterLabel: labels.passwordFilterLabel,
        printedAt: formatPrintTimestampJakarta(),
        todayLong: formatTodayLongJakarta(),
        dateSlug: getDateSlugJakarta(),
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menyiapkan pratinjau cetak laporan siswa.');
    } finally {
      setPreparingPrint(false);
    }
  }

  async function handleDownloadPdf() {
    if (!printPayload) return;
    setDownloadingPdf(true);
    setPdfNotice('');
    setErrorMsg('');
    try {
      const { generateAndDownloadStudentReportPdf } = await import('../lib/reportPdf');
      const filename = generateAndDownloadStudentReportPdf(
        {
          schoolName,
          classLabel: printPayload.classLabel,
          statusLabel: printPayload.statusLabel,
          passwordFilterLabel: printPayload.passwordFilterLabel,
          includeCredentials: includeCredentialsInPrint,
          printedAt: printPayload.printedAt,
          todayLong: printPayload.todayLong,
          dateSlug: printPayload.dateSlug,
          stats: printPayload.stats,
          rows: printPayload.rows,
        },
        printOrientation,
        includeSignature
      );
      setPdfNotice(`File PDF berhasil diunduh: ${filename}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal membuat file PDF.');
    } finally {
      setDownloadingPdf(false);
    }
  }

  function handleExecutePrint() {
    if (!printPayload) return;
    setPrintingNow(true);
    setPdfNotice('');
    try {
      const previewWin = previewIframeRef.current?.contentWindow;
      if (previewWin) {
        previewWin.focus();
        previewWin.print();
        setTimeout(() => setPrintingNow(false), 600);
        return;
      }
      window.print();
    } catch {
      window.print();
    } finally {
      setTimeout(() => setPrintingNow(false), 600);
    }
  }

  async function handleConfirmBulkReset() {
    setResetting(true);
    setErrorMsg('');
    setFeedbackMsg('');
    try {
      const res = await apiFetch<{ resetCount: number; message: string }>(
        '/api/reports/students/reset-passwords',
        {
          method: 'POST',
          body: JSON.stringify({
            classId: classId ? Number(classId) : undefined,
            status: statusFilter || undefined,
          }),
        }
      );
      setBulkResetConfirmOpen(false);
      setFeedbackMsg(res.message);
      await loadReport();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mereset password akun siswa.');
    } finally {
      setResetting(false);
    }
  }

  async function handleConfirmSingleReset() {
    if (!singleResetTarget) return;
    setResetting(true);
    setErrorMsg('');
    setFeedbackMsg('');
    try {
      const res = await apiFetch<{ resetCount: number; message: string }>(
        '/api/reports/students/reset-passwords',
        {
          method: 'POST',
          body: JSON.stringify({
            studentIds: [singleResetTarget.id],
          }),
        }
      );
      setSingleResetTarget(null);
      setFeedbackMsg(res.message);
      await loadReport();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mereset password siswa.');
    } finally {
      setResetting(false);
    }
  }

  const previewHtml = printPayload
    ? buildStudentReportPrintHtml(
        schoolName,
        printPayload,
        printOrientation,
        includeCredentialsInPrint,
        includeSignature
      )
    : '';

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="print:hidden flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Laporan Data Siswa &amp; Akun</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>{stats.total} siswa</span>
            <span aria-hidden="true">·</span>
            <span>{stats.activeCount} aktif</span>
            <span aria-hidden="true">·</span>
            <span>{stats.registeredRfidCount} kartu RFID</span>
            <span aria-hidden="true">·</span>
            <span>{stats.defaultPasswordCount} password default (NISN)</span>
            {stats.customPasswordCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 font-medium">{stats.customPasswordCount} password kustom</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {stats.customPasswordCount > 0 && (
            <button
              type="button"
              onClick={() => setBulkResetConfirmOpen(true)}
              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100/80 px-3 py-2 text-xs font-semibold text-amber-800 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0" />
              <span>Reset ke NISN ({stats.customPasswordCount})</span>
            </button>
          )}

          <button
            type="button"
            disabled={preparingPrint || loading}
            onClick={() => void handleOpenPrintPreview()}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-lg border border-sky-200 bg-sky-50/70 hover:bg-sky-100/80 disabled:opacity-60 px-3.5 py-2 text-xs font-semibold text-sky-700 transition-colors whitespace-nowrap shrink-0"
          >
            {preparingPrint ? (
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
            ) : (
              <Printer className="h-4 w-4 shrink-0" />
            )}
            <span>{preparingPrint ? 'Menyiapkan...' : 'Cetak / PDF'}</span>
          </button>

          <button
            type="button"
            disabled={exportingCsv || loading}
            onClick={() => void handleExportCsv()}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4 shrink-0" />
            <span>{exportingCsv ? 'Mengunduh...' : 'Export CSV'}</span>
          </button>
        </div>
      </div>

      {/* Credential Confidentiality Notice */}
      <div className="print:hidden flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-900">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-semibold text-amber-950">
              Dokumen Khusus Administrator — Data Akun Login Siswa
            </p>
            <p className="text-[11.5px] text-amber-800 leading-relaxed">
              Siswa dengan password standar otomatis menggunakan <strong>NISN</strong> sebagai password awal.
              Jika siswa sudah mengubah password ke password kustom (terenkripsi), gunakan tombol{' '}
              <strong>Reset ke NISN</strong> apabila perlu mencetak kartu login baru dengan password standar.
            </p>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="print:hidden rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
          {errorMsg}
        </div>
      )}

      {feedbackMsg && (
        <div className="print:hidden flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{feedbackMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackMsg('')}
            className="text-emerald-700 hover:text-emerald-900"
            aria-label="Tutup notifikasi"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Filter & Credential Options Panel */}
      <div className="print:hidden rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="stu-rep-class">
              Kelas
            </label>
            <select
              id="stu-rep-class"
              value={classId}
              onChange={(e) => setClassId(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
            >
              <option value="">Semua Kelas</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.class_name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="stu-rep-status">
              Status Akun Siswa
            </label>
            <select
              id="stu-rep-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
            >
              <option value="">Semua Status</option>
              <option value="active">Aktif</option>
              <option value="inactive">Nonaktif</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="stu-rep-pw">
              Status Password Login
            </label>
            <select
              id="stu-rep-pw"
              value={passwordFilter}
              onChange={(e) => setPasswordFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
            >
              <option value="">Semua Jenis Password</option>
              <option value="default">Default (NISN)</option>
              <option value="custom">Password Kustom (Terenkripsi)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="stu-rep-search">
              Cari Siswa / Akun
            </label>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                id="stu-rep-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Nama, NISN, username, RFID..."
                className="w-full rounded-lg border border-slate-200 pl-8 pr-2.5 py-2 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setShowPasswordsOnScreen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors whitespace-nowrap shrink-0"
            >
              {showPasswordsOnScreen ? (
                <EyeOff className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              ) : (
                <Eye className="h-3.5 w-3.5 text-sky-600 shrink-0" />
              )}
              <span>{showPasswordsOnScreen ? 'Sembunyikan Password' : 'Tampilkan Password'}</span>
            </button>

            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeCredentialsInPrint}
                onChange={(e) => setIncludeCredentialsInPrint(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
              />
              <span>Sertakan Username &amp; Password saat Cetak / PDF / Export CSV</span>
            </label>
          </div>

          <div className="text-[11.5px] text-slate-500 tabular-nums">
            Total sesuai filter: <strong className="text-slate-800">{pagination.total}</strong> siswa
          </div>
        </div>
      </div>

      {/* Student Data & Credentials Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-semibold text-slate-500">
                <th className="py-3 px-3 w-12 text-center">No</th>
                <th className="py-3 px-4">NISN</th>
                <th className="py-3 px-4">Nama Siswa</th>
                <th className="py-3 px-3 text-center">JK</th>
                <th className="py-3 px-4">Kelas</th>
                <th className="py-3 px-4">Nomor RFID</th>
                <th className="py-3 px-4">Username Login</th>
                <th className="py-3 px-4">Password Login</th>
                <th className="py-3 px-3 text-center">Status</th>
                <th className="py-3 px-4 text-right print:hidden">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {loading ? (
                <TableSkeletonRows rows={8} columns={10} />
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center">
                    <Users className="h-8 w-8 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm font-medium text-slate-700">Belum ada data siswa sesuai filter</p>
                    <p className="mt-1 text-xs text-slate-500">
                      Tambahkan data siswa melalui menu Data Siswa atau ubah filter pencarian di atas.
                    </p>
                  </td>
                </tr>
              ) : (
                rows.map((row, idx) => {
                  const rowNo = (pagination.page - 1) * pagination.limit + idx + 1;
                  const isDefaultPw = row.password_type === 'default_nisn';
                  const defaultVal = row.account_password || row.nisn;

                  return (
                    <tr key={row.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                        {rowNo}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {row.nisn}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900">{row.full_name}</div>
                        {row.parent_phone && (
                          <div className="text-[11px] text-slate-500 tabular-nums">HP: {row.parent_phone}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center text-xs font-medium text-slate-700">
                        {row.gender}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">{row.class_name}</td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {row.rfid_uid || <span className="text-slate-400">-</span>}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs font-semibold text-sky-700 whitespace-nowrap">
                        {row.username}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        {isDefaultPw ? (
                          <div className="flex items-center gap-1.5 font-mono text-xs text-slate-800 tabular-nums">
                            <KeyRound className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                            <span>{showPasswordsOnScreen ? defaultVal : '••••••••'}</span>
                            <span className="text-[11px] font-sans font-medium text-emerald-700">
                              (Default NISN)
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs font-medium text-amber-700">
                            Password Kustom (Terenkripsi)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <span
                          className={`text-xs font-semibold ${
                            row.is_active ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {row.is_active ? 'Aktif' : 'Nonaktif'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap print:hidden">
                        {!isDefaultPw ? (
                          <button
                            type="button"
                            onClick={() => setSingleResetTarget(row)}
                            className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 hover:bg-amber-100 px-2.5 py-1 text-[11px] font-semibold text-amber-800 transition-colors whitespace-nowrap shrink-0"
                          >
                            <RotateCcw className="h-3 w-3 shrink-0" />
                            <span>Reset NISN</span>
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">Siap cetak</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="print:hidden">
          <Pagination
            meta={pagination}
            loading={loading}
            limitOptions={[15, 30, 50, 100]}
            onPageChange={setPage}
            onLimitChange={(nextLimit) => {
              setLimit(nextLimit);
              setPage(1);
            }}
          />
        </div>
      </div>

      {/* Print Preview & PDF Modal */}
      {printPayload && (
        <div
          className="print:hidden fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-label="Pratinjau Cetak Laporan Data Siswa"
        >
          <div className="flex flex-col w-full max-w-[1160px] h-[90vh] rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 sm:px-5 py-3">
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 flex items-center gap-2">
                  <FileText className="h-4 w-4 text-sky-600 shrink-0" />
                  <span>Pratinjau Cetak Laporan Data Siswa &amp; Akun</span>
                </h2>
                <p className="text-xs text-slate-500 tabular-nums">
                  Memuat seluruh {printPayload.rows.length} siswa sesuai filter ({printPayload.classLabel}).
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setPrintOrientation('landscape')}
                    className={`rounded-md px-2.5 py-1 font-semibold transition-colors whitespace-nowrap ${
                      printOrientation === 'landscape'
                        ? 'bg-sky-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Landscape
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrintOrientation('portrait')}
                    className={`rounded-md px-2.5 py-1 font-semibold transition-colors whitespace-nowrap ${
                      printOrientation === 'portrait'
                        ? 'bg-sky-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Portrait
                  </button>
                </div>

                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer select-none whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={includeCredentialsInPrint}
                    onChange={(e) => setIncludeCredentialsInPrint(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span>Akun (User &amp; Pass)</span>
                </label>

                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer select-none whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={includeSignature}
                    onChange={(e) => setIncludeSignature(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span>Tanda Tangan</span>
                </label>

                <button
                  type="button"
                  disabled={printingNow}
                  onClick={handleExecutePrint}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-60 px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors whitespace-nowrap shrink-0"
                >
                  {printingNow ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600 shrink-0" />
                  ) : (
                    <Printer className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                  )}
                  <span>{printingNow ? 'Membuka...' : 'Cetak Langsung'}</span>
                </button>

                <button
                  type="button"
                  disabled={downloadingPdf}
                  onClick={handleDownloadPdf}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0EA5E9] hover:bg-sky-600 disabled:opacity-60 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                >
                  {downloadingPdf ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                  ) : (
                    <FileDown className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{downloadingPdf ? 'Membuat PDF...' : 'Unduh PDF (.pdf)'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setPrintPayload(null);
                    setPdfNotice('');
                  }}
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
                  aria-label="Tutup pratinjau cetak"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {pdfNotice && (
              <div className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-5 py-2 text-xs font-medium text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                <span>{pdfNotice}</span>
              </div>
            )}

            <div className="flex-1 bg-slate-100 overflow-hidden">
              <iframe
                ref={previewIframeRef}
                title="Pratinjau Dokumen Laporan Data Siswa"
                srcDoc={previewHtml}
                className="w-full h-full border-0 bg-slate-100"
              />
            </div>
          </div>
        </div>
      )}

      {/* Bulk Reset Password to Default NISN Confirm Modal */}
      <ConfirmModal
        open={bulkResetConfirmOpen}
        title="Reset Password Siswa ke Default (NISN)?"
        description={`Sebanyak ${stats.customPasswordCount} akun siswa pada filter saat ini memiliki password kustom terenkripsi. Mereset ke NISN akan mengembalikan password login siswa tersebut menjadi nomor NISN masing-masing agar bisa langsung dicetak pada laporan akun.`}
        confirmLabel="Ya, Reset ke NISN"
        tone="warning"
        loading={resetting}
        onCancel={() => setBulkResetConfirmOpen(false)}
        onConfirm={() => void handleConfirmBulkReset()}
      />

      {/* Single Reset Password Confirm Modal */}
      <ConfirmModal
        open={Boolean(singleResetTarget)}
        title={`Reset Password ${singleResetTarget?.full_name || ''}?`}
        description={`Password login siswa ${singleResetTarget?.full_name || ''} (${singleResetTarget?.nisn || ''}) akan dikembalikan menjadi NISN masing-masing sehingga langsung tampil dan siap dicetak.`}
        confirmLabel="Ya, Reset ke NISN"
        tone="warning"
        loading={resetting}
        onCancel={() => setSingleResetTarget(null)}
        onConfirm={() => void handleConfirmSingleReset()}
      />
    </div>
  );
}
