import { useCallback, useEffect, useState } from 'react';
import { Award, BarChart3, Clock, TrendingUp } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { KpiCardsSkeleton, TableSkeletonRows } from './Skeleton';

interface DailyTrendItem {
  date: string;
  hadir: number;
  terlambat: number;
  izin: number;
  sakit: number;
  alpa: number;
}

interface ClassBreakdownItem {
  id: number;
  class_name: string;
  total_students: number;
  hadir_count: number;
  terlambat_count: number;
  izin_sakit_count: number;
  alpa_count: number;
}

export function AnalyticsView() {
  const [trend, setTrend] = useState<DailyTrendItem[]>([]);
  const [classes, setClasses] = useState<ClassBreakdownItem[]>([]);
  const [loading, setLoading] = useState(true);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ dailyTrend: DailyTrendItem[]; classBreakdown: ClassBreakdownItem[] }>(
        '/api/analytics'
      );
      setTrend(res.dailyTrend);
      setClasses(res.classBreakdown);
    } catch (err) {
      console.error('Failed to load analytics:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const maxDailyTotal = Math.max(
    1,
    ...trend.map((d) => d.hadir + d.terlambat + d.izin + d.sakit + d.alpa)
  );

  const totalPresent = trend.reduce((acc, d) => acc + d.hadir + d.terlambat, 0);
  const totalLate = trend.reduce((acc, d) => acc + d.terlambat, 0);
  const totalAll = trend.reduce((acc, d) => acc + d.hadir + d.terlambat + d.izin + d.sakit + d.alpa, 0);
  const overallRate = totalAll > 0 ? Math.round((totalPresent / totalAll) * 100) : 0;

  let topClassName = '-';
  let topClassRate = -1;
  for (const c of classes) {
    const h = Number(c.hadir_count || 0);
    const t = Number(c.terlambat_count || 0);
    const iz = Number(c.izin_sakit_count || 0);
    const al = Number(c.alpa_count || 0);
    const tot = h + t + iz + al;
    const rate = tot > 0 ? Math.round(((h + t) / tot) * 100) : 0;
    if (tot > 0 && rate > topClassRate) {
      topClassRate = rate;
      topClassName = c.class_name;
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Analitik & Grafik Kehadiran</h1>
        <p className="mt-1 text-xs text-slate-500">
          Pantau tren kehadiran mingguan dan perbandingan kedisiplinan setiap kelas.
        </p>
      </div>

      {/* 3 Insight Summary Cards */}
      {loading ? (
        <KpiCardsSkeleton count={3} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between text-slate-500">
              <span className="text-xs font-semibold">Rasio Kehadiran 7 Hari</span>
              <TrendingUp className="h-4 w-4 text-emerald-600" />
            </div>
            <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">{overallRate}%</div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              {totalPresent} dari {totalAll} catatan absensi
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between text-slate-500">
              <span className="text-xs font-semibold">Total Keterlambatan</span>
              <Clock className="h-4 w-4 text-amber-600" />
            </div>
            <div className="mt-2 text-2xl font-bold text-amber-700 tabular-nums">{totalLate}</div>
            <div className="mt-1 text-xs text-slate-500">Akumulasi 7 hari terakhir</div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between text-slate-500">
              <span className="text-xs font-semibold">Kelas Paling Tertib</span>
              <Award className="h-4 w-4 text-sky-600" />
            </div>
            <div className="mt-2 text-2xl font-bold text-slate-900">{topClassName}</div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              {topClassRate >= 0 ? `Tingkat kehadiran ${topClassRate}%` : 'Belum ada data 7 hari'}
            </div>
          </div>
        </div>
      )}

      {/* 7-Day Stacked Bar Chart */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-sky-600" />
            <h2 className="text-sm font-bold text-slate-900">Tren Kehadiran 7 Hari Terakhir</h2>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" /> Hadir
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-amber-500" /> Terlambat
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-sky-500" /> Izin / Sakit
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-rose-500" /> Alpa
            </span>
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-7 gap-3 items-end h-56 pt-4 border-b border-slate-100 pb-2" aria-hidden="true">
            {[45, 72, 60, 88, 52, 76, 64].map((h, i) => (
              <div key={i} className="flex flex-col items-center h-full justify-end gap-2">
                <div className="h-3 w-6 rounded bg-slate-200/80 animate-pulse" />
                <div
                  className="w-full max-w-[44px] rounded-t-md bg-slate-200/75 animate-pulse"
                  style={{ height: `${h}%` }}
                />
                <div className="h-3 w-10 rounded bg-slate-200/80 animate-pulse" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-7 gap-3 items-end h-56 pt-4 border-b border-slate-100 pb-2">
            {trend.map((day) => {
              const izinSakit = day.izin + day.sakit;
              const total = day.hadir + day.terlambat + izinSakit + day.alpa;
              const heightPct = Math.round((total / maxDailyTotal) * 100);

              return (
                <div key={day.date} className="flex flex-col items-center h-full justify-end gap-2">
                  <div className="text-[11px] font-mono font-semibold text-slate-600 tabular-nums">
                    {total}
                  </div>
                  <div
                    className="w-full max-w-[44px] flex flex-col-reverse overflow-hidden rounded-t-md bg-slate-100 transition-all"
                    style={{ height: `${Math.max(heightPct, total > 0 ? 12 : 4)}%` }}
                    title={`${day.date}: Hadir ${day.hadir}, Terlambat ${day.terlambat}, Izin/Sakit ${izinSakit}, Alpa ${day.alpa}`}
                  >
                    {day.hadir > 0 && (
                      <div
                        className="bg-emerald-500 w-full"
                        style={{ height: `${(day.hadir / Math.max(1, total)) * 100}%` }}
                      />
                    )}
                    {day.terlambat > 0 && (
                      <div
                        className="bg-amber-500 w-full"
                        style={{ height: `${(day.terlambat / Math.max(1, total)) * 100}%` }}
                      />
                    )}
                    {izinSakit > 0 && (
                      <div
                        className="bg-sky-500 w-full"
                        style={{ height: `${(izinSakit / Math.max(1, total)) * 100}%` }}
                      />
                    )}
                    {day.alpa > 0 && (
                      <div
                        className="bg-rose-500 w-full"
                        style={{ height: `${(day.alpa / Math.max(1, total)) * 100}%` }}
                      />
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {day.date.slice(5)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Per-Class Summary Table */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100">
          <h2 className="text-sm font-bold text-slate-900">Ringkasan Kehadiran per Kelas (7 Hari)</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-semibold text-slate-500">
                <th className="py-3 px-3 w-12 text-center">No</th>
                <th className="py-3 px-4">Kelas</th>
                <th className="py-3 px-4 text-right">Siswa</th>
                <th className="py-3 px-4 text-right">Hadir</th>
                <th className="py-3 px-4 text-right">Terlambat</th>
                <th className="py-3 px-4 text-right">Izin / Sakit</th>
                <th className="py-3 px-4 text-right">Alpa</th>
                <th className="py-3 px-4">Rasio Kehadiran</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {loading ? (
                <TableSkeletonRows rows={4} columns={8} />
              ) : (
                classes.map((c, idx) => {
                const hadir = Number(c.hadir_count || 0);
                const terlambat = Number(c.terlambat_count || 0);
                const izinSakit = Number(c.izin_sakit_count || 0);
                const alpa = Number(c.alpa_count || 0);
                const totalLogs = hadir + terlambat + izinSakit + alpa;
                const presentRate = totalLogs > 0 ? Math.round(((hadir + terlambat) / totalLogs) * 100) : 0;

                return (
                  <tr key={c.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                      {idx + 1}
                    </td>
                    <td className="py-3 px-4 font-semibold text-slate-900 whitespace-nowrap">{c.class_name}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">{c.total_students}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-emerald-700 font-semibold tabular-nums">
                      {hadir}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-amber-700 font-semibold tabular-nums">
                      {terlambat}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-sky-700 tabular-nums">
                      {izinSakit}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-rose-700 tabular-nums">
                      {alpa}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        <div className="h-2 w-28 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full bg-[#0EA5E9] rounded-full"
                            style={{ width: `${presentRate}%` }}
                          />
                        </div>
                        <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                          {presentRate}%
                        </span>
                      </div>
                    </td>
                  </tr>
                );
              }))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
