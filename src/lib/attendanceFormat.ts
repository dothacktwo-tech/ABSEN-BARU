export function formatLateStatusText(status: string, lateDetail?: string | null): string {
  if (status === 'terlambat' && lateDetail) {
    return `Terlambat (${lateDetail})`;
  }
  if (status === 'hadir') return 'Hadir';
  if (status === 'terlambat') return 'Terlambat';
  if (status === 'izin') return 'Izin';
  if (status === 'sakit') return 'Sakit';
  if (status === 'alpa') return 'Alpa';
  return status || '-';
}

export function formatAttendanceNotesWithLate(
  notes: string | null | undefined,
  status: string,
  lateDetail?: string | null
): string {
  const cleanNotes = (notes || '').trim();
  if (status !== 'terlambat' || !lateDetail) {
    return cleanNotes || '-';
  }

  // Avoid duplicating if the stored note already contains "Terlambat X jam/menit"
  if (/terlambat\s+\d+\s+(?:jam|menit)/i.test(cleanNotes)) {
    return cleanNotes;
  }

  const lateLabel = `Terlambat ${lateDetail}`;
  return cleanNotes && cleanNotes !== '-' ? `${cleanNotes} · ${lateLabel}` : lateLabel;
}
