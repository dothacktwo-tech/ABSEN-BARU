import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatAttendanceNotesWithLate } from './attendanceFormat';
import type {
  AttendanceRecord,
  StudentAttendanceSummary,
  StudentReportRow,
  StudentReportStats,
} from '../types';

export interface SummaryReportPdfData {
  mode: 'summary';
  schoolName: string;
  startDate: string;
  endDate: string;
  periodText: string;
  classLabel: string;
  effectiveDays: number;
  holidayDays: number;
  printedAt: string;
  todayLong: string;
  rows: StudentAttendanceSummary[];
}

export interface LogsReportPdfData {
  mode: 'logs';
  schoolName: string;
  startDate: string;
  endDate: string;
  periodText: string;
  classLabel: string;
  statusLabel: string;
  printedAt: string;
  todayLong: string;
  stats: {
    total: number;
    hadir: number;
    terlambat: number;
    izinSakit: number;
    alpa: number;
  };
  rows: AttendanceRecord[];
}

export type ReportPdfPayload = SummaryReportPdfData | LogsReportPdfData;

function statusDisplayLabel(status: string): string {
  if (status === 'hadir') return 'Hadir';
  if (status === 'terlambat') return 'Terlambat';
  if (status === 'izin') return 'Izin';
  if (status === 'sakit') return 'Sakit';
  if (status === 'alpa') return 'Alpa';
  return status || '-';
}

function getLastAutoTableY(doc: jsPDF, fallbackY: number): number {
  const withMeta = doc as jsPDF & { lastAutoTable?: { finalY?: number } };
  return typeof withMeta.lastAutoTable?.finalY === 'number'
    ? withMeta.lastAutoTable.finalY
    : fallbackY;
}

export function generateAndDownloadReportPdf(
  payload: ReportPdfPayload,
  orientation: 'landscape' | 'portrait',
  includeSignature: boolean
): string {
  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 12;
  const contentWidth = pageWidth - marginX * 2;

  const title =
    payload.mode === 'summary'
      ? 'LAPORAN REKAPITULASI KEHADIRAN SISWA'
      : 'LAPORAN LOG KEHADIRAN HARIAN SISWA';

  // 1. Official School Header (Kop Laporan)
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(payload.schoolName.toUpperCase(), marginX, 14);

  doc.setFontSize(10.5);
  doc.setTextColor(30, 41, 59);
  doc.text(title, marginX, 19.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('Sistem Absensi RFID', pageWidth - marginX, 14, { align: 'right' });
  doc.text(`Dicetak: ${payload.printedAt}`, pageWidth - marginX, 19, { align: 'right' });

  // Double horizontal rule under header
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.7);
  doc.line(marginX, 22, pageWidth - marginX, 22);
  doc.setLineWidth(0.2);
  doc.line(marginX, 23, pageWidth - marginX, 23);

  // 2. Metadata Summary Strip (4 boxes)
  const metaBoxes =
    payload.mode === 'summary'
      ? [
          { label: 'PERIODE', value: payload.periodText },
          { label: 'KELAS', value: payload.classLabel },
          { label: 'TOTAL SISWA', value: `${payload.rows.length} siswa` },
          {
            label: 'HARI EFEKTIF / LIBUR',
            value: `${payload.effectiveDays} hari efektif · ${payload.holidayDays} libur`,
          },
        ]
      : [
          { label: 'PERIODE', value: payload.periodText },
          { label: 'KELAS / STATUS', value: `${payload.classLabel} · ${payload.statusLabel}` },
          {
            label: 'TOTAL CATATAN',
            value:
              payload.rows.length < payload.stats.total
                ? `${payload.rows.length} dari ${payload.stats.total} catatan`
                : `${payload.stats.total} catatan`,
          },
          {
            label: 'RINGKASAN STATUS',
            value: `Hadir ${payload.stats.hadir} · Terlambat ${payload.stats.terlambat} · I/S ${payload.stats.izinSakit} · Alpa ${payload.stats.alpa}`,
          },
        ];

  const boxGap = 2.5;
  const boxWidth = (contentWidth - boxGap * 3) / 4;
  const boxY = 25.5;
  const boxH = 12.5;

  metaBoxes.forEach((box, idx) => {
    const x = marginX + idx * (boxWidth + boxGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, boxY, boxWidth, boxH, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    doc.text(box.label, x + 2.5, boxY + 4.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    const clippedVal = doc.splitTextToSize(box.value, boxWidth - 5)[0] || box.value;
    doc.text(clippedVal, x + 2.5, boxY + 9.4);
  });

  const tableStartY = boxY + boxH + 4;

  // 3. Report Data Table
  if (payload.mode === 'summary') {
    const totals = payload.rows.reduce(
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
    const avgPct = payload.rows.length > 0 ? Math.round(totals.pctSum / payload.rows.length) : 0;

    const bodyRows =
      payload.rows.length === 0
        ? [['', '', 'Tidak ada data siswa pada filter yang dipilih.', '', '', '', '', '', '', '', '', '']]
        : payload.rows.map((r, idx) => [
            String(idx + 1),
            r.nisn,
            r.full_name,
            r.class_name,
            String(r.hadir),
            String(r.terlambat),
            String(r.izin),
            String(r.sakit),
            String(r.alpa),
            String(r.belum_absen),
            `${r.total_masuk} / ${r.effective_days}`,
            `${r.percentage}%`,
          ]);

    const footRows =
      payload.rows.length > 0
        ? [
            [
              {
                content: `TOTAL / RATA-RATA (${payload.rows.length} SISWA)`,
                colSpan: 4,
                styles: { halign: 'left' as const },
              },
              String(totals.hadir),
              String(totals.terlambat),
              String(totals.izin),
              String(totals.sakit),
              String(totals.alpa),
              String(totals.belum),
              String(totals.masuk),
              `${avgPct}%`,
            ],
          ]
        : undefined;

    autoTable(doc, {
      startY: tableStartY,
      margin: { left: marginX, right: marginX, bottom: 16 },
      head: [
        [
          'No',
          'NISN',
          'Nama Siswa',
          'Kelas',
          'Hadir',
          'Terlambat',
          'Izin',
          'Sakit',
          'Alpa',
          'Belum',
          'Total Masuk',
          'Persentase',
        ],
      ],
      body: bodyRows,
      foot: footRows,
      showHead: 'everyPage',
      showFoot: 'lastPage',
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: orientation === 'landscape' ? 8.2 : 7.2,
        cellPadding: orientation === 'landscape' ? 2.2 : 1.6,
        textColor: [30, 41, 59],
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        valign: 'middle',
      },
      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        halign: 'center',
      },
      footStyles: {
        fillColor: [226, 232, 240],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        halign: 'center',
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: orientation === 'landscape' ? 10 : 8 },
        1: { halign: 'left', cellWidth: orientation === 'landscape' ? 24 : 20 },
        2: { halign: 'left', fontStyle: 'bold' },
        3: { halign: 'left', cellWidth: orientation === 'landscape' ? 24 : 18 },
        4: { halign: 'center', textColor: [4, 120, 87], fontStyle: 'bold' },
        5: { halign: 'center', textColor: [180, 83, 9], fontStyle: 'bold' },
        6: { halign: 'center', textColor: [3, 105, 161] },
        7: { halign: 'center', textColor: [67, 56, 202] },
        8: { halign: 'center', textColor: [190, 18, 60], fontStyle: 'bold' },
        9: { halign: 'center', textColor: [100, 116, 139] },
        10: { halign: 'center', fontStyle: 'bold' },
        11: { halign: 'right', fontStyle: 'bold' },
      },
    });
  } else {
    const bodyRows =
      payload.rows.length === 0
        ? [['', '', '', 'Tidak ada catatan absensi pada rentang yang dipilih.', '', '', '', '', '']]
        : payload.rows.map((r, idx) => [
            String(idx + 1),
            r.date,
            r.nisn,
            r.full_name,
            r.class_name,
            r.check_in_time || '-',
            r.check_out_time || '-',
            statusDisplayLabel(r.status),
            formatAttendanceNotesWithLate(r.notes, r.status, r.late_detail),
          ]);

    autoTable(doc, {
      startY: tableStartY,
      margin: { left: marginX, right: marginX, bottom: 16 },
      head: [
        ['No', 'Tanggal', 'NISN', 'Nama Siswa', 'Kelas', 'Masuk', 'Pulang', 'Status', 'Keterangan'],
      ],
      body: bodyRows,
      showHead: 'everyPage',
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: orientation === 'landscape' ? 8.2 : 7.2,
        cellPadding: orientation === 'landscape' ? 2.2 : 1.6,
        textColor: [30, 41, 59],
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        valign: 'middle',
      },
      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        halign: 'center',
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: orientation === 'landscape' ? 10 : 8 },
        1: { halign: 'center', cellWidth: orientation === 'landscape' ? 22 : 19 },
        2: { halign: 'left', cellWidth: orientation === 'landscape' ? 24 : 20 },
        3: { halign: 'left', fontStyle: 'bold' },
        4: { halign: 'left', cellWidth: orientation === 'landscape' ? 22 : 18 },
        5: { halign: 'center', cellWidth: orientation === 'landscape' ? 18 : 15 },
        6: { halign: 'center', cellWidth: orientation === 'landscape' ? 18 : 15 },
        7: { halign: 'center', fontStyle: 'bold', cellWidth: orientation === 'landscape' ? 21 : 17 },
        8: { halign: 'left' },
      },
    });
  }

  // 4. Official Signature Block (with safe page-break check)
  if (includeSignature) {
    let sigY = getLastAutoTableY(doc, tableStartY + 20) + 10;
    const sigBlockHeight = 36;
    if (sigY + sigBlockHeight > pageHeight - 16) {
      doc.addPage();
      sigY = 20;
    }

    const leftCenterX = marginX + 42;
    const rightCenterX = pageWidth - marginX - 42;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59);

    doc.text('Mengetahui,', leftCenterX, sigY, { align: 'center' });
    doc.text(`Kepala ${payload.schoolName}`, leftCenterX, sigY + 4.8, { align: 'center' });

    doc.text(`Lumbung, ${payload.todayLong}`, rightCenterX, sigY, { align: 'center' });
    doc.text('Petugas Absensi / Wali Kelas', rightCenterX, sigY + 4.8, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.text('( ........................................ )', leftCenterX, sigY + 25, { align: 'center' });
    doc.text('( ........................................ )', rightCenterX, sigY + 25, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text('NIP. ....................................', leftCenterX, sigY + 29.8, { align: 'center' });
    doc.text('NIP. ....................................', rightCenterX, sigY + 29.8, { align: 'center' });
  }

  // 5. Consistent Footer & Page Numbers on Every Page
  const totalPages = doc.getNumberOfPages();
  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    doc.setPage(pageNum);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.line(marginX, pageHeight - 11.5, pageWidth - marginX, pageHeight - 11.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${payload.schoolName} · Sistem Absensi RFID · Dicetak ${payload.printedAt}`,
      marginX,
      pageHeight - 7.5
    );
    doc.text(`Halaman ${pageNum} dari ${totalPages}`, pageWidth - marginX, pageHeight - 7.5, {
      align: 'right',
    });
  }

  const prefix = payload.mode === 'summary' ? 'laporan-rekap-absensi' : 'laporan-log-absensi';
  const filename = `${prefix}-${payload.startDate}-sd-${payload.endDate}.pdf`;
  doc.save(filename);
  return filename;
}

export interface StudentReportPdfData {
  schoolName: string;
  classLabel: string;
  statusLabel: string;
  passwordFilterLabel: string;
  includeCredentials: boolean;
  printedAt: string;
  todayLong: string;
  dateSlug: string;
  stats: StudentReportStats;
  rows: StudentReportRow[];
}

export function generateAndDownloadStudentReportPdf(
  payload: StudentReportPdfData,
  orientation: 'landscape' | 'portrait',
  includeSignature: boolean
): string {
  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 12;
  const contentWidth = pageWidth - marginX * 2;

  const title = payload.includeCredentials
    ? 'LAPORAN DATA SISWA & AKUN LOGIN PORTAL'
    : 'LAPORAN DATA INDUK SISWA';

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(payload.schoolName.toUpperCase(), marginX, 14);

  doc.setFontSize(10.5);
  doc.setTextColor(30, 41, 59);
  doc.text(title, marginX, 19.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('Sistem Absensi RFID · Dokumen Resmi Admin', pageWidth - marginX, 14, { align: 'right' });
  doc.text(`Dicetak: ${payload.printedAt}`, pageWidth - marginX, 19, { align: 'right' });

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.7);
  doc.line(marginX, 22, pageWidth - marginX, 22);
  doc.setLineWidth(0.2);
  doc.line(marginX, 23, pageWidth - marginX, 23);

  const metaBoxes = [
    { label: 'KELAS', value: payload.classLabel },
    { label: 'STATUS AKUN', value: `${payload.statusLabel} · ${payload.passwordFilterLabel}` },
    { label: 'TOTAL SISWA', value: `${payload.rows.length} siswa (${payload.stats.activeCount} aktif)` },
    {
      label: 'STATUS PASSWORD',
      value: `${payload.stats.defaultPasswordCount} default NISN · ${payload.stats.customPasswordCount} kustom`,
    },
  ];

  const boxGap = 2.5;
  const boxWidth = (contentWidth - boxGap * 3) / 4;
  const boxY = 25.5;
  const boxH = 12.5;

  metaBoxes.forEach((box, idx) => {
    const x = marginX + idx * (boxWidth + boxGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, boxY, boxWidth, boxH, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    doc.text(box.label, x + 2.5, boxY + 4.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    const clippedVal = doc.splitTextToSize(box.value, boxWidth - 5)[0] || box.value;
    doc.text(clippedVal, x + 2.5, boxY + 9.4);
  });

  const tableStartY = boxY + boxH + 4;

  const headRow = payload.includeCredentials
    ? ['No', 'NISN', 'Nama Siswa', 'JK', 'Kelas', 'Nomor RFID', 'Username', 'Password', 'Status']
    : ['No', 'NISN', 'Nama Siswa', 'JK', 'Kelas', 'Nomor RFID', 'No. HP Ortu', 'Status'];

  const bodyRows =
    payload.rows.length === 0
      ? [
          payload.includeCredentials
            ? ['', '', 'Tidak ada data siswa pada filter yang dipilih.', '', '', '', '', '', '']
            : ['', '', 'Tidak ada data siswa pada filter yang dipilih.', '', '', '', '', ''],
        ]
      : payload.rows.map((r, idx) => {
          const passwordDisplay =
            r.password_type === 'default_nisn'
              ? r.account_password || r.nisn
              : 'Password Kustom (Terenkripsi)';
          const statusText = r.is_active ? 'Aktif' : 'Nonaktif';

          if (payload.includeCredentials) {
            return [
              String(idx + 1),
              r.nisn,
              r.full_name,
              r.gender,
              r.class_name,
              r.rfid_uid || '-',
              r.username || r.nisn,
              passwordDisplay,
              statusText,
            ];
          }

          return [
            String(idx + 1),
            r.nisn,
            r.full_name,
            r.gender,
            r.class_name,
            r.rfid_uid || '-',
            r.parent_phone || '-',
            statusText,
          ];
        });

  autoTable(doc, {
    startY: tableStartY,
    margin: { left: marginX, right: marginX, bottom: 16 },
    head: [headRow],
    body: bodyRows,
    showHead: 'everyPage',
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: orientation === 'landscape' ? 8 : 7,
      cellPadding: orientation === 'landscape' ? 2.1 : 1.5,
      textColor: [30, 41, 59],
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
      valign: 'middle',
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      halign: 'center',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: payload.includeCredentials
      ? {
          0: { halign: 'center', cellWidth: orientation === 'landscape' ? 9 : 8 },
          1: { halign: 'left', cellWidth: orientation === 'landscape' ? 25 : 21 },
          2: { halign: 'left', fontStyle: 'bold' },
          3: { halign: 'center', cellWidth: 9 },
          4: { halign: 'left', cellWidth: orientation === 'landscape' ? 20 : 16 },
          5: { halign: 'left', cellWidth: orientation === 'landscape' ? 26 : 21 },
          6: { halign: 'left', cellWidth: orientation === 'landscape' ? 30 : 24 },
          7: { halign: 'left', cellWidth: orientation === 'landscape' ? 40 : 30 },
          8: { halign: 'center', cellWidth: orientation === 'landscape' ? 18 : 15 },
        }
      : {
          0: { halign: 'center', cellWidth: orientation === 'landscape' ? 10 : 8 },
          1: { halign: 'left', cellWidth: orientation === 'landscape' ? 28 : 23 },
          2: { halign: 'left', fontStyle: 'bold' },
          3: { halign: 'center', cellWidth: 10 },
          4: { halign: 'left', cellWidth: orientation === 'landscape' ? 24 : 20 },
          5: { halign: 'left', cellWidth: orientation === 'landscape' ? 30 : 24 },
          6: { halign: 'left', cellWidth: orientation === 'landscape' ? 34 : 28 },
          7: { halign: 'center', cellWidth: orientation === 'landscape' ? 20 : 17 },
        },
  });

  if (includeSignature) {
    let sigY = getLastAutoTableY(doc, tableStartY + 20) + 10;
    const sigBlockHeight = 36;
    if (sigY + sigBlockHeight > pageHeight - 16) {
      doc.addPage();
      sigY = 20;
    }

    const leftCenterX = marginX + 42;
    const rightCenterX = pageWidth - marginX - 42;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59);

    doc.text('Mengetahui,', leftCenterX, sigY, { align: 'center' });
    doc.text(`Kepala ${payload.schoolName}`, leftCenterX, sigY + 4.8, { align: 'center' });

    doc.text(`Lumbung, ${payload.todayLong}`, rightCenterX, sigY, { align: 'center' });
    doc.text('Administrator / Tata Usaha', rightCenterX, sigY + 4.8, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.text('( ........................................ )', leftCenterX, sigY + 25, { align: 'center' });
    doc.text('( ........................................ )', rightCenterX, sigY + 25, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text('NIP. ....................................', leftCenterX, sigY + 29.8, { align: 'center' });
    doc.text('NIP. ....................................', rightCenterX, sigY + 29.8, { align: 'center' });
  }

  const totalPages = doc.getNumberOfPages();
  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    doc.setPage(pageNum);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.line(marginX, pageHeight - 11.5, pageWidth - marginX, pageHeight - 11.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `${payload.schoolName} · Dokumen Rahasia Data Siswa${payload.includeCredentials ? ' & Akun' : ''} · Dicetak ${payload.printedAt}`,
      marginX,
      pageHeight - 7.5
    );
    doc.text(`Halaman ${pageNum} dari ${totalPages}`, pageWidth - marginX, pageHeight - 7.5, {
      align: 'right',
    });
  }

  const filename = `laporan-data-siswa-${payload.includeCredentials ? 'dan-akun-' : ''}${payload.dateSlug}.pdf`;
  doc.save(filename);
  return filename;
}

