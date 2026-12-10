import { AlertTriangle, CheckCircle2, Clock, FileText, HeartPulse, XCircle } from 'lucide-react';

interface StatusTagProps {
  status: string;
  theme?: 'light' | 'dark';
  lateDetail?: string | null;
}

export function StatusTag({ status, theme = 'light', lateDetail }: StatusTagProps) {
  const normalized = status.toLowerCase();
  const isDark = theme === 'dark';

  switch (normalized) {
    case 'hadir':
      return (
        <span
          className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium border whitespace-nowrap ${
            isDark
              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
              : 'bg-emerald-50 text-emerald-700 border-emerald-200/80'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Hadir
        </span>
      );
    case 'terlambat':
      return (
        <span
          className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium border whitespace-nowrap ${
            isDark
              ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
              : 'bg-amber-50 text-amber-800 border-amber-200/80'
          }`}
        >
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span>{lateDetail ? `Terlambat (${lateDetail})` : 'Terlambat'}</span>
        </span>
      );
    case 'izin':
      return (
        <span
          className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium border whitespace-nowrap ${
            isDark
              ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
              : 'bg-sky-50 text-sky-700 border-sky-200/80'
          }`}
        >
          <FileText className="h-3.5 w-3.5 shrink-0" />
          Izin
        </span>
      );
    case 'sakit':
      return (
        <span
          className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium border whitespace-nowrap ${
            isDark
              ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
              : 'bg-indigo-50 text-indigo-700 border-indigo-200/80'
          }`}
        >
          <HeartPulse className="h-3.5 w-3.5 shrink-0" />
          Sakit
        </span>
      );
    case 'alpa':
      return (
        <span
          className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium border whitespace-nowrap ${
            isDark
              ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
              : 'bg-rose-50 text-rose-700 border-rose-200/80'
          }`}
        >
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          Alpa
        </span>
      );
    default:
      return (
        <span
          className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium border whitespace-nowrap ${
            isDark
              ? 'bg-slate-800 text-slate-300 border-slate-700'
              : 'bg-slate-100 text-slate-700 border-slate-200'
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {status}
        </span>
      );
  }
}
