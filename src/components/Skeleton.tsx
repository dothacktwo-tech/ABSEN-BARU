export function SkeletonLine({ className = 'h-3.5 w-24' }: { className?: string }) {
  return <div className={`rounded-md bg-slate-200/80 animate-pulse ${className}`} aria-hidden="true" />;
}

interface TableSkeletonProps {
  rows?: number;
  columns: number;
}

export function TableSkeletonRows({ rows = 6, columns }: TableSkeletonProps) {
  const widths = ['w-20', 'w-36', 'w-24', 'w-20', 'w-28', 'w-16', 'w-24', 'w-16', 'w-14', 'w-16', 'w-28'];

  return (
    <>
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <tr key={`sk-row-${rowIdx}`} aria-hidden="true">
          {Array.from({ length: columns }).map((__, colIdx) => (
            <td key={`sk-cell-${rowIdx}-${colIdx}`} className="py-3 px-4">
              <div
                className={`h-3.5 rounded-md bg-slate-200/75 animate-pulse ${
                  widths[(colIdx + rowIdx) % widths.length]
                }`}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function KpiCardsSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div
      className={`grid grid-cols-1 sm:grid-cols-2 ${count === 3 ? 'md:grid-cols-3' : 'xl:grid-cols-4'} gap-4`}
      aria-hidden="true"
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <SkeletonLine className="h-3.5 w-24" />
            <div className="h-8 w-8 rounded-lg bg-slate-100 animate-pulse" />
          </div>
          <SkeletonLine className="h-7 w-16" />
          <SkeletonLine className="h-3 w-36" />
        </div>
      ))}
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-label="Memuat dashboard">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          <SkeletonLine className="h-6 w-60" />
          <SkeletonLine className="h-3.5 w-80" />
        </div>
        <div className="flex items-center gap-2.5">
          <SkeletonLine className="h-8 w-36 rounded-lg" />
          <SkeletonLine className="h-8 w-24 rounded-lg" />
        </div>
      </div>

      <KpiCardsSkeleton count={4} />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
            <SkeletonLine className="h-4 w-44" />
            <SkeletonLine className="h-7 w-52 rounded-lg" />
          </div>
          <table className="w-full">
            <tbody className="divide-y divide-slate-100">
              <TableSkeletonRows rows={5} columns={5} />
            </tbody>
          </table>
        </div>

        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <SkeletonLine className="h-4 w-36" />
          <SkeletonLine className="h-3 w-56" />
          <div className="h-28 rounded-xl bg-slate-200/80 animate-pulse" />
          <div className="flex flex-wrap gap-2">
            <SkeletonLine className="h-8 w-28 rounded-lg" />
            <SkeletonLine className="h-8 w-28 rounded-lg" />
            <SkeletonLine className="h-8 w-24 rounded-lg" />
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100">
          <SkeletonLine className="h-4 w-52" />
        </div>
        <table className="w-full">
          <tbody className="divide-y divide-slate-100">
            <TableSkeletonRows rows={5} columns={7} />
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function KioskSkeleton() {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch flex-1" aria-label="Memuat Kiosk Absensi">
      <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 flex flex-col justify-between gap-6">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-6">
          <div className="space-y-2.5">
            <SkeletonLine className="h-3.5 w-44" />
            <SkeletonLine className="h-12 w-56 rounded-lg" />
          </div>
          <div className="space-y-2 flex flex-col items-end">
            <SkeletonLine className="h-4 w-28" />
            <SkeletonLine className="h-6 w-48 rounded-lg" />
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 bg-slate-50/70 p-8 flex items-center gap-6">
          <div className="h-24 w-24 shrink-0 rounded-2xl bg-slate-200/80 animate-pulse" />
          <div className="space-y-3 flex-1">
            <SkeletonLine className="h-7 w-64" />
            <SkeletonLine className="h-4 w-full max-w-md" />
            <SkeletonLine className="h-4 w-3/4 max-w-sm" />
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 space-y-3">
          <SkeletonLine className="h-3.5 w-36" />
          <div className="flex flex-wrap gap-2">
            <SkeletonLine className="h-9 w-36 rounded-lg" />
            <SkeletonLine className="h-9 w-36 rounded-lg" />
            <SkeletonLine className="h-9 w-36 rounded-lg" />
          </div>
        </div>
      </div>

      <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white flex flex-col overflow-hidden">
        <div className="grid grid-cols-2 border-b border-slate-100">
          <div className="p-5 border-r border-slate-100 space-y-2.5">
            <SkeletonLine className="h-3.5 w-28" />
            <SkeletonLine className="h-7 w-24" />
            <SkeletonLine className="h-1.5 w-full rounded-full" />
          </div>
          <div className="p-5 space-y-2.5">
            <SkeletonLine className="h-3.5 w-32" />
            <SkeletonLine className="h-6 w-24" />
            <SkeletonLine className="h-3 w-32" />
          </div>
        </div>
        <div className="px-5 py-3.5 border-b border-slate-100 bg-slate-50/70 flex justify-between">
          <SkeletonLine className="h-4 w-36" />
          <SkeletonLine className="h-3.5 w-20" />
        </div>
        <div className="divide-y divide-slate-100 p-5 space-y-4">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div key={idx} className="flex items-center justify-between gap-3 pt-2 first:pt-0">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-xl bg-slate-200/80 animate-pulse" />
                <div className="space-y-1.5">
                  <SkeletonLine className="h-3.5 w-36" />
                  <SkeletonLine className="h-3 w-44" />
                </div>
              </div>
              <div className="space-y-1.5 flex flex-col items-end">
                <SkeletonLine className="h-3 w-14" />
                <SkeletonLine className="h-5 w-16 rounded-md" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SettingsSkeleton() {
  return (
    <div className="space-y-6 max-w-4xl" aria-label="Memuat pengaturan">
      <div className="space-y-2">
        <SkeletonLine className="h-6 w-72" />
        <SkeletonLine className="h-3.5 w-96" />
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
        <SkeletonLine className="h-4 w-52" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="space-y-2">
              <SkeletonLine className="h-3 w-28" />
              <SkeletonLine className="h-10 w-full rounded-lg" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 pt-3">
          {Array.from({ length: 7 }).map((_, i) => (
            <SkeletonLine key={i} className="h-9 w-full rounded-lg" />
          ))}
        </div>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <SkeletonLine className="h-4 w-64" />
        <SkeletonLine className="h-16 w-full rounded-xl" />
        <SkeletonLine className="h-28 w-full rounded-xl" />
      </div>
    </div>
  );
}

export function StudentDashboardSkeleton() {
  return (
    <div className="space-y-6" aria-label="Memuat portal siswa">
      {/* Hero Banner Skeleton */}
      <div className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 min-h-[230px] flex flex-col justify-between gap-5">
        <div className="space-y-3 max-w-lg">
          <SkeletonLine className="h-3.5 w-48" />
          <SkeletonLine className="h-8 w-72 rounded-lg" />
          <SkeletonLine className="h-4 w-80" />
        </div>
        <div className="flex flex-wrap gap-3">
          <SkeletonLine className="h-12 w-48 rounded-2xl" />
          <SkeletonLine className="h-12 w-52 rounded-2xl" />
        </div>
      </div>

      {/* Period Bar Skeleton */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <SkeletonLine className="h-10 w-72 rounded-xl" />
        <SkeletonLine className="h-4 w-56" />
      </div>

      {/* 4 KPI Cards Skeleton */}
      <KpiCardsSkeleton count={4} />

      {/* 2-Column Content Skeleton */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <SkeletonLine className="h-4 w-48" />
            <div className="grid grid-cols-5 sm:grid-cols-7 gap-2">
              {Array.from({ length: 7 }).map((_, i) => (
                <SkeletonLine key={i} className="h-14 w-full rounded-xl" />
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100">
              <SkeletonLine className="h-4 w-44" />
            </div>
            <table className="w-full">
              <tbody className="divide-y divide-slate-100">
                <TableSkeletonRows rows={5} columns={5} />
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <SkeletonLine className="h-4 w-52" />
          <SkeletonLine className="h-20 w-full rounded-2xl" />
          <div className="space-y-3 pt-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <SkeletonLine className="h-8 w-8 rounded-xl" />
                  <div className="space-y-1.5">
                    <SkeletonLine className="h-3.5 w-36" />
                    <SkeletonLine className="h-3 w-24" />
                  </div>
                </div>
                <SkeletonLine className="h-4 w-12" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
