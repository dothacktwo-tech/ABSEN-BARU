import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Download,
  FileDown,
  Loader2,
  Printer,
  Search,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, downloadCsvExport, fetchClassOptions } from '../lib/api';
import { formatAttendanceNotesWithLate, formatLateStatusText } from '../lib/attendanceFormat';
import { useSearchDebounce } from '../lib/useDebounce';
import type {
  AttendanceRecord,
  ClassOption,
  PaginationMeta,
  StudentAttendanceSummary,
} from '../types';
import { Pagination } from './Pagination';
import { TableSkeletonRows } from './Skeleton';
import { StatusTag } from './StatusTag';

function getDateOffsetJakarta(daysOffset: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + daysOffset * 86400000));
}

function getCurrentMonthJakarta(): string {
  return getDateOffsetJakarta(0).slice(0, 7);
}

function getMonthBounds(yearMonth: string): { start: string; end: string } {
  const [yStr, mStr] = yearMonth.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (!year || !month) {
    const today = getDateOffsetJakarta(0);
    return { start: today, end: today };
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  const dd = String(lastDay).padStart(2, '0');
  return {
    start: `${year}-${mm}-01`,
    end: `${year}-${mm}-${dd}`,
  };
}

function formatIndonesianDate(isoDate: string): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '-';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dateObj = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dateObj);
}

function formatPrintTimestampJakarta(): string {
  return (
    new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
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

function escapeHtml(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface SummaryApiResponse {
  startDate: string;
  endDate: string;
  effectiveDays: number;
  holidayDays: number;
  totalCalendarDays: number;
  summary: StudentAttendanceSummary[];
  pagination: PaginationMeta;
}

interface LogsApiResponse {
  startDate: string;
  endDate: string;
  stats: {
    total: number;
    hadir: number;
    terlambat: number;
    izinSakit: number;
    alpa: number;
  };
  records: AttendanceRecord[];
  pagination: PaginationMeta;
}

type PrintPayload =
  | {
      mode: 'summary';
      data: SummaryApiResponse;
      classLabel: string;
      statusLabel: string;
      printedAt: string;
      todayLong: string;
    }
  | {
      mode: 'logs';
      data: LogsApiResponse;
      classLabel: string;
      statusLabel: string;
      printedAt: string;
      todayLong: string;
    };

function buildPrintableReportHtml(
  schoolName: string,
  payload: PrintPayload,
  orientation: 'landscape' | 'portrait',
  includeSignature: boolean
): string {
  const title =
    payload.mode === 'summary'
      ? 'LAPORAN REKAPITULASI KEHADIRAN SISWA'
      : 'LAPORAN LOG KEHADIRAN HARIAN SISWA';

  const periodText = `${formatIndonesianDate(payload.data.startDate)} s.d. ${formatIndonesianDate(payload.data.endDate)}`;

  let metaCardsHtml = '';
  let tableHtml = '';

  if (payload.mode === 'summary') {
    const rows = payload.data.summary;
    const totals = rows.reduce(
      (acc, r) => {
        acc.hadir += r.hadir;
        acc.terlambat += r.terlambat;
        acc.izin += r.izin;
        acc.sakit += r.sakit;
        acc.alpa += r.alpa;
        acc.belum += r.belum_absen;
        acc.masuk += r.total_masuk;
        acc.pctSum += r.percentage;
        return acc;
      },
      { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0, belum: 0, masuk: 0, pctSum: 0 }
    );
    const avgPct = rows.length > 0 ? Math.round(totals.pctSum / rows.length) : 0;

    metaCardsHtml = `
      <div class="meta-grid">
        <div class="meta-item"><span class="meta-label">Periode</span><span class="meta-val">${escapeHtml(periodText)}</span></div>
        <div class="meta-item"><span class="meta-label">Kelas</span><span class="meta-val">${escapeHtml(payload.classLabel)}</span></div>
        <div class="meta-item"><span class="meta-label">Total Siswa</span><span class="meta-val">${rows.length} siswa</span></div>
        <div class="meta-item"><span class="meta-label">Hari Efektif / Libur</span><span class="meta-val">${payload.data.effectiveDays} hari efektif · ${payload.data.holidayDays} libur</span></div>
      </div>
    `;

    const bodyRows =
      rows.length === 0
        ? `<tr><td colspan="12" class="empty">Tidak ada data siswa pada filter yang dipilih.</td></tr>`
        : rows
            .map(
              (r, idx) => `
          <tr>
            <td class="num center">${idx + 1}</td>
            <td class="mono">${escapeHtml(r.nisn)}</td>
            <td class="bold">${escapeHtml(r.full_name)}</td>
            <td class="nowrap">${escapeHtml(r.class_name)}</td>
            <td class="num center green">${r.hadir}</td>
            <td class="num center amber">${r.terlambat}</td>
            <td class="num center blue">${r.izin}</td>
            <td class="num center indigo">${r.sakit}</td>
            <td class="num center red">${r.alpa}</td>
            <td class="num center muted">${r.belum_absen}</td>
            <td class="num center bold">${r.total_masuk} / ${r.effective_days}</td>
            <td class="num right bold">${r.percentage}%</td>
          </tr>`
            )
            .join('');

    const footerRow =
      rows.length > 0
        ? `<tfoot>
            <tr class="summary-row">
              <td colspan="4" class="bold">TOTAL / RATA-RATA (${rows.length} SISWA)</td>
              <td class="num center bold">${totals.hadir}</td>
              <td class="num center bold">${totals.terlambat}</td>
              <td class="num center bold">${totals.izin}</td>
              <td class="num center bold">${totals.sakit}</td>
              <td class="num center bold">${totals.alpa}</td>
              <td class="num center bold">${totals.belum}</td>
              <td class="num center bold">${totals.masuk}</td>
              <td class="num right bold">${avgPct}%</td>
            </tr>
          </tfoot>`
        : '';

    tableHtml = `
      <table>
        <thead>
          <tr>
            <th class="center" style="width:32px">No</th>
            <th style="width:92px">NISN</th>
            <th>Nama Siswa</th>
            <th style="width:88px">Kelas</th>
            <th class="center" style="width:46px">Hadir</th>
            <th class="center" style="width:62px">Terlambat</th>
            <th class="center" style="width:40px">Izin</th>
            <th class="center" style="width:44px">Sakit</th>
            <th class="center" style="width:42px">Alpa</th>
            <th class="center" style="width:54px">Belum</th>
            <th class="center" style="width:74px">Total Masuk</th>
            <th class="right" style="width:66px">Persentase</th>
          </tr>
        </thead>
        <tbody>${bodyRows}</tbody>
        ${footerRow}
      </table>
    `;
  } else {
    const rows = payload.data.records;
    const stats = payload.data.stats;

    metaCardsHtml = `
      <div class="meta-grid">
        <div class="meta-item"><span class="meta-label">Periode</span><span class="meta-val">${escapeHtml(periodText)}</span></div>
        <div class="meta-item"><span class="meta-label">Kelas / Status</span><span class="meta-val">${escapeHtml(payload.classLabel)} · ${escapeHtml(payload.statusLabel)}</span></div>
        <div class="meta-item"><span class="meta-label">Total Catatan</span><span class="meta-val">${stats.total} catatan${rows.length < stats.total ? ` (ditampilkan ${rows.length})` : ''}</span></div>
        <div class="meta-item"><span class="meta-label">Ringkasan Status</span><span class="meta-val">Hadir ${stats.hadir} · Terlambat ${stats.terlambat} · Izin/Sakit ${stats.izinSakit} · Alpa ${stats.alpa}</span></div>
      </div>
    `;

    const bodyRows =
      rows.length === 0
        ? `<tr><td colspan="9" class="empty">Tidak ada catatan absensi pada rentang yang dipilih.</td></tr>`
        : rows
            .map(
              (r, idx) => `
          <tr>
            <td class="num center">${idx + 1}</td>
            <td class="mono nowrap">${escapeHtml(r.date)}</td>
            <td class="mono">${escapeHtml(r.nisn)}</td>
            <td class="bold">${escapeHtml(r.full_name)}</td>
            <td class="nowrap">${escapeHtml(r.class_name)}</td>
            <td class="mono center">${escapeHtml(r.check_in_time || '-')}</td>
            <td class="mono center">${escapeHtml(r.check_out_time || '-')}</td>
            <td class="center bold">${escapeHtml(formatLateStatusText(r.status, r.late_detail))}</td>
            <td>${escapeHtml(formatAttendanceNotesWithLate(r.notes, r.status, r.late_detail))}</td>
          </tr>`
            )
            .join('');

    tableHtml = `
      <table>
        <thead>
          <tr>
            <th class="center" style="width:32px">No</th>
            <th style="width:82px">Tanggal</th>
            <th style="width:92px">NISN</th>
            <th>Nama Siswa</th>
            <th style="width:84px">Kelas</th>
            <th class="center" style="width:66px">Masuk</th>
            <th class="center" style="width:66px">Pulang</th>
            <th class="center" style="width:72px">Status</th>
            <th>Keterangan</th>
          </tr>
        </thead>
        <tbody>${bodyRows}</tbody>
      </table>
    `;
  }

  const signatureHtml = includeSignature
    ? `
      <div class="sig-block">
        <div class="sig-col">
          <div>Mengetahui,</div>
          <div>Kepala ${escapeHtml(schoolName)}</div>
          <div class="sig-space"></div>
          <div class="sig-line">( ............................................ )</div>
          <div class="sig-nip">NIP. ........................................</div>
        </div>
        <div class="sig-col">
          <div>Lumbung, ${escapeHtml(payload.todayLong)}</div>
          <div>Petugas Absensi / Wali Kelas</div>
          <div class="sig-space"></div>
          <div class="sig-line">( ............................................ )</div>
          <div class="sig-nip">NIP. ........................................</div>
        </div>
      </div>
    `
    : '';

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(title)} — ${escapeHtml(schoolName)}</title>
  <style>
    @page {
      size: A4 ${orientation};
      margin: 12mm;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: 'Segoe UI', system-ui, -apple-system, Arial, sans-serif;
      font-size: 11px;
      color: #0f172a;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .doc {
      width: 100%;
    }
    .kop {
      border-bottom: 2.5px solid #0f172a;
      padding-bottom: 10px;
      margin-bottom: 12px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 16px;
    }
    .kop-school {
      font-size: 16px;
      font-weight: 800;
      letter-spacing: -0.01em;
      color: #0f172a;
      margin: 0;
    }
    .kop-title {
      font-size: 12.5px;
      font-weight: 700;
      color: #1e293b;
      margin-top: 2px;
    }
    .kop-sub {
      font-size: 10px;
      color: #475569;
      text-align: right;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      margin-bottom: 12px;
    }
    .meta-item {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 6px 8px;
      background: #f8fafc;
    }
    .meta-label {
      display: block;
      font-size: 9.5px;
      font-weight: 600;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .meta-val {
      display: block;
      font-size: 10.5px;
      font-weight: 700;
      color: #0f172a;
      margin-top: 2px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.5px;
    }
    thead {
      display: table-header-group;
    }
    tfoot {
      display: table-footer-group;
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
    .summary-row td {
      background: #e2e8f0 !important;
      color: #0f172a;
      font-weight: 700;
    }
    .center { text-align: center; }
    .right { text-align: right; }
    .bold { font-weight: 700; }
    .nowrap { white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; }
    .num { font-variant-numeric: tabular-nums; }
    .green { color: #047857; }
    .amber { color: #b45309; }
    .blue { color: #0369a1; }
    .indigo { color: #4338ca; }
    .red { color: #be123c; }
    .muted { color: #64748b; }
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
        <div>Sistem Absensi RFID</div>
        <div>Dicetak: ${escapeHtml(payload.printedAt)}</div>
      </div>
    </div>
    ${metaCardsHtml}
    ${tableHtml}
    ${signatureHtml}
  </div>
</body>
</html>`;
}

interface ReportsViewProps {
  schoolName?: string;
}

export function ReportsView({ schoolName = 'SMAN 1 Lumbung' }: ReportsViewProps) {
  const [activeTab, setActiveTab] = useState<'summary' | 'logs'>('summary');
  const [selectedMonth, setSelectedMonth] = useState(getCurrentMonthJakarta);
  const [startDate, setStartDate] = useState(() => getMonthBounds(getCurrentMonthJakarta()).start);
  const [endDate, setEndDate] = useState(() => getMonthBounds(getCurrentMonthJakarta()).end);
  const [classId, setClassId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useSearchDebounce(search, 450, 3);

  const [summaryPage, setSummaryPage] = useState(1);
  const [summaryLimit, setSummaryLimit] = useState(10);
  const [logsPage, setLogsPage] = useState(1);
  const [logsLimit, setLogsLimit] = useState(15);

  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [logsData, setLogsData] = useState<LogsApiResponse | null>(null);
  const [summaryData, setSummaryData] = useState<SummaryApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  // Print preview & PDF export state
  const previewIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [preparingPrint, setPreparingPrint] = useState(false);
  const [printError, setPrintError] = useState('');
  const [printPayload, setPrintPayload] = useState<PrintPayload | null>(null);
  const [printOrientation, setPrintOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const [includeSignature, setIncludeSignature] = useState(true);
  const [printingNow, setPrintingNow] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfNotice, setPdfNotice] = useState('');

  // Load lightweight cached class dropdown once
  useEffect(() => {
    void fetchClassOptions()
      .then(setClasses)
      .catch((err) => console.error('Failed to load class options:', err));
  }, []);

  // Reset pagination whenever filters change
  useEffect(() => {
    setSummaryPage(1);
    setLogsPage(1);
  }, [startDate, endDate, classId, status, debouncedSearch]);

  // Only fetch the active tab's endpoint to avoid unnecessary server & DB bandwidth
  const loadActiveTab = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ startDate, endDate });
      if (classId) params.set('classId', classId);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      if (activeTab === 'summary') {
        params.set('page', String(summaryPage));
        params.set('limit', String(summaryLimit));
        const res = await apiFetch<SummaryApiResponse>(`/api/attendance/summary?${params.toString()}`);
        setSummaryData(res);
      } else {
        if (status) params.set('status', status);
        params.set('page', String(logsPage));
        params.set('limit', String(logsLimit));
        const res = await apiFetch<LogsApiResponse>(`/api/attendance/reports?${params.toString()}`);
        setLogsData(res);
      }
    } catch (err) {
      console.error('Failed to load reports:', err);
    } finally {
      setLoading(false);
    }
  }, [activeTab, startDate, endDate, classId, status, debouncedSearch, summaryPage, summaryLimit, logsPage, logsLimit]);

  useEffect(() => {
    void loadActiveTab();
  }, [loadActiveTab]);

  function handleMonthChange(monthVal: string) {
    setSelectedMonth(monthVal);
    if (monthVal) {
      const bounds = getMonthBounds(monthVal);
      setStartDate(bounds.start);
      setEndDate(bounds.end);
    }
  }

  function applyThisMonth() {
    const currentMonth = getCurrentMonthJakarta();
    setSelectedMonth(currentMonth);
    const bounds = getMonthBounds(currentMonth);
    setStartDate(bounds.start);
    setEndDate(bounds.end);
  }

  function applyPreset(daysBack: number) {
    setSelectedMonth('');
    setStartDate(getDateOffsetJakarta(-daysBack));
    setEndDate(getDateOffsetJakarta(0));
  }

  async function handleExportCsv() {
    setExporting(true);
    try {
      const params = new URLSearchParams({
        startDate,
        endDate,
        mode: activeTab === 'summary' ? 'summary' : 'logs',
      });
      if (classId) params.set('classId', classId);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      if (activeTab === 'logs' && status) params.set('status', status);
      await downloadCsvExport(params);
    } catch (err) {
      console.error('Failed to export CSV:', err);
    } finally {
      setExporting(false);
    }
  }

  async function handleOpenPrintPreview() {
    setPrintError('');
    setPreparingPrint(true);
    try {
      const params = new URLSearchParams({ startDate, endDate, printAll: '1' });
      if (classId) params.set('classId', classId);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const classLabel = classId
        ? classes.find((c) => String(c.id) === classId)?.class_name || 'Kelas Terpilih'
        : 'Semua Kelas';
      const statusLabel = status ? formatLateStatusText(status) : 'Semua Status';
      const printedAt = formatPrintTimestampJakarta();
      const todayLong = formatTodayLongJakarta();

      if (activeTab === 'summary') {
        const res = await apiFetch<SummaryApiResponse>(`/api/attendance/summary?${params.toString()}`);
        setPrintPayload({
          mode: 'summary',
          data: res,
          classLabel,
          statusLabel,
          printedAt,
          todayLong,
        });
      } else {
        if (status) params.set('status', status);
        const res = await apiFetch<LogsApiResponse>(`/api/attendance/reports?${params.toString()}`);
        setPrintPayload({
          mode: 'logs',
          data: res,
          classLabel,
          statusLabel,
          printedAt,
          todayLong,
        });
      }
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : 'Gagal menyiapkan data cetak laporan.');
    } finally {
      setPreparingPrint(false);
    }
  }

  async function handleDownloadPdf() {
    if (!printPayload) return;
    setDownloadingPdf(true);
    setPdfNotice('');
    setPrintError('');

    try {
      const { generateAndDownloadReportPdf } = await import('../lib/reportPdf');
      const periodText = `${formatIndonesianDate(printPayload.data.startDate)} s.d. ${formatIndonesianDate(printPayload.data.endDate)}`;
      const filename =
        printPayload.mode === 'summary'
          ? generateAndDownloadReportPdf(
              {
                mode: 'summary',
                schoolName,
                startDate: printPayload.data.startDate,
                endDate: printPayload.data.endDate,
                periodText,
                classLabel: printPayload.classLabel,
                effectiveDays: printPayload.data.effectiveDays,
                holidayDays: printPayload.data.holidayDays,
                printedAt: printPayload.printedAt,
                todayLong: printPayload.todayLong,
                rows: printPayload.data.summary,
              },
              printOrientation,
              includeSignature
            )
          : generateAndDownloadReportPdf(
              {
                mode: 'logs',
                schoolName,
                startDate: printPayload.data.startDate,
                endDate: printPayload.data.endDate,
                periodText,
                classLabel: printPayload.classLabel,
                statusLabel: printPayload.statusLabel,
                printedAt: printPayload.printedAt,
                todayLong: printPayload.todayLong,
                stats: printPayload.data.stats,
                rows: printPayload.data.records,
              },
              printOrientation,
              includeSignature
            );

      setPdfNotice(`File PDF berhasil diunduh: ${filename}`);
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : 'Gagal membuat dokumen PDF.');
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

  const summaryRows = summaryData?.summary ?? [];
  const summaryPagination: PaginationMeta = summaryData?.pagination ?? {
    page: summaryPage,
    limit: summaryLimit,
    total: 0,
    totalPages: 1,
  };

  const records = logsData?.records ?? [];
  const logStats = logsData?.stats ?? { total: 0, hadir: 0, terlambat: 0, izinSakit: 0, alpa: 0 };
  const logsPagination: PaginationMeta = logsData?.pagination ?? {
    page: logsPage,
    limit: logsLimit,
    total: 0,
    totalPages: 1,
  };

  const avgAttendancePct =
    summaryRows.length > 0
      ? Math.round(summaryRows.reduce((acc, s) => acc + s.percentage, 0) / summaryRows.length)
      : 0;

  const previewHtml = printPayload
    ? buildPrintableReportHtml(schoolName, printPayload, printOrientation, includeSignature)
    : '';

  return (
    <div className="space-y-5">
      {/* Official Print-Only Header (for direct Ctrl+P fallback) */}
      <div className="hidden print:block border-b-2 border-slate-800 pb-4 mb-4">
        <div className="text-lg font-bold text-slate-900">{schoolName}</div>
        <div className="text-sm font-semibold text-slate-700 mt-0.5">
          {activeTab === 'summary' ? 'Laporan Rekapitulasi Kehadiran Siswa' : 'Laporan Log Kehadiran Harian Siswa'}
        </div>
        <div className="text-xs text-slate-600 mt-1 tabular-nums">
          Periode: {startDate} s.d. {endDate}
          {classId
            ? ` · Kelas: ${classes.find((c) => String(c.id) === classId)?.class_name || '-'}`
            : ' · Semua Kelas'}
        </div>
      </div>

      {/* Header & Mode Switcher */}
      <div className="print:hidden flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Rekap Absensi</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
            {activeTab === 'summary' ? (
              <>
                <span>{summaryPagination.total} siswa</span>
                <span aria-hidden="true">·</span>
                <span>Hari Efektif Dapodik: {summaryData?.effectiveDays ?? 0} hari</span>
                <span aria-hidden="true">·</span>
                <span>Hari Libur: {summaryData?.holidayDays ?? 0} hari</span>
                <span aria-hidden="true">·</span>
                <span>Rata-rata Halaman: {avgAttendancePct}%</span>
              </>
            ) : (
              <>
                <span>{logStats.total} catatan harian</span>
                <span aria-hidden="true">·</span>
                <span>Hadir: {logStats.hadir}</span>
                <span aria-hidden="true">·</span>
                <span>Terlambat: {logStats.terlambat}</span>
                <span aria-hidden="true">·</span>
                <span>Izin/Sakit: {logStats.izinSakit}</span>
                <span aria-hidden="true">·</span>
                <span>Alpa: {logStats.alpa}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          {/* Tab Switcher */}
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setActiveTab('summary')}
              className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                activeTab === 'summary'
                  ? 'bg-white text-sky-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="h-3.5 w-3.5 shrink-0" />
              <span>Rekap Total Per Siswa</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('logs')}
              className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                activeTab === 'logs'
                  ? 'bg-white text-sky-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5 shrink-0" />
              <span>Log Harian</span>
            </button>
          </div>

          <button
            type="button"
            disabled={preparingPrint || loading}
            onClick={() => void handleOpenPrintPreview()}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-lg border border-sky-200 bg-sky-50/70 hover:bg-sky-100/80 disabled:opacity-60 px-3.5 py-2 text-xs font-semibold text-sky-700 transition-colors whitespace-nowrap"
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
            disabled={exporting}
            onClick={() => void handleExportCsv()}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap"
          >
            <Download className="h-4 w-4 shrink-0" />
            <span>
              {exporting
                ? 'Mengunduh...'
                : activeTab === 'summary'
                  ? 'Export Rekap (CSV)'
                  : 'Export Log (CSV)'}
            </span>
          </button>
        </div>
      </div>

      {printError && (
        <div className="print:hidden rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
          {printError}
        </div>
      )}

      {/* Period Presets & Filters */}
      <div className="print:hidden rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11.5px] font-semibold text-slate-500">Pilih Periode Cepat:</span>
            <button
              type="button"
              onClick={applyThisMonth}
              className="rounded-md border border-slate-200 bg-slate-50 hover:bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors"
            >
              Bulan Ini
            </button>
            <button
              type="button"
              onClick={() => applyPreset(6)}
              className="rounded-md border border-slate-200 bg-slate-50 hover:bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors"
            >
              7 Hari Terakhir
            </button>
            <button
              type="button"
              onClick={() => applyPreset(0)}
              className="rounded-md border border-slate-200 bg-slate-50 hover:bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors"
            >
              Hari Ini
            </button>
          </div>

          <div className="text-[11.5px] text-slate-500 tabular-nums">
            Perhitungan persentase otomatis mengecualikan hari libur & jadwal non-aktif Dapodik.
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="rep-month">
              Periode Bulan
            </label>
            <input
              id="rep-month"
              type="month"
              value={selectedMonth}
              onChange={(e) => handleMonthChange(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="rep-start">
              Dari Tanggal
            </label>
            <input
              id="rep-start"
              type="date"
              value={startDate}
              onChange={(e) => {
                setSelectedMonth('');
                setStartDate(e.target.value);
              }}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="rep-end">
              Sampai Tanggal
            </label>
            <input
              id="rep-end"
              type="date"
              value={endDate}
              onChange={(e) => {
                setSelectedMonth('');
                setEndDate(e.target.value);
              }}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="rep-class">
              Kelas
            </label>
            <select
              id="rep-class"
              value={classId}
              onChange={(e) => setClassId(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
            >
              <option value="">Semua Kelas</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.class_name}
                </option>
              ))}
            </select>
          </div>

          {activeTab === 'logs' ? (
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="rep-status">
                Status
              </label>
              <select
                id="rep-status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
              >
                <option value="">Semua Status</option>
                <option value="hadir">Hadir</option>
                <option value="terlambat">Terlambat</option>
                <option value="izin">Izin</option>
                <option value="sakit">Sakit</option>
                <option value="alpa">Alpa</option>
              </select>
            </div>
          ) : (
            <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-1.5 flex flex-col justify-center">
              <span className="text-[10.5px] font-semibold text-slate-500">Hari Efektif</span>
              <span className="text-xs font-bold text-slate-900 tabular-nums">
                {summaryData?.effectiveDays ?? 0} dari {summaryData?.totalCalendarDays ?? 0} hari
              </span>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1" htmlFor="rep-search">
              Cari Siswa
            </label>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                id="rep-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Nama / NISN"
                className="w-full rounded-lg border border-slate-200 pl-8 pr-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Table Content */}
      {activeTab === 'summary' ? (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-semibold text-slate-500">
                  <th className="py-3 px-3 w-12 text-center">No</th>
                  <th className="py-3 px-4">NISN</th>
                  <th className="py-3 px-4">Nama Siswa</th>
                  <th className="py-3 px-4">Kelas</th>
                  <th className="py-3 px-3 text-center">Hadir</th>
                  <th className="py-3 px-3 text-center">Terlambat</th>
                  <th className="py-3 px-3 text-center">Izin</th>
                  <th className="py-3 px-3 text-center">Sakit</th>
                  <th className="py-3 px-3 text-center">Alpa</th>
                  <th className="py-3 px-3 text-center">Belum Absen</th>
                  <th className="py-3 px-4 text-center">Total Masuk</th>
                  <th className="py-3 px-4 min-w-[140px]">Persentase</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {loading ? (
                  <TableSkeletonRows rows={6} columns={12} />
                ) : summaryRows.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="py-10 text-center">
                      <ClipboardList className="h-7 w-7 text-slate-300 mx-auto mb-2" />
                      <p className="text-sm font-medium text-slate-700">Tidak ada data siswa yang sesuai</p>
                    </td>
                  </tr>
                ) : (
                  summaryRows.map((row, idx) => (
                    <tr key={row.student_id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                        {(summaryPagination.page - 1) * summaryPagination.limit + idx + 1}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {row.nisn}
                      </td>
                      <td className="py-2.5 px-4 font-semibold text-slate-900">{row.full_name}</td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">{row.class_name}</td>
                      <td className="py-2.5 px-3 text-center font-semibold text-emerald-700 tabular-nums">
                        {row.hadir}
                      </td>
                      <td className="py-2.5 px-3 text-center font-semibold text-amber-700 tabular-nums">
                        {row.terlambat}
                      </td>
                      <td className="py-2.5 px-3 text-center text-sky-700 tabular-nums">{row.izin}</td>
                      <td className="py-2.5 px-3 text-center text-indigo-700 tabular-nums">{row.sakit}</td>
                      <td className="py-2.5 px-3 text-center font-semibold text-rose-700 tabular-nums">
                        {row.alpa}
                      </td>
                      <td className="py-2.5 px-3 text-center text-slate-500 tabular-nums">
                        {row.belum_absen}
                      </td>
                      <td className="py-2.5 px-4 text-center font-mono text-xs font-semibold text-slate-800 tabular-nums">
                        {row.total_masuk} / {row.effective_days}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                row.percentage >= 85
                                  ? 'bg-emerald-500'
                                  : row.percentage >= 60
                                    ? 'bg-amber-500'
                                    : 'bg-rose-500'
                              }`}
                              style={{ width: `${Math.min(100, row.percentage)}%` }}
                            />
                          </div>
                          <span className="w-10 text-right font-mono text-xs font-bold text-slate-800 tabular-nums">
                            {row.percentage}%
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="print:hidden">
            <Pagination
              meta={summaryPagination}
              loading={loading}
              onPageChange={setSummaryPage}
              onLimitChange={(nextLimit) => {
                setSummaryLimit(nextLimit);
                setSummaryPage(1);
              }}
            />
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-semibold text-slate-500">
                  <th className="py-3 px-3 w-12 text-center">No</th>
                  <th className="py-3 px-4">Tanggal</th>
                  <th className="py-3 px-4">NISN</th>
                  <th className="py-3 px-4">Nama Siswa</th>
                  <th className="py-3 px-4">Kelas</th>
                  <th className="py-3 px-4">Masuk</th>
                  <th className="py-3 px-4">Pulang</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {loading ? (
                  <TableSkeletonRows rows={8} columns={9} />
                ) : records.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center">
                      <ClipboardList className="h-7 w-7 text-slate-300 mx-auto mb-2" />
                      <p className="text-sm font-medium text-slate-700">Tidak ada data pada rentang ini</p>
                    </td>
                  </tr>
                ) : (
                  records.map((r, idx) => (
                    <tr key={r.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                        {(logsPagination.page - 1) * logsPagination.limit + idx + 1}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {r.date}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {r.nisn}
                      </td>
                      <td className="py-2.5 px-4 font-semibold text-slate-900">{r.full_name}</td>
                      <td className="py-2.5 px-4 text-slate-600">{r.class_name}</td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-700 tabular-nums">
                        {r.check_in_time || '-'}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-700 tabular-nums">
                        {r.check_out_time || '-'}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <StatusTag status={r.status} lateDetail={r.late_detail} />
                      </td>
                      <td className="py-2.5 px-4 text-xs text-slate-500">
                        {formatAttendanceNotesWithLate(r.notes, r.status, r.late_detail)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="print:hidden">
            <Pagination
              meta={logsPagination}
              loading={loading}
              limitOptions={[15, 30, 50]}
              onPageChange={setLogsPage}
              onLimitChange={(nextLimit) => {
                setLogsLimit(nextLimit);
                setLogsPage(1);
              }}
            />
          </div>
        </div>
      )}

      {/* Official Print Preview Modal */}
      {printPayload && (
        <div
          className="print:hidden fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-label="Pratinjau Cetak Laporan"
        >
          <div className="flex flex-col w-full max-w-[1160px] h-[90vh] rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            {/* Modal Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 sm:px-5 py-3">
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-slate-900">
                  Pratinjau Cetak Laporan
                </h2>
                <p className="text-xs text-slate-500 tabular-nums">
                  {printPayload.mode === 'summary'
                    ? `Memuat seluruh ${printPayload.data.summary.length} siswa sesuai filter (${printPayload.classLabel}).`
                    : `Memuat ${printPayload.data.records.length} dari ${printPayload.data.stats.total} catatan log (${printPayload.classLabel}).`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setPrintOrientation('landscape')}
                    className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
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
                    className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                      printOrientation === 'portrait'
                        ? 'bg-sky-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Portrait
                  </button>
                </div>

                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeSignature}
                    onChange={(e) => setIncludeSignature(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span>Kolom Tanda Tangan</span>
                </label>

                <button
                  type="button"
                  disabled={printingNow}
                  onClick={handleExecutePrint}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-60 px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors"
                >
                  {printingNow ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600" />
                  ) : (
                    <Printer className="h-3.5 w-3.5 text-sky-600" />
                  )}
                  <span>{printingNow ? 'Membuka...' : 'Cetak Langsung'}</span>
                </button>

                <button
                  type="button"
                  disabled={downloadingPdf}
                  onClick={handleDownloadPdf}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0EA5E9] hover:bg-sky-600 disabled:opacity-60 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors"
                >
                  {downloadingPdf ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileDown className="h-3.5 w-3.5" />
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

            {/* Live Isolated Preview Iframe */}
            <div className="flex-1 bg-slate-100 overflow-hidden">
              <iframe
                ref={previewIframeRef}
                title="Pratinjau Dokumen Laporan Absensi"
                srcDoc={previewHtml}
                className="w-full h-full border-0 bg-slate-100"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
