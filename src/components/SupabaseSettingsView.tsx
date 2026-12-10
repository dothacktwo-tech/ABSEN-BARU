import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  HardDriveDownload,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { apiFetch, downloadBackupJson } from '../lib/api';
import { APP_RELEASE_DATE, APP_UPDATES, APP_VERSION, type AppUpdateEntry } from '../lib/appVersion';
import { ConfirmModal } from './ConfirmModal';

interface SupabaseTableStatus {
  name: string;
  label: string;
  description: string;
  exists: boolean;
  rowCount: number | null;
  missingColumns: string[];
  errorCode?: string;
}

interface SupabaseSchemaUpdateItem {
  id: string;
  type: 'create_table' | 'add_column';
  table: string;
  column?: string;
  label: string;
  detail: string;
}

interface SupabaseDataUpdateItem {
  table: string;
  label: string;
  localCount: number;
  supabaseCount: number | null;
  pendingCount: number;
  status: 'synced' | 'pending' | 'table_missing';
  sampleItems: string[];
}

interface SyncActivityLog {
  id: string;
  timestamp: string;
  table: string;
  action: 'upsert' | 'delete' | 'schema' | 'migrate' | 'pull';
  ok: boolean;
  detail: string;
}

interface SupabaseStatusResponse {
  config: {
    configured: boolean;
    projectUrl: string;
    projectRef: string;
    keyPrefix: string;
    keyFormat: 'service_role' | 'publishable' | 'anon' | 'missing';
  };
  reachable: boolean;
  allTablesReady: boolean;
  tables: SupabaseTableStatus[];
  schemaUpdates: SupabaseSchemaUpdateItem[];
  incrementalSql?: string;
  appVersion?: string;
  appReleaseDate?: string;
  appUpdates?: AppUpdateEntry[];
  dataUpdates: SupabaseDataUpdateItem[];
  totalPendingSchemaUpdates: number;
  totalPendingDataRows: number;
  recentSyncLogs: SyncActivityLog[];
  localCounts: {
    users: number;
    classes: number;
    students: number;
    announcements: number;
    attendanceLast31Days: number;
    attendanceAll?: number;
    tapEvents?: number;
    holidays: number;
    settings: number;
  };
  localInitialUsers: Array<{
    id: number;
    name: string;
    email: string;
    role: string;
  }>;
}

interface ResetLogsResult {
  ok: boolean;
  message: string;
  scope: 'all' | 'today';
  deleted: {
    localAttendanceLogs: number;
    supabaseAbsensi: number;
    localTapEvents: number;
    syncActivityLogs: number;
  };
  warnings: string[];
  status?: SupabaseStatusResponse;
}

interface MigrationResult {
  ok: boolean;
  message: string;
  migrated: {
    users: number;
    kelas: number;
    siswa: number;
    pengumuman: number;
    absensi: number;
    hari_libur: number;
    pengaturan: number;
  };
  usersList: Array<{ name: string; email: string; role: string }>;
  warnings: string[];
  status?: SupabaseStatusResponse;
}

function roleLabel(role: string): string {
  if (role === 'admin') return 'Administrator';
  if (role === 'piket') return 'Guru Piket';
  return 'Wali Kelas / Guru';
}

export function SupabaseSettingsView() {
  const [status, setStatus] = useState<SupabaseStatusResponse | null>(null);
  const [schemaSql, setSchemaSql] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');

  // Quick sync-all updates state
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncAllResult, setSyncAllResult] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    warnings?: string[];
  } | null>(null);

  // Auto-create / update tables state
  const [pgUri, setPgUri] = useState('');
  const [showPgUri, setShowPgUri] = useState(false);
  const [creatingTables, setCreatingTables] = useState(false);
  const [createResult, setCreateResult] = useState<{
    type: 'success' | 'error';
    message: string;
    tables?: string[];
  } | null>(null);

  // Selective migration state
  const [includeUsers, setIncludeUsers] = useState(true);
  const [includeClasses, setIncludeClasses] = useState(true);
  const [includeStudents, setIncludeStudents] = useState(true);
  const [includeAnnouncements, setIncludeAnnouncements] = useState(true);
  const [includeAttendance, setIncludeAttendance] = useState(true);
  const [includeHolidays, setIncludeHolidays] = useState(true);
  const [includeSettings, setIncludeSettings] = useState(true);
  const [migrating, setMigrating] = useState(false);
  const [migrationResult, setMigrationResult] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    migrated?: MigrationResult['migrated'];
    warnings?: string[];
  } | null>(null);

  // Schema copy state
  const [copiedSql, setCopiedSql] = useState(false);

  // Reset logs & history state
  const [resetAttendanceLogs, setResetAttendanceLogs] = useState(true);
  const [resetTapEvents, setResetTapEvents] = useState(true);
  const [resetSyncLogs, setResetSyncLogs] = useState(true);
  const [resetScope, setResetScope] = useState<'all' | 'today'>('all');
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [clearSyncLogsModalOpen, setClearSyncLogsModalOpen] = useState(false);
  const [copiedIncrementalSql, setCopiedIncrementalSql] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [backupToast, setBackupToast] = useState('');
  const [resettingLogs, setResettingLogs] = useState(false);
  const [resetResult, setResetResult] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    deleted?: ResetLogsResult['deleted'];
    warnings?: string[];
  } | null>(null);

  const loadAll = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError('');
    try {
      const [statusData, schemaData] = await Promise.all([
        apiFetch<SupabaseStatusResponse>('/api/supabase/status'),
        apiFetch<{ sql: string }>('/api/supabase/schema'),
      ]);
      setStatus(statusData);
      setSchemaSql(schemaData.sql || '');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Gagal memuat status Supabase.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  async function handleSyncAllUpdates() {
    setSyncingAll(true);
    setSyncAllResult(null);
    try {
      const res = await apiFetch<MigrationResult>('/api/supabase/sync-updates', {
        method: 'POST',
      });
      if (res.status) {
        setStatus(res.status);
      } else {
        await loadAll(true);
      }
      setSyncAllResult({
        type: res.warnings && res.warnings.length > 0 ? 'warning' : 'success',
        message: res.message,
        warnings: res.warnings,
      });
    } catch (err) {
      setSyncAllResult({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal menyinkronkan update ke Supabase.',
      });
    } finally {
      setSyncingAll(false);
    }
  }

  async function handleCreateOrUpdateTables(e: React.FormEvent) {
    e.preventDefault();
    setCreateResult(null);

    if (!pgUri.trim()) {
      setCreateResult({
        type: 'error',
        message: 'Masukkan PostgreSQL Connection String Supabase terlebih dahulu.',
      });
      return;
    }

    setCreatingTables(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        message: string;
        created_tables: string[];
        status?: SupabaseStatusResponse;
      }>('/api/supabase/create-tables', {
        method: 'POST',
        body: JSON.stringify({ connection_string: pgUri }),
      });

      setPgUri('');
      setShowPgUri(false);
      if (res.status) {
        setStatus(res.status);
      } else {
        await loadAll(true);
      }
      setCreateResult({
        type: 'success',
        message: res.message,
        tables: res.created_tables,
      });
    } catch (err) {
      setCreateResult({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal membuat/memperbarui tabel di Supabase.',
      });
    } finally {
      setCreatingTables(false);
    }
  }

  async function handleMigrateSelected() {
    setMigrationResult(null);
    if (
      !includeUsers &&
      !includeClasses &&
      !includeStudents &&
      !includeAnnouncements &&
      !includeAttendance &&
      !includeHolidays &&
      !includeSettings
    ) {
      setMigrationResult({
        type: 'error',
        message: 'Pilih minimal satu jenis data untuk disinkronkan ke Supabase.',
      });
      return;
    }

    setMigrating(true);
    try {
      const res = await apiFetch<MigrationResult>('/api/supabase/migrate-initial-data', {
        method: 'POST',
        body: JSON.stringify({
          include_users: includeUsers,
          include_classes: includeClasses,
          include_students: includeStudents,
          include_announcements: includeAnnouncements,
          include_attendance: includeAttendance,
          include_holidays: includeHolidays,
          include_settings: includeSettings,
        }),
      });

      if (res.status) {
        setStatus(res.status);
      } else {
        await loadAll(true);
      }

      setMigrationResult({
        type: res.warnings && res.warnings.length > 0 ? 'warning' : 'success',
        message: res.message,
        migrated: res.migrated,
        warnings: res.warnings,
      });
    } catch (err) {
      setMigrationResult({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal menyinkronkan data ke Supabase.',
      });
    } finally {
      setMigrating(false);
    }
  }

  function handleOpenResetModal() {
    setResetResult(null);
    if (!resetAttendanceLogs && !resetTapEvents && !resetSyncLogs) {
      setResetResult({
        type: 'error',
        message: 'Pilih minimal satu jenis data log atau riwayat yang akan direset.',
      });
      return;
    }
    setResetModalOpen(true);
  }

  async function handleConfirmResetLogs() {
    setResettingLogs(true);
    setResetResult(null);
    try {
      const res = await apiFetch<ResetLogsResult>('/api/supabase/reset-logs', {
        method: 'POST',
        body: JSON.stringify({
          reset_attendance_logs: resetAttendanceLogs,
          reset_tap_events: resetTapEvents,
          reset_sync_logs: resetSyncLogs,
          scope: resetScope,
        }),
      });
      setResetModalOpen(false);
      if (res.status) {
        setStatus(res.status);
      } else {
        await loadAll(true);
      }
      setResetResult({
        type: res.warnings && res.warnings.length > 0 ? 'warning' : 'success',
        message: res.message,
        deleted: res.deleted,
        warnings: res.warnings,
      });
    } catch (err) {
      setResetModalOpen(false);
      setResetResult({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal mereset data log dan riwayat.',
      });
    } finally {
      setResettingLogs(false);
    }
  }

  async function handleConfirmClearSyncLogs() {
    setResettingLogs(true);
    try {
      const res = await apiFetch<ResetLogsResult>('/api/supabase/reset-logs', {
        method: 'POST',
        body: JSON.stringify({
          reset_attendance_logs: false,
          reset_tap_events: false,
          reset_sync_logs: true,
          scope: 'all',
        }),
      });
      setClearSyncLogsModalOpen(false);
      if (res.status) {
        setStatus(res.status);
      } else {
        await loadAll(true);
      }
    } catch {
      setClearSyncLogsModalOpen(false);
    } finally {
      setResettingLogs(false);
    }
  }

  async function handleCopyIncrementalSql() {
    const sql = status?.incrementalSql;
    if (!sql) return;
    try {
      await navigator.clipboard.writeText(sql);
      setCopiedIncrementalSql(true);
      window.setTimeout(() => setCopiedIncrementalSql(false), 2200);
    } catch {
      // ignore clipboard errors
    }
  }

  async function handleQuickBackupDownload() {
    setDownloadingBackup(true);
    setBackupToast('');
    try {
      const result = await downloadBackupJson();
      setBackupToast(`Backup berhasil diunduh: ${result.filename}`);
      window.setTimeout(() => setBackupToast(''), 5000);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Gagal mengunduh backup data.');
    } finally {
      setDownloadingBackup(false);
    }
  }

  async function handleCopySql() {
    if (!schemaSql) return;
    try {
      await navigator.clipboard.writeText(schemaSql);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2200);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = schemaSql;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2200);
    }
  }

  function handleDownloadSql() {
    if (!schemaSql) return;
    const blob = new Blob([schemaSql], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'schema.sql';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  const readyCount = status
    ? status.tables.filter((t) => t.exists && t.missingColumns.length === 0).length
    : 0;
  const totalTables = status ? status.tables.length : 7;
  const suggestedUriExample = status?.config.projectRef
    ? `postgresql://postgres.${status.config.projectRef}:[PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`
    : 'postgresql://postgres:[PASSWORD]@db.<project-ref>.supabase.co:5432/postgres';

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="flex items-center gap-2.5 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
          <span>Memeriksa koneksi, skema tabel, dan update data Supabase...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
              Pengaturan Supabase
            </h1>
            <span className="inline-flex items-center rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 font-mono text-xs font-bold text-sky-700">
              v{status?.appVersion || APP_VERSION}
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-500 leading-relaxed">
            Pantau update aplikasi &amp; skema database, sinkronisasi Supabase, serta unduh backup cadangan data sekolah.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => void handleQuickBackupDownload()}
            disabled={downloadingBackup}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100/80 px-3.5 py-2 text-xs font-semibold text-emerald-800 disabled:opacity-60 transition-colors"
          >
            {downloadingBackup ? (
              <Loader2 className="h-4 w-4 animate-spin text-emerald-700" />
            ) : (
              <HardDriveDownload className="h-4 w-4 text-emerald-700" />
            )}
            <span>{downloadingBackup ? 'Membuat Backup...' : 'Backup Data (.json)'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadAll(true)}
            disabled={refreshing}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`h-4 w-4 text-sky-600 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Memeriksa...' : 'Cek Ulang Status & Update'}</span>
          </button>
        </div>
      </div>

      {backupToast && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{backupToast}</span>
        </div>
      )}

      {loadError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span className="break-words">{loadError}</span>
        </div>
      )}

      {/* Section 0: Update Aplikasi & Status Kompatibilitas Skema Supabase */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-100 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                (status?.totalPendingSchemaUpdates ?? 0) > 0
                  ? 'bg-amber-50 text-amber-600'
                  : 'bg-indigo-50 text-indigo-600'
              }`}
            >
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">
                  Update Aplikasi &amp; Skema Database Supabase
                </h2>
                <span className="font-mono text-[11px] font-semibold text-slate-500">
                  Rilis {status?.appReleaseDate || APP_RELEASE_DATE}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                Menampilkan pembaruan fitur aplikasi terbaru beserta pengecekan otomatis apakah tabel/kolom Supabase sudah sesuai dengan versi aplikasi saat ini.
              </p>
            </div>
          </div>

          <div className="shrink-0">
            {(status?.totalPendingSchemaUpdates ?? 0) > 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                <span>{status!.totalPendingSchemaUpdates} Update Skema Diperlukan</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                <span>Skema Database Sudah Terbaru</span>
              </span>
            )}
          </div>
        </div>

        <div className="p-5 space-y-4">
          {status && status.schemaUpdates.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-amber-950">
                  Perubahan Skema Supabase yang Perlu Dijalankan ({status.schemaUpdates.length}):
                </div>
                {status.incrementalSql && (
                  <button
                    type="button"
                    onClick={() => void handleCopyIncrementalSql()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors"
                  >
                    {copiedIncrementalSql ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        <span>SQL Update Tersalin</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Salin SQL Update Skema</span>
                      </>
                    )}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {status.schemaUpdates.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-amber-200/80 bg-white px-3 py-2 text-xs"
                  >
                    <div className="font-semibold text-slate-900 font-mono text-[11.5px]">
                      {item.label}
                    </div>
                    <div className="text-[11px] text-slate-600 mt-0.5">{item.detail}</div>
                  </div>
                ))}
              </div>

              {status.incrementalSql && (
                <pre className="max-h-44 overflow-auto rounded-lg border border-amber-200 bg-slate-900 p-3 text-[11px] font-mono text-amber-100 whitespace-pre">
                  {status.incrementalSql}
                </pre>
              )}
            </div>
          )}

          {/* Recent App Updates Changelog */}
          <div className="space-y-2.5">
            <div className="text-xs font-bold text-slate-800">
              Riwayat Update Aplikasi Terbaru
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              {(status?.appUpdates || APP_UPDATES).map((upd, idx) => (
                <article
                  key={upd.version}
                  className={`rounded-xl border p-3.5 space-y-2 ${
                    idx === 0
                      ? 'border-sky-200 bg-sky-50/45'
                      : 'border-slate-200 bg-slate-50/50'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`font-mono text-xs font-bold px-2 py-0.5 rounded ${
                        idx === 0
                          ? 'bg-sky-600 text-white'
                          : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      v{upd.version}
                    </span>
                    <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                      {upd.releasedAt}
                    </span>
                  </div>
                  <h3 className="text-xs font-bold text-slate-900 leading-snug">
                    {upd.title}
                  </h3>
                  <ul className="space-y-1 text-[11px] text-slate-600 leading-relaxed">
                    {upd.changes.map((line, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-sky-500 shrink-0" />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                  {upd.requiresSchemaUpdate && upd.affectedTables && upd.affectedTables.length > 0 && (
                    <div className="pt-1 text-[10.5px] font-semibold text-indigo-700">
                      Tabel terkait: <span className="font-mono">{upd.affectedTables.join(', ')}</span>
                    </div>
                  )}
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Section 1: Pending Updates Detection Panel (Schema + Data) */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-100 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
              <ArrowUpCircle className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900">
                Sinkronisasi Dua Arah Otomatis (Aplikasi ↔ Supabase)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                Aplikasi menarik data tersimpan di Supabase secara otomatis saat server aktif &amp; login, serta mengirim setiap perubahan secara langsung.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={syncingAll || !status?.reachable}
            onClick={() => void handleSyncAllUpdates()}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white transition-colors shrink-0 self-start sm:self-auto"
          >
            {syncingAll ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Menyinkronkan...</span>
              </>
            ) : (
              <>
                <UploadCloud className="h-4 w-4" />
                <span>Sinkronkan Dua Arah Sekarang</span>
              </>
            )}
          </button>
        </div>

        <div className="p-5 space-y-5">
          {syncAllResult && (
            <div
              className={`rounded-lg border px-4 py-3 text-xs leading-relaxed ${
                syncAllResult.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : syncAllResult.type === 'warning'
                    ? 'border-amber-200 bg-amber-50 text-amber-900'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              <div className="font-semibold">{syncAllResult.message}</div>
              {syncAllResult.warnings && syncAllResult.warnings.length > 0 && (
                <ul className="mt-1.5 list-disc list-inside space-y-0.5 text-[11.5px]">
                  {syncAllResult.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* 1A. Schema Updates (Tables & Columns) */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                A. Updatean Struktur Tabel &amp; Kolom ({status?.totalPendingSchemaUpdates ?? 0})
              </h3>
              {(status?.totalPendingSchemaUpdates ?? 0) === 0 ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Semua tabel &amp; kolom sudah versi terbaru
                </span>
              ) : (
                <span className="text-xs font-semibold text-amber-700">
                  Jalankan &ldquo;Buat / Update Tabel Otomatis&rdquo; atau Skema SQL di bawah
                </span>
              )}
            </div>

            {(status?.schemaUpdates || []).length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {status!.schemaUpdates.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-amber-200 bg-amber-50/50 px-3.5 py-2.5 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 break-words">
                        {item.label}
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-slate-600 leading-snug">
                        {item.detail}
                      </p>
                    </div>
                    <span
                      className={`rounded px-2 py-0.5 text-[10.5px] font-bold uppercase shrink-0 ${
                        item.type === 'create_table'
                          ? 'bg-indigo-100 text-indigo-800'
                          : 'bg-amber-200/80 text-amber-900'
                      }`}
                    >
                      {item.type === 'create_table' ? 'CREATE TABLE' : 'ADD COLUMN'}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 px-4 py-3 text-xs text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>Struktur 7 tabel dan seluruh kolom di Supabase sudah lengkap dan sesuai aplikasi.</span>
              </div>
            )}
          </div>

          {/* 1B. Data Updates Pending (Local vs Supabase) */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                B. Perbandingan Data Aplikasi ↔ Supabase ({status?.totalPendingDataRows ?? 0} selisih)
              </h3>
              <span className="text-[11.5px] text-slate-500">
                Data ditarik otomatis dari Supabase saat start/login &amp; dikirim langsung setiap ada perubahan.
              </span>
            </div>

            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                    <th className="py-2.5 px-3 w-10 text-center">No</th>
                    <th className="py-2.5 px-3.5">Tabel</th>
                    <th className="py-2.5 px-3 text-center">Di Aplikasi</th>
                    <th className="py-2.5 px-3 text-center">Di Supabase</th>
                    <th className="py-2.5 px-3 text-center">Belum Sinkron</th>
                    <th className="py-2.5 px-3.5">Detail Updatean yang Muncul</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(status?.dataUpdates || []).map((item, idx) => (
                    <tr key={item.table} className="hover:bg-slate-50/60">
                      <td className="py-2.5 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-3.5 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">{item.label}</div>
                        <div className="font-mono text-[11px] text-slate-500">public.{item.table}</div>
                      </td>
                      <td className="py-2.5 px-3 text-center font-semibold tabular-nums text-slate-800">
                        {item.localCount.toLocaleString('id-ID')}
                      </td>
                      <td className="py-2.5 px-3 text-center font-semibold tabular-nums text-slate-700">
                        {item.supabaseCount !== null ? item.supabaseCount.toLocaleString('id-ID') : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        {item.status === 'table_missing' ? (
                          <span className="inline-flex rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                            Tabel Belum Ada
                          </span>
                        ) : item.pendingCount > 0 ? (
                          <span className="inline-flex rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-bold tabular-nums text-amber-800">
                            +{item.pendingCount} update
                          </span>
                        ) : (
                          <span className="inline-flex rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                            Sinkron
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3.5 text-slate-600">
                        {item.sampleItems.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {item.sampleItems.map((sample, idx) => (
                              <span
                                key={idx}
                                className="inline-block rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700 break-all"
                              >
                                {sample}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[11.5px] text-slate-400">Tidak ada data tertunda</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Connection Overview & 7-Table Matrix */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-100 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
              <Database className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900">Status Koneksi &amp; Tabel Database</h2>
              <p className="text-xs text-slate-500">
                Konfigurasi aktif dari environment server dan inspeksi langsung 7 tabel Supabase.
              </p>
            </div>
          </div>
          <div className="text-xs font-semibold shrink-0">
            {status?.reachable ? (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Server Supabase Terhubung
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-700">
                <AlertTriangle className="h-3.5 w-3.5" />
                Belum Terhubung
              </span>
            )}
          </div>
        </div>

        {/* 3 Summary Metrics */}
        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-100 border-b border-slate-100 bg-slate-50/50">
          <div className="p-4 min-w-0">
            <div className="text-xs font-medium text-slate-500">Supabase Project URL</div>
            <div className="mt-1 text-sm font-semibold text-slate-900 font-mono break-all">
              {status?.config.projectUrl || 'Belum diatur di .env'}
            </div>
          </div>
          <div className="p-4 min-w-0">
            <div className="text-xs font-medium text-slate-500">Kunci API Aktif</div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-slate-900 font-mono break-all">
                {status?.config.keyPrefix || 'Tidak tersedia'}
              </span>
              {status?.config.keyFormat !== 'missing' && (
                <span
                  className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
                    status?.config.keyFormat === 'service_role'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-sky-200 bg-sky-50 text-sky-700'
                  }`}
                >
                  {status?.config.keyFormat === 'service_role'
                    ? 'Service Role Key (Aman · Server-Only)'
                    : status?.config.keyFormat === 'publishable'
                      ? 'Publishable Key'
                      : 'Anon Key'}
                </span>
              )}
            </div>
          </div>
          <div className="p-4 min-w-0">
            <div className="text-xs font-medium text-slate-500">Kesiapan Skema &amp; Kolom</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-lg font-bold tabular-nums text-slate-900">
                {readyCount} / {totalTables}
              </span>
              <span className="text-xs font-medium text-slate-600">
                {status?.allTablesReady ? 'Semua tabel & kolom siap' : 'Ada tabel/kolom perlu diupdate'}
              </span>
            </div>
          </div>
        </div>

        {/* Tables Matrix */}
        <div className="p-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {(status?.tables || []).map((table) => {
              const needsColumnUpdate = table.exists && table.missingColumns.length > 0;
              return (
                <div
                  key={table.name}
                  className={`rounded-lg border p-3.5 flex flex-col justify-between gap-2.5 ${
                    table.exists && !needsColumnUpdate
                      ? 'border-emerald-200/80 bg-emerald-50/30'
                      : needsColumnUpdate
                        ? 'border-amber-200/90 bg-amber-50/40'
                        : 'border-indigo-200/90 bg-indigo-50/30'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-slate-900 truncate">
                        public.{table.name}
                      </span>
                      <span
                        className={`text-[11px] font-semibold shrink-0 ${
                          table.exists && !needsColumnUpdate
                            ? 'text-emerald-700'
                            : needsColumnUpdate
                              ? 'text-amber-800'
                              : 'text-indigo-700'
                        }`}
                      >
                        {!table.exists
                          ? 'Belum Ada'
                          : needsColumnUpdate
                            ? 'Perlu Update'
                            : 'Siap'}
                      </span>
                    </div>
                    <div className="mt-1 text-xs font-medium text-slate-700">{table.label}</div>
                    <p className="mt-0.5 text-[11.5px] text-slate-500 leading-snug">
                      {table.description}
                    </p>
                    {needsColumnUpdate && (
                      <div className="mt-1.5 text-[11px] font-mono text-amber-800 break-all">
                        Kolom baru: {table.missingColumns.join(', ')}
                      </div>
                    )}
                  </div>
                  <div className="pt-2 border-t border-slate-200/70 flex items-center justify-between text-xs">
                    <span className="text-slate-500">Baris di Supabase</span>
                    <span className="font-bold tabular-nums text-slate-900">
                      {table.exists && table.rowCount !== null
                        ? table.rowCount.toLocaleString('id-ID')
                        : '—'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Two-Column Action Row: Auto Create/Update Tables & Selective Sync */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Section 3: Automatic Table Creation & Schema Update */}
        <section className="rounded-xl border border-slate-200 bg-white flex flex-col">
          <div className="border-b border-slate-100 px-5 py-4 flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Table2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900">
                1. Buat &amp; Update Tabel Otomatis ke Supabase
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                Otomatis membuat tabel baru (<span className="font-mono">CREATE TABLE IF NOT EXISTS</span>) sekaligus menambahkan kolom baru (<span className="font-mono">ALTER TABLE ADD COLUMN</span>), index, dan kebijakan RLS tanpa menghapus data yang sudah ada.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateOrUpdateTables} className="p-5 flex-1 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="supabase-pg-uri"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Supabase PostgreSQL Connection String (Session Pooler / Direct)
                </label>
                <div className="relative">
                  <input
                    id="supabase-pg-uri"
                    type={showPgUri ? 'text' : 'password'}
                    value={pgUri}
                    onChange={(e) => setPgUri(e.target.value)}
                    placeholder={suggestedUriExample}
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full rounded-lg border border-slate-300 bg-white pl-3 pr-10 py-2.5 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPgUri((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                    aria-label={showPgUri ? 'Sembunyikan connection string' : 'Tampilkan connection string'}
                  >
                    {showPgUri ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-[11.5px] text-slate-500 leading-relaxed">
                  Buka Supabase Dashboard → tombol <strong>Connect</strong> → pilih <strong>Session Pooler (URI)</strong>, lalu ganti <span className="font-mono">[YOUR-PASSWORD]</span> dengan password database Anda.
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-slate-600">
                <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                <span className="leading-relaxed">
                  <strong>Aman &amp; Non-Destruktif:</strong> Connection string hanya dipakai sekali di memori server melalui koneksi TLS ke host resmi Supabase dan <strong>tidak pernah disimpan</strong>. Data lama di Supabase tetap aman.
                </span>
              </div>

              {createResult && (
                <div
                  className={`rounded-lg border px-3.5 py-3 text-xs leading-relaxed ${
                    createResult.type === 'success'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  <div className="font-semibold">{createResult.message}</div>
                  {createResult.type === 'error' && (
                    <div className="mt-1 text-[11.5px] text-rose-700">
                      Alternatif cepat: Salin <strong>Skema SQL</strong> di bagian bawah lalu jalankan di Supabase SQL Editor.
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={creatingTables}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#0EA5E9] hover:bg-sky-600 disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-white transition-colors"
            >
              {creatingTables ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Membuat &amp; Memperbarui Tabel...</span>
                </>
              ) : (
                <>
                  <Database className="h-4 w-4" />
                  <span>Buat / Update Tabel Otomatis Sekarang</span>
                </>
              )}
            </button>
          </form>
        </section>

        {/* Section 4: Selective Sync / Initial Data Migration */}
        <section className="rounded-xl border border-slate-200 bg-white flex flex-col">
          <div className="border-b border-slate-100 px-5 py-4 flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <UploadCloud className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900">
                2. Migrasi &amp; Sinkronisasi Data Per Tabel
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                Pilih tabel tertentu yang ingin disinkronkan atau dimigrasi ulang ke Supabase (aman dijalankan berulang tanpa duplikasi).
              </p>
            </div>
          </div>

          <div className="p-5 flex-1 flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer hover:bg-slate-50">
                <span className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={includeUsers}
                    onChange={(e) => setIncludeUsers(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    Akun User &amp; Staf (<span className="font-mono">public.users</span>)
                  </span>
                </span>
                <span className="text-xs font-semibold tabular-nums text-slate-600 shrink-0">
                  {status?.localCounts.users ?? 0} akun
                </span>
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer hover:bg-slate-50">
                <span className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={includeClasses}
                    onChange={(e) => setIncludeClasses(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    Data Kelas (<span className="font-mono">public.kelas</span>)
                  </span>
                </span>
                <span className="text-xs font-semibold tabular-nums text-slate-600 shrink-0">
                  {status?.localCounts.classes ?? 0} kelas
                </span>
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer hover:bg-slate-50">
                <span className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={includeStudents}
                    onChange={(e) => setIncludeStudents(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    Data Siswa &amp; RFID (<span className="font-mono">public.siswa</span>)
                  </span>
                </span>
                <span className="text-xs font-semibold tabular-nums text-slate-600 shrink-0">
                  {status?.localCounts.students ?? 0} siswa
                </span>
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer hover:bg-slate-50">
                <span className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={includeAttendance}
                    onChange={(e) => setIncludeAttendance(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    Riwayat Absensi 31 Hari (<span className="font-mono">public.absensi</span>)
                  </span>
                </span>
                <span className="text-xs font-semibold tabular-nums text-slate-600 shrink-0">
                  {status?.localCounts.attendanceLast31Days ?? 0} baris
                </span>
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer hover:bg-slate-50">
                <span className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={includeAnnouncements}
                    onChange={(e) => setIncludeAnnouncements(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    Pengumuman Sekolah (<span className="font-mono">public.pengumuman</span>)
                  </span>
                </span>
                <span className="text-xs font-semibold tabular-nums text-slate-600 shrink-0">
                  {status?.localCounts.announcements ?? 0} info
                </span>
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer hover:bg-slate-50">
                <span className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={includeHolidays}
                    onChange={(e) => setIncludeHolidays(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    Hari Libur Sekolah (<span className="font-mono">public.hari_libur</span>)
                  </span>
                </span>
                <span className="text-xs font-semibold tabular-nums text-slate-600 shrink-0">
                  {status?.localCounts.holidays ?? 0} tanggal
                </span>
              </label>

              <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer hover:bg-slate-50">
                <span className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={includeSettings}
                    onChange={(e) => setIncludeSettings(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    Pengaturan Absensi (<span className="font-mono">public.pengaturan</span>)
                  </span>
                </span>
                <span className="text-xs font-semibold tabular-nums text-slate-600 shrink-0">
                  {status?.localCounts.settings ?? 0} konfigurasi
                </span>
              </label>

              {status && status.localInitialUsers.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 mt-2">
                  <div className="text-[11px] font-semibold text-slate-700 mb-1.5">
                    Daftar User Staf ({status.localInitialUsers.length}):
                  </div>
                  <div className="space-y-1 max-h-28 overflow-y-auto pr-1">
                    {status.localInitialUsers.map((u) => (
                      <div
                        key={u.id}
                        className="flex flex-wrap items-center justify-between gap-x-2 text-[11.5px] bg-white border border-slate-200/70 rounded px-2 py-1"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-800">{u.name}</span>
                          <span className="ml-1.5 font-mono text-[10.5px] text-slate-500 break-all">
                            {u.email}
                          </span>
                        </div>
                        <span className="text-[10.5px] font-medium text-sky-700 shrink-0">
                          {roleLabel(u.role)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {migrationResult && (
                <div
                  className={`rounded-lg border px-3.5 py-3 text-xs leading-relaxed ${
                    migrationResult.type === 'success'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : migrationResult.type === 'warning'
                        ? 'border-amber-200 bg-amber-50 text-amber-800'
                        : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  <div className="font-semibold">{migrationResult.message}</div>
                  {migrationResult.migrated && (
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums">
                      <span>Users: <strong>{migrationResult.migrated.users}</strong></span>
                      <span>Kelas: <strong>{migrationResult.migrated.kelas}</strong></span>
                      <span>Siswa: <strong>{migrationResult.migrated.siswa}</strong></span>
                      <span>Absensi: <strong>{migrationResult.migrated.absensi}</strong></span>
                      <span>Pengumuman: <strong>{migrationResult.migrated.pengumuman}</strong></span>
                      <span>Libur: <strong>{migrationResult.migrated.hari_libur}</strong></span>
                      <span>Pengaturan: <strong>{migrationResult.migrated.pengaturan}</strong></span>
                    </div>
                  )}
                  {migrationResult.warnings && migrationResult.warnings.length > 0 && (
                    <ul className="mt-1.5 list-disc list-inside space-y-0.5 text-[11px]">
                      {migrationResult.warnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleMigrateSelected()}
              disabled={migrating}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-white transition-colors"
            >
              {migrating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Menyinkronkan Data Terpilih...</span>
                </>
              ) : (
                <>
                  <UploadCloud className="h-4 w-4" />
                  <span>Sinkronkan Data Terpilih ke Supabase</span>
                </>
              )}
            </button>
          </div>
        </section>
      </div>

      {/* Section 5: Real-Time Auto-Sync Log */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-100 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
              <Activity className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900">
                Riwayat Sinkronisasi Otomatis Terbaru
              </h2>
              <p className="text-xs text-slate-500">
                Catatan sinkronisasi real-time setiap kali data siswa, kelas, user, pengumuman, atau absensi dibuat/diubah di aplikasi.
              </p>
            </div>
          </div>
          {(status?.recentSyncLogs || []).length > 0 && (
            <button
              type="button"
              disabled={resettingLogs}
              onClick={() => setClearSyncLogsModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-60 px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5 text-slate-500" />
              <span>Bersihkan Log Sinkronisasi</span>
            </button>
          )}
        </div>
        <div className="p-4">
          {(status?.recentSyncLogs || []).length === 0 ? (
            <div className="text-xs text-slate-500 py-3 text-center">
              Belum ada aktivitas sinkronisasi pada sesi server ini. Coba tambah/edit data atau klik &ldquo;Sinkronkan Dua Arah Sekarang&rdquo;.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {status!.recentSyncLogs.map((log) => (
                <div
                  key={log.id}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                    log.ok
                      ? 'border-emerald-100 bg-emerald-50/40 text-slate-800'
                      : 'border-rose-200 bg-rose-50/60 text-rose-900'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`font-mono text-[10.5px] font-bold uppercase px-1.5 py-0.5 rounded shrink-0 ${
                        !log.ok
                          ? 'bg-rose-200 text-rose-900'
                          : log.action === 'pull'
                            ? 'bg-sky-100 text-sky-800'
                            : log.action === 'delete'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {log.table}
                    </span>
                    <span className="break-words">{log.detail}</span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500 shrink-0 tabular-nums">
                    {log.timestamp}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Section 5B: Reset Data Log & Riwayat (Absensi, Tap Kartu RFID, & Log Sinkronisasi) */}
      <section className="rounded-xl border border-rose-200/90 bg-white overflow-hidden">
        <div className="border-b border-rose-100 bg-rose-50/40 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-100 text-rose-700">
              <Trash2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900">
                Reset Data Log &amp; Riwayat
              </h2>
              <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
                Bersihkan riwayat log absensi (di aplikasi lokal &amp; tabel <span className="font-mono">public.absensi</span> Supabase), riwayat live monitoring tap kartu RFID, serta log aktivitas sinkronisasi tanpa menghapus data master siswa, kelas, maupun user.
              </p>
            </div>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {/* Scope Selector */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-3">
            <div>
              <div className="text-xs font-bold text-slate-800">Rentang Waktu Reset Log &amp; Riwayat</div>
              <div className="text-[11.5px] text-slate-500 mt-0.5">
                Pilih apakah ingin mereset seluruh riwayat atau hanya catatan log hari ini.
              </div>
            </div>
            <div className="inline-flex items-center gap-1 rounded-lg bg-white border border-slate-200 p-1 shrink-0 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => setResetScope('all')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  resetScope === 'all'
                    ? 'bg-rose-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Semua Riwayat
              </button>
              <button
                type="button"
                onClick={() => setResetScope('today')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  resetScope === 'today'
                    ? 'bg-rose-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Hanya Hari Ini
              </button>
            </div>
          </div>

          {/* Checkboxes for Log Categories */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50 transition-colors">
              <div className="flex items-start gap-2.5 min-w-0">
                <input
                  type="checkbox"
                  checked={resetAttendanceLogs}
                  onChange={(e) => setResetAttendanceLogs(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900">
                    Riwayat &amp; Log Absensi
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500 leading-snug">
                    Tabel <span className="font-mono">attendance_logs</span> lokal &amp; <span className="font-mono">public.absensi</span> di Supabase.
                  </p>
                </div>
              </div>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold tabular-nums text-slate-700 shrink-0">
                {(status?.localCounts.attendanceAll ?? status?.localCounts.attendanceLast31Days ?? 0).toLocaleString('id-ID')} baris
              </span>
            </label>

            <label className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50 transition-colors">
              <div className="flex items-start gap-2.5 min-w-0">
                <input
                  type="checkbox"
                  checked={resetTapEvents}
                  onChange={(e) => setResetTapEvents(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900">
                    Log Tap Kartu RFID
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500 leading-snug">
                    Riwayat live monitoring tap kartu (<span className="font-mono">tap_events</span>) di Dashboard &amp; Kiosk.
                  </p>
                </div>
              </div>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold tabular-nums text-slate-700 shrink-0">
                {(status?.localCounts.tapEvents ?? 0).toLocaleString('id-ID')} tap
              </span>
            </label>

            <label className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 p-3.5 cursor-pointer hover:bg-slate-50 transition-colors">
              <div className="flex items-start gap-2.5 min-w-0">
                <input
                  type="checkbox"
                  checked={resetSyncLogs}
                  onChange={(e) => setResetSyncLogs(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900">
                    Log Aktivitas Sinkronisasi
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500 leading-snug">
                    Daftar riwayat sinkronisasi otomatis terbaru pada halaman ini.
                  </p>
                </div>
              </div>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold tabular-nums text-slate-700 shrink-0">
                {(status?.recentSyncLogs.length ?? 0).toLocaleString('id-ID')} log
              </span>
            </label>
          </div>

          {resetResult && (
            <div
              className={`rounded-lg border px-4 py-3 text-xs leading-relaxed ${
                resetResult.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : resetResult.type === 'warning'
                    ? 'border-amber-200 bg-amber-50 text-amber-900'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              <div className="font-semibold">{resetResult.message}</div>
              {resetResult.deleted && (
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] tabular-nums">
                  <span>
                    Absensi Aplikasi: <strong>{resetResult.deleted.localAttendanceLogs}</strong>
                  </span>
                  <span>
                    Absensi Supabase: <strong>{resetResult.deleted.supabaseAbsensi}</strong>
                  </span>
                  <span>
                    Log Tap RFID: <strong>{resetResult.deleted.localTapEvents}</strong>
                  </span>
                  <span>
                    Log Sinkronisasi: <strong>{resetResult.deleted.syncActivityLogs}</strong>
                  </span>
                </div>
              )}
              {resetResult.warnings && resetResult.warnings.length > 0 && (
                <ul className="mt-1.5 list-disc list-inside space-y-0.5 text-[11px]">
                  {resetResult.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <p className="text-[11.5px] text-slate-500">
              Data siswa, kelas, akun user, pengumuman, hari libur, dan pengaturan jam absensi <strong>tidak akan terhapus</strong>.
            </p>
            <button
              type="button"
              disabled={resettingLogs}
              onClick={handleOpenResetModal}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 px-4 py-2.5 text-xs font-semibold text-white transition-colors shrink-0"
            >
              {resettingLogs ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Mereset Data Log...</span>
                </>
              ) : (
                <>
                  <Trash2 className="h-4 w-4" />
                  <span>
                    {resetScope === 'today'
                      ? 'Reset Data Log & Riwayat Hari Ini'
                      : 'Reset Data Log & Riwayat Sekarang'}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </section>

      {/* Section 6: Full Idempotent SQL Schema & Update Script */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-100 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
              <FileCode2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900">
                3. Skema SQL &amp; Migrasi Update (<span className="font-mono text-sm">schema.sql</span>)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                Berisi perintah <span className="font-mono">CREATE TABLE IF NOT EXISTS</span> untuk 7 tabel, <span className="font-mono">ALTER TABLE ADD COLUMN IF NOT EXISTS</span>, index performa RFID, dan kebijakan RLS lengkap.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopySql()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors"
            >
              {copiedSql ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  <span className="text-emerald-700">SQL Tersalin</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-slate-500" />
                  <span>Salin Skema SQL</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleDownloadSql}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-white transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Unduh schema.sql</span>
            </button>
          </div>
        </div>

        <div className="p-5 space-y-3">
          <div className="rounded-lg border border-sky-200/80 bg-sky-50/60 px-3.5 py-2.5 text-xs text-sky-900 leading-relaxed">
            <strong>Cara manual via Supabase SQL Editor:</strong> Klik <strong>Salin Skema SQL</strong> → buka Dashboard Supabase Anda → menu <strong>SQL Editor</strong> → <strong>New query</strong> → tempel SQL lalu tekan <strong>Run</strong>. Setelah selesai, klik <strong>Cek Ulang Status &amp; Update</strong> di atas.
          </div>

          <pre className="max-h-[380px] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-4 text-[11.5px] leading-relaxed font-mono text-slate-800 whitespace-pre">
            {schemaSql || '-- Skema SQL tidak tersedia'}
          </pre>
        </div>
      </section>

      <ConfirmModal
        open={resetModalOpen}
        title={
          resetScope === 'today'
            ? 'Reset Data Log & Riwayat Hari Ini?'
            : 'Reset Seluruh Data Log & Riwayat?'
        }
        description={`Tindakan ini akan menghapus permanen data log yang dipilih (${[
          resetAttendanceLogs ? 'Riwayat Absensi di Aplikasi & Supabase' : null,
          resetTapEvents ? 'Log Tap Kartu RFID' : null,
          resetSyncLogs ? 'Log Aktivitas Sinkronisasi' : null,
        ]
          .filter(Boolean)
          .join(', ')}) ${
          resetScope === 'today' ? 'khusus untuk tanggal hari ini' : 'untuk seluruh periode'
        }. Data master siswa, kelas, dan user tetap aman.`}
        confirmLabel="Ya, Reset Sekarang"
        loading={resettingLogs}
        onCancel={() => setResetModalOpen(false)}
        onConfirm={() => void handleConfirmResetLogs()}
      />

      <ConfirmModal
        open={clearSyncLogsModalOpen}
        title="Bersihkan Log Aktivitas Sinkronisasi?"
        description="Seluruh catatan riwayat aktivitas sinkronisasi terbaru pada sesi ini akan dihapus. Data master dan riwayat absensi tidak akan terpengaruh."
        confirmLabel="Ya, Bersihkan Log"
        loadingLabel="Membersihkan..."
        loading={resettingLogs}
        onCancel={() => setClearSyncLogsModalOpen(false)}
        onConfirm={() => void handleConfirmClearSyncLogs()}
      />
    </div>
  );
}
