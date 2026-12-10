import { useCallback, useEffect, useState } from 'react';
import { Pencil, Plus, School, Search, Trash2, X } from 'lucide-react';
import { apiFetch, invalidateClassOptionsCache } from '../lib/api';
import { useSearchDebounce } from '../lib/useDebounce';
import type { AuthUser, ClassItem, PaginationMeta, UserItem } from '../types';
import { ConfirmModal } from './ConfirmModal';
import { Pagination } from './Pagination';
import { TableSkeletonRows } from './Skeleton';

interface ClassesViewProps {
  currentUser: AuthUser;
}

export function ClassesView({ currentUser }: ClassesViewProps) {
  const isAdmin = currentUser.role === 'admin';
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [teachers, setTeachers] = useState<UserItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
  });
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [search, setSearch] = useState('');
  const debouncedSearch = useSearchDebounce(search, 450, 3);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<ClassItem | null>(null);
  const [className, setClassName] = useState('');
  const [teacherId, setTeacherId] = useState<string>('');
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<ClassItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
      });
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const res = await apiFetch<{
        classes: ClassItem[];
        teachers: UserItem[];
        pagination: PaginationMeta;
      }>(`/api/classes?${params.toString()}`);

      setClasses(res.classes);
      if (res.teachers.length > 0) {
        setTeachers(res.teachers);
      }
      setPagination(res.pagination);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data kelas.');
    } finally {
      setLoading(false);
    }
  }, [page, limit, debouncedSearch]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function openCreate() {
    setEditingClass(null);
    setClassName('');
    setTeacherId('');
    setError('');
    setModalOpen(true);
  }

  function openEdit(item: ClassItem) {
    setEditingClass(item);
    setClassName(item.class_name);
    setTeacherId(item.homeroom_teacher_id ? String(item.homeroom_teacher_id) : '');
    setError('');
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const payload = {
        class_name: className.trim(),
        homeroom_teacher_id: teacherId ? Number(teacherId) : null,
      };
      if (editingClass) {
        const updated = await apiFetch<ClassItem>(`/api/classes/${editingClass.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setClasses((prev) =>
          prev.map((c) =>
            c.id === editingClass.id ? { ...updated, student_count: c.student_count } : c
          )
        );
        setFeedback(`Kelas ${payload.class_name} berhasil diperbarui.`);
      } else {
        const created = await apiFetch<ClassItem>('/api/classes', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setClasses((prev) => [created, ...prev].slice(0, limit));
        setPagination((prev) => ({
          ...prev,
          total: prev.total + 1,
          totalPages: Math.max(1, Math.ceil((prev.total + 1) / prev.limit)),
        }));
        setFeedback(`Kelas ${payload.class_name} berhasil ditambahkan.`);
      }
      invalidateClassOptionsCache();
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan kelas.');
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/classes/${deleteTarget.id}`, { method: 'DELETE' });
      invalidateClassOptionsCache();
      setClasses((prev) => prev.filter((c) => c.id !== deleteTarget.id));
      setPagination((prev) => {
        const nextTotal = Math.max(0, prev.total - 1);
        return {
          ...prev,
          total: nextTotal,
          totalPages: Math.max(1, Math.ceil(nextTotal / prev.limit)),
        };
      });
      setFeedback(`Kelas ${deleteTarget.class_name} telah dihapus.`);
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus kelas.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Data Kelas</h1>
          <p className="mt-1 text-xs text-slate-500">
            {isAdmin
              ? `Kelola rombongan belajar dan penugasan wali kelas (${pagination.total} kelas terdaftar).`
              : `Daftar rombongan belajar dan wali kelas aktif (${pagination.total} kelas terdaftar · mode lihat data).`}
          </p>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all whitespace-nowrap shrink-0 w-full sm:w-auto"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span>Tambah Kelas</span>
          </button>
        )}
      </div>

      <div className="relative max-w-xs">
        <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Cari nama kelas atau wali kelas..."
          className="w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
        />
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          {feedback}
        </div>
      )}

      {error && !modalOpen && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-semibold text-slate-500">
                <th className="py-3 px-3 w-12 text-center">No</th>
                <th className="py-3 px-4">Nama Kelas</th>
                <th className="py-3 px-4">Wali Kelas</th>
                <th className="py-3 px-4 text-right">Jumlah Siswa</th>
                {isAdmin && <th className="py-3 px-4 text-right">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {loading ? (
                <TableSkeletonRows rows={5} columns={isAdmin ? 5 : 4} />
              ) : classes.length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 5 : 4} className="py-10 text-center">
                    <School className="h-7 w-7 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm font-medium text-slate-700">Belum ada data kelas yang sesuai</p>
                    {!search && isAdmin && (
                      <button
                        type="button"
                        onClick={openCreate}
                        className="mt-3 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
                      >
                        Tambah Kelas Pertama
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                classes.map((cls, idx) => (
                  <tr key={cls.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                      {(pagination.page - 1) * pagination.limit + idx + 1}
                    </td>
                    <td className="py-3 px-4 font-semibold text-slate-900 whitespace-nowrap">{cls.class_name}</td>
                    <td className="py-3 px-4 text-slate-600">
                      {cls.homeroom_teacher_name ? (
                        <div>
                          <div className="font-medium text-slate-800">{cls.homeroom_teacher_name}</div>
                          {cls.homeroom_teacher_phone && (
                            <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                              WA: {cls.homeroom_teacher_phone}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">Belum ditetapkan</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-slate-700 tabular-nums whitespace-nowrap">
                      {cls.student_count} siswa
                    </td>
                    {isAdmin && (
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEdit(cls)}
                            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-sky-600 inline-flex items-center gap-1 whitespace-nowrap"
                            title="Edit kelas"
                          >
                            <Pencil className="h-3.5 w-3.5 shrink-0" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(cls)}
                            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 shrink-0"
                            title="Hapus kelas"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <Pagination
          meta={pagination}
          loading={loading}
          onPageChange={setPage}
          onLimitChange={(nextLimit) => {
            setLimit(nextLimit);
            setPage(1);
          }}
        />
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-slate-900">
                {editingClass ? 'Edit Kelas' : 'Tambah Kelas Baru'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {error && (
              <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {error}
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="class-name">
                  Nama Kelas
                </label>
                <input
                  id="class-name"
                  type="text"
                  required
                  autoFocus
                  value={className}
                  onChange={(e) => setClassName(e.target.value)}
                  placeholder="Contoh: XI IPA 2"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="homeroom-teacher">
                  Wali Kelas (Opsional)
                </label>
                <select
                  id="homeroom-teacher"
                  value={teacherId}
                  onChange={(e) => setTeacherId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                >
                  <option value="">-- Pilih Wali Kelas --</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} (
                      {t.role === 'admin'
                        ? 'Administrator'
                        : t.role === 'piket'
                          ? 'Guru Piket'
                          : 'Wali Kelas'}
                      )
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-[#0EA5E9] hover:bg-sky-600 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white"
                >
                  {saving ? 'Menyimpan...' : 'Simpan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Hapus Kelas?"
        description={`Kelas "${deleteTarget?.class_name || ''}" akan dihapus. Siswa di kelas ini akan menjadi belum memiliki kelas.`}
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
